/**
 * The store behind live calls (src/live/calls.ts): the channels that added
 * oddie, their calls, and every answer.
 *
 * The rules that matter are the database's, not a read's: one call taking
 * answers per channel is a partial unique index (any number may wait for their
 * result), one answer per person is the primary key,
 * and locking or settling a call is a conditional UPDATE that exactly one
 * caller wins. Two moderators, two webhook retries or two instances during a
 * deploy all meet the same answer.
 *
 * A channel's tokens are sealed before they are written (AES-256-GCM, key from
 * LIVE_TOKEN_KEY or the platform's client secret): a copy of the database is
 * not a way into anybody's chat.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { botStateGet, botStateSet, storeDb, storeSchema, STORE_PERSISTENT } from "./markets.js";

/** Where an X or YouTube channel's own !markets answer is kept (marketsOn). */
const marketsOptKey = (platform: Platform, channelId: string): string => `live_markets:${platform}:${channelId}`;
import { pointsAt, weekStart, type CallerRecord, type LiveCall, type LiveStore, type OddieCall, type OddieMore, type Platform, type PracticeOpen, type Repeat, type Side, type Tally, type Winner } from "../live/calls.js";
import type { Alive, PastCall } from "../live/oddieRecord.js";

const DDL = `
CREATE TABLE IF NOT EXISTS live_channel (
  platform          text NOT NULL,
  channel_id        text NOT NULL,
  slug              text NOT NULL,
  name              text,
  avatar            text,
  token_enc         text,
  refresh_enc       text,
  token_expires_at  timestamptz,
  connected_at      timestamptz NOT NULL DEFAULT now(),
  active            boolean NOT NULL DEFAULT true,
  PRIMARY KEY (platform, channel_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS live_channel_slug_idx ON live_channel (platform, lower(slug));

CREATE TABLE IF NOT EXISTS live_call (
  id              bigserial PRIMARY KEY,
  platform        text NOT NULL,
  channel_id      text NOT NULL,
  question        text NOT NULL,
  opened_by_id    text,
  opened_by_name  text,
  opened_at       timestamptz NOT NULL DEFAULT now(),
  closes_at       timestamptz NOT NULL,
  locked_at       timestamptz,
  outcome         text CHECK (outcome IN ('yes','no')),
  settled_at      timestamptz,
  canceled_at     timestamptz,
  yes_count       int,
  no_count        int,
  points          int
);
-- A call opened with a length locks on its own; one without takes answers
-- until it is settled (8 Oct). Rows from before were all timed.
ALTER TABLE live_call ADD COLUMN IF NOT EXISTS timed boolean NOT NULL DEFAULT true;
-- ONE CALL TAKING ANSWERS PER CHANNEL, said by the database: two moderators
-- opening at the same moment get one call and one refusal. Calls waiting for
-- their result are not counted: a new call locks the running one and opens.
-- The old index counted every unsettled call; it goes, or the second call
-- waiting for a result would be refused. (Rolling back past this: settle or
-- cancel the extra waiting calls first, or the old index cannot be built.)
DROP INDEX IF EXISTS live_call_one_open;
CREATE UNIQUE INDEX IF NOT EXISTS live_call_one_voting ON live_call (platform, channel_id)
  WHERE locked_at IS NULL AND settled_at IS NULL AND canceled_at IS NULL;
CREATE INDEX IF NOT EXISTS live_call_due_idx ON live_call (closes_at) WHERE locked_at IS NULL AND settled_at IS NULL AND canceled_at IS NULL;

CREATE TABLE IF NOT EXISTS live_pick (
  call_id   bigint NOT NULL REFERENCES live_call(id) ON DELETE CASCADE,
  platform  text NOT NULL,
  user_id   text NOT NULL,
  username  text,
  side      text NOT NULL CHECK (side IN ('yes','no')),
  at        timestamptz NOT NULL DEFAULT now(),
  points    int,
  PRIMARY KEY (call_id, platform, user_id)
);
CREATE INDEX IF NOT EXISTS live_pick_user_idx ON live_pick (platform, user_id);
-- The channel's FACEIT account (!faceit <nick>): every match it plays opens a
-- call by itself and settles from the result (src/live/gameCalls.ts).
ALTER TABLE live_channel ADD COLUMN IF NOT EXISTS faceit_id text;
ALTER TABLE live_channel ADD COLUMN IF NOT EXISTS faceit_nick text;
-- oddie looks the account up from the channel's name (once a day at most)
-- unless the channel said !faceit off; when it last looked, and whether it may.
ALTER TABLE live_channel ADD COLUMN IF NOT EXISTS faceit_auto boolean NOT NULL DEFAULT true;
ALTER TABLE live_channel ADD COLUMN IF NOT EXISTS faceit_probed_at timestamptz;
-- Game State Integration (src/games/gsi.ts): the token in the config file the
-- streamer drops into the game, and when the game last talked.
ALTER TABLE live_channel ADD COLUMN IF NOT EXISTS gsi_token text;
ALTER TABLE live_channel ADD COLUMN IF NOT EXISTS gsi_seen_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS live_channel_gsi_token_idx ON live_channel (gsi_token) WHERE gsi_token IS NOT NULL;
-- Match calls read off the stream itself (src/live/frameCalls.ts): on for
-- every channel until it says !matches off.
ALTER TABLE live_channel ADD COLUMN IF NOT EXISTS match_calls boolean NOT NULL DEFAULT true;
-- Real markets (!oddie) in the chat. Every channel here before 5 Nov keeps
-- them; a Twitch channel that connects after starts without them and its
-- streamer says !markets on (Lev, 5 Nov: a Valorant chat promised Twitch
-- predictions must not open with a real-money line).
ALTER TABLE live_channel ADD COLUMN IF NOT EXISTS markets boolean NOT NULL DEFAULT true;
-- A call about a FACEIT match carries the match id: one match, one call, ever.
ALTER TABLE live_call ADD COLUMN IF NOT EXISTS match_id text;
-- How a price or viewer-count call was read, as said in chat ("BTC 1h candle
-- opened ..., closed ... on Binance."): its card says it when nobody called it right.
ALTER TABLE live_call ADD COLUMN IF NOT EXISTS said text;
-- Oddie's own call on a room call (Lev, 29 Nov), made from one picture as the
-- call opened and said in chat then: its side, and the few words it went by.
-- Written once, while the call still takes answers, and never changed after.
ALTER TABLE live_call ADD COLUMN IF NOT EXISTS oddie_pick text;
ALTER TABLE live_call ADD COLUMN IF NOT EXISTS oddie_why text;
-- What else is kept with oddie's own call (Lev, 29 Nov: every call it makes is
-- data for the next, src/live/oddieRecord.ts): how sure the reader said it
-- was, its own words in full, the model that made it, the stream's category
-- then, and the record it was handed, as text. Written with the call, once.
ALTER TABLE live_call ADD COLUMN IF NOT EXISTS oddie_sure real;
ALTER TABLE live_call ADD COLUMN IF NOT EXISTS oddie_full text;
ALTER TABLE live_call ADD COLUMN IF NOT EXISTS oddie_model text;
ALTER TABLE live_call ADD COLUMN IF NOT EXISTS oddie_game text;
ALTER TABLE live_call ADD COLUMN IF NOT EXISTS oddie_record text;
-- Since 30 Nov the reader is handed the picture alone (oddie_record stays empty)
-- and oddie learns from its results game by game (src/live/oddieLearn.ts): the
-- reader's own chance that the answer is yes, and what the learning made of it,
-- both kept whichever was said, so the two are compared on the same calls.
-- oddie_sure is then how sure oddie was of the side it said.
ALTER TABLE live_call ADD COLUMN IF NOT EXISTS oddie_read real;
ALTER TABLE live_call ADD COLUMN IF NOT EXISTS oddie_learned real;
-- CS2's round (3 Dec, src/live/oddieLearn.ts readsAlive): the players alive on
-- the streamer's side and on the other in the picture oddie called on, where
-- the scoreboard was read. What its learning weighs beside the reader's chance.
ALTER TABLE live_call ADD COLUMN IF NOT EXISTS oddie_alive_ours smallint;
ALTER TABLE live_call ADD COLUMN IF NOT EXISTS oddie_alive_theirs smallint;
CREATE UNIQUE INDEX IF NOT EXISTS live_call_match_idx ON live_call (platform, channel_id, match_id) WHERE match_id IS NOT NULL;
-- The picture a call was settled on, kept so anybody can see what oddie saw
-- (Lev, 27 Oct, after Dibs asked how a settle can be checked): one per call.
CREATE TABLE IF NOT EXISTS live_call_frame (
  call_id   bigint PRIMARY KEY REFERENCES live_call(id) ON DELETE CASCADE,
  jpeg      bytea NOT NULL,
  seen      text,
  at        timestamptz NOT NULL DEFAULT now()
);
-- The picture oddie made its own call on, before anybody knew the answer: one
-- per call, kept so the same moment can be asked again of another reader.
CREATE TABLE IF NOT EXISTS live_oddie_frame (
  call_id   bigint PRIMARY KEY REFERENCES live_call(id) ON DELETE CASCADE,
  jpeg      bytea NOT NULL,
  at        timestamptz NOT NULL DEFAULT now()
);
-- EVERY MINUTE IT WATCHES (Lev, 30 Nov: "gitgide kıymetli bir moat'a dönüşen
-- data"; src/live/screenCalls.ts keepMomentOf): while a room call is open, one
-- of the screen's looks a minute, with the stream's category then, what the
-- reader saw and the picture, made smaller. The call's result labels it: what
-- happened next, and how long after (labeledMoments). Pictures past
-- MOMENT_FRAMES_MB in all are let go, oldest first; what was seen stays.
CREATE TABLE IF NOT EXISTS live_moment (
  id        bigserial PRIMARY KEY,
  call_id   bigint NOT NULL REFERENCES live_call(id) ON DELETE CASCADE,
  at        timestamptz NOT NULL,
  game      text,
  answer    text,
  sure      real,
  seen      text,
  jpeg      bytea
);
CREATE INDEX IF NOT EXISTS live_moment_call_idx ON live_moment (call_id);

-- ODDIE'S SILENT PRACTICE (src/live/practice.ts, 1 Dec 2026): the calls it
-- makes on its own on a connected stream, never said anywhere. Apart from
-- live_call on purpose: no page, standing, digest or chat line reads this
-- table; only oddie's learning does (src/live/screenCalls.ts learningPast).
CREATE TABLE IF NOT EXISTS practice_call (
  id           bigserial PRIMARY KEY,
  platform     text NOT NULL,
  channel_id   text NOT NULL,
  game         text NOT NULL,
  question     text NOT NULL,
  opened_at    timestamptz NOT NULL,
  settled_at   timestamptz,
  canceled_at  timestamptz,
  outcome      text CHECK (outcome IN ('yes','no')),
  pick         text CHECK (pick IN ('yes','no')),
  sure         real,
  read         real,
  learned      real,
  model        text
);
CREATE INDEX IF NOT EXISTS practice_call_game_idx ON practice_call (lower(btrim(game)), settled_at DESC) WHERE outcome IS NOT NULL;
CREATE INDEX IF NOT EXISTS practice_call_channel_idx ON practice_call (platform, channel_id, settled_at DESC) WHERE outcome IS NOT NULL;
`;

let ready: Promise<void> | null = null;
async function schema(): Promise<void> {
  ready ??= (async () => { await storeSchema(); await storeDb().query(DDL); })().catch((e) => { ready = null; throw e; });
  return ready;
}

/* ------------------------------------------------------------- sealing -- */

