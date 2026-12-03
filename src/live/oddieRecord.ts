/**
 * ODDIE'S RECORD GOES INTO ITS NEXT CALL (Lev, 29 Nov: "Oddie her tahminden
 * veri toplar ve gitgide daha accurate tahminlerde bulunur ... iddianın
 * tamamını gerçekleştirelim en iyi şekilde").
 *
 * Until 29 Nov oddie's own call (src/games/screen.ts pickScreen) was made
 * from one picture and nothing else. Its side and the result were kept on the
 * call and never read again: the twentieth call on a channel started from
 * nothing, as the first had. This file is the reading. Every call oddie has
 * settled is a result, and the next call reads the ones that ask its
 * question (sameQuestion):
 *
 *   - the same question on this channel, in order, with oddie's own call on
 *     each;
 *   - the same question on other channels streaming the same game.
 *
 * WHY THESE TWO. How a question came out the last ten times on the same
 * stream is what a regular in chat goes by ("he died in four of the last
 * five"), and no single picture shows it. Other channels on the same game say
 * how the question tends to go before this channel has a history of its own.
 *
 * THE SAME QUESTION is the same words once the streamer is taken out of them
 * (questionKey): "will I die in the next 15 minutes?" from the streamer and
 * "will Nova die in the next 15 minutes?" from a mod are one question, on
 * Nova's channel and on anybody's. Numbers stay: fifteen minutes is not
 * thirty. Nothing looser than that is called the same here.
 *
 * ONLY WHAT WAS SETTLED BEFORE THE CALL OPENED, and only room calls: a price,
 * a viewer count and a match oddie opened are answered off the stream, and
 * oddie makes no call on them. A call in a different game on the same channel
 * is not the same question where both games are known.
 *
 * WHAT CHAT MAY HEAR OF IT (recordWhy). Oddie's line says what it went by.
 * Where what oddie learned turns the reader's side (src/live/oddieLearn.ts),
 * and the record has enough results that agree with the new side, the line
 * says the count instead of the picture: "oddie says YES: happened 4 of the
 * last 5 times". The count is made here, from the results, never written by
 * the model.
 *
 * MEASURED (30 Nov, recorded streams, ~/oddie-outreach/2026-11-30-practice*).
 * Handed to the reader beside the picture, the record helped where results
 * lean one way and hurt where they do not (src/games/screen.ts pickPrompt),
 * so the reader is no longer handed it. It is read by the learning layer
 * instead, which uses it only where it has proven the better guess, and it
 * gives chat its count. ODDIE_RECORD=off on Railway turns both off: oddie
 * says what the reader saw. Everything is still kept with each call.
 */
import { deathWindowOf } from "../games/screen.js";
import { isRoomCall, type Platform, type Side } from "./calls.js";

/** A call with its result, as the record reads it (src/store/live.ts settledCalls). */
export interface PastCall {
  id: string;
  platform: Platform;
  channelId: string;
  /** The channel as its streamer is called, and its handle: both are the streamer in a question. */
  name: string | null;
  slug: string | null;
  question: string;
  outcome: Side;
  openedAt: number;
  settledAt: number;
  /** A match oddie opened itself: no part of the record. */
  matchId: string | null;
  /** Oddie's own call on it, how sure oddie was of it, the stream's category then, and the model that read the picture. */
  oddie: Side | null;
  sure: number | null;
  game: string | null;
  model: string | null;
  /** Whether the reader was handed a record with the picture (29-30 Nov only): the two kinds are scored apart. */
  hadRecord: boolean;
  /** The reader's own chance that the answer is yes, from the picture alone, and what the
   *  learning layer made of it (src/live/oddieLearn.ts), whichever oddie said. Null on calls
   *  made before either was kept, and the learned one where the layer was off. */
  read: number | null;
  learned: number | null;
  /** CS2's round: the players alive on each side in the picture oddie called on, where they were
   *  read (src/live/oddieLearn.ts readsAlive). Absent or null anywhere else. */
  alive?: Alive | null;
  /** The room's answers. */
  yes: number;
  no: number;
}

/** Players still alive on each side, the streamer's own side first, as the scoreboard showed them. */
export interface Alive { ours: number; theirs: number }

