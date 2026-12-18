/**
 * THE SCREEN SETTLES IT: when to look, and when a look is enough.
 *
 * Every room call (opened with !call, not a price, not a match oddie opened
 * itself) on a live stream gets its picture read every two seconds
 * (src/games/screen.ts): a victory or defeat screen does not stay up long
 * (Lev, 16 Oct; Showdown's VICTORY screen stays about six seconds). One
 * reading never settles anything. A sure yes or no is looked at again two
 * seconds later, while it is still up, and only the same sure answer twice
 * settles the call, with what was on screen said in front of the result. On
 * Twitch and Kick that second look is a new frame; X is read differently
 * (below). The streamer's own !call yes or !call no keeps working the whole
 * time; whoever is first settles it, once.
 *
 * WHY THESE NUMBERS (Aleksa's Showdown stream, 16 Oct, read 17 Oct: 470
 * frames, two questions, 940 reads, not one wrong sure answer). On its frames
 * two seconds apart, looks every five seconds with the second one six seconds
 * later never caught the six-second VICTORY screen; every four seconds with
 * the second two seconds later caught it 98 times in 100. The server's pass
 * runs every second so a look happens when it falls due, not at the next
 * five-second beat; a picture and a read take a couple of seconds, so on
 * Twitch and Kick the second look lands nearer three seconds after the first.
 *
 * SHORTER SCREENS, AND THE ONES THAT GO BY (5 Nov, Twitch VODs: Valorant,
 * CS2 Premier, Apex). Valorant's VICTORY splash is up 2 to 4 s and Apex's
 * "PLACED #N" 2 s, gone by that second look, and a call that missed its
 * result stayed open and settled on the next game's. So a first sure answer
 * on Twitch or Kick is read again at once on the frames a second either side
 * of it (src/games/frames.ts nearFrames), and either one agreeing settles it.
 * Otherwise the answer waits up to a minute for another sure look that agrees,
 * unclear looks in between or not. One that disagrees, or none in that minute,
 * and the screen gives the call up: its voting closes and the mods are asked
 * (src/live/calls.ts screenGivesUp). Read a second apart over each end and
 * looked at from every phase: Valorant settled right 25 times in 28 (8
 * before), CS2 12 in 12 (4 before), Apex's "will I win this game?" 18 in 24
 * (10 before), none wrong. The misses are the 2 s screens no look fell on:
 * those calls still stay open. A round's own banner never settles a call on
 * the whole game (src/games/screen.ts roundNotMatch). A restart forgets which
 * calls were given up.
 *
 * EVERY TWO SECONDS (Lev, 19 Dec: "her 2 saniyede bir bakalım"). Those misses
 * were the 2 s screens a look every four seconds fell between, so Twitch and
 * Kick are now looked at every two seconds, as X is: twice the looks, and
 * twice the cost.
 *
 * X'S PICTURE, AND A RESULT THAT WENT BY UNREAD (9 Nov, Showdown's Beat Stan
 * #3 on X). DEFEAT / WINNER: VIB was up 5.5 s and the lobby after it 2.5 s,
 * and no look saw either: the look before read the last hand's pot going to
 * 0, the one four seconds on the cameras. X renews its live thumbnail about
 * every two seconds, but the CDN in front of it had kept a copy. So on X the
 * picture is asked past that copy (src/games/screen.ts fetchPicture) every
 * two seconds, a picture X has not renewed is not read twice, and, there
 * being no frames beside it, a first sure answer is read again at once by the
 * strong model on the same picture: the two agreeing settles it. Otherwise
 * the minute's wait for another sure look, as on Twitch and Kick.
 *
 * WHAT IT COSTS. About 0.17 of a cent a look, every platform's picture being
 * full size (src/games/screen.ts SCREEN_FRAME_WIDTH), so at a look every two
 * seconds about $3 an hour while a call is open: a Showdown game of ten to
 * sixteen minutes, 50 to 80 cents. A strong model's read is about a cent and
 * a half. Only while a call is open and the stream live, never past a call's
 * third hour, never more than 1,800 looks a call an hour, and never past the
 * day's screen budget (src/games/screenBudget.ts).
 *
 * A TOURNAMENT IS NOT A GAME (Lev, 22 Oct). A call over more than one game,
 * a tournament, a series or a night of play (src/games/screen.ts callScope),
 * waits through many games for one result. Its reader says what the picture
 * is, and only the event's own page settles it: a champion, final standings,
 * the named player eliminated, read the same way by the strong model too. No
 * game's result screen does, however sure the reading. It is looked at every
 * eight seconds rather than four, for eight hours rather than three, and the
 * strong model only when its page reads decided, a few looks a stream. Each
 * call counts its own looks, so a tournament call left open beside a game's
 * never eats the looks the game's result screen needs.
 *
 * A NUMBER IS CHECKED TWICE (28 Oct, BR1). A call on a round's kills or time
 * alive (src/games/screen.ts statRule) is answered by comparing the number
 * the reader copies off the round's result panel, never by the reader's own
 * yes or no, and settles only where the strong model copies the same number
 * into the same answer, twice in a row: once a round, a few cents.
 *
 * ODDIE'S OWN CALL (Lev, 29 Nov). A room call that just opened gets one look
 * of another kind, at once: not "is it decided?" but "what do you say?"
 * (src/games/screen.ts pickScreen). The answer goes to chat as oddie's own
 * call and is kept with the call (src/live/calls.ts oddieCalled), before
 * anybody knows the result. One picture, one answer, asked once: a second
 * answer could differ, and a call made a minute in is made with hindsight, so
 * a call older than ODDIE_CALL_WITHIN_MS gets none. It goes through the same
 * doors as any look (the channel reads its stream, the stream is live, a game
 * is on, the day's budget is not spent) and runs beside the pass's looks,
 * never in front of them. It has no say in the result: the reader that
 * settles is asked its own question and never sees oddie's call. A call that
 * opens right after the channel's last result (a round of !call repeat) gets
 * its look ODDIE_CALL_AFTER_RESULT_MS in, not at once: the last round's
 * result screen is still up when the next round opens.
 *
 * IT LEARNS FROM ITS RESULTS, GAME BY GAME (Lev, 29 Nov: "her tahminden
 * veri toplar ve gitgide daha accurate"; 30 Nov: "her oyunda"). While the
 * reader looks at the picture, the results oddie has settled are read
 * (src/live/oddieRecord.ts): the same question on this channel and on other
 * channels on the same game. What oddie learned from them is weighed over the
 * reader's call only where it has been the better guess lately
 * (src/live/oddieLearn.ts). Each call keeps the picture, the reader's own
 * chance, the learned one, what oddie said and the model that read it: what
 * the next call learns from, and what the two are measured on. In CS2's
 * round the same picture's scoreboard is read too, for the players alive on
 * each side (src/live/oddieLearn.ts WHO IS STILL ALIVE): asked beside the
 * reader, kept with the call, and never what holds the call up.
 *
 * WHAT IT NEVER DOES. It never looks in the first minute of a call, so the
 * last match's result screen, still up when the next call opens, cannot
 * settle it. It never looks at a channel that said !matches off, at a stream
 * that is not live, or at a call past its hourly budget. It never touches
 * a market: markets settle through their own resolution, never from a picture.
 */