function tokenKey(platform: Platform): Buffer | null {
  const raw = process.env.LIVE_TOKEN_KEY || (platform === "kick" ? process.env.KICK_CLIENT_SECRET : platform === "youtube" ? process.env.YOUTUBE_CLIENT_SECRET : platform === "x" ? process.env.TWITTER_CLIENT_SECRET : process.env.TWITCH_CLIENT_SECRET);
  return raw ? createHash("sha256").update(`oddie-live:${raw}`).digest() : null;
}

export function sealToken(platform: Platform, plain: string): string {
  const key = tokenKey(platform);
  if (!key) throw new Error("no key to seal a token with");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString("base64url")).join(".");
}

export function openToken(platform: Platform, sealed: string | null): string | null {
  const key = tokenKey(platform);
  if (!key || !sealed) return null;
  try {
    const [iv, tag, body] = sealed.split(".").map((p) => Buffer.from(p, "base64url"));
    const d = createDecipheriv("aes-256-gcm", key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(body), d.final()]).toString("utf8");
  } catch { return null; }
}

/* ------------------------------------------------------------ channels -- */

export interface LiveChannel {
  platform: Platform; channelId: string; slug: string; name: string | null; avatar: string | null;
  accessToken: string | null; refreshToken: string | null; tokenExpiresAt: number | null; active: boolean;
  /** The channel's FACEIT account, when linked. A save without these keeps what is there. */
  faceitId?: string | null; faceitNick?: string | null;
  /** Whether oddie may look the account up from the channel's name, and when it last did. */
  faceitAuto?: boolean; faceitProbedAt?: number | null;
  /** Game State Integration: the token in the streamer's config file, and when the game last talked. */
  gsiToken?: string | null; gsiSeenAt?: number | null;
  /** Whether oddie may open a call per match from the stream by itself (!matches off says no). */
  matchCalls?: boolean;
  /** Whether !oddie opens real markets in this chat. Only a new row takes it
   *  from a save; after that only !markets on and !markets off change it. */
  markets?: boolean;
}

const memChannels = new Map<string, LiveChannel>();
const ck = (p: Platform, id: string) => `${p}:${id}`;

export async function saveChannel(ch: LiveChannel): Promise<void> {
  if (!STORE_PERSISTENT) {
    const was = memChannels.get(ck(ch.platform, ch.channelId));
    memChannels.set(ck(ch.platform, ch.channelId), { ...ch, faceitId: ch.faceitId ?? was?.faceitId ?? null, faceitNick: ch.faceitNick ?? was?.faceitNick ?? null,
      faceitAuto: ch.faceitAuto ?? was?.faceitAuto ?? true, faceitProbedAt: ch.faceitProbedAt ?? was?.faceitProbedAt ?? null,
      gsiToken: ch.gsiToken ?? was?.gsiToken ?? null, gsiSeenAt: ch.gsiSeenAt ?? was?.gsiSeenAt ?? null,
      matchCalls: ch.matchCalls ?? was?.matchCalls ?? true,
      markets: was ? was.markets !== false : ch.markets !== false });
    return;
  }
  await schema();
  await storeDb().query(
    `INSERT INTO live_channel (platform, channel_id, slug, name, avatar, token_enc, refresh_enc, token_expires_at, active, faceit_id, faceit_nick, markets)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (platform, channel_id) DO UPDATE SET slug = EXCLUDED.slug, name = EXCLUDED.name, avatar = EXCLUDED.avatar,
       token_enc = EXCLUDED.token_enc, refresh_enc = EXCLUDED.refresh_enc, token_expires_at = EXCLUDED.token_expires_at,
       active = EXCLUDED.active, connected_at = now(),
       faceit_id = COALESCE(EXCLUDED.faceit_id, live_channel.faceit_id), faceit_nick = COALESCE(EXCLUDED.faceit_nick, live_channel.faceit_nick)`,
    [ch.platform, ch.channelId, ch.slug, ch.name, ch.avatar,
     ch.accessToken ? sealToken(ch.platform, ch.accessToken) : null,
     ch.refreshToken ? sealToken(ch.platform, ch.refreshToken) : null,
     ch.tokenExpiresAt ? new Date(ch.tokenExpiresAt) : null, ch.active, ch.faceitId ?? null, ch.faceitNick ?? null, ch.markets !== false]);
}

type ChannelRow = { platform: Platform; channel_id: string; slug: string; name: string | null; avatar: string | null;
  token_enc: string | null; refresh_enc: string | null; token_expires_at: Date | null; active: boolean;
  faceit_id?: string | null; faceit_nick?: string | null; faceit_auto?: boolean | null; faceit_probed_at?: Date | null;
  gsi_token?: string | null; gsi_seen_at?: Date | null; match_calls?: boolean | null; markets?: boolean | null };
const fromRow = (r: ChannelRow): LiveChannel => ({
  platform: r.platform, channelId: r.channel_id, slug: r.slug, name: r.name, avatar: r.avatar,
  accessToken: openToken(r.platform, r.token_enc), refreshToken: openToken(r.platform, r.refresh_enc),
  tokenExpiresAt: r.token_expires_at ? new Date(r.token_expires_at).getTime() : null, active: r.active,
  faceitId: r.faceit_id ?? null, faceitNick: r.faceit_nick ?? null,
  faceitAuto: r.faceit_auto !== false, faceitProbedAt: r.faceit_probed_at ? new Date(r.faceit_probed_at).getTime() : null,
  gsiToken: r.gsi_token ?? null, gsiSeenAt: r.gsi_seen_at ? new Date(r.gsi_seen_at).getTime() : null,
  matchCalls: r.match_calls !== false,
  markets: r.markets !== false,
});

export async function channelById(platform: Platform, channelId: string): Promise<LiveChannel | null> {
  if (!STORE_PERSISTENT) return memChannels.get(ck(platform, channelId)) ?? null;
  await schema();
  const { rows } = await storeDb().query<ChannelRow>(`SELECT * FROM live_channel WHERE platform = $1 AND channel_id = $2`, [platform, channelId]);
  return rows[0] ? fromRow(rows[0]) : null;
}

export async function channelBySlug(platform: Platform, slug: string): Promise<LiveChannel | null> {
  const s = String(slug ?? "").toLowerCase();
  if (!STORE_PERSISTENT) return [...memChannels.values()].find((c) => c.platform === platform && c.slug.toLowerCase() === s) ?? null;
  await schema();
  const { rows } = await storeDb().query<ChannelRow>(`SELECT * FROM live_channel WHERE platform = $1 AND lower(slug) = $2`, [platform, s]);
  return rows[0] ? fromRow(rows[0]) : null;
}

/* --------------------------------------------------------------- calls -- */

interface MemCall extends LiveCall { canceledAt: number | null; yesCount: number | null; noCount: number | null; points: number | null;
  openedById: string; openedByName: string; oddieMore?: OddieMore }
interface MemPick { callId: string; platform: Platform; userId: string; username: string; side: Side; at: number; points: number | null }
const memCalls = new Map<string, MemCall>();
const memPicks: MemPick[] = [];
let memSeq = 0;
/** The picture each call was settled on, by call id. */
const memFrames = new Map<string, { jpeg: Buffer; seen: string }>();
/** The picture oddie made its own call on, by call id. */
const memOddieFrames = new Map<string, Buffer>();
/** How a call was read, by call id: the memory store's `said` column. */
const memSaid = new Map<string, string>();
const memRepeats = new Map<string, Repeat>();
const repeatKey = (p: Platform, id: string) => `live_repeat:${ck(p, id)}`;
/** A kept repeat, or null for anything that is not one. */
function readRepeat(v: string | undefined): Repeat | null {
  try {
    const r = JSON.parse(v ?? "") as Partial<Repeat>;
    if (typeof r.question !== "string" || !r.question || typeof r.byId !== "string" || typeof r.byName !== "string" || !Number.isSafeInteger(r.round)) return null;
    const minutes = typeof r.minutes === "number" && Number.isFinite(r.minutes) ? r.minutes : null;
    return { question: r.question, minutes, byId: r.byId, byName: r.byName, round: r.round as number };
  } catch {
    return null;
  }
}

type CallRow = { id: string; platform: Platform; channel_id: string; question: string; opened_at: Date; closes_at: Date;
  timed: boolean | null; locked_at: Date | null; outcome: Side | null; settled_at: Date | null; match_id?: string | null;
  oddie_pick?: string | null; oddie_why?: string | null };
const callFrom = (r: CallRow): LiveCall => ({
  id: String(r.id), platform: r.platform, channelId: r.channel_id, question: r.question,
  openedAt: new Date(r.opened_at).getTime(), closesAt: new Date(r.closes_at).getTime(), timed: r.timed !== false,
  lockedAt: r.locked_at ? new Date(r.locked_at).getTime() : null, outcome: r.outcome,
  settledAt: r.settled_at ? new Date(r.settled_at).getTime() : null, matchId: r.match_id ?? null,
  oddie: r.oddie_pick === "yes" || r.oddie_pick === "no" ? { pick: r.oddie_pick, why: r.oddie_why ?? "" } : null,
});
const CALL_COLS = `id, platform, channel_id, question, opened_at, closes_at, timed, locked_at, outcome, settled_at, match_id, oddie_pick, oddie_why`;
const takingAnswers = (c: MemCall) => c.lockedAt === null && c.settledAt === null && c.canceledAt === null;

