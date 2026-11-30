/**
 * ODDIE'S RECORD GOES INTO ITS NEXT CALL (Lev, 29 Nov: "Oddie her tahminden
 * veri toplar ve gitgide daha accurate tahminlerde bulunur ... iddianın
 * tamamını gerçekleştirelim en iyi şekilde").
 *
 * Until now oddie's own call (src/games/screen.ts pickScreen) was made from
 * one picture and nothing else. Its side and the result were kept on the call
 * and never read again: the twentieth call on a channel started from nothing,
 * as the first had. This file is the reading. Every call oddie has settled is
 * a result, and the next call is handed the ones that speak to it:
 *
 *   - the same question on this channel, the last few times, in order, with
 *     how oddie's own call did on them;
 *   - the same question on other channels streaming the same game, counted;
 *   - the channel's other calls lately, each with how it came out.
 *
 * WHY THESE THREE. How a question came out the last ten times on the same
 * stream is what a regular in chat goes by ("he died in four of the last
 * five"), and no single picture shows it. Other channels on the same game say
 * how the question tends to go before this channel has a history of its own.
 * The channel's other results are the stream's form: the reader weighs how
 * near each is to the question itself.
 *
 * THE SAME QUESTION is the same words once the streamer is taken out of them
 * (questionKey): "will I die in the next 15 minutes?" from the streamer and
 * "will Nova die in the next 15 minutes?" from a mod are one question, on
 * Nova's channel and on anybody's. Numbers stay: fifteen minutes is not
 * thirty. Nothing looser than that is called the same here. A question worded
 * another way is in the channel's other calls, quoted, for the reader to
 * judge.
 *
 * ONLY WHAT WAS SETTLED BEFORE THE CALL OPENED, and only room calls: a price,
 * a viewer count and a match oddie opened are answered off the stream, and
 * oddie makes no call on them. A call in a different game on the same channel
 * is not the same question where both games are known.
 *
 * WHAT CHAT MAY HEAR OF IT (recordWhy). Oddie's line says what it went by.
 * Where the reader says the record decided its side, and the record has
 * enough results that agree with that side, the line says the count instead
 * of the picture: "oddie says YES: happened 4 of the last 5 times". The count
 * is made here, from the results, never written by the model.
 *
 * NOT MEASURED YET. Whether the record makes oddie's call right more often is
 * not known: when this was written oddie had made one call of its own on a
 * live stream. What each call was handed is kept with it (the picture, how
 * sure the reader was, its model, the record as text), so the same moments
 * can be asked again with and without it. ODDIE_RECORD=off on Railway hands
 * the reader the picture alone, as before; everything is still kept.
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
  /** Oddie's own call on it, how sure the reader said it was, the stream's category then, and the model that made it. */
  oddie: Side | null;
  sure: number | null;
  game: string | null;
  model: string | null;
  /** Whether oddie's call was handed a record: the two kinds are scored apart. */
  hadRecord: boolean;
  /** The room's answers. */
  yes: number;
  no: number;
}

export interface OddieRecord {
  /** The same question on this channel, oldest first: at most RECORD_HERE_MAX, the latest. */
  here: Array<{ outcome: Side; oddie: Side | null }>;
  /** The same question on other channels streaming the same game, or null where there is none. */
  elsewhere: { yes: number; no: number } | null;
  /** The channel's other calls lately, newest first. */
  lately: Array<{ question: string; outcome: Side; daysAgo: number }>;
}

/** The same question on this channel: its last this many results. */
export const RECORD_HERE_MAX = 10;
/** ...and on other channels, the latest this many. */
export const RECORD_ELSEWHERE_MAX = 50;
/** The channel's other calls: this many, no older than RECORD_LATELY_DAYS. */
export const RECORD_LATELY_MAX = 5;
export const RECORD_LATELY_DAYS = 30;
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

const DAY_MS = 24 * 60 * 60_000;
const fold = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** Words that are in many names and name nobody. */
const NOT_A_NAME = /^(?:the|who|will|can|this|that|chat|and|for|not|win|die|get|out|one|all)$/;

/** Is this word of a question the streamer: "I", "me", "we", or a word of one of the channel's names. */
function isStreamer(word: string, names: string[]): boolean {
  if (/^(?:i|me|we)$/.test(word)) return true;
  if (word.length < 3 || NOT_A_NAME.test(word)) return false;
  return names.some((n) => n.length >= 3 && (n.includes(word) || word.includes(n)));
}

/**
 * The question with the streamer taken out, so the same question reads the
 * same whoever asked it and on whichever channel. A death call with its own
 * length about the streamer is one question however it is worded ("in the
 * next 15 min", "within 15 minutes").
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
  return words.filter((w, i) => w !== "@" || words[i - 1] !== "@").join(" ");
}

const sameGame = (a: string | null, b: string | null) => a !== null && b !== null && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * What the record says to a call that just opened, or null when it says
 * nothing. `names`: the channel's name and handle. `game`: the stream's
 * category, where the platform names one. `past`: settled calls, in any order.
 */