import { screenBudgetSpent } from "../games/screenBudget.js";
import { createHash } from "node:crypto";
import { personFixOutage } from "../inference.js";
import { callScope, deathWindowOf, roundNotMatch, statRule } from "../games/screen.js";
import { isRoomCall, oddieCalled, screenGivesUp, settleOnScreen, settleWindowOut, type LiveCall, type LiveDeps, type Platform } from "./calls.js";
import { recordFor, recordOn, RECORD_READS_ELSEWHERE, RECORD_READS_HERE, type PastCall } from "./oddieRecord.js";
import { chanceOf, learnFor, oddieDecides, readsAlive } from "./oddieLearn.js";

/** How often an open room call's picture is read: a result screen does not stay up long,
 *  Valorant's VICTORY and Apex's PLACED #N about two seconds (Lev, 19 Dec). */
export const SCREEN_EVERY_MS = 2_000;
/** On X, every two seconds: its picture is the live thumbnail, renewed about
 *  that often, with no frames beside it to read the moment again (9 Nov, Beat
 *  Stan #3: DEFEAT / WINNER: VIB was up 5.5 s and went by unread). A picture
 *  X has not renewed since the last look is not read again. */
export const SCREEN_X_EVERY_MS = 2_000;
/** A sure answer is looked at again this soon, while the result is still on screen:
 *  six seconds later, Showdown's VICTORY screen was always gone. */
export const SCREEN_CONFIRM_MS = 2_000;
/** A first sure answer waits this long for a second that agrees; then the mods
 *  are asked. Valorant's post-game screens are up about a minute after it. */
export const SCREEN_AGREE_MS = 60_000;
/** How sure the reader must be for an answer to count at all. */
export const SCREEN_SURE = 0.85;
/** No look in a call's first minute: the last result may still be on screen. */
export const SCREEN_GRACE_MS = 60_000;
/** ...but a death call with its own length (src/games/screen.ts deathWindowOf) is
 *  looked at ten seconds in: GTA's "wasted" is gone by then, and a death in the
 *  first minute of its time must not go unseen, since its end with none is NO. */
export const SCREEN_DEATH_GRACE_MS = 10_000;
/** A death call's time is up this long after its end: the stream and its reads run a few seconds behind. */
export const SCREEN_WINDOW_SLACK_MS = 15_000;
/** A death call's end is NO only where the screen was read all through its time: no
 *  stretch longer than this without a read (an outage, the stream gone dark, a stuck
 *  picture). Otherwise it goes to the mods, as a call the screen could not settle. */
