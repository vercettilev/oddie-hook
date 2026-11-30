/**
 * ODDIE LEARNS, GAME BY GAME (Lev, 30 Nov: "her oyunda daha iyi oluru
 * başarılı yapmak ve colosseum'a böyle gitmek istiyorum").
 *
 * Oddie's own call starts as the reader's: one picture, a side and how sure
 * (src/games/screen.ts pickScreen). Over it sits a small model, one for each
 * game and question, learned from the calls on that question in that game
 * that have their result (oddieRecord.ts sameQuestion): how far to trust the
 * reader's chance, this channel's history on the question, the game's, and
 * how the channel's previous call of it just came out (LAST_WITHIN_MS).
 * Nothing is trained ahead. Every game starts at the reader alone and moves
 * only as its own results come in, held back the more, the fewer they are.
 *
 * WHAT JUST HAPPENED (Lev, 30 Nov: "valorantta öğrenme işi gta 6'dan iyi
 * çalışmalıydı"). How often a question comes out yes says nothing where it is
 * half and half, as a Valorant round is. What does: on the recorded rounds a
 * team that won the round before won the next 68 % of the time, one that lost
 * it 37 % (217 rounds whose round before was read), and after a lost pistol
 * round 1 in 13. So the last result is something it can learn, for any
 * question: nothing says what it means; the results do.
 *
 * A GUARD. What it learned is used only where it has been the better guess on
 * the latest calls of that game and question (GUARD_CALLS of them, at least
 * GUARD_MIN, settled before this one opened), and better by more than luck
 * (GUARD_SURE standard errors). Each call keeps both chances, the reader's and
 * the learned one, whichever was said, so the two are always compared on the
 * same calls. Where the learned one has not proven better, oddie says what
 * the reader saw.
 *
 * WHAT CHAT HEARS. Oddie's line says what it went by. Where what it learned
 * turns the reader's side, the line says the count that turned it
 * (oddieRecord.ts recordWhy: "happened 2 of the last 10 times"); where no
 * count chat could hear backs the turn, the reader's call stands. The count
 * is made from the results, never written by a model.
 *
 * MEASURED (30 Nov, ~/oddie-outreach/2026-11-30-practice-3: replay.mts,
 * replay-output.txt). This file itself, replayed on the reader's saved answers
 * (claude-haiku-5-5, the picture alone) to recorded Kick streams, call by call
 * in the order they opened, each with only the reads it would have had live:
 *   GTA 6, "will he die in the next 15 minutes?" (1,096 moments, 6.4 % yes;
 *     the reader took a side on 1,070): the reader alone right 91.2 % (Brier
 *     0.136), what oddie says 93.2 % (0.079); it turned the reader's side 25
 *     times, rightly 23.
 *   Valorant, "will we win this round?" (398 rounds, 50.5 % yes; a side on
 *     390): 57.9 % both ways, the learned guess never used. With the last
 *     result to learn from, the learned guess alone would have been right on
 *     59.7 %, and 4 to 5 points over the reader in the second half of the
 *     rounds, but on 390 rounds across 7 streamers that is not more than luck,
 *     and the guard keeps the reader's call. It needs more rounds than these:
 *     every round played with a call adds one.
 * The first replay held the guard to "better on the latest calls" alone: it
 * let the learned guess in on 30 Valorant rounds and turned 2, both wrongly.
 * Hence GUARD_SURE.
 */
import type { Platform, Side } from "./calls.js";
import { recordWhy, sameQuestion, type OddieRecord, type PastCall } from "./oddieRecord.js";

/** It learns from the latest this many calls of the game and question with the reader's chance kept. */
export const LEARN_ROWS = 400;
/** The guard: how the two guesses did on the latest this many calls, and from how many it is believed. */
export const GUARD_CALLS = 60;
export const GUARD_MIN = 20;
/** ...and only where it was better by more than this many standard errors of the gain: by more than luck. */
export const GUARD_SURE = 2;
/** The channel's last result on the question counts only if it came in this soon before the call
 *  opened: the round just played, not last night's. */
export const LAST_WITHIN_MS = 20 * 60_000;
/** Where it starts: the reader's chance, as it is, and nothing else. */
const START = [0, 1, 0, 0, 0];
/** How hard it is held to the start, against the pull of the results: the fewer, the harder it holds. */
const HOLD = 2;

const clamp = (p: number) => Math.max(1e-4, Math.min(1 - 1e-4, p));
const logit = (p: number) => Math.log(clamp(p) / (1 - clamp(p)));
const sigmoid = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
const dot = (w: number[], x: number[]) => w.reduce((s, v, k) => s + v * x[k], 0);
const yes = (p: PastCall) => (p.outcome === "yes" ? 1 : 0);
const bySettled = (a: PastCall, b: PastCall) => a.settledAt - b.settledAt || Number(a.id) - Number(b.id);

/** The reader's chance that the answer is yes, from its side and how sure it said it was. */
export const chanceOf = (pick: Side, sure: number): number => (pick === "yes" ? sure : 1 - sure);

type At = { id: string; platform: Platform; channelId: string; openedAt: number };

/** What a call is weighed on: the reader's chance, and the yes share of the question on this
 *  channel and in the game, from what had settled when the call opened. Few results say little,
 *  so the game's share is held toward one half and the channel's toward the game's. As log-odds:
 *  [1, reader, channel, game], and last, how the channel's previous call of it came out if that
 *  was within LAST_WITHIN_MS: 1 yes, -1 no, 0 none. */
