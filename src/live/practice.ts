/**
 * ODDIE PRACTICES ON ITS OWN (Lev, 1 Dec 2026: "bir şekilde oddie'nin
 * öğrenmesini güçlendirmemiz lazım", the aim "oddie'nin belirlediği oddlarda
 * açalım", then on the design: "hepsinde önerdiğin şekilde ilerleyelim. gta da
 * 3 dk da ve 5 dk da ölüme de bakalım. cs2 de skordan da bakabiliriz").
 *
 * WHY. A fair price for a question needs many results of that question in
 * that game, and the room opens a few calls a day (2 to 9 a day the last two
 * weeks of November). So on a connected stream in GTA 6, CS2 or Valorant,
 * oddie asks itself the standard questions, makes its own call on each the
 * way it does live (the picture alone, then what it learned:
 * src/live/oddieLearn.ts), and keeps the result. Nothing is said in any chat,
 * no money moves, no picture is kept: only the question, oddie's call and its
 * chances, and the result (store: practice_call, which no page reads). Its
 * learning reads them beside the room's calls (src/live/screenCalls.ts
 * learningPast).
 *
 * ONLY CONNECTED CHANNELS. A streamer who connected oddie said yes to it
 * reading their stream; nobody else's stream is read. Kick's Terms (23 Mar
 * 2026, 1.4) forbid scraping and reading the service with robots, so a
 * stranger's stream is never practiced on. A channel that said !matches off
 * is not read either. ODDIE_PRACTICE=on turns it on (off by default);
 * ODDIE_PRACTICE_CHANNELS ("kick:isaacbeast,twitch:someone") keeps it to
 * those channels.
 *
 * WHAT IT ASKS, AND HOW EACH ENDS.
 *  - CS2 and Valorant: "will we win this round?" and "will we win this
 *    match?", both opened as a round's new score is confirmed (the next
 *    round's buy phase, a look or two after the last one ended). The score is
 *    read every 20 s off a cut of the picture (src/games/practiceSource.ts),
 *    every 4 s while a new score waits for its second look or a side is at
 *    match point. The same new score twice in a row settles the round: our
 *    side up by one, YES; theirs, NO. A side reaching 13 two clear settles
 *    the match; a final score seen once and then the end screen is the end
 *    too. Anything else (a jump, a new match at a smaller score) gives the
 *    open round no result; a new match drops the old match's calls.
 *  - GTA 6: "will <name> die in the next 3 / 5 / 15 minutes?", one window of
 *    each length open at a time. The death screen is found without a model
 *    (the stream's 160p frames turn pink-red, then black for 1.5 s, as the
 *    recorded set measured on 30 Nov) and a candidate is shown to the model
 *    once (a failed mission looks the same). A death settles every window it
 *    falls in YES; a window that ran out with its frames read throughout is
 *    NO; one with a hole of 30 s or more in its frames has no result. New
 *    windows open 30 s after a death, once the respawn is over.
 *
 * WHAT IT COSTS. About a cent a stream hour in CS2 or Valorant, less in GTA
 * (frames are free; only a candidate and a window's call are asked). Paid from
 * its own budget, PRACTICE_DAILY_USD (default $1, src/games/practiceBudget.ts),
 * and never while the live screen's budget for the day is spent: a live call
 * always comes first. A reader outage only a person can fix pauses it.
 */
import { personFixOutage } from "../inference.js";
import { practiceBudgetSpent } from "../games/practiceBudget.js";
import { deathWindowOf } from "../games/screen.js";
import { screenBudgetSpent } from "../games/screenBudget.js";
import type { ColourFrame, PracticeSource, RoundGame, ScoreReading } from "../games/practiceSource.js";
import type { LiveDeps, Platform, Side } from "./calls.js";
import { chanceOf, learnFor, oddieDecides } from "./oddieLearn.js";
import { recordFor } from "./oddieRecord.js";
import { learningPast } from "./screenCalls.js";

export type PracticeGame = RoundGame | "gta6";