export const SCREEN_WINDOW_GAP_MS = 20_000;
/** At most this many pictures a tick, read side by side. */
export const SCREENS_PER_PASS = 3;
/** At most this many pictures a call an hour: one every two seconds. */
export const SCREEN_PER_HOUR = 1_800;
/** ...and on X the same. */
export const SCREEN_X_PER_HOUR = 1_800;
/** An event call (a tournament, a series) is read this often: its result does
 *  not hang on a six-second banner, and it is open for hours. */
export const SCREEN_EVENT_EVERY_MS = 8_000;
/** The server runs the pass this often; a pass between two looks only checks the time. */
export const SCREEN_TICK_MS = 1_000;
/** The open calls are listed from the store at most this often, not every tick. */
export const SCREEN_LIST_MS = 5_000;
/** A call open longer than this is not looked at any more: a forgotten call
 *  would otherwise be read all day. The streamer's !call yes still settles it. */
export const SCREEN_MAX_AGE_MS = 3 * 60 * 60_000;
/** An event call is looked at this long: a tournament outlasts three hours. */
export const SCREEN_EVENT_MAX_AGE_MS = 8 * 60 * 60_000;
/** A channel off stream, opted out or over budget is asked again after this long. */
export const SCREEN_IDLE_MS = 60_000;
/** A reader outage only a person can fix pauses every look for this long. */
export const SCREEN_OUTAGE_MS = 10 * 60_000;
/** The operator hears about the same outage again only after this long.
 *  2 Nov, Showdown ep 2: the balance ran out mid-show, the reader paused
 *  with a log line, and nobody knew until the call had missed its result. */
export const SCREEN_ALERT_GAP_MS = 3 * 60 * 60_000;
const OPEN_CALLS = "Open calls stay open, and the streamer or a mod can settle one with !call yes or !call no.";
export const SCREEN_OPS_COPY: Record<"billing" | "auth" | "config", string> = {
  billing: "oddie can't settle calls from the screen right now: the Anthropic credit balance is empty.\n\n"
    + `${OPEN_CALLS} Top up:\nhttps://console.anthropic.com/settings/billing`,
  auth: `oddie can't settle calls from the screen right now: Anthropic refused the model key (INFERENCE_API_KEY on Railway).\n\n${OPEN_CALLS}`,
  config: `oddie can't settle calls from the screen right now: no model key is set on Railway (INFERENCE_API_KEY).\n\n${OPEN_CALLS}`,
};

/** Oddie makes its own call only this soon after a call opens: later it would be made with hindsight. */
export const ODDIE_CALL_WITHIN_MS = 45_000;
/** A picture that could not be taken, or a reader that did not answer, is tried this many times in that time. */
export const ODDIE_CALL_TRIES = 3;
/** ...but on a call opened soon after the channel's last result (SCREEN_LINGER_MS), not in its
 *  first this long: that result is still on screen. 30 Nov, IsaacBeast's GTA 6: round 2 of his
 *  death call opened two seconds after his death, and oddie's call was made on the "wasted" still
 *  up ("oddie says YES: wasted screen indicates recent death occurred"). On that stream the death
 *  screen, the black after it and the way back into the game took about twelve seconds. */
export const ODDIE_CALL_AFTER_RESULT_MS = 20_000;

/** A call opened this soon after the channel's last result may open on that result, still on screen. */
export const SCREEN_LINGER_MS = 5 * 60_000;
/** A round on a whole game opened soon after a result first looks this late (6 Nov, Warzone):
 *  the report and the summary still come and go by then, and no next game has ended (608 s at the
 *  closest on Warzone, about 250 s on Apex). */
export const SCREEN_AFTER_RESULT_MS = 200_000;
const WHOLE_GAME = /\b(?:game|match)\b/i;

/** clear: the reader has seen the stream with no result on it since the call opened.
 *  pic: the last X picture read, so the same one is not read twice. */
/** `readAt`: the last picture read; `gap`: the longest stretch between two reads since the call opened. */
interface Look { nextAt: number; decided: { answer: "yes" | "no"; at: number; seen: string } | null; clear: boolean; pic: string | null; readAt: number; gap: number }
const looks = new Map<string, Look>();
/** Calls the screen gave up to the mods: never looked at again. */
const handed = new Set<string>();
const spent = new Map<string, { hour: number; n: number }>();
const liveAt = new Map<string, { at: number; live: boolean }>();
/** What each channel streams now, asked as often as whether it is live: a category no game is never read. */
const gameAt = new Map<string, { at: number; game: string | null }>();
/** How often oddie's own call was tried on each new call; ODDIE_CALL_TRIES once the reader has answered. */
const ownTries = new Map<string, number>();
/** Whether each new call opened soon after the channel's last result: asked of the store once a call. */
const ownSoon = new Map<string, boolean>();
/** When a moment was last kept of each call (keepMomentOf). */
const momentAt = new Map<string, number>();
let channelsAt = 0;
let channelInfo = new Map<string, { name: string; matchCalls: boolean }>();
let outageUntil = 0;
const alertedAt = new Map<string, number>();
let listed: LiveCall[] = [];
let listedAt = 0;