export interface OddieRecord {
  /** The same question on this channel, oldest first: at most RECORD_HERE_MAX, the latest. */
  here: Array<{ outcome: Side; oddie: Side | null }>;
  /** The same question on other channels streaming the same game, or null where there is none. */
  elsewhere: { yes: number; no: number } | null;
}

/** The same question on this channel: its last this many results. */
export const RECORD_HERE_MAX = 10;
/** ...and on other channels, the latest this many. */
export const RECORD_ELSEWHERE_MAX = 50;
/** Chat hears a count only from this many results on the channel... */
export const RECORD_SAY_MIN = 3;
/** ...or this many on other channels. */
export const RECORD_SAY_ELSEWHERE_MIN = 5;
/** How many settled calls the record is read from, newest first: the channel's own, and the
 *  calls oddie made a call on in every channel (only those carry the game they were on). A
 *  channel's own results are read apart so another channel's hundred price calls a week never
 *  push them out of the read. */
export const RECORD_READS_HERE = 200;
export const RECORD_READS_ELSEWHERE = 400;

const fold =(s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** Words that are in many names and name nobody. */
const NOT_A_NAME = /^(?:the|who|will|can|this|that|chat|and|for|not|win|die|get|out|one|all)$/;

/** Is this word of a question the streamer: "I", "me", "we", or a word of one of the channel's names. */
function isStreamer(word: string, names: string[]): boolean {
  if (/^(?:i|me|we)$/.test(word)) return true;
  if (word.length < 3 || NOT_A_NAME.test(word)) return false;
  return names.some((n) => n.length >= 3 && (n.includes(word) || word.includes(n)));
}

/** The streamer's side winning a round, or the match, however a mod words it
 *  ("will we win this round", "do we take the round", "will I win the game"):
 *  one question each, so oddie's practice on the same stream (src/live/practice.ts
 *  asks "will we win this round?" and "will we win this match?") is the same
 *  question as the room's. */
const WIN_ROUND = /^(?:will|can|do|does) @ (?:win|take) (?:(?:this|the|next|that) ){0,2}round$/;
const WIN_MATCH = /^(?:will|can|do|does) @ (?:win|take) (?:(?:this|the|next|that) ){0,2}(?:match|game|map)$/;

/**
 * The question with the streamer taken out, so the same question reads the
 * same whoever asked it and on whichever channel. A death call with its own
 * length about the streamer is one question however it is worded ("in the
 * next 15 min", "within 15 minutes"), and so is winning a round or the match.
 */
export function questionKey(question: string, names: Array<string | null | undefined>): string {
  const own = names.map((n) => (n ?? "").trim()).filter(Boolean);
  for (const n of own) {
    const minutes = deathWindowOf(question, n);
    if (minutes !== null) return `@ die in ${minutes} min`;
  }
  const folded = own.map(fold).filter(Boolean);
  const words = question.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => (isStreamer(w, folded) ? "@" : w));
  // "Isaac Beast" and "IsaacBeast" are one streamer, once.
  const key = words.filter((w, i) => w !== "@" || words[i - 1] !== "@").join(" ");
  return WIN_ROUND.test(key) ? "@ win round" : WIN_MATCH.test(key) ? "@ win match" : key;
}

export const sameGame = (a: string | null, b: string | null) => a !== null && b !== null && a.trim().toLowerCase() === b.trim().toLowerCase();

type OpenCall = { id: string; platform: Platform; channelId: string; question: string; openedAt: number };
const oldestFirst = (a: PastCall, b: PastCall) => a.settledAt - b.settledAt || Number(a.id) - Number(b.id);

/** Room calls settled before this one opened, each once: the two reads overlap on the channel's own calls. */
function settledBefore(call: OpenCall, past: PastCall[]): PastCall[] {
  const seen = new Set<string>();
  return past.filter((p) => p.id !== call.id && p.settledAt <= call.openedAt && isRoomCall(p) && !seen.has(p.id) && Boolean(seen.add(p.id)));
}

/**
 * The calls that asked this call's question, settled before it opened, oldest
 * first: on this channel (the same words about another game are another
 * question, where both games are known), and where the game is known, on
 * other channels streaming it. Null when the question has no words to match.
 * What the record counts (recordFor) and what oddie learns from
 * (src/live/oddieLearn.ts).
 */