export const liveStore: LiveStore = {
  async current(platform, channelId) {
    if (!STORE_PERSISTENT) {
      const c = [...memCalls.values()].find((x) => x.platform === platform && x.channelId === channelId && takingAnswers(x));
      return c ? { ...c } : null;
    }
    await schema();
    const { rows } = await storeDb().query<CallRow>(
      `SELECT ${CALL_COLS} FROM live_call WHERE platform = $1 AND channel_id = $2 AND locked_at IS NULL AND settled_at IS NULL AND canceled_at IS NULL`, [platform, channelId]);
    return rows[0] ? callFrom(rows[0]) : null;
  },

  async lastCall(platform, channelId) {
    if (!STORE_PERSISTENT) {
      const c = [...memCalls.values()]
        .filter((x) => x.platform === platform && x.channelId === channelId && x.openedById !== "oddie")
        .sort((a, b) => b.openedAt - a.openedAt || Number(b.id) - Number(a.id))[0];
      return c ? { ...c } : null;
    }
    await schema();
    const { rows } = await storeDb().query<CallRow>(
      `SELECT ${CALL_COLS} FROM live_call WHERE platform = $1 AND channel_id = $2 AND coalesce(opened_by_id, '') <> 'oddie'
        ORDER BY opened_at DESC, id DESC LIMIT 1`, [platform, channelId]);
    return rows[0] ? callFrom(rows[0]) : null;
  },

  async unsettled(platform, channelId) {
    if (!STORE_PERSISTENT) {
      return [...memCalls.values()]
        .filter((c) => c.platform === platform && c.channelId === channelId && c.settledAt === null && c.canceledAt === null)
        .sort((a, b) => a.openedAt - b.openedAt || Number(a.id) - Number(b.id)).map((c) => ({ ...c }));
    }
    await schema();
    const { rows } = await storeDb().query<CallRow>(
      `SELECT ${CALL_COLS} FROM live_call WHERE platform = $1 AND channel_id = $2 AND settled_at IS NULL AND canceled_at IS NULL
        ORDER BY opened_at, id LIMIT 20`, [platform, channelId]);
    return rows.map(callFrom);
  },

  async open(i) {
    if (!STORE_PERSISTENT) {
      if (await this.current(i.platform, i.channelId)) return null;
      // One match, one call, ever: the same rule the unique index states.
      if (i.matchId && [...memCalls.values()].some((c) => c.platform === i.platform && c.channelId === i.channelId && c.matchId === i.matchId)) return null;
      const id = String(++memSeq);
      const c: MemCall = { id, platform: i.platform, channelId: i.channelId, question: i.question, openedAt: i.openedAt, closesAt: i.closesAt,
        timed: i.timed, lockedAt: null, outcome: null, settledAt: null, canceledAt: null, yesCount: null, noCount: null, points: null,
        openedById: i.openedById, openedByName: i.openedByName, matchId: i.matchId ?? null, oddie: null };
      memCalls.set(id, c);
      return { ...c };
    }
    await schema();
    const { rows } = await storeDb().query<CallRow>(
      `INSERT INTO live_call (platform, channel_id, question, opened_by_id, opened_by_name, opened_at, closes_at, timed, match_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING ${CALL_COLS}`,
      [i.platform, i.channelId, i.question, i.openedById, i.openedByName, new Date(i.openedAt), new Date(i.closesAt), i.timed, i.matchId ?? null]);
    return rows[0] ? callFrom(rows[0]) : null;
  },

  async pick(call, userId, username, side, at) {
    if (!STORE_PERSISTENT) {
      if (memPicks.some((p) => p.callId === call.id && p.platform === call.platform && p.userId === userId)) return false;
      memPicks.push({ callId: call.id, platform: call.platform, userId, username, side, at, points: null });
      return true;
    }
    await schema();
    // Only into a call that is still open: a lock that landed a moment ago wins.
    const { rowCount } = await storeDb().query(
      `INSERT INTO live_pick (call_id, platform, user_id, username, side, at)
       SELECT $1, $2, $3, $4, $5, $6 WHERE EXISTS (SELECT 1 FROM live_call WHERE id = $1 AND locked_at IS NULL AND settled_at IS NULL AND canceled_at IS NULL)
       ON CONFLICT DO NOTHING`,
      [call.id, call.platform, userId, username, side, new Date(at)]);
    return (rowCount ?? 0) > 0;
  },

  async tally(callId) {
    if (!STORE_PERSISTENT) {
      const ps = memPicks.filter((p) => p.callId === callId);
      return { yes: ps.filter((p) => p.side === "yes").length, no: ps.filter((p) => p.side === "no").length };
    }
    await schema();
    const { rows } = await storeDb().query<{ yes: number; no: number }>(
      `SELECT count(*) FILTER (WHERE side = 'yes')::int AS yes, count(*) FILTER (WHERE side = 'no')::int AS no FROM live_pick WHERE call_id = $1`, [callId]);
    return rows[0] ?? { yes: 0, no: 0 };
  },

  async lock(callId, at) {
    if (!STORE_PERSISTENT) {
      const c = memCalls.get(callId);
      if (!c || c.lockedAt !== null || c.settledAt !== null || c.canceledAt !== null) return false;
      c.lockedAt = at;
      return true;
    }
    await schema();
    const { rowCount } = await storeDb().query(
      `UPDATE live_call SET locked_at = $2 WHERE id = $1 AND locked_at IS NULL AND settled_at IS NULL AND canceled_at IS NULL`, [callId, new Date(at)]);
    return (rowCount ?? 0) > 0;
  },

  async settle(callId, outcome, points, at) {
    if (!STORE_PERSISTENT) {
      const c = memCalls.get(callId);
      if (!c || c.settledAt !== null || c.canceledAt !== null) return null;
      const t = await this.tally(callId);
      Object.assign(c, { outcome, settledAt: at, lockedAt: c.lockedAt ?? at, yesCount: t.yes, noCount: t.no, points });
      let right = 0, top = 0;
      const won: MemPick[] = [];
      for (const p of memPicks) {
        if (p.callId !== callId) continue;
        p.points = p.side === outcome ? pointsAt(points, p.at - c.openedAt) : 0;
        if (p.side === outcome) { right++; top = Math.max(top, p.points); won.push(p); }
      }
      return { right, total: t.yes + t.no, top,
        winners: won.sort((a, b) => a.at - b.at).map((p): Winner => ({ name: p.username, streak: memStreak(p.platform, p.userId) })) };
    }
    await schema();
    const client = await storeDb().connect();
    try {
      await client.query("BEGIN");
      const upd = await client.query<{ opened_at: Date; platform: Platform }>(
        `UPDATE live_call SET outcome = $2, settled_at = $3, locked_at = COALESCE(locked_at, $3), points = $4,
                yes_count = (SELECT count(*) FROM live_pick WHERE call_id = $1 AND side = 'yes'),
                no_count  = (SELECT count(*) FROM live_pick WHERE call_id = $1 AND side = 'no')
          WHERE id = $1 AND settled_at IS NULL AND canceled_at IS NULL RETURNING opened_at, platform`, [callId, outcome, new Date(at), points]);
      if (!upd.rowCount) { await client.query("ROLLBACK"); return null; }
      // Each right answer by how early it came: worked out here, with the same
      // pointsAt the memory store and the tests use, so there is one formula.
      const openedAt = new Date(upd.rows[0].opened_at).getTime();
      const { rows: picks } = await client.query<{ user_id: string; username: string | null; side: Side; at: Date }>(
        `SELECT user_id, username, side, at FROM live_pick WHERE call_id = $1 ORDER BY at`, [callId]);
      const scored = picks.map((p) => ({ id: p.user_id, pts: p.side === outcome ? pointsAt(points, new Date(p.at).getTime() - openedAt) : 0 }));
      if (scored.length) {
        await client.query(
          `UPDATE live_pick SET points = u.pts FROM unnest($2::text[], $3::int[]) AS u(user_id, pts)
            WHERE live_pick.call_id = $1 AND live_pick.user_id = u.user_id`,
          [callId, scored.map((x) => x.id), scored.map((x) => x.pts)]);
      }
      await client.query("COMMIT");
      const right = picks.filter((p) => p.side === outcome).length;
      // Who called it, earliest first, each with their run of right calls now
      // that this one counts (read after the commit, so it does).
      const won = picks.filter((p) => p.side === outcome);
      const platform = upd.rows[0].platform;
      const runs = await streaksFor(won.map((p) => ({ platform, userId: p.user_id }))).catch(() => new Map<string, number>());
      return { right, total: picks.length, top: Math.max(0, ...scored.map((x) => x.pts)),
        winners: won.map((p): Winner => ({ name: p.username ?? p.user_id, streak: runs.get(`${platform}:${p.user_id}`) ?? 0 })) };
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally { client.release(); }
  },

  record: (platform, userId, channelId, now) => callerRecord(platform, userId, channelId, now),
  openedSince: (platform, channelId, since) => openedSince(platform, channelId, since),
  topCaller: (platform, channelId, since, until) => topCaller(platform, channelId, { since, until }),
  saveFrame: (callId, jpeg, seen) => saveCallFrame(callId, jpeg, seen),
  keepSaid: (callId, said) => keepCallSaid(callId, said),
  keepOddie: (callId, pick, why, more) => keepOddieCall(callId, pick, why, more),
  saveOddieFrame: (callId, jpeg) => saveOddieFrame(callId, jpeg),
  settledCalls: (q) => settledCalls(q),
  keepMoment: (callId, at, reading, jpeg, game) => keepMoment(callId, at, reading, jpeg, game),
  openPractice: (c) => openPractice(c),
  settlePractice: (id, outcome, at) => settlePractice(id, outcome, at),
  cancelPractice: (id, at) => cancelPractice(id, at),
  practiceCalls: (q) => practiceCalls(q),
  channelName: async (platform, channelId) => { const ch = await channelById(platform, channelId); return ch ? ch.name || ch.slug : null; },
  settledTimes: (platform, channelId, limit) => settledTimes(platform, channelId, limit),
  topCallers: async (platform, channelId, since, limit) =>
    (await channelStandings(platform, channelId, limit, { since })).map((r) => ({ username: r.username, points: r.points })),

  async cancel(callId, at) {
    if (!STORE_PERSISTENT) {
      const c = memCalls.get(callId);
      if (!c || c.settledAt !== null || c.canceledAt !== null) return false;
      c.canceledAt = at;
      return true;
    }
    await schema();
    const { rowCount } = await storeDb().query(
      `UPDATE live_call SET canceled_at = $2 WHERE id = $1 AND settled_at IS NULL AND canceled_at IS NULL`, [callId, new Date(at)]);
    return (rowCount ?? 0) > 0;
  },

  async due(now) {
    if (!STORE_PERSISTENT) {
      return [...memCalls.values()].filter((c) => takingAnswers(c) && c.closesAt <= now).map((c) => ({ ...c }));
    }
    await schema();
    const { rows } = await storeDb().query<CallRow>(
      `SELECT ${CALL_COLS} FROM live_call WHERE locked_at IS NULL AND settled_at IS NULL AND canceled_at IS NULL AND closes_at <= $1 LIMIT 50`,
      [new Date(now)]);
    return rows.map(callFrom);
  },

  async everyUnsettled() {
    if (!STORE_PERSISTENT) {
      return [...memCalls.values()].filter((c) => c.settledAt === null && c.canceledAt === null)
        .sort((a, b) => a.openedAt - b.openedAt || Number(a.id) - Number(b.id)).map((c) => ({ ...c }));
    }
    await schema();
    const { rows } = await storeDb().query<CallRow>(
      `SELECT ${CALL_COLS} FROM live_call WHERE settled_at IS NULL AND canceled_at IS NULL ORDER BY opened_at LIMIT 500`);
    return rows.map(callFrom);
  },

  async takingAnswers() {
    if (!STORE_PERSISTENT) return [...memCalls.values()].filter(takingAnswers).map((c) => ({ ...c }));
    await schema();
    const { rows } = await storeDb().query<CallRow>(
      `SELECT ${CALL_COLS} FROM live_call WHERE locked_at IS NULL AND settled_at IS NULL AND canceled_at IS NULL ORDER BY opened_at LIMIT 200`);
    return rows.map(callFrom);
  },

  /* The channel's FACEIT account (src/live/gameCalls.ts). */
  async faceit(platform, channelId) {
    const ch = await channelById(platform, channelId);
    return ch?.faceitId && ch.faceitNick ? { id: ch.faceitId, nick: ch.faceitNick } : null;
  },
  async setFaceit(platform, channelId, link) {
    if (!STORE_PERSISTENT) {
      const k = ck(platform, channelId);
      const was = memChannels.get(k) ?? { platform, channelId, slug: channelId, name: null, avatar: null, accessToken: null, refreshToken: null, tokenExpiresAt: null, active: true };
      memChannels.set(k, { ...was, faceitId: link?.id ?? null, faceitNick: link?.nick ?? null, faceitAuto: !!link });
      return;
    }
    await schema();
    await storeDb().query(`UPDATE live_channel SET faceit_id = $3, faceit_nick = $4, faceit_auto = $5 WHERE platform = $1 AND channel_id = $2`,
      [platform, channelId, link?.id ?? null, link?.nick ?? null, !!link]);
  },
  async withFaceit() {
    if (!STORE_PERSISTENT) {
      return [...memChannels.values()].filter((c) => c.active && c.faceitId && c.faceitNick)
        .map((c) => ({ platform: c.platform, channelId: c.channelId, name: c.name, faceitId: c.faceitId!, faceitNick: c.faceitNick!, gsiSeenAt: c.gsiSeenAt ?? null }));
    }
    await schema();
    const { rows } = await storeDb().query<{ platform: Platform; channel_id: string; name: string | null; faceit_id: string; faceit_nick: string; gsi_seen_at: Date | null }>(
      `SELECT platform, channel_id, name, faceit_id, faceit_nick, gsi_seen_at FROM live_channel WHERE active AND faceit_id IS NOT NULL AND faceit_nick IS NOT NULL LIMIT 500`);
    return rows.map((r) => ({ platform: r.platform, channelId: r.channel_id, name: r.name, faceitId: r.faceit_id, faceitNick: r.faceit_nick,
      gsiSeenAt: r.gsi_seen_at ? new Date(r.gsi_seen_at).getTime() : null }));
  },

  /* Game State Integration (src/live/gsiCalls.ts). The token is random and
     long; it names the channel in the URL the game posts to. */
  async gsiToken(platform, channelId, create) {
    const ch = await channelById(platform, channelId);
    if (!ch) return null;
    if (ch.gsiToken || !create) return ch.gsiToken ?? null;
    const token = randomBytes(24).toString("base64url");
    if (!STORE_PERSISTENT) { memChannels.set(ck(platform, channelId), { ...ch, gsiToken: token }); return token; }
    await schema();
    // Two tabs asking at once: the first write wins and both read it back.
    await storeDb().query(`UPDATE live_channel SET gsi_token = $3 WHERE platform = $1 AND channel_id = $2 AND gsi_token IS NULL`, [platform, channelId, token]);
    return (await channelById(platform, channelId))?.gsiToken ?? null;
  },
  async channelByGsiToken(token) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
    if (!STORE_PERSISTENT) {
      const c = [...memChannels.values()].find((x) => x.gsiToken === token && x.active);
      return c ? { platform: c.platform, channelId: c.channelId, slug: c.slug, name: c.name } : null;
    }
    await schema();
    const { rows } = await storeDb().query<{ platform: Platform; channel_id: string; slug: string; name: string | null }>(
      `SELECT platform, channel_id, slug, name FROM live_channel WHERE gsi_token = $1 AND active`, [token]);
    return rows[0] ? { platform: rows[0].platform, channelId: rows[0].channel_id, slug: rows[0].slug, name: rows[0].name } : null;
  },
  async markGsiSeen(platform, channelId, at) {
    if (!STORE_PERSISTENT) {
      const c = memChannels.get(ck(platform, channelId));
      if (c) c.gsiSeenAt = at;
      return;
    }
    await schema();
    await storeDb().query(`UPDATE live_channel SET gsi_seen_at = $3 WHERE platform = $1 AND channel_id = $2`, [platform, channelId, new Date(at)]);
  },
  async withoutFaceit(now) {
    const gap = 24 * 60 * 60_000;
    if (!STORE_PERSISTENT) {
      return [...memChannels.values()]
        .filter((c) => c.active && !c.faceitId && c.faceitAuto !== false && (c.faceitProbedAt == null || now - c.faceitProbedAt >= gap))
        .map((c) => ({ platform: c.platform, channelId: c.channelId, slug: c.slug, name: c.name }));
    }
    await schema();
    const { rows } = await storeDb().query<{ platform: Platform; channel_id: string; slug: string; name: string | null }>(
      `SELECT platform, channel_id, slug, name FROM live_channel
        WHERE active AND faceit_id IS NULL AND faceit_auto AND (faceit_probed_at IS NULL OR faceit_probed_at < $1)
        ORDER BY faceit_probed_at NULLS FIRST LIMIT 50`, [new Date(now - gap)]);
    return rows.map((r) => ({ platform: r.platform, channelId: r.channel_id, slug: r.slug, name: r.name }));
  },
  /* The picture pass (src/live/frameCalls.ts) walks every active channel and
     steps aside for the ones something else reads. */
  async channels() {
    if (!STORE_PERSISTENT) {
      return [...memChannels.values()].filter((c) => c.active)
        .map((c) => ({ platform: c.platform, channelId: c.channelId, slug: c.slug, name: c.name, faceitId: c.faceitId ?? null, matchCalls: c.matchCalls !== false, gsiSeenAt: c.gsiSeenAt ?? null }));
    }
    await schema();
    const { rows } = await storeDb().query<{ platform: Platform; channel_id: string; slug: string; name: string | null; faceit_id: string | null; match_calls: boolean | null; gsi_seen_at: Date | null }>(
      `SELECT platform, channel_id, slug, name, faceit_id, match_calls, gsi_seen_at FROM live_channel WHERE active ORDER BY connected_at LIMIT 500`);
    return rows.map((r) => ({ platform: r.platform, channelId: r.channel_id, slug: r.slug, name: r.name, faceitId: r.faceit_id ?? null, matchCalls: r.match_calls !== false,
      gsiSeenAt: r.gsi_seen_at ? new Date(r.gsi_seen_at).getTime() : null }));
  },
  async setMatchCalls(platform, channelId, on) {
    if (!STORE_PERSISTENT) {
      const c = memChannels.get(ck(platform, channelId));
      if (c) c.matchCalls = on;
      return;
    }
    await schema();
    await storeDb().query(`UPDATE live_channel SET match_calls = $3 WHERE platform = $1 AND channel_id = $2`, [platform, channelId, on]);
  },
  /* !markets on / off. A channel oddie does not know keeps the old answer: markets on.
     X AND YOUTUBE (Lev 2 Dec: real markets on every platform) are the other way
     round: off until the streamer says !markets on. Their channels were made
     with the column's old default, true, when those chats ran votes only, so
     their answer is kept apart, in bot_state, and only !markets writes it: a
     recorded show (Showdown, Solana Gaming) never gets a market it did not ask
     for. */
  async marketsOn(platform, channelId) {
    if (platform === "x" || platform === "youtube") return (await botStateGet(marketsOptKey(platform, channelId)).catch(() => null)) === "on";
    const ch = await channelById(platform, channelId);
    return ch?.markets !== false;
  },
  async setMarkets(platform, channelId, on) {
    if (platform === "x" || platform === "youtube") await botStateSet(marketsOptKey(platform, channelId), on ? "on" : "off");
    if (!STORE_PERSISTENT) {
      const c = memChannels.get(ck(platform, channelId));
      if (c) c.markets = on;
      return;
    }
    await schema();
    await storeDb().query(`UPDATE live_channel SET markets = $3 WHERE platform = $1 AND channel_id = $2`, [platform, channelId, on]);
  },
  /* !call repeat, kept in bot_state so a restart mid-show still opens the next round. */
  async repeat(platform, channelId) {
    if (!STORE_PERSISTENT) { const r = memRepeats.get(ck(platform, channelId)); return r ? { ...r } : null; }
    await schema();
    const { rows } = await storeDb().query<{ v: string }>(`SELECT v FROM bot_state WHERE k = $1`, [repeatKey(platform, channelId)]);
    return readRepeat(rows[0]?.v);
  },
  async setRepeat(platform, channelId, r) {
    if (!STORE_PERSISTENT) {
      if (r) memRepeats.set(ck(platform, channelId), { ...r }); else memRepeats.delete(ck(platform, channelId));
      return;
    }
    await schema();
    if (!r) { await storeDb().query(`DELETE FROM bot_state WHERE k = $1`, [repeatKey(platform, channelId)]); return; }
    await storeDb().query(
      `INSERT INTO bot_state (k, v, at) VALUES ($1, $2, now()) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, at = now()`,
      [repeatKey(platform, channelId), JSON.stringify(r)],
    );
  },
  async markFaceitProbe(platform, channelId, at) {
    if (!STORE_PERSISTENT) {
      const c = memChannels.get(ck(platform, channelId));
      if (c) c.faceitProbedAt = at;
      return;
    }
    await schema();
    await storeDb().query(`UPDATE live_channel SET faceit_probed_at = $3 WHERE platform = $1 AND channel_id = $2`, [platform, channelId, new Date(at)]);
  },
};