export function recordFor(call: { id: string; platform: Platform; channelId: string; question: string; openedAt: number },
  names: Array<string | null | undefined>, game: string | null, past: PastCall[]): OddieRecord | null {
  const key = questionKey(call.question, names);
  if (!key) return null;
  // The two reads overlap on the channel's own calls: each call counts once.
  const seen = new Set<string>();
  const before = past.filter((p) => p.id !== call.id && p.settledAt <= call.openedAt && isRoomCall(p) && !seen.has(p.id) && Boolean(seen.add(p.id)));
  const mine = before.filter((p) => p.platform === call.platform && p.channelId === call.channelId);
  const oldestFirst = (a: PastCall, b: PastCall) => a.settledAt - b.settledAt || Number(a.id) - Number(b.id);
  const here = mine
    // The same words about another game are another question, where both games are known.
    .filter((p) => questionKey(p.question, names) === key && (game === null || p.game === null || sameGame(p.game, game)))
    .sort(oldestFirst).slice(-RECORD_HERE_MAX)
    .map((p) => ({ outcome: p.outcome, oddie: p.oddie }));
  const others = game === null ? [] : before
    .filter((p) => !(p.platform === call.platform && p.channelId === call.channelId) && sameGame(p.game, game)
      && questionKey(p.question, [p.name, p.slug]) === key)
    .sort(oldestFirst).slice(-RECORD_ELSEWHERE_MAX);
  const elsewhere = others.length ? { yes: others.filter((p) => p.outcome === "yes").length, no: others.filter((p) => p.outcome === "no").length } : null;
  const lately = mine
    .filter((p) => questionKey(p.question, names) !== key && call.openedAt - p.settledAt <= RECORD_LATELY_DAYS * DAY_MS)
    .sort((a, b) => oldestFirst(b, a)).slice(0, RECORD_LATELY_MAX)
    .map((p) => ({ question: p.question, outcome: p.outcome, daysAgo: Math.floor((call.openedAt - p.settledAt) / DAY_MS) }));
  return here.length || elsewhere || lately.length ? { here, elsewhere, lately } : null;
}

const quoted = (q: string) => JSON.stringify(q.replace(/\s+/g, " ").trim().slice(0, 90));
const ago = (days: number) => (days <= 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`);

/** The record as the reader is handed it (src/games/screen.ts pickPrompt): one line a kind, in plain words. */
export function recordText(r: OddieRecord, game: string | null): string {
  const lines: string[] = [];
  if (r.here.length) {
    const n = r.here.length;
    const made = r.here.filter((x) => x.oddie !== null);
    const right = made.filter((x) => x.oddie === x.outcome).length;
    const own = made.length ? ` Your own call was right on ${right} of ${made.length}.` : "";
    lines.push(n === 1
      ? `- This same question on this channel, asked once before: ${r.here[0].outcome}.${own}`
      : `- This same question on this channel, the last ${n} times, oldest first: ${r.here.map((x) => x.outcome).join(", ")}.${own}`);
  }
  if (r.elsewhere) {
    const n = r.elsewhere.yes + r.elsewhere.no;
    lines.push(`- This same question on other channels${game ? ` streaming ${JSON.stringify(game)}` : ""}: yes ${r.elsewhere.yes} of ${n} time${n === 1 ? "" : "s"}.`);
  }
  if (r.lately.length) {
    lines.push(`- Other calls on this channel lately: ${r.lately.map((x) => `${quoted(x.question)} ${x.outcome}, ${ago(x.daysAgo)}`).join("; ")}.`);
  }
  return lines.join("\n");
}

/**
 * The count chat hears when the record decided oddie's side, or "" when the
 * record has too few results or most of them went the other way: then the
 * line says what the reader saw in the picture, as ever. Always how often it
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

/** ODDIE_RECORD=off on Railway: the reader gets the picture alone. What is kept with each call stays kept. */
export const recordOn = (): boolean => !/^(off|0|false|no)$/i.test(process.env.ODDIE_RECORD ?? "");

export interface OddieScore {
  /** Calls oddie made a call of its own on that have their result, and how many it called right. */
  calls: number;
  right: number;
  /** The same, apart: calls made with a record in hand, and from the picture alone. */
  withRecord: { calls: number; right: number };
  pictureOnly: { calls: number; right: number };
  /** By how sure the reader said it was: a reader that says 0.8 should be right about 8 times in 10. */
  bySure: Array<{ from: number; to: number; calls: number; right: number }>;
  /** Where the room took a side too (more answers one way than the other): who was right more often. */
  againstChat: { calls: number; oddieRight: number; chatRight: number };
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
  return {
    ...count(made),
    withRecord: count(made.filter((p) => p.hadRecord)),
    pictureOnly: count(made.filter((p) => !p.hadRecord)),
    bySure,
    againstChat: { calls: sided.length, oddieRight: sided.filter((p) => p.oddie === p.outcome).length,
      chatRight: sided.filter((p) => (p.yes > p.no ? "yes" : "no") === p.outcome).length },
  };
}