export function sameQuestion(call: OpenCall, names: Array<string | null | undefined>, game: string | null, past: PastCall[]): { here: PastCall[]; others: PastCall[] } | null {
  const key = questionKey(call.question, names);
  if (!key) return null;
  const before = settledBefore(call, past);
  const mine = (p: PastCall) => p.platform === call.platform && p.channelId === call.channelId;
  const here = before
    .filter((p) => mine(p) && questionKey(p.question, names) === key && (game === null || p.game === null || sameGame(p.game, game)))
    .sort(oldestFirst);
  const others = game === null ? [] : before
    .filter((p) => !mine(p) && sameGame(p.game, game) && questionKey(p.question, [p.name, p.slug]) === key)
    .sort(oldestFirst);
  return { here, others };
}

/**
 * What the record says to a call that just opened, or null when it says
 * nothing. `names`: the channel's name and handle. `game`: the stream's
 * category, where the platform names one. `past`: settled calls, in any order.
 */
export function recordFor(call: OpenCall, names: Array<string | null | undefined>, game: string | null, past: PastCall[]): OddieRecord | null {
  const same = sameQuestion(call, names, game, past);
  if (!same) return null;
  const here = same.here.slice(-RECORD_HERE_MAX).map((p) => ({ outcome: p.outcome, oddie: p.oddie }));
  const others = same.others.slice(-RECORD_ELSEWHERE_MAX);
  const elsewhere = others.length ? { yes: others.filter((p) => p.outcome === "yes").length, no: others.filter((p) => p.outcome === "no").length } : null;
  return here.length || elsewhere ? { here, elsewhere } : null;
}

/**
 * The count chat hears when the record turned oddie's side, or "" when the
 * record has too few results or most of them went the other way: then the
 * side is not turned, and the line says what the reader saw in the picture,
 * as ever (src/live/oddieLearn.ts oddieDecides). Always how often it
 * happened, whichever side oddie took: "happened 1 of the last 6 times"
 * under a NO reads as it should.
 */
export function recordWhy(r: OddieRecord | null, pick: Side): string {
  if (!r) return "";
  const agrees = (yes: number, n: number) => (pick === "yes" ? yes * 2 > n : yes * 2 < n);
  const n = r.here.length;
  const yes = r.here.filter((x) => x.outcome === "yes").length;
  if (n >= RECORD_SAY_MIN && agrees(yes, n)) return `happened ${yes} of the last ${n} times`;
  const e = r.elsewhere;
  const en = e ? e.yes + e.no : 0;
  if (e && en >= RECORD_SAY_ELSEWHERE_MIN && agrees(e.yes, en)) return `happened ${e.yes} of ${en} times on other streams`;
  return "";
}

/** ODDIE_RECORD=off on Railway: no record is read, nothing is learned, and oddie says what the reader
 *  saw in the picture. What is kept with each call stays kept. */
export const recordOn = (): boolean => !/^(off|0|false|no)$/i.test(process.env.ODDIE_RECORD ?? "");

export interface OddieScore {
  /** Calls oddie made a call of its own on that have their result, and how many it called right. */
  calls: number;
  right: number;
  /** The same, apart: calls whose reader was handed a record with the picture (29-30 Nov), and the rest. */
  withRecord: { calls: number; right: number };
  pictureOnly: { calls: number; right: number };
  /** By how sure the reader said it was: a reader that says 0.8 should be right about 8 times in 10. */
  bySure: Array<{ from: number; to: number; calls: number; right: number }>;
  /** Where the room took a side too (more answers one way than the other): who was right more often. */
  againstChat: { calls: number; oddieRight: number; chatRight: number };
  /** Calls with the reader's own chance kept beside what oddie said (src/live/oddieLearn.ts): how
   *  often each was right, how far off each was (Brier: the mean squared gap between the chance
   *  and what happened, lower is better), and how often what oddie learned turned the reader's
   *  side, and how often that turn was right. */
  learning: { calls: number; readerRight: number; right: number; readerBrier: number; brier: number; turned: number; turnedRight: number };
}