/* ----------------------------------------------------------- the page -- */

export interface StandingRow { userId: string; username: string; points: number; right: number; calls: number }
export interface CallSummary { id: string; question: string; outcome: Side | null; yes: number; no: number; points: number | null;
  closesAt: number; lockedAt: number | null; settledAt: number | null;
  /** Whether the picture the call was settled on is kept (callFrame). */
  frame: boolean;
  /** Oddie's own call on it, made as it opened; null when it made none. */
  oddie: OddieCall | null }

/** A window of settled calls, [since, until): the week's boards (Lev, 16 Oct).
 *  An end left out is open. */
export interface Range { since?: number; until?: number }
const FAR = Date.UTC(9999, 0, 1);
const inRange = (at: number | null, r: Range): boolean => at !== null && at >= (r.since ?? 0) && at < (r.until ?? FAR);
/** oddie's own voice and the founder's accounts never rank (Lev, 8 Oct; Spot
 *  added 16 Oct: "spot da benim hesabım"). HOUSE_ACCOUNTS_EXTRA names more,
 *  comma separated, kept out of this public code (Lev, 28 Oct). */
const HOUSE_BASE = ["oddiefun", "levvercetti", "usespotdotfun"];
const handleOf = (name: string | null): string => String(name ?? "").trim().replace(/^@+/, "").toLowerCase();
export const houseAccounts = (): string[] => [...HOUSE_BASE, ...(process.env.HOUSE_ACCOUNTS_EXTRA ?? "").split(",").map(handleOf).filter(Boolean)];
const isHouse = (name: string | null): boolean => houseAccounts().includes(handleOf(name));

/** A channel's standings: every settled call in the window, summed per person. */
export async function channelStandings(platform: Platform, channelId: string, limit = 20, range: Range = {}): Promise<StandingRow[]> {
  if (!STORE_PERSISTENT) {
    const by = new Map<string, StandingRow>();
    for (const p of memPicks) {
      const c = memCalls.get(p.callId);
      if (!c || c.platform !== platform || c.channelId !== channelId || !inRange(c.settledAt, range) || isHouse(p.username)) continue;
      const r = by.get(p.userId) ?? { userId: p.userId, username: p.username, points: 0, right: 0, calls: 0 };
      r.points += p.points ?? 0; r.calls++; if ((p.points ?? 0) > 0) r.right++;
      by.set(p.userId, r);
    }
    return [...by.values()].sort((a, b) => b.points - a.points || b.right - a.right).slice(0, limit);
  }
  await schema();
  // right_count, never `right`: RIGHT is reserved in Postgres, and as a bare
  // ORDER BY term it is a syntax error. The page showed empty standings over
  // two scored calls on the first live test, and no memory test could see it.
  const { rows } = await storeDb().query<{ user_id: string; username: string; points: number; right_count: number; calls: number }>(
    `SELECT p.user_id, max(p.username) AS username, sum(COALESCE(p.points, 0))::int AS points,
            count(*) FILTER (WHERE p.points > 0)::int AS right_count, count(*)::int AS calls
       FROM live_pick p JOIN live_call c ON c.id = p.call_id
      WHERE c.platform = $1 AND c.channel_id = $2 AND c.settled_at IS NOT NULL AND c.settled_at >= $4 AND c.settled_at < $5
        AND COALESCE(lower(p.username), '') <> ALL($6::text[])
      GROUP BY p.user_id ORDER BY points DESC, right_count DESC LIMIT $3`,
    [platform, channelId, Math.max(1, Math.min(100, limit)), new Date(range.since ?? 0), new Date(range.until ?? FAR), houseAccounts()]);
  return rows.map((r) => ({ userId: r.user_id, username: r.username, points: r.points, right: r.right_count, calls: r.calls }));
}

/**
 * THE LEADERBOARD: everybody's votes, across every channel (Lev, 8 Oct: the
 * board is the stream votes, not the X era's openers). A person is a
 * platform's user id, so a Twitch name and a Kick name are two rows, and each
 * row names the channel they last called in.
 */