/** Test seam. */
export function _resetScreens(): void {
  looks.clear(); handed.clear(); spent.clear(); liveAt.clear(); gameAt.clear(); ownTries.clear(); ownSoon.clear(); channelInfo = new Map(); channelsAt = 0; outageUntil = 0;
  alertedAt.clear(); listed = []; listedAt = 0; momentAt.clear();
}

const keyOf = (c: { platform: string; channelId: string }) => `${c.platform}:${c.channelId}`;
const isEvent = (c: LiveCall) => callScope(c.question) === "event";
/** A call on one number of a round's result panel (src/games/screen.ts statRule). */
const isStat = (c: LiveCall) => statRule(c.question) !== null;
/** A call the reader answers yes or no itself: neither an event's nor a number's. */
const isGame = (c: LiveCall) => !isEvent(c) && !isStat(c);

/** The screen hands the call to the mods, and never looks at it again. */
async function giveUp(deps: LiveDeps, call: LiveCall): Promise<boolean> {
  looks.delete(call.id);
  handed.add(call.id);
  await screenGivesUp(call, deps);
  return false;
}
const everyOf = (c: LiveCall) => (isEvent(c) ? SCREEN_EVENT_EVERY_MS : c.platform === "x" ? SCREEN_X_EVERY_MS : SCREEN_EVERY_MS);
const perHourOf = (c: LiveCall) => (!isEvent(c) && c.platform === "x" ? SCREEN_X_PER_HOUR : SCREEN_PER_HOUR);
const maxAgeOf = (c: LiveCall) => (isEvent(c) ? SCREEN_EVENT_MAX_AGE_MS : SCREEN_MAX_AGE_MS);

async function channelsNow(deps: LiveDeps, now: number): Promise<Map<string, { name: string; matchCalls: boolean }>> {
  if (now - channelsAt < SCREEN_IDLE_MS && channelInfo.size) return channelInfo;
  const rows = await deps.store.channels().catch(() => null);
  if (rows) {
    channelInfo = new Map(rows.map((r) => [keyOf(r), { name: r.name || r.slug, matchCalls: r.matchCalls }]));
    channelsAt = now;
  }
  return channelInfo;
}

async function isLive(deps: LiveDeps, call: LiveCall, now: number): Promise<boolean> {
  if (!deps.streamLive) return false;
  const k = keyOf(call);
  const seen = liveAt.get(k);
  if (seen && now - seen.at < SCREEN_IDLE_MS) return seen.live;
  const live = (await deps.streamLive(call.platform, call.channelId).catch(() => null)) === true;
  liveAt.set(k, { at: now, live });
  return live;
}

/**
 * NO GAME, NO LOOK (Lev, 26 Nov). Every look is paid for, and on a stream
 * whose category is no game the screen settles nothing: a trading chart, a
 * chat. Live on 26 Nov a typo's call on Bee Empire's Crypto stream was read
 * every four seconds for half an hour. By the platform's own category name,
 * whole; a channel the platform names nothing for (X) is read as before.
 * Casino and slots are read: a poker game such as Showdown (Lev: "showdown ı
 * etkilemesin") can stream there, and its result is on the screen.
 */
export const NOT_A_GAME: ReadonlySet<string> = new Set([
  "just chatting", "crypto", "crypto & trading", "irl", "talk shows & podcasts",
  "asmr", "music", "art", "politics", "science & technology", "food & drink", "travel & outdoors", "fitness & health",
  "makers & crafting", "beauty & body art", "software and game development", "pools, hot tubs, and beaches", "pools, hot tubs & bikinis",
]);
async function notAGame(deps: LiveDeps, call: LiveCall, now: number): Promise<boolean> {
  if (!deps.streamGame) return false;
  const k = keyOf(call);
  let seen = gameAt.get(k);
  if (!seen || now - seen.at >= SCREEN_IDLE_MS) {
    const info = await deps.streamGame(call.platform, call.channelId).catch(() => null);
    const game = info?.game?.trim() || null;
    if (game && NOT_A_GAME.has(game.toLowerCase()) && (!seen || seen.game !== game)) {
      deps.log("screen: no game on, not read", { platform: call.platform, channel: call.channelId, category: game });
    }
    seen = { at: now, game };
    gameAt.set(k, seen);
  }
  return seen.game !== null && NOT_A_GAME.has(seen.game.toLowerCase());
}

/** `k` is the call's id: each call counts its own looks. */
function withinBudget(k: string, now: number, perHour: number): boolean {
  const hour = Math.floor(now / 3_600_000);
  const s = spent.get(k);
  if (!s || s.hour !== hour) { spent.set(k, { hour, n: 1 }); return true; }
  if (s.n >= perHour) return false;
  s.n++;
  return true;
}