/** How oddie's own calls have done so far (scripts/peek-oddie.ts). */
export function oddieScore(past: PastCall[]): OddieScore {
  const made = past.filter((p) => p.oddie !== null);
  const count = (rows: PastCall[]) => ({ calls: rows.length, right: rows.filter((p) => p.oddie === p.outcome).length });
  const edges = [0.5, 0.6, 0.7, 0.8, 0.9];
  const bySure = edges.map((from, i) => {
    const to = edges[i + 1] ?? 1;
    const rows = made.filter((p) => p.sure !== null && p.sure >= from && (i === edges.length - 1 ? p.sure <= to : p.sure < to));
    return { from, to, ...count(rows) };
  });
  const sided = made.filter((p) => p.yes !== p.no);
  const learnt = made.filter(learntCall);
  const turned = learnt.filter((p) => readSide(p) !== p.oddie);
  return {
    ...count(made),
    withRecord: count(made.filter((p) => p.hadRecord)),
    pictureOnly: count(made.filter((p) => !p.hadRecord)),
    bySure,
    againstChat: { calls: sided.length, oddieRight: sided.filter((p) => p.oddie === p.outcome).length,
      chatRight: sided.filter((p) => (p.yes > p.no ? "yes" : "no") === p.outcome).length },
    learning: { ...beside(learnt), turned: turned.length, turnedRight: turned.filter((p) => p.oddie === p.outcome).length },
  };
}

// The reader's own call beside what oddie said, on calls that kept both (since 30 Nov). The reader's
// side is where its chance leans; at an even chance, it is taken to be oddie's.
const learntCall = (p: PastCall) => p.oddie !== null && p.read !== null && p.sure !== null;
const yesOf = (p: PastCall) => (p.outcome === "yes" ? 1 : 0);
const readSide = (p: PastCall) => (p.read! > 0.5 ? "yes" : p.read! < 0.5 ? "no" : p.oddie);
const saidChance = (p: PastCall) => (p.oddie === "yes" ? p.sure! : 1 - p.sure!);
function beside(rows: PastCall[]): { calls: number; readerRight: number; right: number; readerBrier: number; brier: number } {
  const mean = (f: (p: PastCall) => number) => (rows.length ? rows.reduce((s, p) => s + f(p), 0) / rows.length : 0);
  return {
    calls: rows.length, readerRight: rows.filter((p) => readSide(p) === p.outcome).length, right: rows.filter((p) => p.oddie === p.outcome).length,
    readerBrier: mean((p) => (p.read! - yesOf(p)) ** 2), brier: mean((p) => (saidChance(p) - yesOf(p)) ** 2),
  };
}

/** One run of a game's calls on the learning curve. */
export interface CurveRun { from: number; to: number; calls: number; readerRight: number; right: number; readerBrier: number; brier: number }

/**
 * THE LEARNING, SHOWN (Lev, 30 Nov: "gitgide precise"). Oddie's calls in each
 * game that kept the reader's own chance, oldest first, in runs of `size`: how
 * often the reader alone and oddie were right, and how far off each was
 * (Brier: lower is better). Where there is something to learn, oddie's line
 * pulls away from the reader's run by run; where there is not, the two stay
 * together. Games by how many calls they have, most first; a stream with no
 * category is "no category".
 */
export function learningCurve(past: PastCall[], size = 25): Array<{ game: string; runs: CurveRun[] }> {
  const by = new Map<string, { game: string; rows: PastCall[] }>();
  for (const p of past.filter(learntCall)) {
    const key = (p.game ?? "").trim().toLowerCase();
    const g = by.get(key) ?? { game: p.game?.trim() || "no category", rows: [] };
    g.rows.push(p);
    by.set(key, g);
  }
  const step = Math.max(1, Math.floor(size));
  return [...by.values()]
    .map(({ game, rows }) => {
      rows.sort((a, b) => a.openedAt - b.openedAt || Number(a.id) - Number(b.id));
      const runs: CurveRun[] = [];
      for (let i = 0; i < rows.length; i += step) {
        const run = rows.slice(i, i + step);
        runs.push({ from: run[0].openedAt, to: run[run.length - 1].openedAt, ...beside(run) });
      }
      return { game, runs };
    })
    .sort((a, b) => b.runs.reduce((s, r) => s + r.calls, 0) - a.runs.reduce((s, r) => s + r.calls, 0));
}