export interface GlobalStandingRow extends StandingRow { platform: Platform; channel: string }
/** The house never ranks (houseAccounts): their test votes sat on the board as players (Lev, 8 Oct, "evet"). */
export async function allStandings(limit = 50, range: Range = {}): Promise<GlobalStandingRow[]> {
  const n = Math.max(1, Math.min(100, limit));
  if (!STORE_PERSISTENT) {
    const by = new Map<string, GlobalStandingRow & { lastAt: number }>();
    for (const p of memPicks) {
      const c = memCalls.get(p.callId);
      if (!c || c.settledAt === null || !inRange(c.settledAt, range) || isHouse(p.username)) continue;
      const slug = memChannels.get(ck(c.platform, c.channelId))?.slug ?? c.channelId;
      const r = by.get(`${c.platform}:${p.userId}`)
        ?? { platform: c.platform, userId: p.userId, username: p.username, points: 0, right: 0, calls: 0, channel: slug, lastAt: -1 };
      r.points += p.points ?? 0; r.calls++; if ((p.points ?? 0) > 0) r.right++;
      if (c.settledAt >= r.lastAt) { r.lastAt = c.settledAt; r.channel = slug; }
      by.set(`${c.platform}:${p.userId}`, r);
    }
    return [...by.values()].sort((a, b) => b.points - a.points || b.right - a.right).slice(0, n)
      .map(({ lastAt: _at, ...r }) => r);
  }
  await schema();
  const { rows } = await storeDb().query<{ platform: Platform; user_id: string; username: string; points: number; right_count: number; calls: number; channel: string | null }>(
    `SELECT c.platform, p.user_id, max(p.username) AS username, sum(COALESCE(p.points, 0))::int AS points,
            count(*) FILTER (WHERE p.points > 0)::int AS right_count, count(*)::int AS calls,
            (array_agg(COALESCE(ch.slug, c.channel_id) ORDER BY c.settled_at DESC))[1] AS channel
       FROM live_pick p
       JOIN live_call c ON c.id = p.call_id
       LEFT JOIN live_channel ch ON ch.platform = c.platform AND ch.channel_id = c.channel_id
      WHERE c.settled_at IS NOT NULL AND COALESCE(lower(p.username), '') <> ALL($2::text[]) AND c.settled_at >= $3 AND c.settled_at < $4
      GROUP BY c.platform, p.user_id ORDER BY points DESC, right_count DESC LIMIT $1`, [n, houseAccounts(), new Date(range.since ?? 0), new Date(range.until ?? FAR)]);
  return rows.map((r) => ({ platform: r.platform, userId: r.user_id, username: r.username, points: r.points, right: r.right_count,
    calls: r.calls, channel: r.channel ?? "" }));
}

/* ----------------------------------------------------------- records --
   WHAT A CALLER SEES OF THEMSELVES (Lev, 16 Oct): the record was kept from the
   first vote but shown nowhere a viewer looks. A streak is right calls in a
   row, newest first, across every channel the person answered in; a person is
   a platform's user id, as everywhere on the board. */

function memStreak(platform: Platform, userId: string): number {
  const mine = memPicks
    .filter((p) => p.platform === platform && p.userId === userId)
    .map((p) => ({ p, c: memCalls.get(p.callId) }))
    .filter((x): x is { p: MemPick; c: MemCall } => !!x.c && x.c.settledAt !== null && x.c.outcome !== null)
    .sort((a, b) => b.c.settledAt! - a.c.settledAt! || Number(b.c.id) - Number(a.c.id));
  let n = 0;
  for (const x of mine) { if (x.p.side !== x.c.outcome) break; n++; }
  return n;
}

/** Each person's run of right calls now, keyed platform:userId. Nobody answered yet: absent. */
export async function streaksFor(people: Array<{ platform: Platform; userId: string }>): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!people.length) return out;
  if (!STORE_PERSISTENT) {
    for (const w of people) out.set(`${w.platform}:${w.userId}`, memStreak(w.platform, w.userId));
    return out;
  }
  await schema();
  const { rows } = await storeDb().query<{ platform: Platform; user_id: string; streak: number }>(
    `WITH who AS (SELECT DISTINCT * FROM unnest($1::text[], $2::text[]) AS w(platform, user_id)),
          h AS (SELECT p.platform, p.user_id, (p.side = c.outcome) AS ok,
                       row_number() OVER (PARTITION BY p.platform, p.user_id ORDER BY c.settled_at DESC, c.id DESC) AS rn
                  FROM live_pick p JOIN live_call c ON c.id = p.call_id
                  JOIN who ON who.platform = p.platform AND who.user_id = p.user_id
                 WHERE c.settled_at IS NOT NULL AND c.outcome IS NOT NULL)
     SELECT platform, user_id, COALESCE(min(rn) FILTER (WHERE NOT ok) - 1, count(*))::int AS streak
       FROM h GROUP BY platform, user_id`,
    [people.map((w) => w.platform), people.map((w) => w.userId)]);
  for (const r of rows) out.set(`${r.platform}:${r.user_id}`, r.streak);
  return out;
}

/** !me: every settled call the person answered, their streak, and their place in this channel's week. */
export async function callerRecord(platform: Platform, userId: string, channelId: string | null, now: number): Promise<CallerRecord> {
  let right = 0, calls = 0;
  if (!STORE_PERSISTENT) {
    for (const p of memPicks) {
      const c = memCalls.get(p.callId);
      if (p.platform !== platform || p.userId !== userId || !c || c.settledAt === null) continue;
      calls++; if (p.side === c.outcome) right++;
    }
  } else {
    await schema();
    const { rows } = await storeDb().query<{ calls: number; right_count: number }>(
      `SELECT count(*)::int AS calls, count(*) FILTER (WHERE p.side = c.outcome)::int AS right_count
         FROM live_pick p JOIN live_call c ON c.id = p.call_id
        WHERE p.platform = $1 AND p.user_id = $2 AND c.settled_at IS NOT NULL`, [platform, userId]);
    right = rows[0]?.right_count ?? 0; calls = rows[0]?.calls ?? 0;
  }
  const streak = (await streaksFor([{ platform, userId }])).get(`${platform}:${userId}`) ?? 0;
  let weekRank: number | null = null;
  if (channelId && calls) {
    const week = await channelStandings(platform, channelId, 100, { since: weekStart(now) });
    const i = week.findIndex((r) => r.userId === userId);
    weekRank = i >= 0 ? i + 1 : null;
  }
  return { right, calls, streak, weekRank };
}

/** How many calls the channel opened at or after `since`, whatever became of them. */
export async function openedSince(platform: Platform, channelId: string, since: number): Promise<number> {
  if (!STORE_PERSISTENT) return [...memCalls.values()].filter((c) => c.platform === platform && c.channelId === channelId && c.openedAt >= since).length;
  await schema();
  const { rows } = await storeDb().query<{ n: number }>(
    `SELECT count(*)::int AS n FROM live_call WHERE platform = $1 AND channel_id = $2 AND opened_at >= $3`, [platform, channelId, new Date(since)]);
  return rows[0]?.n ?? 0;
}

/** When the channel's latest calls were settled, newest first: where a stream's run of results starts. */
export async function settledTimes(platform: Platform, channelId: string, limit = 50): Promise<number[]> {
  const n = Math.max(1, Math.min(200, limit));
  if (!STORE_PERSISTENT) {
    return [...memCalls.values()].filter((c) => c.platform === platform && c.channelId === channelId && c.settledAt !== null)
      .map((c) => c.settledAt as number).sort((a, b) => b - a).slice(0, n);
  }
  await schema();
  const { rows } = await storeDb().query<{ settled_at: Date }>(
    `SELECT settled_at FROM live_call WHERE platform = $1 AND channel_id = $2 AND settled_at IS NOT NULL ORDER BY settled_at DESC LIMIT $3`,
    [platform, channelId, n]);
  return rows.map((r) => new Date(r.settled_at).getTime());
}

/** The channel's best caller over a window, with at least one right call. */
export async function topCaller(platform: Platform, channelId: string, range: Range): Promise<{ username: string; right: number; calls: number } | null> {
  const [top] = await channelStandings(platform, channelId, 1, range);
  return top && top.right > 0 ? { username: top.username, right: top.right, calls: top.calls } : null;
}

/** The channel's latest calls, newest first, with their counts. */
export async function recentCalls(platform: Platform, channelId: string, limit = 10): Promise<CallSummary[]> {
  if (!STORE_PERSISTENT) {
    const out: CallSummary[] = [];
    for (const c of [...memCalls.values()].reverse()) {
      if (c.platform !== platform || c.channelId !== channelId || c.canceledAt !== null) continue;
      const t = await liveStore.tally(c.id);
      out.push({ id: c.id, question: c.question, outcome: c.outcome, yes: t.yes, no: t.no, points: c.points,
        closesAt: c.closesAt, lockedAt: c.lockedAt, settledAt: c.settledAt, frame: memFrames.has(c.id), oddie: c.oddie ?? null });
      if (out.length >= limit) break;
    }
    return out;
  }
  await schema();
  const { rows } = await storeDb().query<{ id: string; question: string; outcome: Side | null; yes: number; no: number; points: number | null;
    closes_at: Date; locked_at: Date | null; settled_at: Date | null; has_frame: boolean; oddie_pick: string | null; oddie_why: string | null }>(
    `SELECT c.id, c.question, c.outcome, c.points, c.closes_at, c.locked_at, c.settled_at, c.oddie_pick, c.oddie_why,
            count(p.*) FILTER (WHERE p.side = 'yes')::int AS yes, count(p.*) FILTER (WHERE p.side = 'no')::int AS no,
            EXISTS (SELECT 1 FROM live_call_frame f WHERE f.call_id = c.id) AS has_frame
       FROM live_call c LEFT JOIN live_pick p ON p.call_id = c.id
      WHERE c.platform = $1 AND c.channel_id = $2 AND c.canceled_at IS NULL
      GROUP BY c.id ORDER BY c.opened_at DESC LIMIT $3`, [platform, channelId, Math.max(1, Math.min(50, limit))]);
  return rows.map((r) => ({ id: String(r.id), question: r.question, outcome: r.outcome, yes: r.yes, no: r.no, points: r.points,
    closesAt: new Date(r.closes_at).getTime(), lockedAt: r.locked_at ? new Date(r.locked_at).getTime() : null,
    settledAt: r.settled_at ? new Date(r.settled_at).getTime() : null, frame: r.has_frame === true,
    oddie: r.oddie_pick === "yes" || r.oddie_pick === "no" ? { pick: r.oddie_pick, why: r.oddie_why ?? "" } : null }));
}

/* ------------------------------------------------------ the front door --
   WHAT A STRANGER SEES FIRST (Lev, 3 Nov, after CRSH: their site opens on a
   live stream with a live question, ours opened on a made-up BTC market in a
   Kick chat). One real call: the one taking answers now on a streamer's
   channel, else the newest one the screen settled, with the picture Oddie
   read. The house's own channels never stand in for a streamer's. */
export interface ShowcaseCall {
  id: string; platform: Platform; slug: string; name: string | null; avatar: string | null;
  question: string; outcome: Side | null; yes: number; no: number;
  openedAt: number; settledAt: number | null;
  /** Who called it right, best first, the house left out. Empty while it is open. */
  calledIt: string[];
}

/** Who answered a settled call right, best first, at most three. */
async function rightCallers(callId: string, outcome: Side): Promise<string[]> {
  if (!STORE_PERSISTENT) {
    return memPicks.filter((p) => p.callId === callId && p.side === outcome && !isHouse(p.username))
      .sort((a, b) => (b.points ?? 0) - (a.points ?? 0) || a.at - b.at).slice(0, 3).map((p) => p.username);
  }
  const { rows } = await storeDb().query<{ username: string }>(
    `SELECT username FROM live_pick WHERE call_id = $1 AND side = $2 AND COALESCE(lower(username), '') <> ALL($3::text[])
      ORDER BY points DESC NULLS LAST, at ASC LIMIT 3`, [callId, outcome, houseAccounts()]);
  return rows.map((r) => r.username);
}