/** The clock's screen pass: the room calls due a look, a few a tick. Returns how many it settled. */
export async function watchScreens(deps: LiveDeps): Promise<number> {
  const source = deps.screen;
  if (!source) return 0;
  const now = deps.now();
  if (now < outageUntil) return 0;
  const watched = (cs: LiveCall[]) => cs.filter((c) => isRoomCall(c) && !handed.has(c.id) && now - c.openedAt <= maxAgeOf(c));
  // The store is asked again whenever a look falls due, so a call settled some
  // other way is never looked at after, and every five seconds for new calls;
  // a pass with nothing due only checks the time.
  const dueNow = watched(listed).some((c) => now >= (looks.get(c.id)?.nextAt ?? 0));
  if (dueNow || !listedAt || now - listedAt >= SCREEN_LIST_MS || now < listedAt) {
    listed = await deps.store.everyUnsettled().catch(() => [] as LiveCall[]);
    listedAt = now;
  }
  const calls = watched(listed);
  const open = new Set(calls.map((c) => c.id));
  for (const id of looks.keys()) if (!open.has(id)) looks.delete(id);
  for (const id of spent.keys()) if (!open.has(id)) spent.delete(id);
  for (const id of ownTries.keys()) if (!open.has(id)) ownTries.delete(id);
  for (const id of ownSoon.keys()) if (!open.has(id)) ownSoon.delete(id);
  const unsettled = new Set(listed.map((c) => c.id));
  for (const id of handed) if (!unsettled.has(id)) handed.delete(id);
  if (!calls.length) return 0;
  const chans = await channelsNow(deps, now);
  // Oddie's own call on the calls that just opened, beside this pass's looks.
  const own = oddieCallsThem(deps, source, calls, chans, now);
  const windowOf = (c: LiveCall): number | null => {
    const ch = chans.get(keyOf(c));
    // Only where the screen reads this channel at all: an end nobody watched is no NO.
    return ch && ch.matchCalls ? deathWindowOf(c.question, ch.name) : null;
  };
  // A DEATH CALL WITH ITS OWN LENGTH (Lev, 26 Nov): its end with no death on
  // screen is NO, never while a death read once is still being confirmed.
  const timeUp = new Set<string>();
  let ended = 0;
  for (const c of calls) {
    const minutes = windowOf(c);
    if (minutes === null || now < c.openedAt + minutes * 60_000 + SCREEN_WINDOW_SLACK_MS || looks.get(c.id)?.decided) continue;
    const l = looks.get(c.id);
    const end = c.openedAt + minutes * 60_000;
    timeUp.add(c.id);
    if (!l || Math.max(l.gap, end - l.readAt) > SCREEN_WINDOW_GAP_MS) {
      deps.log("screen: time up, not watched all through", { platform: c.platform, channel: c.channelId, id: c.id, gap: l ? Math.max(l.gap, end - l.readAt) : null });
      await giveUp(deps, c);
      continue;
    }
    looks.delete(c.id);
    if (await settleWindowOut(c, minutes, deps).catch((e) => { deps.log("screen: time up, not settled", { id: c.id, err: (e as Error).message }); return false; })) ended++;
  }
  if (timeUp.size) listedAt = 0;
  const left = calls.filter((c) => !timeUp.has(c.id));
  for (const c of left) {
    if (looks.has(c.id)) continue;
    const soon = await soonAfterResult(deps, c);
    const grace = windowOf(c) !== null ? SCREEN_DEATH_GRACE_MS : soon && WHOLE_GAME.test(c.question) ? SCREEN_AFTER_RESULT_MS : SCREEN_GRACE_MS;
    looks.set(c.id, { nextAt: c.openedAt + grace, decided: null, clear: !soon, pic: null, readAt: c.openedAt, gap: 0 });
  }
  const due = left.filter((c) => now >= looks.get(c.id)!.nextAt).sort((a, b) => looks.get(a.id)!.nextAt - looks.get(b.id)!.nextAt);
  if (!due.length) { await own; return ended; }
  const take: Array<{ call: LiveCall; name: string }> = [];
  for (const call of due) {
    if (take.length >= SCREENS_PER_PASS) break;
    const l = looks.get(call.id)!;
    const k = keyOf(call);
    const ch = chans.get(k);
    if (!ch || !ch.matchCalls || !(await isLive(deps, call, now)) || (await notAGame(deps, call, now)) || (await screenBudgetSpent(now)) || !withinBudget(call.id, now, perHourOf(call))) { l.nextAt = now + SCREEN_IDLE_MS; l.decided = null; continue; }
    take.push({ call, name: ch.name });
  }
  // Side by side: three streams' reads take as long as one.
  const outs = await Promise.all(take.map(({ call, name }) => lookOnce(deps, source, call, name, now)));
  await own;
  const settled = outs.filter(Boolean).length;
  // A call this pass settled leaves the list at the next pass, not five seconds on.
  if (settled) listedAt = 0;
  return settled + ended;
}

/** A reader error only a person can fix (no balance, a refused key) pauses
 *  every look, and the operator hears it at most once every three hours.
 *  True when the error was one. */
async function readerOut(deps: LiveDeps, e: unknown, now: number): Promise<boolean> {
  const fix = personFixOutage((e as Error).message);
  if (!fix) return false;
  outageUntil = now + SCREEN_OUTAGE_MS;
  deps.log("screen paused: the reader is out", { why: fix, err: (e as Error).message.slice(0, 200) });
  const last = alertedAt.get(fix);
  if (deps.alertOps && (last === undefined || now - last >= SCREEN_ALERT_GAP_MS)) {
    alertedAt.set(fix, now);
    await deps.alertOps(SCREEN_OPS_COPY[fix]).catch(() => {});
  }
  return true;
}