export const PRACTICE_TICK_MS = 2_000;
export const PRACTICE_PER_PASS = 3;
export const PRACTICE_ROUND_EVERY_MS = 20_000;
export const PRACTICE_ROUND_SOON_MS = 4_000;
export const PRACTICE_GTA_EVERY_MS = 2_000;
/** A channel off stream, in another game, or out of budget is asked again after this long. */
export const PRACTICE_OFF_MS = 5 * 60_000;
/** How long the stream's category is believed before it is asked again. */
export const PRACTICE_STREAM_MS = 60_000;
/** How long a master playlist is reused. */
export const PRACTICE_PLAYLIST_MS = 10 * 60_000;
/** A round game whose score has not been read for this long drops its open calls. */
export const PRACTICE_GONE_MS = 5 * 60_000;
export const PRACTICE_OUTAGE_MS = 10 * 60_000;
/** CS2 and Valorant: a map is won at 13, two clear (overtime goes on until then). */
export const MATCH_WIN_AT = 13;
export const MATCH_POINT = 12;
/** GTA 6: the windows asked, in minutes. */
export const DEATH_WINDOWS_MIN = [3, 5, 15] as const;
/** A window with a hole this long in its frames has no NO. */
export const DEATH_GAP_MS = 30_000;
/** A window's NO waits this long past its end, for a death screen still being read. */
export const DEATH_SETTLE_SLACK_MS = 10_000;
/** After a death, the next windows open this long after it. */
export const DEATH_REOPEN_AFTER_MS = 30_000;
/** The small frames kept to find a death screen in. */
const DEATH_KEEP_MS = 30_000;

export const ROUND_QUESTION = "will we win this round?";
export const MATCH_QUESTION = "will we win this match?";
export const deathQuestion = (name: string, minutes: number) => `will ${name} die in the next ${minutes} minutes?`;

