/**
 * CS2 ROUNDS ODDIE WATCHED BEFORE ITS FIRST LIVE ONE (3 Dec 2026).
 *
 * In CS2's round (src/live/oddieLearn.ts readsAlive) oddie weighs the players
 * alive beside the reader's chance. What they are worth is learned from
 * results, and a stream gives a few calls a day: so it starts from recorded
 * rounds, kept here as the learning keeps its own calls, one moment each: when
 * it was, when the round ended and how, the reader's chance from the picture
 * alone (claude-haiku-5-5, the live prompt), the chance the learning gave it
 * then, and the players alive read off the scoreboard. No picture, no name.
 *
 * WHERE THEY COME FROM. 479 rounds from ten players' own Kick streams, 17 to
 * 29 Nov 2026 (~/oddie-outreach/2026-11-30-practice-5-cs2), a picture every
 * 20 s while each round was played, 1,653 in all (~/oddie-outreach/
 * 2026-12-03-cs2-durum): the reader asked of each as live, and the
 * scoreboard read for the players alive (on 1,385; a count past five is no
 * count). The learned chance on each is what this code made of it from the
 * moments before it alone, replayed in order (seed.mts, which wrote
 * cs2Rounds.data.ts and measured it: src/live/oddieLearn.ts MEASURED).
 *
 * They are read as other channels' calls on the same question: the latest
 * LEARN_ROWS_ALIVE of everything it learns from, and the guard weighs the two
 * guesses on the latest GUARD_CALLS of them, recorded or live. So a channel's
 * own rounds push them out of both as they come in, and what was learned on
 * them is used only while it keeps beating the reader on the latest ones.
 */
import { CS2_ROUNDS } from "./cs2Rounds.data.js";
import type { PastCall } from "./oddieRecord.js";

/** The question every recorded moment asks, as oddie's practice asks it (src/live/practice.ts ROUND_QUESTION). */
export const RECORDED_QUESTION = "will we win this round?";

const made = new Map<string, PastCall[]>();

/** The recorded moments as calls settled on another channel streaming `game`, oldest first. */
export function recordedRounds(game: string): PastCall[] {
  const key = game.trim().toLowerCase();
  let rows = made.get(key);
  if (!rows) {
    rows = CS2_ROUNDS.map(([openedAt, settledAt, rec, won, read, learned, ours, theirs], i): PastCall => ({
      id: `r${i + 1}`, platform: "kick", channelId: `recorded-${rec}`, name: null, slug: null, question: RECORDED_QUESTION,
      outcome: won === 1 ? "yes" : "no", openedAt, settledAt, matchId: null, oddie: null, sure: null, game, model: "claude-haiku-5-5",
      hadRecord: false, read, learned, alive: ours >= 0 && theirs >= 0 ? { ours, theirs } : null, yes: 0, no: 0,
    }));
    made.set(key, rows);
  }
  return rows;
}