/**
 * ODDIE'S OWN CALL on each room call that just opened and has none (the
 * header says why and when). A door that is shut this pass is tried again at
 * the next, while the call is still new: a channel connected a moment ago, or
 * a stream whose state was last asked before it went live. Never throws.
 */
async function oddieCallsThem(deps: LiveDeps, source: NonNullable<LiveDeps["screen"]>, calls: LiveCall[],
  chans: Map<string, { name: string; matchCalls: boolean }>, now: number): Promise<void> {
  if (!source.pick || !deps.store.keepOddie) return;
  try {
    const fresh = calls.filter((c) => !c.oddie && c.lockedAt === null && now - c.openedAt <= ODDIE_CALL_WITHIN_MS
      && (ownTries.get(c.id) ?? 0) < ODDIE_CALL_TRIES);
    const take: Array<{ call: LiveCall; name: string }> = [];
    for (const call of fresh) {
      if (take.length >= SCREENS_PER_PASS) break;
      const ch = chans.get(keyOf(call));
      if (!ch || !ch.matchCalls || !(await isLive(deps, call, now)) || (await notAGame(deps, call, now)) || (await screenBudgetSpent(now))) continue;
      // The last result may still be up: a call opened right after one is looked at a little later.
      if (!ownSoon.has(call.id)) ownSoon.set(call.id, await soonAfterResult(deps, call));
      if (ownSoon.get(call.id) && now - call.openedAt < ODDIE_CALL_AFTER_RESULT_MS) continue;
      take.push({ call, name: ch.name });
    }
    await Promise.all(take.map(({ call, name }) => ownCallOnce(deps, source, call, name, now)));
  } catch (e) {
    deps.log("screen: oddie's own call not made", { err: (e as Error).message.slice(0, 200) });
  }
}

/**
 * The calls settled so far that oddie's call can learn from
 * (src/live/oddieRecord.ts), or null: the store keeps none, ODDIE_RECORD is
 * off, or the store could not be read. Results that cannot be read never cost
 * the call: it is the reader's, as it saw the picture.
 */
async function pastOf(deps: LiveDeps, call: LiveCall, game: string | null): Promise<PastCall[] | null> {
  try {
    return await learningPast(deps, call, game);
  } catch (e) {
    deps.log("screen: oddie's record not read", { platform: call.platform, channel: call.channelId, id: call.id, err: (e as Error).message.slice(0, 200) });
    return null;
  }
}

/**
 * Everything oddie learns from for a call on this channel in this game: the
 * channel's own results, the calls oddie made in that game anywhere, and its
 * silent practice (src/live/practice.ts), on this channel and in that game.
 * Null when the store keeps none or ODDIE_RECORD is off; throws when it cannot
 * be read. A practice call's id starts with "p": never a room call's.
 */
export async function learningPast(deps: LiveDeps, where: { platform: Platform; channelId: string }, game: string | null): Promise<PastCall[] | null> {
  if (!deps.store.settledCalls || !recordOn()) return null;
  const channel = { platform: where.platform, channelId: where.channelId };
  const practice = deps.store.practiceCalls?.bind(deps.store);
  const [here, elsewhere, practiceHere, practiceElsewhere] = await Promise.all([
    deps.store.settledCalls({ limit: RECORD_READS_HERE, channel }),
    game ? deps.store.settledCalls({ limit: RECORD_READS_ELSEWHERE, ownOnly: true, game }) : Promise.resolve([]),
    practice ? practice({ limit: RECORD_READS_HERE, channel }) : Promise.resolve([]),
    practice && game ? practice({ limit: RECORD_READS_ELSEWHERE, game }) : Promise.resolve([]),
  ]);
  return [...here, ...elsewhere, ...practiceHere, ...practiceElsewhere];
}