export async function showcaseCalls(): Promise<{ live: ShowcaseCall | null; settled: ShowcaseCall | null }> {
  if (!STORE_PERSISTENT) {
    const shown = (c: MemCall) => { const ch = memChannels.get(ck(c.platform, c.channelId)); return ch && ch.active && !isHouse(ch.slug) ? ch : null; };
    const card = async (c: MemCall): Promise<ShowcaseCall> => {
      const ch = shown(c)!;
      const t = await liveStore.tally(c.id);
      return { id: c.id, platform: c.platform, slug: ch.slug, name: ch.name, avatar: ch.avatar, question: c.question, outcome: c.outcome,
        yes: t.yes, no: t.no, openedAt: c.openedAt, settledAt: c.settledAt, calledIt: c.outcome ? await rightCallers(c.id, c.outcome) : [] };
    };
    const calls = [...memCalls.values()].reverse();
    const open = calls.find((c) => takingAnswers(c) && shown(c));
    const read = calls.filter((c) => c.settledAt !== null && c.outcome !== null && memFrames.has(c.id) && shown(c))
      .sort((a, b) => b.settledAt! - a.settledAt!)[0];
    return { live: open ? await card(open) : null, settled: read ? await card(read) : null };
  }
  await schema();
  type Row = { id: string; platform: Platform; question: string; outcome: Side | null; opened_at: Date; settled_at: Date | null;
    slug: string; name: string | null; avatar: string | null; yes: number; no: number };
  const cols = `c.id, c.platform, c.question, c.outcome, c.opened_at, c.settled_at, ch.slug, ch.name, ch.avatar,
            count(p.*) FILTER (WHERE p.side = 'yes')::int AS yes, count(p.*) FILTER (WHERE p.side = 'no')::int AS no`;
  const from = `FROM live_call c JOIN live_channel ch ON ch.platform = c.platform AND ch.channel_id = c.channel_id
       LEFT JOIN live_pick p ON p.call_id = c.id`;
  const [open, read] = await Promise.all([
    storeDb().query<Row>(
      `SELECT ${cols} ${from}
        WHERE c.locked_at IS NULL AND c.settled_at IS NULL AND c.canceled_at IS NULL AND ch.active AND lower(ch.slug) <> ALL($1::text[])
        GROUP BY c.id, ch.slug, ch.name, ch.avatar ORDER BY c.opened_at DESC LIMIT 1`, [houseAccounts()]),
    storeDb().query<Row>(
      `SELECT ${cols} ${from}
        WHERE c.settled_at IS NOT NULL AND c.outcome IS NOT NULL AND ch.active AND lower(ch.slug) <> ALL($1::text[])
          AND EXISTS (SELECT 1 FROM live_call_frame f WHERE f.call_id = c.id)
        GROUP BY c.id, ch.slug, ch.name, ch.avatar ORDER BY c.settled_at DESC LIMIT 1`, [houseAccounts()]),
  ]);
  const card = async (r: Row): Promise<ShowcaseCall> => ({
    id: String(r.id), platform: r.platform, slug: r.slug, name: r.name, avatar: r.avatar, question: r.question, outcome: r.outcome,
    yes: r.yes, no: r.no, openedAt: new Date(r.opened_at).getTime(), settledAt: r.settled_at ? new Date(r.settled_at).getTime() : null,
    calledIt: r.outcome ? await rightCallers(String(r.id), r.outcome) : [],
  });
  return { live: open.rows[0] ? await card(open.rows[0]) : null, settled: read.rows[0] ? await card(read.rows[0]) : null };
}

/** THE FRONT DOOR'S LAST SETTLED CALL (src/live/landingStrip.ts): the call settled most recently on a
 *  connected channel, of any kind (a price call has no frame, unlike showcaseCalls' settled one), never
 *  canceled, never on one of the house's own channels. */
export async function lastSettledCall(): Promise<{ id: string; platform: Platform; slug: string; name: string | null;
  question: string; outcome: Side; settledAt: number } | null> {
  if (!STORE_PERSISTENT) {
    const c = [...memCalls.values()]
      .filter((x) => x.settledAt !== null && x.outcome !== null && x.canceledAt === null)
      .filter((x) => { const ch = memChannels.get(ck(x.platform, x.channelId)); return !!ch && ch.active && !isHouse(ch.slug); })
      .sort((a, b) => b.settledAt! - a.settledAt!)[0];
    if (!c) return null;
    const ch = memChannels.get(ck(c.platform, c.channelId))!;
    return { id: c.id, platform: c.platform, slug: ch.slug, name: ch.name || null, question: c.question, outcome: c.outcome!, settledAt: c.settledAt! };
  }
  await schema();
  const { rows } = await storeDb().query<{ id: string; platform: Platform; slug: string; name: string | null; question: string;
    outcome: Side; settled_at: Date }>(
    `SELECT c.id, c.platform, ch.slug, ch.name, c.question, c.outcome, c.settled_at
       FROM live_call c JOIN live_channel ch ON ch.platform = c.platform AND ch.channel_id = c.channel_id
      WHERE c.settled_at IS NOT NULL AND c.outcome IS NOT NULL AND c.canceled_at IS NULL AND ch.active
        AND lower(ch.slug) <> ALL($1::text[])
      ORDER BY c.settled_at DESC LIMIT 1`, [houseAccounts()]);
  const r = rows[0];
  return r ? { id: String(r.id), platform: r.platform, slug: r.slug, name: r.name, question: r.question, outcome: r.outcome,
    settledAt: new Date(r.settled_at).getTime() } : null;
}

/** THE MORNING SUMMARY'S CALLS (src/live/dailyDigest.ts): every call opened
 *  in [since, until), with its channel, who opened it, its answers and how it
 *  ended. */
export interface DigestCall {
  id: string; platform: Platform; channelId: string; slug: string; name: string | null;
  question: string; openedById: string | null; openedByName: string | null; openedAt: number;
  outcome: Side | null; settledAt: number | null; canceledAt: number | null; yes: number; no: number;
}
export async function callsBetween(since: number, until: number): Promise<DigestCall[]> {
  if (!STORE_PERSISTENT) {
    const out: DigestCall[] = [];
    for (const c of memCalls.values()) {
      if (c.openedAt < since || c.openedAt >= until) continue;
      const ch = memChannels.get(ck(c.platform, c.channelId));
      const t = await liveStore.tally(c.id);
      out.push({ id: c.id, platform: c.platform, channelId: c.channelId, slug: ch?.slug ?? c.channelId, name: ch?.name ?? null,
        question: c.question, openedById: c.openedById ?? null, openedByName: c.openedByName ?? null, openedAt: c.openedAt,
        outcome: c.outcome, settledAt: c.settledAt, canceledAt: c.canceledAt, yes: t.yes, no: t.no });
    }
    return out.sort((a, b) => a.openedAt - b.openedAt);
  }
  await schema();
  type Row = { id: string; platform: Platform; channel_id: string; question: string; opened_by_id: string | null; opened_by_name: string | null;
    opened_at: Date; outcome: Side | null; settled_at: Date | null; canceled_at: Date | null; slug: string | null; name: string | null; yes: number; no: number };
  const { rows } = await storeDb().query<Row>(
    `SELECT c.id, c.platform, c.channel_id, c.question, c.opened_by_id, c.opened_by_name, c.opened_at, c.outcome, c.settled_at, c.canceled_at,
            ch.slug, ch.name,
            count(p.*) FILTER (WHERE p.side = 'yes')::int AS yes, count(p.*) FILTER (WHERE p.side = 'no')::int AS no
       FROM live_call c
       LEFT JOIN live_channel ch ON ch.platform = c.platform AND ch.channel_id = c.channel_id
       LEFT JOIN live_pick p ON p.call_id = c.id
      WHERE c.opened_at >= $1 AND c.opened_at < $2
      GROUP BY c.id, ch.slug, ch.name ORDER BY c.opened_at LIMIT 500`, [new Date(since), new Date(until)]);
  return rows.map((r) => ({
    id: String(r.id), platform: r.platform, channelId: r.channel_id, slug: r.slug ?? r.channel_id, name: r.name, question: r.question,
    openedById: r.opened_by_id, openedByName: r.opened_by_name, openedAt: new Date(r.opened_at).getTime(), outcome: r.outcome,
    settledAt: r.settled_at ? new Date(r.settled_at).getTime() : null, canceledAt: r.canceled_at ? new Date(r.canceled_at).getTime() : null,
    yes: r.yes, no: r.no,
  }));
}

/** One settled call of this channel for its "called it" card: the question,
 *  the result, who called it right and the picture, when the screen settled it. */
export async function settledCall(platform: Platform, channelId: string, callId: string):
  Promise<{ question: string; outcome: Side; calledIt: string[]; frame: Buffer | null; yes: number; no: number; said: string | null } | null> {
  if (!/^\d{1,18}$/.test(callId)) return null;
  let found: { question: string; outcome: Side; said: string | null } | null = null;
  if (!STORE_PERSISTENT) {
    const c = memCalls.get(callId);
    if (c && c.platform === platform && c.channelId === channelId && c.outcome && c.settledAt !== null && c.canceledAt === null) {
      found = { question: c.question, outcome: c.outcome, said: memSaid.get(callId) ?? null };
    }
  } else {
    await schema();
    const { rows } = await storeDb().query<{ question: string; outcome: Side; said: string | null }>(
      `SELECT question, outcome, said FROM live_call WHERE id = $1 AND platform = $2 AND channel_id = $3
          AND outcome IS NOT NULL AND settled_at IS NOT NULL AND canceled_at IS NULL`, [callId, platform, channelId]);
    found = rows[0] ?? null;
  }
  if (!found) return null;
  // How the room answered, as the page counts it (liveStore.tally): what "chat voted" is said from.
  const [calledIt, pic, t] = await Promise.all([rightCallers(callId, found.outcome), callFrame(platform, channelId, callId), liveStore.tally(callId)]);
  return { ...found, calledIt, frame: pic?.jpeg ?? null, yes: t.yes, no: t.no };
}

/** Keeps how a call was read, as said in chat; the first reading kept stays. */
export async function keepCallSaid(callId: string, said: string): Promise<void> {
  const text = said.replace(/\s+/g, " ").trim().slice(0, 300);
  if (!text || !/^\d{1,18}$/.test(callId)) return;
  if (!STORE_PERSISTENT) { if (!memSaid.has(callId)) memSaid.set(callId, text); return; }
  await schema();
  await storeDb().query(`UPDATE live_call SET said = $2 WHERE id = $1 AND said IS NULL`, [callId, text]);
}

/** Keeps oddie's own call on a call (src/live/calls.ts oddieCalled): only the
 *  first one, and only while the call still takes answers, so what was said
 *  in chat as it opened is what stays. True when this one was kept. */
export async function keepOddieCall(callId: string, pick: Side, why: string, more: OddieMore = {}): Promise<boolean> {
  const text = why.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!/^\d{1,18}$/.test(callId)) return false;
  const short = (s: string | null | undefined, max: number) => (typeof s === "string" && s.trim() ? s.trim().slice(0, max) : null);
  const share = (x: number | null | undefined) => (typeof x === "number" && Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : null);
  const kept: OddieMore = {
    sure: share(more.sure), full: short(more.full, 200), model: short(more.model, 80), game: short(more.game, 120),
    read: share(more.read), learned: share(more.learned), alive: aliveOf(more.alive?.ours, more.alive?.theirs),
  };
  if (!STORE_PERSISTENT) {
    const c = memCalls.get(callId);
    if (!c || c.oddie || !takingAnswers(c)) return false;
    c.oddie = { pick, why: text };
    c.oddieMore = kept;
    return true;
  }
  await schema();
  const { rowCount } = await storeDb().query(
    `UPDATE live_call SET oddie_pick = $2, oddie_why = $3, oddie_sure = $4, oddie_full = $5, oddie_model = $6, oddie_game = $7, oddie_read = $8, oddie_learned = $9,
            oddie_alive_ours = $10, oddie_alive_theirs = $11
      WHERE id = $1 AND oddie_pick IS NULL AND locked_at IS NULL AND settled_at IS NULL AND canceled_at IS NULL`,
    [callId, pick, text, kept.sure, kept.full, kept.model, kept.game, kept.read, kept.learned, kept.alive?.ours ?? null, kept.alive?.theirs ?? null]);
  return (rowCount ?? 0) > 0;
}