/** On only when ODDIE_PRACTICE says so: off by default. */
export function practiceOn(): boolean { return /^(on|1|true|yes)$/i.test((process.env.ODDIE_PRACTICE ?? "").trim()); }
/** The channels it may practice on ("kick:isaacbeast"), or null for every connected one. */
export function practiceChannels(): Set<string> | null {
  const list = (process.env.ODDIE_PRACTICE_CHANNELS ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  return list.length ? new Set(list) : null;
}

/** Which practiced game a stream's category is, as the platforms name them. */
export function practiceGame(category: string | null | undefined): PracticeGame | null {
  if (!category) return null;
  if (/counter[\s-]*strike/i.test(category)) return "cs2";
  if (/\bvalorant\b/i.test(category)) return "valorant";
  if (/grand theft auto\s*(?:vi|6)\b|\bgta\s*(?:vi|6)\b/i.test(category)) return "gta6";
  return null;
}

/* --------------------------------------------------------------- rounds -- */

/** A score from the streamer's side. */
export interface Pair { mine: number; theirs: number }
export interface RoundTrack {
  /** The score confirmed last, the one seen once since, and when a score was last read. */
  steady: Pair | null; pending: Pair | null; seenAt: number;
  /** The open round call, and the open match calls of this match. */
  round: string | null; match: string[];
}
export type RoundAction =
  | { kind: "settle-round"; id: string; won: boolean }
  | { kind: "cancel-round"; id: string }
  | { kind: "settle-match"; ids: string[]; won: boolean }
  | { kind: "cancel-match"; ids: string[] }
  | { kind: "open" };

export const newRoundTrack = (now: number): RoundTrack => ({ steady: null, pending: null, seenAt: now, round: null, match: [] });

/** The score as the streamer's own side reads it, or null when the look did not say both numbers and the side. */
export function pairOf(r: ScoreReading | null): Pair | null {
  if (!r || r.left === null || r.right === null || !r.ours) return null;
  return r.ours === "left" ? { mine: r.left, theirs: r.right } : { mine: r.right, theirs: r.left };
}
const same = (a: Pair | null, b: Pair | null) => Boolean(a && b && a.mine === b.mine && a.theirs === b.theirs);
/** One round later: one side up by one. */
export const isNext = (a: Pair, b: Pair) => (b.mine === a.mine + 1 && b.theirs === a.theirs) || (b.theirs === a.theirs + 1 && b.mine === a.mine);
/** The match's end, when the score is one: 13 or more, two clear. */
export function decidedOf(p: Pair): "won" | "lost" | null {
  if (p.mine >= MATCH_WIN_AT && p.mine - p.theirs >= 2) return "won";
  if (p.theirs >= MATCH_WIN_AT && p.theirs - p.mine >= 2) return "lost";
  return null;
}
/** A side at match point: the next round may end it, and its score is up for seconds only. */
export const atMatchPoint = (p: Pair | null) => Boolean(p && Math.max(p.mine, p.theirs) >= MATCH_POINT && !decidedOf(p));

/** What one look at the score does to the round calls (the header says the rules). Changes `t`. */
export function stepRound(t: RoundTrack, seen: Pair | null, now: number): RoundAction[] {
  const out: RoundAction[] = [];
  const confirm = (): RoundAction[] => {
    const prev = t.steady!, next = t.pending!;
    if (t.round) out.push({ kind: "settle-round", id: t.round, won: next.mine === prev.mine + 1 });
    t.round = null; t.steady = next; t.pending = null;
    const d = decidedOf(next);
    if (d) {
      if (t.match.length) out.push({ kind: "settle-match", ids: t.match, won: d === "won" });
      t.match = [];
      return out;
    }
    out.push({ kind: "open" });
    return out;
  };
  if (!seen) {
    // A final score seen once and then no HUD: the end screen came.
    if (t.steady && t.pending && isNext(t.steady, t.pending) && decidedOf(t.pending)) return confirm();
    if (now - t.seenAt >= PRACTICE_GONE_MS && (t.round || t.match.length || t.steady)) {
      if (t.round) out.push({ kind: "cancel-round", id: t.round });
      if (t.match.length) out.push({ kind: "cancel-match", ids: t.match });
      t.round = null; t.match = []; t.steady = null; t.pending = null;
    }
    return out;
  }
  t.seenAt = now;
  // The first score seen: the baseline. No call opens in the middle of a round.
  if (!t.steady) {
    if (same(t.pending, seen)) { t.steady = seen; t.pending = null; } else t.pending = seen;
    return out;
  }
  if (same(seen, t.steady)) { t.pending = null; return out; }
  if (!same(t.pending, seen)) { t.pending = seen; return out; }
  if (isNext(t.steady, seen)) return confirm();
  // Twice the same, but not the next round: a new match (a smaller score) or rounds gone unread.
  if (t.round) out.push({ kind: "cancel-round", id: t.round });
  t.round = null;
  if (seen.mine + seen.theirs < t.steady.mine + t.steady.theirs && t.match.length) { out.push({ kind: "cancel-match", ids: t.match }); t.match = []; }
  t.steady = seen; t.pending = null;
  return out;
}

/* --------------------------------------------------------------- deaths -- */

/** GTA 6's "wasted" tint (30 Nov, seven saved deaths and one failed mission): pink-red, blue above green;
 *  a dark scene gives a dark one, so a lower level with a stronger tint counts too. */
export const isPink = (f: { r: number; g: number; b: number }) => f.b > f.g
  && ((f.r > 55 && f.r / Math.max(1, f.g) > 1.5 && f.r / Math.max(1, f.b) > 1.3) || (f.r > 35 && f.r / Math.max(1, f.g) > 2.5 && f.r / Math.max(1, f.b) > 1.5));
export const isBlack = (f: { dark: number }) => f.dark > 0.85;
export interface DeathScreen { start: number; end: number; frames: ColourFrame[] }

/** Candidate death screens in frames two a second, oldest first: a pink stretch of a second or more (a missed
 *  frame allowed), and a black one of 1.5 s or more beginning within 5 s of its end. A pink stretch whose
 *  black has not come yet is not one yet. */
export function deathScreens(frames: ColourFrame[]): DeathScreen[] {
  const rows = [...frames].sort((a, b) => a.t - b.t);
  const out: DeathScreen[] = [];
  let run: ColourFrame[] = [];
  const close = () => {
    if (run.length >= 3) {
      const end = run.at(-1)!.t;
      let streak = 0, best = 0;
      for (const f of rows) if (f.t > end && f.t <= end + 5_000) { streak = isBlack(f) ? streak + 1 : 0; best = Math.max(best, streak); }
      if (best >= 3) out.push({ start: run[0].t, end, frames: run });
    }
    run = [];
  };
  for (const f of rows) {
    if (!isPink(f)) continue;
    if (run.length && f.t - run.at(-1)!.t > 1_000) close();
    run.push(f);
  }
  close();
  return out;
}

export interface DeathWindow { id: string; minutes: number; openedAt: number; endsAt: number; gap: boolean }
export interface DeathTrack { frames: ColourFrame[]; lastFrameAt: number; windows: DeathWindow[]; lastDeathAt: number; checkedUntil: number }
export const newDeathTrack = (now: number): DeathTrack => ({ frames: [], lastFrameAt: now, windows: [], lastDeathAt: 0, checkedUntil: 0 });

/* ---------------------------------------------------------------- engine -- */

interface Watch {
  nextAt: number; streamAt: number; game: PracticeGame | null; category: string | null;
  master: { url: string; until: number } | null;
  round: RoundTrack | null; death: DeathTrack | null;
}
const watches = new Map<string, Watch>();
let outageUntil = 0;
const namesSaid = new Set<string>();
/** Test seam. */
export function _resetPractice(): void { watches.clear(); outageUntil = 0; namesSaid.clear(); }
/** Test seam: what a channel's practice holds. */
export function _practiceWatch(platform: Platform, channelId: string): { round: RoundTrack | null; death: DeathTrack | null } | null {
  const w = watches.get(`${platform}:${channelId}`);
  return w ? { round: w.round, death: w.death } : null;
}

type Chan = { platform: Platform; channelId: string; slug: string; name: string | null; matchCalls: boolean };

/** The clock's practice pass: the channels due a look, a few a pass. Returns how many practice calls it opened or ended. */
export async function watchPractice(deps: LiveDeps): Promise<number> {
  const source = deps.practice, store = deps.store;
  if (!source || !practiceOn() || !deps.streamGame || !store.openPractice || !store.settlePractice || !store.cancelPractice) return 0;
  const now = deps.now();
  if (now < outageUntil) return 0;
  const allow = practiceChannels();
  let looked = 0, n = 0;
  for (const ch of await store.channels().catch(() => [])) {
    if (looked >= PRACTICE_PER_PASS) break;
    if (ch.platform !== "kick" && ch.platform !== "twitch") continue;
    if (allow && !allow.has(`${ch.platform}:${ch.slug.toLowerCase()}`)) continue;
    const key = `${ch.platform}:${ch.channelId}`;
    const w = watches.get(key) ?? { nextAt: 0, streamAt: 0, game: null, category: null, master: null, round: null, death: null };
    watches.set(key, w);
    if (now < w.nextAt) continue;
    // A channel that said !matches off is not read; nor anything once a day's budget is used.
    if (!ch.matchCalls || (await practiceBudgetSpent(now)) || (await screenBudgetSpent(now))) {
      n += await leave(deps, source, key, w, now);
      w.nextAt = now + PRACTICE_OFF_MS;
      continue;
    }
    looked++;
    try {
      n += await watchOne(deps, source, ch, key, w, now);
    } catch (e) {
      const msg = (e as Error).message.slice(0, 200);
      w.master = null;
      w.nextAt = now + 60_000;
      const fix = personFixOutage(msg);
      if (fix) { outageUntil = now + PRACTICE_OUTAGE_MS; deps.log("practice paused: the reader is out", { why: fix, err: msg }); break; }
      deps.log("practice: channel not read", { platform: ch.platform, channel: ch.channelId, err: msg });
    }
  }
  return n;
}

/** Every open practice call of a channel without a result, and its trackers forgotten. */
async function leave(deps: LiveDeps, source: PracticeSource, key: string, w: Watch, now: number): Promise<number> {
  const ids = [w.round?.round ?? null, ...(w.round?.match ?? []), ...(w.death?.windows.map((x) => x.id) ?? [])].filter((x): x is string => Boolean(x));
  let n = 0;
  for (const id of ids) if (await deps.store.cancelPractice!(id, now).catch(() => false)) n++;
  if (ids.length) deps.log("practice: left", { key, canceled: ids.length });
  w.round = null; w.death = null;
  source.forget(key);
  return n;
}

async function watchOne(deps: LiveDeps, source: PracticeSource, ch: Chan, key: string, w: Watch, now: number): Promise<number> {
  let n = 0;
  if (now >= w.streamAt) {
    const st = await deps.streamGame!(ch.platform, ch.channelId).catch(() => null);
    w.streamAt = now + PRACTICE_STREAM_MS;
    const game = st?.live ? practiceGame(st.game) : null;
    if (game !== w.game) { if (w.game) n += await leave(deps, source, key, w, now); w.master = null; }
    w.game = game; w.category = game ? (st?.game ?? null) : null;
  }
  if (!w.game || !w.category) { w.nextAt = now + PRACTICE_OFF_MS; return n; }
  if (!w.master || now >= w.master.until) {
    const url = await source.playlist(ch.platform, ch.slug);
    if (!url) { w.nextAt = now + PRACTICE_OFF_MS; return n; }
    w.master = { url, until: now + PRACTICE_PLAYLIST_MS };
  }
  return n + (w.game === "gta6" ? await deathPass(deps, source, ch, key, w, now) : await roundPass(deps, source, ch, w, now));
}

/** Oddie's own call on a practice question, made as live (the picture, then what it learned), and kept. */
async function openOne(deps: LiveDeps, source: PracticeSource, ch: Chan, category: string, question: string, jpeg: Buffer, now: number): Promise<string | null> {
  const name = ch.name || ch.slug;
  const p = await source.pick(jpeg, question, name, category);
  if (!p) return null;
  const read = chanceOf(p.pick, p.sure);
  const call = { id: "practice", platform: ch.platform, channelId: ch.channelId, question, openedAt: now };
  const past = await learningPast(deps, ch, category).catch(() => null);
  const learned = past ? learnFor(call, [name, ch.slug], category, past, read) : null;
  const said = oddieDecides(p, learned, past ? recordFor(call, [name, ch.slug], category, past) : null);
  return deps.store.openPractice!({ platform: ch.platform, channelId: ch.channelId, game: category, question, openedAt: now,
    pick: said.pick, sure: said.sure, read, learned: learned?.chance ?? null, model: p.model ?? null });
}

async function end(deps: LiveDeps, ids: string[], outcome: Side | null, now: number, what: Record<string, unknown>): Promise<number> {
  let n = 0;
  for (const id of ids) {
    const ok = outcome ? await deps.store.settlePractice!(id, outcome, now).catch(() => false) : await deps.store.cancelPractice!(id, now).catch(() => false);
    if (ok) n++;
  }
  if (n) deps.log(outcome ? "practice: settled" : "practice: no result", { ...what, calls: n, outcome });
  return n;
}

async function roundPass(deps: LiveDeps, source: PracticeSource, ch: Chan, w: Watch, now: number): Promise<number> {
  const game = w.game as RoundGame;
  const t = w.round ??= newRoundTrack(now);
  const jpeg = await source.grab(w.master!.url);
  if (!jpeg) { w.master = null; w.nextAt = now + PRACTICE_ROUND_EVERY_MS; return 0; }
  const seen = pairOf(await source.score(jpeg, game));
  let n = 0;
  for (const a of stepRound(t, seen, now)) {
    const what = { platform: ch.platform, channel: ch.channelId, game, score: t.steady ? `${t.steady.mine}-${t.steady.theirs}` : null };
    if (a.kind === "settle-round") n += await end(deps, [a.id], a.won ? "yes" : "no", now, { ...what, q: "round" });
    else if (a.kind === "cancel-round") n += await end(deps, [a.id], null, now, { ...what, q: "round" });
    else if (a.kind === "settle-match") n += await end(deps, a.ids, a.won ? "yes" : "no", now, { ...what, q: "match" });
    else if (a.kind === "cancel-match") n += await end(deps, a.ids, null, now, { ...what, q: "match" });
    else {
      const [round, match] = await Promise.all([
        openOne(deps, source, ch, w.category!, ROUND_QUESTION, jpeg, now),
        openOne(deps, source, ch, w.category!, MATCH_QUESTION, jpeg, now),
      ]);
      t.round = round;
      if (match) t.match.push(match);
      n += (round ? 1 : 0) + (match ? 1 : 0);
    }
  }
  w.nextAt = now + (t.pending || atMatchPoint(t.steady) ? PRACTICE_ROUND_SOON_MS : PRACTICE_ROUND_EVERY_MS);
  return n;
}

async function deathPass(deps: LiveDeps, source: PracticeSource, ch: Chan, key: string, w: Watch, now: number): Promise<number> {
  const name = ch.name || ch.slug;
  const d = w.death ??= newDeathTrack(now);
  w.nextAt = now + PRACTICE_GTA_EVERY_MS;
  const fresh = await source.colours(key, w.master!.url);
  if (fresh.length) { d.frames.push(...fresh); d.lastFrameAt = Math.max(d.lastFrameAt, ...fresh.map((f) => f.t)); }
  d.frames = d.frames.filter((f) => f.t >= now - DEATH_KEEP_MS);
  if (now - d.lastFrameAt >= DEATH_GAP_MS) for (const x of d.windows) x.gap = true;
  let n = 0;
  for (const c of deathScreens(d.frames)) {
    if (c.start <= d.checkedUntil) continue;
    d.checkedUntil = c.end;
    // Two moments of it: a second into the pink (the word is up by then) and its last pink frame.
    const stills = (await Promise.all([c.frames[Math.min(2, c.frames.length - 1)].still?.() ?? null, c.frames.at(-1)!.still?.() ?? null]))
      .filter((b): b is Buffer => Boolean(b));
    const verdict = stills.length ? await source.died(stills) : null;
    deps.log("practice: death screen", { platform: ch.platform, channel: ch.channelId, verdict });
    if (verdict !== "died") continue;
    d.lastDeathAt = c.start;
    const hit = d.windows.filter((x) => x.openedAt <= c.start && c.start < x.endsAt);
    n += await end(deps, hit.map((x) => x.id), "yes", now, { platform: ch.platform, channel: ch.channelId, game: "gta6", q: hit.map((x) => x.minutes).join("/") });
    d.windows = d.windows.filter((x) => !hit.includes(x));
  }
  // Windows that ran out: NO when every stretch of them was read, else no result.
  const over = d.windows.filter((x) => now >= x.endsAt + DEATH_SETTLE_SLACK_MS);
  for (const x of over) n += await end(deps, [x.id], x.gap ? null : "no", now, { platform: ch.platform, channel: ch.channelId, game: "gta6", q: x.minutes });
  d.windows = d.windows.filter((x) => !over.includes(x));
  // New windows, once the frames come and the last death's respawn is over.
  const need = DEATH_WINDOWS_MIN.filter((m) => !d.windows.some((x) => x.minutes === m));
  if (need.length && fresh.length && now - d.lastDeathAt >= DEATH_REOPEN_AFTER_MS) {
    if (deathWindowOf(deathQuestion(name, 15), name) === null) {
      if (!namesSaid.has(key)) { namesSaid.add(key); deps.log("practice: the name does not make a death question", { platform: ch.platform, channel: ch.channelId, name }); }
      return n;
    }
    const jpeg = await source.grab(w.master!.url);
    if (!jpeg) return n;
    const opened = await Promise.all(need.map(async (minutes) => ({ minutes, id: await openOne(deps, source, ch, w.category!, deathQuestion(name, minutes), jpeg, now) })));
    for (const o of opened) {
      if (!o.id) continue;
      d.windows.push({ id: o.id, minutes: o.minutes, openedAt: now, endsAt: now + o.minutes * 60_000, gap: false });
      n++;
    }
  }
  return n;
}