/** One picture, one answer, weighed with what oddie learned, said in chat and kept with the call. */
async function ownCallOnce(deps: LiveDeps, source: NonNullable<LiveDeps["screen"]>, call: LiveCall, name: string, now: number): Promise<void> {
  ownTries.set(call.id, (ownTries.get(call.id) ?? 0) + 1);
  try {
    const jpeg = await source.grab(call.platform, call.channelId);
    if (!jpeg) return;
    const game = gameAt.get(keyOf(call))?.game ?? null;
    // CS2's round: the players alive are read off the same picture, beside the reader's call.
    const alive = source.alive && readsAlive(call.question, [name], game)
      ? source.alive(jpeg).catch((e) => { deps.log("screen: players alive not read", { id: call.id, err: (e as Error).message.slice(0, 200) }); return null; })
      : Promise.resolve(null);
    // The results are read while the reader looks: chat never waits on them.
    const [p, past, a] = await Promise.all([source.pick!(jpeg, call.question, name, game), pastOf(deps, call, game), alive]);
    // The reader has answered: it is never asked this call again, whatever it said.
    ownTries.set(call.id, ODDIE_CALL_TRIES);
    const read = p ? chanceOf(p.pick, p.sure) : null;
    const learned = p && past ? learnFor(call, [name], game, past, read!, { alive: a }) : null;
    const said = p ? oddieDecides(p, learned, past ? recordFor(call, [name], game, past) : null) : null;
    deps.log("screen pick", { platform: call.platform, channel: call.channelId, id: call.id, pick: p?.pick ?? null, sure: p?.sure ?? null, why: p?.why ?? null, full: p?.full ?? null,
      ...(a ? { alive: `${a.ours}v${a.theirs}` } : {}),
      learned: learned ? { chance: Math.round(learned.chance * 1000) / 1000, use: learned.use, rows: learned.rows, guard: learned.guard.calls } : null,
      said: said ? { pick: said.pick, sure: Math.round(said.sure * 1000) / 1000, why: said.why, turned: said.turned } : null });
    if (!p || !said) return;
    const kept = await oddieCalled(call, said.pick, said.why, deps,
      { sure: said.sure, full: p.full ?? null, model: p.model ?? null, game, read, learned: learned?.chance ?? null, alive: a });
    // The picture it went by is kept after the line is said: chat never waits on it.
    if (kept && deps.store.saveOddieFrame) {
      await deps.store.saveOddieFrame(call.id, jpeg).catch((e) => deps.log("oddie's frame not kept", { id: call.id, err: (e as Error).message.slice(0, 200) }));
    }
  } catch (e) {
    if (!(await readerOut(deps, e, now))) deps.log("screen: oddie's own call not made", { platform: call.platform, channel: call.channelId, id: call.id, err: (e as Error).message.slice(0, 200) });
  }
}

/**
 * THE LAST RESULT MAY STILL BE UP. 4 Nov, MW4 DMZ test on Kick: a summary
 * page stayed up 66 s, past the first minute's wait, and its last frames read
 * as a sure YES. A call opened soon after the channel's last result (the next
 * round of !call repeat, or a streamer's "next game?") so settles only after
 * the reader has seen the stream without a result on it.
 */
async function soonAfterResult(deps: LiveDeps, call: LiveCall): Promise<boolean> {
  const times = (await deps.store.settledTimes?.(call.platform, call.channelId, 3).catch(() => [] as number[])) ?? [];
  const last = times.find((t) => t <= call.openedAt);
  return last !== undefined && call.openedAt - last < SCREEN_LINGER_MS;
}

/*
 * EVERY MINUTE IT WATCHES IS KEPT (Lev, 30 Nov: "gitgide öğrenen ve iyileşen
 * ... gitgide kıymetli bir moat'a dönüşen bir data"). The screen reads an open
 * room call every few seconds to settle it. One of those looks a minute is
 * kept (src/store/live.ts keepMoment): the stream's category, what the reader
 * said of the picture, and the picture made smaller (ScreenSource.shrink).
 * When the call gets its result each kept look is a moment of a live stream
 * labeled by what happened next and how long after (labeledMoments): what the
 * next learning is trained and measured on, and what a new reader is tried on
 * before it makes a single call. Every stream connected adds to it, and no one
 * else has it. No model is asked anything more for it: the look was made to
 * settle the call. Keeping it never holds up or breaks the look.
 * ODDIE_MOMENTS=off keeps none.
 */
export const MOMENT_EVERY_MS = 60_000;
export const momentsOn = (): boolean => !/^(off|0|false|no)$/i.test(process.env.ODDIE_MOMENTS ?? "");

async function keepMomentOf(deps: LiveDeps, source: NonNullable<LiveDeps["screen"]>, call: LiveCall, jpeg: Buffer,
  read: { answer: string; sure: number; seen: string } | null, now: number): Promise<void> {
  if (!deps.store.keepMoment || !momentsOn()) return;
  const last = momentAt.get(call.id);
  if (last !== undefined && now - last < MOMENT_EVERY_MS) return;
  if (momentAt.size > 5_000) for (const [id, t] of momentAt) if (now - t > 3_600_000) momentAt.delete(id);
  momentAt.set(call.id, now);
  try {
    const pic = source.shrink ? await source.shrink(jpeg) : jpeg;
    await deps.store.keepMoment(call.id, now, { answer: read?.answer ?? null, sure: read?.sure ?? null, seen: read?.seen ?? null }, pic,
      gameAt.get(keyOf(call))?.game ?? null);
  } catch (e) {
    deps.log("screen: moment not kept", { platform: call.platform, channel: call.channelId, id: call.id, err: (e as Error).message.slice(0, 200) });
  }
}