/** Players alive on each side, kept only as a team can have them: both whole numbers from 0 to 5. */
export function aliveOf(ours: unknown, theirs: unknown): Alive | null {
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 5;
  return ok(ours) && ok(theirs) ? { ours, theirs } : null;
}

/** Keeps the picture oddie made its own call on (src/live/screenCalls.ts): the
 *  first one kept stays, and only a call that has oddie's call keeps one. */
export async function saveOddieFrame(callId: string, jpeg: Buffer): Promise<void> {
  if (!/^\d{1,18}$/.test(callId) || !jpeg.length || jpeg.length > FRAME_MAX_BYTES) return;
  if (!STORE_PERSISTENT) { if (memCalls.get(callId)?.oddie && !memOddieFrames.has(callId)) memOddieFrames.set(callId, jpeg); return; }
  await schema();
  await storeDb().query(
    `INSERT INTO live_oddie_frame (call_id, jpeg) SELECT id, $2::bytea FROM live_call WHERE id = $1 AND oddie_pick IS NOT NULL
      ON CONFLICT (call_id) DO NOTHING`, [callId, jpeg]);
}

/** The picture oddie made its own call on, or null. */
export async function oddieFrame(callId: string): Promise<Buffer | null> {
  if (!/^\d{1,18}$/.test(callId)) return null;
  if (!STORE_PERSISTENT) return memOddieFrames.get(callId) ?? null;
  await schema();
  const { rows } = await storeDb().query<{ jpeg: Buffer }>(`SELECT jpeg FROM live_oddie_frame WHERE call_id = $1`, [callId]);
  return rows[0]?.jpeg ?? null;
}

/**
 * Calls with their result, newest first: what oddie's record is read from as
 * a call opens (src/live/oddieRecord.ts), and what its score is counted on
 * (scripts/peek-oddie.ts). One channel's, or every channel's; all of them, or
 * only those oddie made a call of its own on; any game, or the calls oddie
 * made while the stream was in one category (its name in any case). Canceled
 * calls have no result and are not here.
 */
export async function settledCalls(q: { limit: number; channel?: { platform: Platform; channelId: string }; ownOnly?: boolean; game?: string }): Promise<PastCall[]> {
  const max = Math.max(1, Math.min(5000, Math.floor(q.limit)));
  const game = q.game?.trim() ? q.game.trim().toLowerCase() : null;
  const share = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  if (!STORE_PERSISTENT) {
    const out: PastCall[] = [];
    for (const c of memCalls.values()) {
      if (c.settledAt === null || c.canceledAt !== null || c.outcome === null) continue;
      if (q.channel && (c.platform !== q.channel.platform || c.channelId !== q.channel.channelId)) continue;
      if (q.ownOnly && !c.oddie) continue;
      if (game !== null && c.oddieMore?.game?.trim().toLowerCase() !== game) continue;
      const ch = memChannels.get(ck(c.platform, c.channelId));
      const t = await liveStore.tally(c.id);
      out.push({ id: c.id, platform: c.platform, channelId: c.channelId, name: ch?.name || null, slug: ch?.slug ?? null, question: c.question,
        outcome: c.outcome, openedAt: c.openedAt, settledAt: c.settledAt, matchId: c.matchId, oddie: c.oddie?.pick ?? null,
        sure: c.oddieMore?.sure ?? null, game: c.oddieMore?.game ?? null, model: c.oddieMore?.model ?? null,
        hadRecord: false, read: share(c.oddieMore?.read), learned: share(c.oddieMore?.learned), alive: c.oddieMore?.alive ?? null, yes: t.yes, no: t.no });
    }
    return out.sort((a, b) => b.settledAt - a.settledAt || Number(b.id) - Number(a.id)).slice(0, max);
  }
  await schema();
  type Row = { id: string; platform: Platform; channel_id: string; question: string; outcome: Side; opened_at: Date; settled_at: Date;
    match_id: string | null; oddie_pick: string | null; oddie_sure: number | null; oddie_game: string | null; oddie_model: string | null;
    oddie_read: number | null; oddie_learned: number | null; oddie_alive_ours: number | null; oddie_alive_theirs: number | null;
    had_record: boolean; slug: string | null; name: string | null; yes: number; no: number };
  const { rows } = await storeDb().query<Row>(
    `SELECT c.id, c.platform, c.channel_id, c.question, c.outcome, c.opened_at, c.settled_at, c.match_id,
            c.oddie_pick, c.oddie_sure, c.oddie_game, c.oddie_model, c.oddie_read, c.oddie_learned, c.oddie_alive_ours, c.oddie_alive_theirs,
            (c.oddie_record IS NOT NULL) AS had_record, ch.slug, ch.name,
            count(p.*) FILTER (WHERE p.side = 'yes')::int AS yes, count(p.*) FILTER (WHERE p.side = 'no')::int AS no
       FROM live_call c
       LEFT JOIN live_channel ch ON ch.platform = c.platform AND ch.channel_id = c.channel_id
       LEFT JOIN live_pick p ON p.call_id = c.id
      WHERE c.settled_at IS NOT NULL AND c.canceled_at IS NULL AND c.outcome IN ('yes', 'no')
        AND ($2::text IS NULL OR (c.platform = $2 AND c.channel_id = $3))
        AND (NOT $4::boolean OR c.oddie_pick IS NOT NULL)
        AND ($5::text IS NULL OR lower(btrim(c.oddie_game)) = $5)
      GROUP BY c.id, ch.slug, ch.name ORDER BY c.settled_at DESC, c.id DESC LIMIT $1`,
    [max, q.channel?.platform ?? null, q.channel?.channelId ?? null, q.ownOnly === true, game]);
  return rows.map((r) => ({
    id: String(r.id), platform: r.platform, channelId: r.channel_id, name: r.name || null, slug: r.slug, question: r.question, outcome: r.outcome,
    openedAt: new Date(r.opened_at).getTime(), settledAt: new Date(r.settled_at).getTime(), matchId: r.match_id,
    oddie: r.oddie_pick === "yes" || r.oddie_pick === "no" ? r.oddie_pick : null,
    sure: typeof r.oddie_sure === "number" ? r.oddie_sure : null, game: r.oddie_game, model: r.oddie_model,
    hadRecord: r.had_record === true, read: share(r.oddie_read), learned: share(r.oddie_learned),
    alive: aliveOf(r.oddie_alive_ours, r.oddie_alive_theirs), yes: r.yes, no: r.no,
  }));
}

/** The largest picture kept: a full-size stream frame is a few hundred KB. */
export const FRAME_MAX_BYTES = 2_000_000;

/** Keeps the picture a call was settled on; the first one kept stays. */
export async function saveCallFrame(callId: string, jpeg: Buffer, seen: string): Promise<void> {
  if (!jpeg.length || jpeg.length > FRAME_MAX_BYTES) return;
  if (!STORE_PERSISTENT) { if (!memFrames.has(callId)) memFrames.set(callId, { jpeg, seen }); return; }
  await schema();
  await storeDb().query(`INSERT INTO live_call_frame (call_id, jpeg, seen) VALUES ($1, $2, $3) ON CONFLICT (call_id) DO NOTHING`,
    [callId, jpeg, seen.slice(0, 300)]);
}

/** The picture a call of this channel was settled on, or null. */
export async function callFrame(platform: Platform, channelId: string, callId: string): Promise<{ jpeg: Buffer; seen: string } | null> {
  if (!/^\d{1,18}$/.test(callId)) return null;
  if (!STORE_PERSISTENT) {
    const c = memCalls.get(callId);
    return c && c.platform === platform && c.channelId === channelId ? memFrames.get(callId) ?? null : null;
  }
  await schema();
  const { rows } = await storeDb().query<{ jpeg: Buffer; seen: string | null }>(
    `SELECT f.jpeg, f.seen FROM live_call_frame f JOIN live_call c ON c.id = f.call_id
      WHERE f.call_id = $1 AND c.platform = $2 AND c.channel_id = $3`, [callId, platform, channelId]);
  return rows[0] ? { jpeg: rows[0].jpeg, seen: rows[0].seen ?? "" } : null;
}

/** What the screen's reader said of a kept moment's picture, or nothing where it gave no reading. */
export interface MomentReading { answer: string | null; sure: number | null; seen: string | null }

/** A kept moment with its call's result: what what oddie learns next is trained and measured on. */
export interface LabeledMoment {
  id: string; callId: string; platform: Platform; channelId: string; question: string; game: string | null;
  at: number; answer: string | null; sure: number | null; seen: string | null; picture: boolean;
  outcome: Side; openedAt: number; settledAt: number;
}

export interface MomentStats {
  moments: number; labeled: number; pictures: number; pictureBytes: number; channels: number;
  games: Array<{ game: string; moments: number; labeled: number }>;
}

/** The pictures kept with moments, in all, at most this many MB (ODDIE_MOMENT_FRAMES_MB on Railway):
 *  past it the oldest pictures are let go, and what was seen with them stays. */
export const MOMENT_FRAMES_MB = Math.max(1, Number(process.env.ODDIE_MOMENT_FRAMES_MB) || 300);
let momentCap = MOMENT_FRAMES_MB * 1e6;
/** The cap is held to every this many pictures kept. */
const MOMENT_TRIM_EVERY = 50;
let momentsSinceTrim = 0;
const memMoments: Array<{ id: string; callId: string; at: number; game: string | null; jpeg: Buffer | null } & MomentReading> = [];
let memMomentSeq = 0;
/** Test seam: the cap in bytes, or null for MOMENT_FRAMES_MB. */
export function _setMomentCap(bytes: number | null): void { momentCap = bytes ?? MOMENT_FRAMES_MB * 1e6; }

/** Keeps one look at an open call as a moment to learn from. Only a call the store has. */
export async function keepMoment(callId: string, at: number, reading: MomentReading, jpeg: Buffer | null, game: string | null): Promise<void> {
  if (!/^\d{1,18}$/.test(callId) || !Number.isFinite(at)) return;
  const text = (s: string | null | undefined, max: number) => (typeof s === "string" && s.trim() ? s.trim().slice(0, max) : null);
  const pic = jpeg && jpeg.length > 0 && jpeg.length <= FRAME_MAX_BYTES ? jpeg : null;
  const row = {
    game: text(game, 120), answer: text(reading.answer, 20), seen: text(reading.seen, 120),
    sure: typeof reading.sure === "number" && Number.isFinite(reading.sure) ? Math.max(0, Math.min(1, reading.sure)) : null,
  };
  if (!STORE_PERSISTENT) {
    if (!memCalls.has(callId)) return;
    memMoments.push({ id: String(++memMomentSeq), callId, at, ...row, jpeg: pic });
    // The newest pictures are kept up to the cap, the older ones let go.
    let total = 0;
    for (let i = memMoments.length - 1; i >= 0; i--) {
      const m = memMoments[i];
      if (!m.jpeg) continue;
      total += m.jpeg.length;
      if (total > momentCap) m.jpeg = null;
    }
    return;
  }
  await schema();
  await storeDb().query(
    `INSERT INTO live_moment (call_id, at, game, answer, sure, seen, jpeg) SELECT id, $2, $3, $4, $5, $6, $7 FROM live_call WHERE id = $1`,
    [callId, new Date(at), row.game, row.answer, row.sure, row.seen, pic]);
  if (pic && ++momentsSinceTrim >= MOMENT_TRIM_EVERY) {
    momentsSinceTrim = 0;
    await storeDb().query(
      `UPDATE live_moment SET jpeg = NULL WHERE jpeg IS NOT NULL AND id <= (
         SELECT id FROM (SELECT id, sum(octet_length(jpeg)) OVER (ORDER BY id DESC) AS total FROM live_moment WHERE jpeg IS NOT NULL) t
          WHERE total > $1 ORDER BY id DESC LIMIT 1)`, [momentCap]);
  }
}

