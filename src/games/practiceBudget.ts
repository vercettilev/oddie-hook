/**
 * THE DAY'S PRACTICE BUDGET (Lev, 1 Dec: "hepsinde önerdiğin şekilde
 * ilerleyelim", the cap proposed with the design: one dollar a day). Oddie's
 * silent practice on connected streams (src/live/practice.ts) pays for its
 * own looks: the score it reads, the call it makes on each round or window,
 * the death screens it checks. Past PRACTICE_DAILY_USD (default 1) in a UTC
 * day it reads nothing until the next one, and says so once in the log.
 *
 * Kept apart from the screen's budget (src/games/screenBudget.ts): practice
 * never eats what the live calls may spend, and it stops too when that one is
 * used, so a live call always comes first. Counted from each answer's own
 * usage at the model's list price (costOf), kept in bot_state like the
 * screen's, so a deploy does not hand the day a fresh budget.
 */
import { costOf, type ScreenBudgetConfig, type Usage } from "./screenBudget.js";

export const PRACTICE_DAILY_USD_DEFAULT = 1;
/** The day's cap, US$: PRACTICE_DAILY_USD on Railway, or 1. */
export function practiceDailyUsd(): number {
  const n = Number(process.env.PRACTICE_DAILY_USD ?? PRACTICE_DAILY_USD_DEFAULT);
  return Number.isFinite(n) && n > 0 ? n : PRACTICE_DAILY_USD_DEFAULT;
}

const SAVE_EVERY_MS = 15_000;
const keyOf = (day: string) => `practice_spend:${day}`;
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

let cfg: Pick<ScreenBudgetConfig, "get" | "set" | "log"> = {};
let s = { day: "", base: 0, delta: 0, said: false, loaded: false, savedAt: 0 };

/** Wired at boot (src/server.ts): where the day's spend is kept. */
export function configurePracticeBudget(c: Pick<ScreenBudgetConfig, "get" | "set" | "log">): void { cfg = c; }
/** Test seam: a new process, with the same store. */
export function _resetPracticeBudget(): void { s = { day: "", base: 0, delta: 0, said: false, loaded: false, savedAt: 0 }; }

function roll(now: number): void {
  const day = dayOf(now);
  if (s.day !== day) s = { day, base: 0, delta: 0, said: false, loaded: false, savedAt: 0 };
}

async function load(): Promise<void> {
  if (s.loaded) return;
  s.loaded = true;
  const raw = cfg.get ? await cfg.get(keyOf(s.day)).catch(() => null) : null;
  if (!raw) return;
  try {
    const v = JSON.parse(raw) as { usd?: number; said?: boolean };
    if (Number.isFinite(v.usd) && (v.usd as number) > 0) s.base = v.usd as number;
    if (v.said) s.said = true;
  } catch { /* a row that does not read is a fresh day */ }
}

async function save(now: number): Promise<void> {
  s.savedAt = now;
  await cfg.set?.(keyOf(s.day), JSON.stringify({ usd: Number((s.base + s.delta).toFixed(5)), said: s.said })).catch(() => {});
}

/** The day's practice spend so far, US$. */
export async function practiceSpentToday(now = Date.now()): Promise<number> {
  roll(now);
  await load();
  return s.base + s.delta;
}

/** True once the day's practice cap is reached: no practice look until 00:00 UTC. */
export async function practiceBudgetSpent(now = Date.now()): Promise<boolean> {
  return (await practiceSpentToday(now)) >= practiceDailyUsd();
}

/** One practice answer's cost, added to the day; the crossing is said once. */
export async function recordPracticeSpend(model: string, usage: Usage | undefined, now = Date.now()): Promise<void> {
  roll(now);
  const c = costOf(model, usage);
  if (!(c > 0)) return;
  s.delta += c;
  await load();
  const total = s.base + s.delta;
  if (total >= practiceDailyUsd() && !s.said) {
    s.said = true;
    await save(now);
    cfg.log?.("practice budget spent for the day", { usd: Number(total.toFixed(4)), cap: practiceDailyUsd() });
    return;
  }
  if (now - s.savedAt >= SAVE_EVERY_MS) await save(now);
}