/** One look at one call: true when it settled the call. */
async function lookOnce(deps: LiveDeps, source: NonNullable<LiveDeps["screen"]>, call: LiveCall, name: string, now: number): Promise<boolean> {
  const l = looks.get(call.id);
  if (!l) return false;
  try {
    // A sure answer nothing confirmed in time: the result went by.
    if (l.decided && now - l.decided.at > SCREEN_AGREE_MS) return giveUp(deps, call);
    const jpeg = await source.grab(call.platform, call.channelId);
    if (!jpeg) { l.nextAt = now + everyOf(call); return false; }
    // X hands the same picture again until it renews it: nothing new to read.
    if (call.platform === "x") {
      const pic = createHash("sha1").update(jpeg).digest("hex");
      if (pic === l.pic) { l.nextAt = now + everyOf(call); return false; }
      l.pic = pic;
    }
    const read = await source.ask(jpeg, call.question, name);
    l.gap = Math.max(l.gap, now - l.readAt); l.readAt = now;
    // A death call with its own length is never NO off the screen: only its end says that (watchScreens).
    const r = read && read.answer === "no" && deathWindowOf(call.question, name) !== null ? { ...read, answer: "unclear" as const } : read;
    deps.log("screen read", { platform: call.platform, channel: call.channelId, id: call.id, answer: r?.answer ?? null, sure: r?.sure ?? null, seen: r?.seen ?? null });
    await keepMomentOf(deps, source, call, jpeg, read, now);
    // An event call is settled on the event's own page, never on one game's
    // result, however sure the answer beside it (src/games/screen.ts).
    if (!r || r.answer === "unclear" || r.sure < SCREEN_SURE) { l.clear = true; l.nextAt = now + everyOf(call); return false; }
    if (isEvent(call) && r.screen !== "event") { l.nextAt = now + everyOf(call); return false; }
    // ...and a call on the whole game never on one round's banner.
    if (isGame(call) && roundNotMatch(call.question, r.seen)) {
      deps.log("screen: a round's result, not the game's", { platform: call.platform, channel: call.channelId, id: call.id, seen: r.seen });
      l.clear = true; l.nextAt = now + everyOf(call);
      return false;
    }
    if (!l.clear) {
      deps.log("screen: the last result may still be up", { platform: call.platform, channel: call.channelId, id: call.id, seen: r.seen });
      l.nextAt = now + everyOf(call); l.decided = null;
      return false;
    }
    let seen = r.seen;
    if (isEvent(call) || isStat(call)) {
      // ...and only where the strong model reads the same page the same way,
      // and a number off a round's result panel only where it reads the same
      // number into the same answer.
      const c = source.confirm ? await source.confirm(jpeg, call.question, name) : null;
      deps.log("screen confirm", { platform: call.platform, channel: call.channelId, id: call.id, answer: c?.answer ?? null, sure: c?.sure ?? null, screen: c?.screen ?? null, seen: c?.seen ?? null });
      if (!c || c.answer !== r.answer || c.sure < SCREEN_SURE || (isEvent(call) && c.screen !== "event")) { l.nextAt = now + everyOf(call); return false; }
      seen = c.seen || r.seen;
    }
    if (l.decided) {
      // Two sure answers that disagree: the screen cannot say, the mods can.
      if (l.decided.answer !== r.answer) return giveUp(deps, call);
      looks.delete(call.id);
      return settleOnScreen(call, r.answer, seen || l.decided.seen, deps, jpeg);
    }
    // The first sure answer: the frames beside it, where the stream has them...
    if (isGame(call)) {
      const beside = source.near ? await source.near(jpeg).catch(() => [] as Buffer[]) : [];
      for (const pic of beside) {
        const n = await source.ask(pic, call.question, name);
        deps.log("screen read", { platform: call.platform, channel: call.channelId, id: call.id, near: true, answer: n?.answer ?? null, sure: n?.sure ?? null, seen: n?.seen ?? null });
        if (n && n.answer === r.answer && n.sure >= SCREEN_SURE && !roundNotMatch(call.question, n.seen)) {
          looks.delete(call.id);
          return settleOnScreen(call, r.answer, seen || n.seen, deps, jpeg);
        }
      }
      // ...or, where X's picture has none, the strong model reading the same
      // picture: a result up a few seconds may be gone by the next look.
      if (!beside.length && call.platform === "x" && source.confirm) {
        const c = await source.confirm(jpeg, call.question, name);
        deps.log("screen confirm", { platform: call.platform, channel: call.channelId, id: call.id, answer: c?.answer ?? null, sure: c?.sure ?? null, seen: c?.seen ?? null });
        if (c && c.answer === r.answer && c.sure >= SCREEN_SURE && !roundNotMatch(call.question, c.seen)) {
          looks.delete(call.id);
          return settleOnScreen(call, r.answer, seen || c.seen, deps, jpeg);
        }
      }
    }
    // ...and a look again while it may still be on screen.
    l.decided = { answer: r.answer, at: now, seen };
    l.nextAt = now + SCREEN_CONFIRM_MS;
    return false;
  } catch (e) {
    l.nextAt = now + everyOf(call);
    if (!(await readerOut(deps, e, now))) deps.log("screen: call not read", { platform: call.platform, channel: call.channelId, id: call.id, err: (e as Error).message.slice(0, 200) });
    return false;
  }
}