/** Kept moments whose call has its result, newest first; any game, or one (its name in any case). */
export async function labeledMoments(q: { limit: number; game?: string }): Promise<LabeledMoment[]> {
  const max = Math.max(1, Math.min(20_000, Math.floor(q.limit)));
  const game = q.game?.trim() ? q.game.trim().toLowerCase() : null;
  if (!STORE_PERSISTENT) {
    const out: LabeledMoment[] = [];
    for (let i = memMoments.length - 1; i >= 0 && out.length < max; i--) {
      const m = memMoments[i];
      const c = memCalls.get(m.callId);
      if (!c || c.settledAt === null || c.canceledAt !== null || c.outcome === null) continue;
      if (game !== null && m.game?.toLowerCase() !== game) continue;
      out.push({ id: m.id, callId: m.callId, platform: c.platform, channelId: c.channelId, question: c.question, game: m.game, at: m.at,
        answer: m.answer, sure: m.sure, seen: m.seen, picture: m.jpeg !== null, outcome: c.outcome, openedAt: c.openedAt, settledAt: c.settledAt });
    }
    return out;
  }
  await schema();
  type Row = { id: string; call_id: string; platform: Platform; channel_id: string; question: string; game: string | null; at: Date;
    answer: string | null; sure: number | null; seen: string | null; picture: boolean; outcome: Side; opened_at: Date; settled_at: Date };
  const { rows } = await storeDb().query<Row>(
    `SELECT m.id, m.call_id, c.platform, c.channel_id, c.question, m.game, m.at, m.answer, m.sure, m.seen, (m.jpeg IS NOT NULL) AS picture,
            c.outcome, c.opened_at, c.settled_at
       FROM live_moment m JOIN live_call c ON c.id = m.call_id
      WHERE c.settled_at IS NOT NULL AND c.canceled_at IS NULL AND c.outcome IN ('yes', 'no')
        AND ($2::text IS NULL OR lower(btrim(m.game)) = $2)
      ORDER BY m.id DESC LIMIT $1`, [max, game]);
  return rows.map((r) => ({
    id: String(r.id), callId: String(r.call_id), platform: r.platform, channelId: r.channel_id, question: r.question, game: r.game,
    at: new Date(r.at).getTime(), answer: r.answer, sure: typeof r.sure === "number" ? r.sure : null, seen: r.seen, picture: r.picture === true,
    outcome: r.outcome, openedAt: new Date(r.opened_at).getTime(), settledAt: new Date(r.settled_at).getTime(),
  }));
}

/** How much has been kept to learn from: moments, those with a result, pictures and their size, streams, and by game. */
export async function momentStats(): Promise<MomentStats> {
  if (!STORE_PERSISTENT) {
    const labeled = (m: { callId: string }) => { const c = memCalls.get(m.callId); return Boolean(c && c.settledAt !== null && c.canceledAt === null && c.outcome !== null); };
    const games = new Map<string, { game: string; moments: number; labeled: number }>();
    for (const m of memMoments) {
      const g = games.get(m.game ?? "") ?? { game: m.game ?? "", moments: 0, labeled: 0 };
      g.moments++; if (labeled(m)) g.labeled++;
      games.set(m.game ?? "", g);
    }
    const channels = new Set(memMoments.map((m) => { const c = memCalls.get(m.callId); return c ? ck(c.platform, c.channelId) : ""; }));
    return {
      moments: memMoments.length, labeled: memMoments.filter(labeled).length, pictures: memMoments.filter((m) => m.jpeg).length,
      pictureBytes: memMoments.reduce((s, m) => s + (m.jpeg?.length ?? 0), 0), channels: channels.size,
      games: [...games.values()].sort((a, b) => b.moments - a.moments),
    };
  }
  await schema();
  const [all, byGame] = await Promise.all([
    storeDb().query<{ moments: number; labeled: number; pictures: number; bytes: number; channels: number }>(
      `SELECT count(*)::int AS moments,
              count(*) FILTER (WHERE c.settled_at IS NOT NULL AND c.canceled_at IS NULL AND c.outcome IN ('yes', 'no'))::int AS labeled,
              count(m.jpeg)::int AS pictures, coalesce(sum(octet_length(m.jpeg)), 0)::float8 AS bytes,
              count(DISTINCT (c.platform, c.channel_id))::int AS channels
         FROM live_moment m JOIN live_call c ON c.id = m.call_id`),
    storeDb().query<{ game: string; moments: number; labeled: number }>(
      `SELECT coalesce(m.game, '') AS game, count(*)::int AS moments,
              count(*) FILTER (WHERE c.settled_at IS NOT NULL AND c.canceled_at IS NULL AND c.outcome IN ('yes', 'no'))::int AS labeled
         FROM live_moment m JOIN live_call c ON c.id = m.call_id GROUP BY 1 ORDER BY 2 DESC`),
  ]);
  const a = all.rows[0];
  return { moments: a?.moments ?? 0, labeled: a?.labeled ?? 0, pictures: a?.pictures ?? 0, pictureBytes: a?.bytes ?? 0, channels: a?.channels ?? 0, games: byGame.rows };
}

/* ------------------------------------------------------------- practice -- */

type MemPractice = PracticeOpen & { id: string; settledAt: number | null; canceledAt: number | null; outcome: Side | null };
const memPractice: MemPractice[] = [];
let memPracticeSeq = 0;
/** A practice call's id as the learning sees it: never the same as a live call's. */
export const PRACTICE_ID = /^p(\d{1,18})$/;
const chance = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : null);

/** Keeps a practice call that just opened; its id ("p" and a number). */
export async function openPractice(c: PracticeOpen): Promise<string> {
  const row = { ...c, game: c.game.trim().slice(0, 120), question: c.question.trim().slice(0, 300), sure: chance(c.sure), read: chance(c.read), learned: chance(c.learned),
    pick: c.pick === "yes" || c.pick === "no" ? c.pick : null, model: c.model?.slice(0, 80) ?? null };
  if (!STORE_PERSISTENT) {
    const id = `p${++memPracticeSeq}`;
    memPractice.push({ ...row, id, settledAt: null, canceledAt: null, outcome: null });
    return id;
  }
  await schema();
  const { rows } = await storeDb().query<{ id: string }>(
    `INSERT INTO practice_call (platform, channel_id, game, question, opened_at, pick, sure, read, learned, model)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [row.platform, row.channelId, row.game, row.question, new Date(row.openedAt), row.pick, row.sure, row.read, row.learned, row.model]);
  return `p${rows[0].id}`;
}

/** Its result, once: true when this was the one that settled it. */
export async function settlePractice(id: string, outcome: Side, at: number): Promise<boolean> {
  const m = PRACTICE_ID.exec(id);
  if (!m || (outcome !== "yes" && outcome !== "no")) return false;
  if (!STORE_PERSISTENT) {
    const c = memPractice.find((x) => x.id === id);
    if (!c || c.settledAt !== null || c.canceledAt !== null) return false;
    c.settledAt = at; c.outcome = outcome;
    return true;
  }
  await schema();
  const r = await storeDb().query(`UPDATE practice_call SET settled_at = $2, outcome = $3 WHERE id = $1 AND settled_at IS NULL AND canceled_at IS NULL`,
    [m[1], new Date(at), outcome]);
  return (r.rowCount ?? 0) > 0;
}

/** No result to be had (the stream left the game, a round went unread): it is dropped from what is learned. */
export async function cancelPractice(id: string, at: number): Promise<boolean> {
  const m = PRACTICE_ID.exec(id);
  if (!m) return false;
  if (!STORE_PERSISTENT) {
    const c = memPractice.find((x) => x.id === id);
    if (!c || c.settledAt !== null || c.canceledAt !== null) return false;
    c.canceledAt = at;
    return true;
  }
  await schema();
  const r = await storeDb().query(`UPDATE practice_call SET canceled_at = $2 WHERE id = $1 AND settled_at IS NULL AND canceled_at IS NULL`, [m[1], new Date(at)]);
  return (r.rowCount ?? 0) > 0;
}

/** Practice calls with their result, newest first, as the learning reads past calls (PastCall):
 *  any game or one (its name in any case), any channel or one. */
export async function practiceCalls(q: { limit: number; channel?: { platform: Platform; channelId: string }; game?: string }): Promise<PastCall[]> {
  const max = Math.max(1, Math.min(5000, Math.floor(q.limit)));
  const game = q.game?.trim() ? q.game.trim().toLowerCase() : null;
  const past = (c: MemPractice | { id: string; platform: Platform; channelId: string; question: string; outcome: Side; openedAt: number; settledAt: number;
    pick: Side | null; sure: number | null; game: string; model: string | null; read: number | null; learned: number | null }, name: string | null, slug: string | null): PastCall => ({
    id: c.id, platform: c.platform, channelId: c.channelId, name, slug, question: c.question, outcome: c.outcome as Side,
    openedAt: c.openedAt, settledAt: c.settledAt as number, matchId: null, oddie: c.pick, sure: c.sure, game: c.game, model: c.model,
    hadRecord: false, read: c.read, learned: c.learned, yes: 0, no: 0,
  });
  if (!STORE_PERSISTENT) {
    return memPractice
      .filter((c) => c.settledAt !== null && c.canceledAt === null && c.outcome !== null
        && (!q.channel || (c.platform === q.channel.platform && c.channelId === q.channel.channelId))
        && (game === null || c.game.trim().toLowerCase() === game))
      .map((c) => { const ch = memChannels.get(ck(c.platform, c.channelId)); return past(c, ch?.name || null, ch?.slug ?? null); })
      .sort((a, b) => b.settledAt - a.settledAt)
      .slice(0, max);
  }
  await schema();
  type Row = { id: string; platform: Platform; channel_id: string; game: string; question: string; opened_at: Date; settled_at: Date; outcome: Side;
    pick: Side | null; sure: number | null; read: number | null; learned: number | null; model: string | null; slug: string | null; name: string | null };
  const { rows } = await storeDb().query<Row>(
    `SELECT p.id, p.platform, p.channel_id, p.game, p.question, p.opened_at, p.settled_at, p.outcome, p.pick, p.sure, p.read, p.learned, p.model, ch.slug, ch.name
       FROM practice_call p
       LEFT JOIN live_channel ch ON ch.platform = p.platform AND ch.channel_id = p.channel_id
      WHERE p.outcome IS NOT NULL AND p.settled_at IS NOT NULL AND p.canceled_at IS NULL
        AND ($2::text IS NULL OR (p.platform = $2 AND p.channel_id = $3))
        AND ($4::text IS NULL OR lower(btrim(p.game)) = $4)
      ORDER BY p.settled_at DESC, p.id DESC LIMIT $1`,
    [max, q.channel?.platform ?? null, q.channel?.channelId ?? null, game]);
  return rows.map((r) => past({ id: `p${r.id}`, platform: r.platform, channelId: r.channel_id, question: r.question, outcome: r.outcome,
    openedAt: new Date(r.opened_at).getTime(), settledAt: new Date(r.settled_at).getTime(), pick: r.pick, sure: chance(r.sure), game: r.game,
    model: r.model, read: chance(r.read), learned: chance(r.learned) }, r.name || null, r.slug));
}

/** Test seam. */
export function _resetLiveStore(): void {
  memChannels.clear(); memCalls.clear(); memPicks.length = 0; memSeq = 0; memFrames.clear(); memOddieFrames.clear(); memSaid.clear(); memRepeats.clear();
  memMoments.length = 0; memMomentSeq = 0; momentsSinceTrim = 0;
  memPractice.length = 0; memPracticeSeq = 0;
}