export function features(read: number, at: At, pool: PastCall[]): number[] {
  let yg = 0, ng = 0, yc = 0, nc = 0;
  let last: PastCall | null = null;
  for (const p of pool) {
    if (p.id === at.id || p.settledAt > at.openedAt) continue;
    yg += yes(p); ng++;
    if (p.platform === at.platform && p.channelId === at.channelId) {
      yc += yes(p); nc++;
      if (at.openedAt - p.settledAt <= LAST_WITHIN_MS && (!last || bySettled(p, last) > 0)) last = p;
    }
  }
  const game = (yg + 1) / (ng + 2);
  const channel = (yc + 2 * game) / (nc + 2);
  return [1, logit(read), logit(channel), logit(game), last ? (yes(last) ? 1 : -1) : 0];
}

/** a·x = b for a small square system (Gaussian elimination, largest pivot first). */
function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = c + 1; r < n; r++) {
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = m[r][n];
    for (let k = r + 1; k < n; k++) s -= m[r][k] * x[k];
    x[r] = s / m[r][r];
  }
  return x;
}

/**
 * A logistic fit held toward START (the reader alone): the weights that best
 * explain the results, less HOLD/2 times their squared distance from the
 * start. Newton steps, each halved until it lowers that: it settles the same
 * way on one result as on four hundred (plain gradient steps swung to a sure
 * YES on a single NO, 30 Nov).
 */
function fit(rows: Array<{ x: number[]; y: number }>): number[] {
  let w = [...START];
  if (!rows.length) return w;
  const cost = (v: number[]) => rows.reduce((s, { x, y }) => { const z = dot(v, x); return s + Math.max(z, 0) + Math.log1p(Math.exp(-Math.abs(z))) - y * z; }, 0)
    + (HOLD / 2) * v.reduce((s, vk, k) => s + (vk - START[k]) ** 2, 0);
  for (let it = 0; it < 30; it++) {
    const g = w.map((v, k) => HOLD * (v - START[k]));
    const hess = w.map((_, i) => w.map((__, j) => (i === j ? HOLD : 0)));
    for (const { x, y } of rows) {
      const p = sigmoid(dot(w, x));
      for (let i = 0; i < w.length; i++) {
        g[i] += (p - y) * x[i];
        for (let j = 0; j < w.length; j++) hess[i][j] += p * (1 - p) * x[i] * x[j];
      }
    }
    const d = solve(hess, g);
    const now = cost(w);
    let t = 1;
    while (t > 1e-6 && cost(w.map((v, k) => v - t * d[k])) > now - 1e-4 * t * dot(g, d)) t /= 2;
    w = w.map((v, k) => v - t * d[k]);
    if (t * Math.max(...d.map(Math.abs)) < 1e-9) break;
  }
  return w;
}

export interface Learned {
  /** What it makes of this call: the chance the answer is yes. */
  chance: number;
  /** Whether it has been the better guess lately, so it is the one oddie goes by. */
  use: boolean;
  /** How many calls it learned from. */
  rows: number;
  /** How the two guesses did on the latest calls (Brier: mean squared gap to what happened, lower is better). */
  guard: { calls: number; reader: number; learned: number };
}

/**
 * What oddie learned says to a call that just opened, from the reader's
 * chance on it (`read`) and the calls settled before it (`past`, in any
 * order; the same reads as the record). Null when the question has no words
 * to match.
 */
export function learnFor(call: At & { question: string }, names: Array<string | null | undefined>, game: string | null, past: PastCall[], read: number): Learned | null {
  const same = sameQuestion(call, names, game, past);
  if (!same) return null;
  const pool = [...same.here, ...same.others];
  const taught = pool.filter((p) => p.read !== null).sort(bySettled).slice(-LEARN_ROWS);
  const w = fit(taught.map((p) => ({ x: features(p.read!, p, pool), y: yes(p) })));
  const chance = sigmoid(dot(w, features(read, call, pool)));
  const judged = pool.filter((p) => p.read !== null && p.learned !== null).sort(bySettled).slice(-GUARD_CALLS);
  const n = judged.length;
  const brier = (f: (p: PastCall) => number) => judged.reduce((s, p) => s + (f(p) - yes(p)) ** 2, 0) / Math.max(1, n);
  const guard = { calls: n, reader: brier((p) => p.read!), learned: brier((p) => p.learned!) };
  // Better by more than luck: the gain per call, against GUARD_SURE standard errors of it.
  const gain = judged.map((p) => (p.read! - yes(p)) ** 2 - (p.learned! - yes(p)) ** 2);
  const mean = gain.reduce((s, d) => s + d, 0) / Math.max(1, n);
  const spread = Math.sqrt(gain.reduce((s, d) => s + (d - mean) ** 2, 0) / Math.max(1, n - 1));
  const use = n >= GUARD_MIN && mean > 0 && mean > (GUARD_SURE * spread) / Math.sqrt(n);
  return { chance, use, rows: taught.length, guard };
}

export interface Decided { pick: Side; sure: number; why: string; turned: boolean }

/**
 * What oddie says: the reader's call, or where what it learned has proven
 * itself, the learned chance; and where that turns the reader's side, the
 * count that turned it as the reason. A turn no count chat could hear backs
 * is not made.
 */
export function oddieDecides(reader: { pick: Side; sure: number; why: string }, learned: Learned | null, record: OddieRecord | null): Decided {
  const own: Decided = { pick: reader.pick, sure: reader.sure, why: reader.why, turned: false };
  if (!learned?.use) return own;
  const c = learned.chance;
  const pick: Side = c > 0.5 ? "yes" : c < 0.5 ? "no" : reader.pick;
  const sure = Math.max(c, 1 - c);
  if (pick === reader.pick) return { ...own, sure };
  const count = recordWhy(record, pick);
  return count ? { pick, sure, why: count, turned: true } : own;
}
