/**
 * Price calls: which questions oddie settles itself, which number it reads,
 * and what the room hears from lock to result. In memory, no network.
 */
import assert from "node:assert/strict";
import { nextClock, outcomeFor, parsePriceCall, planFor, readPriceCall, settlesText, timeLabel, whenText, withCoin, type PriceCall, type PriceSource } from "../src/live/priceCall.js";
import { PRICE_GIVE_UP_MS, STREAM_POLL_MS, handleChat, lockDue, _resetLive, type ChatMessage, type LiveDeps } from "../src/live/calls.js";
import { liveStore, recentCalls, settledCall, _resetLiveStore } from "../src/store/live.js";

let checks = 0;
const ok = (cond: unknown, what: string) => { assert.ok(cond, what); checks++; };
const eq = <T>(a: T, b: T, what: string) => { assert.deepEqual(a, b, what); checks++; };

/* --------------------------------------------------------------- parse -- */

const read: Array<[string, PriceCall]> = [
  // candle
  ["will BTC close current 30min candle above 82k?", { kind: "candle", asset: "BTC", size: "30m", which: "current", test: { kind: "above", level: 82000 } }],
  ["will btc close the next 5m candle green", { kind: "candle", asset: "BTC", size: "5m", which: "next", test: { kind: "green" } }],
  ["$SOL 1h candle closes below 150.5?", { kind: "candle", asset: "SOL", size: "1h", which: "current", test: { kind: "below", level: 150.5 } }],
  ["will ethereum close the daily candle over $4,100", { kind: "candle", asset: "ETH", size: "1d", which: "current", test: { kind: "above", level: 4100 } }],
  ["LINK 15 min candle close red?", { kind: "candle", asset: "LINK", size: "15m", which: "current", test: { kind: "red" } }],
  ["will PEPE 15m candle close above 0.00001", { kind: "candle", asset: "PEPE", size: "15m", which: "current", test: { kind: "above", level: 0.00001 } }],
  ["will bitcoin close this half hour candle above 1.2m", { kind: "candle", asset: "BTC", size: "30m", which: "current", test: { kind: "above", level: 1200000 } }],
  // the hour without the word "candle" (15 Oct: the YouTube pitch said exactly this)
  ["will btc close the hour green?", { kind: "candle", asset: "BTC", size: "1h", which: "current", test: { kind: "green" } }],
  ["will SOL close green this hour", { kind: "candle", asset: "SOL", size: "1h", which: "current", test: { kind: "green" } }],
  ["will ETH close the next hour red", { kind: "candle", asset: "ETH", size: "1h", which: "next", test: { kind: "red" } }],
  ["will BTC close above 82k this hour?", { kind: "candle", asset: "BTC", size: "1h", which: "current", test: { kind: "above", level: 82000 } }],
  // at a moment
  ["will BTC be above 82k in 10 minutes?", { kind: "at", asset: "BTC", when: { kind: "in", minutes: 10 }, test: { kind: "above", level: 82000 } }],
  ["SOL under 150 in 30 min?", { kind: "at", asset: "SOL", when: { kind: "in", minutes: 30 }, test: { kind: "below", level: 150 } }],
  ["BTC above 83k in half an hour?", { kind: "at", asset: "BTC", when: { kind: "in", minutes: 30 }, test: { kind: "above", level: 83000 } }],
  ["will doge be below 0.2 an hour from now", { kind: "at", asset: "DOGE", when: { kind: "in", minutes: 60 }, test: { kind: "below", level: 0.2 } }],
  ["will ETH be over 4k at 18:00 UTC", { kind: "at", asset: "ETH", when: { kind: "clock", hour: 18, minute: 0, tz: "UTC", label: "UTC" }, test: { kind: "above", level: 4000 } }],
  ["will BTC be above 82,500 at 6pm ET?", { kind: "at", asset: "BTC", when: { kind: "clock", hour: 18, minute: 0, tz: "America/New_York", label: "ET" }, test: { kind: "above", level: 82500 } }],
  // a touch on the way
  ["will BTC hit 83k in the next 15 min?", { kind: "touch", asset: "BTC", level: 83000, dir: "either", until: { kind: "in", minutes: 15 } }],
  ["will BTC dip to 81k this hour", { kind: "touch", asset: "BTC", level: 81000, dir: "down", until: { kind: "candle", size: "1h", which: "current" } }],
  ["will BTC go above 82k this 30m candle", { kind: "touch", asset: "BTC", level: 82000, dir: "up", until: { kind: "candle", size: "30m", which: "current" } }],
  ["will SOL break 200 by 18:00 UTC", { kind: "touch", asset: "SOL", level: 200, dir: "either", until: { kind: "clock", hour: 18, minute: 0, tz: "UTC", label: "UTC" } }],
  ["will ETH drop below 4k within the next hour", { kind: "touch", asset: "ETH", level: 4000, dir: "down", until: { kind: "in", minutes: 60 } }],
  ["will BTC see 85k within the hour", { kind: "touch", asset: "BTC", level: 85000, dir: "either", until: { kind: "in", minutes: 60 } }],
  ["will btc pump to 90k in 2 hours", { kind: "touch", asset: "BTC", level: 90000, dir: "up", until: { kind: "in", minutes: 120 } }],
];
for (const [q, want] of read) eq(parsePriceCall(q), want, `reads: ${q}`);

for (const q of [
  "will BTC not close the 30m candle above 82k",       // turned around
  "BTC won't close the 5m candle green",
  "will BTC close above 82k",                          // no time
  "will BTC 7m candle close green",                    // no such candle
  "will BTC or ETH close the 5m candle green",         // two coins
  "will BTC close the 5m candle above 82k? red alert", // two tests
  "will the 5m candle close above a ton",              // no coin
  "will the 5m candle close above a link",             // a word, not LINK
  "TON 15 min candle close red?",                      // TON's pairs on Binance stopped trading in June
  "will $TON be above 2 in 10 minutes?",
  "will the chart go above 82k in 10 minutes",         // no coin
  "will I clutch this round",
  "will BTC be above 82k at 18:00",                    // whose 18:00?
  "will BTC be above 82k at 6 ET",                     // six in the morning or at night?
  "will BTC hit 83k",                                  // no time
  "will BTC stay above 82k for 10 minutes",            // every second of a window
  "will BTC pump 5% in 10 minutes",                    // a percentage is not a level
  "will BTC hit 83k or 80k in 10 min",                 // two levels
  "will BTC hit 83k in the next 4h candle",            // a window that has not started
  "will BTC be above 82k in 10 minutes or at 18:00 UTC", // two times
  "will btc go up in 10 minutes",                      // no level
  "will BTC close the day green",                      // a candle's colour, not asked yet
  "will BTC keep 5 green candles today",               // "keep 5" is not a price
  "will BTC hold 80k for 5 minutes",                   // a length, not a window
  "will BTC hold 80k at the 4h candle close",          // a close: a candle's, not a hold
  "HYPE ATH this 4h candle close?",                    // ATH at a close, left alone
  "will the hype last today",                          // a word, not $HYPE
  "will BTC hold the low of 76k or 75k today",         // two levels
  "will BTC be above 82k this hour",                   // a close or a moment? left alone
]) eq(parsePriceCall(q), null, `left to the channel: ${q}`);

/* ---------------------------------------------------------------- time -- */

const opened = Date.parse("2026-10-08T13:43:11.830Z");
const bee = parsePriceCall("will BTC close current 30min candle above 82k?")!;
eq(planFor(bee, opened), { from: Date.parse("2026-10-08T13:30:00Z"), to: Date.parse("2026-10-08T14:00:00Z") }, "current 30m candle");
eq(planFor(parsePriceCall("will btc close the next 30m candle green")!, opened).from, Date.parse("2026-10-08T14:00:00Z"), "next 30m candle");
eq(planFor(parsePriceCall("will btc close the daily candle green")!, opened).from, Date.parse("2026-10-08T00:00:00Z"), "daily starts at UTC midnight");
eq(planFor(parsePriceCall("will BTC be above 82k in 10 minutes?")!, opened), { from: opened + 600_000, to: opened + 600_000 }, "a moment ten minutes on");
eq(planFor(parsePriceCall("will BTC hit 83k in the next 15 min?")!, opened), { from: opened, to: opened + 900_000 }, "a touch window from the open");
eq(planFor(parsePriceCall("will BTC dip to 81k this hour")!, opened).to, Date.parse("2026-10-08T14:00:00Z"), "this hour ends on the hour");
eq(nextClock({ hour: 18, minute: 0, tz: "UTC" }, opened), Date.parse("2026-10-08T18:00:00Z"), "18:00 UTC later today");
eq(nextClock({ hour: 9, minute: 0, tz: "UTC" }, opened), Date.parse("2026-10-09T09:00:00Z"), "09:00 UTC tomorrow");
eq(nextClock({ hour: 18, minute: 0, tz: "America/New_York" }, opened), Date.parse("2026-10-08T22:00:00Z"), "6pm ET in October is 22:00 UTC");
eq(nextClock({ hour: 18, minute: 0, tz: "America/New_York" }, Date.parse("2026-11-01T12:00:00Z")), Date.parse("2026-11-01T23:00:00Z"), "6pm ET after the clocks go back");
eq(timeLabel(Date.parse("2026-10-08T22:00:00Z"), { tz: "America/New_York", label: "ET" }), "18:00 ET", "a moment in the question's zone");
eq(timeLabel(opened + 600_000), "13:53 UTC", "a moment in UTC");

const real = { open: 82362.01, close: 82182.01 }; // BTCUSDT 13:30 UTC, 8 Oct
eq(outcomeFor({ kind: "above", level: 82000 }, real), "yes", "closed above");
eq(outcomeFor({ kind: "above", level: 82182.01 }, real), "no", "exactly at the level is not above");
eq(outcomeFor({ kind: "below", level: 82000 }, real), "no", "not below");
eq(outcomeFor({ kind: "green" }, real), "no", "red candle is not green");
eq(outcomeFor({ kind: "red" }, real), "yes", "red candle");

/* -------------------------------------------------------------- source -- */

let reads = 0;
let candle: { open: number; close: number } | null = real;
let prices: Record<number, number> = {};
let ex: { high: number; low: number } | null = null;
const fake: PriceSource = {
  venue: "Binance",
  async candle(asset, size, openAt) {
    reads++;
    assert.equal(asset, "BTC"); assert.equal(size, "30m"); assert.equal(openAt, Date.parse("2026-10-08T13:30:00Z"));
    return candle;
  },
  async priceAt(_asset, t) { reads++; return prices[t] ?? null; },
  async extremes() { reads++; return ex; },
};

{
  const at = parsePriceCall("will BTC be above 82k in 10 minutes?")!;
  const plan = planFor(at, opened);
  prices = { [plan.to]: 82100 };
  eq(await readPriceCall(at, plan, opened, fake, plan.to - 1_000), "wait", "not before its moment");
  eq(await readPriceCall(at, plan, opened, fake, plan.to + 5_000), { outcome: "yes", said: "BTC was 82,100 at 13:53 UTC on Binance." }, "the price at its moment");
  prices = {};
  eq(await readPriceCall(at, plan, opened, fake, plan.to + 5_000), null, "no number, no result");

  const hit = parsePriceCall("will BTC hit 83k in the next 15 min?")!;
  const hp = planFor(hit, opened);
  prices = { [opened]: 82500 };
  ex = { high: 83010, low: 82400 };
  eq(await readPriceCall(hit, hp, opened, fake, opened + 120_000), { outcome: "yes", said: "BTC high was 83,010 on Binance." }, "a touch settles the moment it happens");
  ex = { high: 82900, low: 82400 };
  eq(await readPriceCall(hit, hp, opened, fake, opened + 120_000), "wait", "no touch yet, time left");
  eq(await readPriceCall(hit, hp, opened, fake, hp.to + 5_000), { outcome: "no", said: "BTC high was 82,900 on Binance." }, "no touch by the end");
  prices = { [opened]: 83500 };
  ex = { high: 83600, low: 82990 };
  eq(await readPriceCall(hit, hp, opened, fake, opened + 120_000), { outcome: "yes", said: "BTC low was 82,990 on Binance." }, "from above, hitting 83k is a move down");
}

{
  /* A TOUCH ALREADY MET AT THE OPEN (12 Oct): "go above 82k" asked with BTC
     at 82.5k was a YES at the first read. It asks where the price ends up,
     the reading Lev chose for markets, so it is read at the end of its window. */
  const up = parsePriceCall("will BTC go above 82k this 30m candle")!;
  const upPlan = planFor(up, opened);
  prices = { [opened]: 82500, [upPlan.to]: 82100 };
  ex = { high: 82600, low: 82400 };
  eq(await readPriceCall(up, upPlan, opened, fake, opened + 120_000), "wait", "already above at the open: no YES at the first read");
  eq(await readPriceCall(up, upPlan, opened, fake, upPlan.to + 5_000), { outcome: "yes", said: "BTC was 82,100 at 14:00 UTC on Binance." }, "...read where its window ends");
  prices = { [opened]: 82500, [upPlan.to]: 81900 };
  eq(await readPriceCall(up, upPlan, opened, fake, upPlan.to + 5_000), { outcome: "no", said: "BTC was 81,900 at 14:00 UTC on Binance." }, "...and NO when it ends below");
  const down = parsePriceCall("will ETH drop below 4k within the next hour")!;
  const downPlan = planFor(down, opened);
  prices = { [opened]: 3950, [downPlan.to]: 3990 };
  ex = { high: 3999, low: 3900 };
  eq(await readPriceCall(down, downPlan, opened, fake, opened + 120_000), "wait", "already below at the open: the same, under the line");
  eq(await readPriceCall(down, downPlan, opened, fake, downPlan.to + 5_000), { outcome: "yes", said: "ETH was 3,990 at 14:43 UTC on Binance." }, "...read at the end of the hour");
  prices = {};
  ex = { high: 82600, low: 82400 };
  eq(await readPriceCall(up, upPlan, opened, fake, opened + 120_000), { outcome: "yes", said: "BTC high was 82,600 on Binance." }, "no price at the open: an up or down touch is looked for as before");
  const hit = parsePriceCall("will BTC hit 83k in the next 15 min?")!;
  const hp = planFor(hit, opened);
  prices = { [opened]: 83000, [hp.to]: 82950 };
  ex = { high: 83100, low: 82900 };
  eq(await readPriceCall(hit, hp, opened, fake, opened + 120_000), "wait", "a hit already sitting on its level waits for the end too");
  eq(await readPriceCall(hit, hp, opened, fake, hp.to + 5_000), { outcome: "no", said: "BTC was 82,950 at 13:58 UTC on Binance." }, "...and reads it there");
  eq(whenText(up, upPlan, true), "when the 30m candle closes", "the room hears when it is read: a candle's close");
  eq(whenText(down, downPlan, true), "at 14:43 UTC", "...or a moment");
  eq(whenText(down, downPlan), "the moment ETH touches 4,000, or at 14:43 UTC", "...and a touch still ahead keeps its line");
}

{
  /* TODAY, HOLD AND ATH (18 Nov): Bee Empire's own lines. They went to the
     room as moments and the stream ending canceled them with no result. */
  const midnight = { kind: "clock", hour: 0, minute: 0, tz: "UTC", label: "UTC" } as const;
  eq(parsePriceCall("will BTC hold the low of 76270 by the end of today?"), { kind: "hold", asset: "BTC", level: 76270, dir: "above", until: midnight }, "Bee, 2 Nov: hold the low by the end of today");
  eq(parsePriceCall("will btc hold the low of 76560 today?"), { kind: "hold", asset: "BTC", level: 76560, dir: "above", until: midnight }, "Bee, 2 Nov: hold the low today");
  eq(parsePriceCall("will BTC come back down to 84k at any point end of today UTC"), { kind: "touch", asset: "BTC", level: 84000, dir: "down", until: midnight }, "Bee, 21 Oct: come back down to, end of today UTC");
  eq(parsePriceCall("HYPE ath today?"), { kind: "ath", asset: "HYPE", until: midnight }, "Bee, 30 Oct: ATH today");
  eq(parsePriceCall("will BTC hit 83k today"), { kind: "touch", asset: "BTC", level: 83000, dir: "either", until: midnight }, "today is the UTC day");
  eq(parsePriceCall("will ETH hit 4k by eod ET")?.kind === "touch" && (parsePriceCall("will ETH hit 4k by eod ET") as Extract<PriceCall, { kind: "touch" }>).until, { kind: "clock", hour: 0, minute: 0, tz: "America/New_York", label: "ET" }, "a zone named after the day is its midnight");
  eq(parsePriceCall("will SOL stay above 150 this hour"), { kind: "hold", asset: "SOL", level: 150, dir: "above", until: { kind: "candle", size: "1h", which: "current" } }, "stay above, with a window");
  eq(parsePriceCall("will ETH stay below 4k in the next 30 min"), { kind: "hold", asset: "ETH", level: 4000, dir: "below", until: { kind: "in", minutes: 30 } }, "stay below");
  eq(parsePriceCall("will BTC hold the high of 90k today")?.kind, "hold", "the high of: under it");
  eq((parsePriceCall("will BTC hold the high of 90k today") as Extract<PriceCall, { kind: "hold" }>).dir, "below", "...its way");
  eq(parsePriceCall("will $HYPE make a new high in the next 4h"), { kind: "ath", asset: "HYPE", until: { kind: "in", minutes: 240 } }, "a new high in a window");

  const day = Date.parse("2026-11-02T17:51:44.223Z"); // call 27 opened
  const hold = parsePriceCall("will btc hold the low of 76560 today?")!;
  const hp = planFor(hold, day);
  eq(hp, { from: day, to: Date.parse("2026-11-03T00:00:00Z") }, "a hold runs to 00:00 UTC");
  prices = { [day]: 76900 };
  ex = { high: 77100, low: 76600 };
  eq(await readPriceCall(hold, hp, day, fake, day + 3_600_000), "wait", "held so far, time left");
  eq(await readPriceCall(hold, hp, day, fake, hp.to + 5_000), { outcome: "yes", said: "BTC low was 76,600 on Binance." }, "held to the end: YES");
  ex = { high: 77100, low: 76559.99 };
  eq(await readPriceCall(hold, hp, day, fake, day + 3_600_000), { outcome: "no", said: "BTC low was 76,559.99 on Binance." }, "a trade under the low: NO at once");
  ex = { high: 77100, low: 76560 };
  eq(await readPriceCall(hold, hp, day, fake, hp.to + 5_000), { outcome: "yes", said: "BTC low was 76,560 on Binance." }, "back on the low is still held");
  prices = { [day]: 76400, [hp.to]: 76700 };
  eq(await readPriceCall(hold, hp, day, fake, day + 3_600_000), "wait", "already under at the open: read at the end");
  eq(await readPriceCall(hold, hp, day, fake, hp.to + 5_000), { outcome: "yes", said: "BTC was 76,700 at 00:00 UTC on Binance." }, "...where it is at 00:00 UTC");
  eq(whenText(hold, hp), "the moment BTC trades below 76,560, or at 00:00 UTC", "what the room hears for a hold");

  const ath = parsePriceCall("HYPE ath today?")!;
  const ap = planFor(ath, day);
  let asked: number | null = null;
  const withAth: PriceSource = { ...fake, async highBefore(asset, t) { assert.equal(asset, "HYPE"); asked = t; return 59.4; } };
  ex = { high: 58, low: 55 };
  eq(await readPriceCall(ath, ap, day, withAth, day + 60_000), "wait", "under the old high, time left");
  eq(asked, day, "the ATH is the high before the open");
  eq(await readPriceCall(ath, ap, day, withAth, ap.to + 5_000), { outcome: "no", said: "HYPE high was 58 on Binance, all-time high before the call 59.4." }, "no new high by the end");
  ex = { high: 59.41, low: 55 };
  eq(await readPriceCall(ath, ap, day + 1, withAth, day + 60_000), { outcome: "yes", said: "HYPE high was 59.41 on Binance, all-time high before the call 59.4." }, "above it: YES at once");
  ex = { high: 59.4, low: 55 };
  eq(await readPriceCall(ath, ap, day + 2, withAth, ap.to + 5_000), { outcome: "no", said: "HYPE high was 59.4 on Binance, all-time high before the call 59.4." }, "equal to it is not a new high");
  eq(await readPriceCall(ath, ap, day + 3, fake, day + 60_000), null, "a source with no history: to the mods");
  eq(whenText(ath, ap), "the moment HYPE trades above its all-time high, or at 00:00 UTC", "what the room hears for an ATH");
}

/* -------------------------------------------------------------- engine -- */

let now = opened;
const said: string[] = [];
const logged: string[] = [];
const deps: LiveDeps = {
  store: liveStore, now: () => now,
  say: async (_p, _c, text) => { said.push(text); },
  standingsUrl: async () => "https://app.oddie.fun/live/twitch/bee_empire",
  log: (line) => { logged.push(line); },
  prices: fake,
  // No token trades on Solana in this test: a cashtag question stays the mods' (src/live/longTail.ts, scripts/test-long-tail.ts).
  tokens: {
    find: async (asset) => ({ ok: false, why: "none", asked: asset }),
    keep: async () => {}, pinOf: async () => null, prices: () => fake, check: async () => "",
  },
};
const msg = (text: string, senderId: string, canRun = false): ChatMessage => ({
  platform: "twitch", channelId: "1372956063", messageId: `m${Math.random()}`, senderId, senderName: senderId, canRun, text,
});
const last = () => said[said.length - 1];
// A result line ends on the call's own page, whose number is the store's: read here as N.
const lastResult = () => last().replace(/\/call\/\d+$/, "/call/N");
const reset = () => { _resetLive(); _resetLiveStore(); said.length = 0; logged.length = 0; reads = 0; candle = real; prices = {}; ex = null; now = opened; };
const lockAt = opened + 3 * 60_000 + 1_000;

// The pilot's call, start to finish, with nobody settling it by hand.
reset();
eq(await handleChat(msg("!call will BTC close current 30min candle above 82k?", "bee", true), deps), "opened", "opens");
ok(/Type !yes or !no, locks in 3 min/.test(said[0] ?? ""), `a candle call takes answers for three minutes: ${said[0]}`);
ok(/" Settles at \d\d:\d\d UTC, on the \d\d:\d\d-\d\d:\d\d candle\. Type !yes or !no/.test(said[0] ?? ""), `...and says when it settles, on which candle, as it opens (26 Nov): ${said[0]}`);
eq(await handleChat(msg("!yes", "bee", true), deps), "picked", "bee picks");
eq(await handleChat(msg("!no", "viewer"), deps), "picked", "a viewer picks");
now = lockAt;
eq(await lockDue(deps), 1, "locks at three minutes");
ok(/oddie settles it when the 30m candle closes\.$/.test(last()), `lock line names the candle: ${last()}`);
eq(await handleChat(msg("!call will I win?", "bee", true), deps), "opened", "a new call opens while the candle call waits for its candle");
now = Date.parse("2026-10-08T13:59:59Z");
await lockDue(deps);
eq(reads, 0, "nothing read before the close");
now = Date.parse("2026-10-08T14:00:04Z");
await lockDue(deps);
eq(reads, 1, "read once after the close");
eq(lastResult(), `BTC 30m candle closed at 82,182.01 on Binance. Result: YES on "will BTC close current 30min candle above 82k?" Called it: @bee. Card: https://app.oddie.fun/live/twitch/bee_empire/call/N`, "the result line");
ok((await liveStore.unsettled("twitch", "1372956063")).every((c) => !c.question.includes("30min candle")), "settled: only the new call is left");
ok(logged.includes("live call settled"), "logged as settled");
await lockDue(deps);
eq(reads, 1, "settled once, never read again");

// A touch: looked for from the lock, settled the moment it happens.
reset();
await handleChat(msg("!call will BTC hit 83k in the next 15 min?", "bee", true), deps);
await handleChat(msg("!yes", "viewer"), deps);
prices = { [Date.parse("2026-10-08T13:43:11.830Z")]: 82500 };
ex = { high: 82900, low: 82400 };
now = lockAt;
await lockDue(deps);
ok(last().endsWith("oddie settles it the moment BTC touches 83,000, or at 13:58 UTC."), `touch lock line: ${last()}`);
const before = reads;
ok(before > 0, "looked at the lock");
now += 5_000;
await lockDue(deps);
eq(reads, before, "waits between looks");
ex = { high: 83010, low: 82400 };
now += 15_000;
await lockDue(deps);
eq(lastResult(), `BTC high was 83,010 on Binance. Result: YES on "will BTC hit 83k in the next 15 min?" Called it: @viewer. Card: https://app.oddie.fun/live/twitch/bee_empire/call/N`, "touched: settled at once");

// The source is down: retries, then hands the call back to the mods.
reset();
candle = null;
await handleChat(msg("!call will BTC close current 30min candle above 82k?", "bee", true), deps);
await handleChat(msg("!yes", "viewer"), deps);
now = lockAt;
await lockDue(deps);
now = Date.parse("2026-10-08T14:00:04Z");
await lockDue(deps);
eq(reads, 1, "first try");
now += 5_000;
await lockDue(deps);
eq(reads, 1, "waits before trying again");
now += 15_000;
await lockDue(deps);
eq(reads, 2, "tries again");
now = Date.parse("2026-10-08T14:00:00Z") + PRICE_GIVE_UP_MS + 1_000;
await lockDue(deps);
eq(last(), `"will BTC close current 30min candle above 82k?" is yours to settle: !call yes or !call no.`, "handed to the mods");
ok((await liveStore.unsettled("twitch", "1372956063")).length === 1, "still waiting, for the mods");
const readsAtHandOver = reads;
for (let i = 0; i < 5; i++) { now += STREAM_POLL_MS; await lockDue(deps); }
eq(said.filter((s) => s.includes("is yours to settle")).length, 1, "handed over once, not again every minute");
eq(reads, readsAtHandOver, "...and not read again after the hand-over");
eq(await handleChat(msg("!yes", "bee", true), deps), "pick-help", "once handed back, a runner's !yes is answered");
eq(last(), `To settle "will BTC close current 30min candle above 82k?": !call yes or !call no.`, "...with how to settle it");
eq(await handleChat(msg("!call yes", "bee", true), deps), "settled", "a mod settles it");

// A mod who settles first wins; oddie stays quiet after.
reset();
await handleChat(msg("!call will BTC close current 30min candle above 82k?", "bee", true), deps);
await handleChat(msg("!yes", "viewer"), deps);
now = lockAt;
await lockDue(deps);
eq(await handleChat(msg("!call no", "bee", true), deps), "settled", "the mod settles before the close");
const lines = said.length;
now = Date.parse("2026-10-08T14:00:04Z");
await lockDue(deps);
eq(reads, 0, "no read for a settled call");
eq(said.length, lines, "and no second result");

// A runner's !yes while oddie reads the candle: the candle settles it, and a
// mod's settle would beat the number, so the hint never says "!call yes" here.
reset();
await handleChat(msg("!call will BTC close current 30min candle above 82k?", "bee", true), deps);
await handleChat(msg("!yes", "viewer"), deps);
now = lockAt;
await lockDue(deps);
eq(await handleChat(msg("!yes", "bee", true), deps), "pick-help", "a runner's !yes while the candle is read is answered");
eq(last(), `Locked "will BTC close current 30min candle above 82k?" at 100% YES from 1 call. oddie settles it when the 30m candle closes.`,
  "...with what oddie waits for, not how to settle it");
eq(await handleChat(msg("!no", "viewer2"), deps), "no-open-call", "a viewer's is still chat");
now = Date.parse("2026-10-08T14:00:04Z");
await lockDue(deps);
ok(last().startsWith(`BTC 30m candle closed at 82,182.01 on Binance. Result: YES on "will BTC close current 30min candle above 82k?"`), `...and the candle settles it: ${last()}`);

// Any other call: the lock line says who settles it.
reset();
await handleChat(msg("!call 3m clutch this round?", "bee", true), deps);
await handleChat(msg("!yes", "viewer"), deps);
now = lockAt;
await lockDue(deps);
eq(last(), "Calls are locked: 100% YES from 1 call. Mods settle it with !call yes or !call no.", "a mod's call");

// TON: its pairs on Binance stopped trading on 30 June. The room used to hear
// "oddie settles it at 13:53 UTC", nothing could be read, and ten minutes past
// that the call came back to the mods. It is theirs from the lock now.
reset();
await handleChat(msg("!call 3m will $TON be above 2 in 10 minutes?", "bee", true), deps);
await handleChat(msg("!yes", "viewer"), deps);
now = lockAt;
await lockDue(deps);
eq(last(), "Calls are locked: 100% YES from 1 call. Mods settle it with !call yes or !call no.", "a TON call is the mods' from the lock");
now = opened + 25 * 60_000;
await lockDue(deps);
eq(reads, 0, "...and nothing is read for it");
eq(said.filter((s) => s.includes("is yours to settle")).length, 0, "...so it is never handed back later");

// Nobody answered a candle call: oddie still settles it, so the channel is free.
reset();
await handleChat(msg("!call will BTC close current 30min candle above 82k?", "bee", true), deps);
now = lockAt;
await lockDue(deps);
eq(last(), "Calls are locked for this one. oddie settles it when the 30m candle closes.", "empty candle lock line");
now = Date.parse("2026-10-08T14:00:04Z");
await lockDue(deps);
ok(last().startsWith(`BTC 30m candle closed at 82,182.01 on Binance. Result: YES on "will BTC close current 30min candle above 82k?" The next one opens with !call.`), `empty result line: ${last()}`);
eq(await handleChat(msg("!call next round?", "bee", true), deps), "opened", "the next one opens");

// Live on 8 Oct: the same candle question twice in ninety seconds opened its
// twin, and one candle would have been settled twice.
reset();
eq(await handleChat(msg("!call will BTC close the next 30m candle green?", "bee", true), deps), "opened", "a candle call opens");
now = opened + 90_000;
eq(await handleChat(msg("!call will BTC close the next 30m candle green?", "bee", true), deps), "again", "the same question again is said again");
ok(last().startsWith('still open: "will BTC close the next 30m candle green?"'), `...as the reminder line: ${last()}`);
eq((await liveStore.unsettled("twitch", "1372956063")).length, 1, "...one call, still taking answers");
// The same words once the candle has turned are the next round.
reset();
now = Date.parse("2026-10-08T13:59:00Z");
await handleChat(msg("!call will BTC close the next 30m candle green?", "bee", true), deps);
now = Date.parse("2026-10-08T14:00:30Z");
eq(await handleChat(msg("!call will BTC close the next 30m candle green?", "bee", true), deps), "opened", "after the candle turned, the same words open the next round");
eq((await liveStore.unsettled("twitch", "1372956063")).length, 2, "...and each round waits for its own candle");

// A touch the price is already past at the open: the room hears when it is
// read, the first read settles nothing, and the end of the window does.
reset();
await handleChat(msg("!call will BTC go above 82k this 30m candle", "bee", true), deps);
await handleChat(msg("!yes", "viewer"), deps);
prices = { [opened]: 82500 };
ex = { high: 82600, low: 82400 };
now = lockAt;
await lockDue(deps);
eq(last(), "Calls are locked: 100% YES from 1 call. oddie settles it when the 30m candle closes.", "lock line: read when the candle closes, not the moment it touches");
now += 20_000;
await lockDue(deps);
ok(!said.some((s) => s.includes("It's YES")), "no YES at the first read");
eq(await handleChat(msg("!yes", "bee", true), deps), "pick-help", "a runner's !yes while it waits is answered");
eq(last(), `Locked "will BTC go above 82k this 30m candle" at 100% YES from 1 call. oddie settles it when the 30m candle closes.`, "...with when it is read");
const readsBeforeEnd = reads;
now = Date.parse("2026-10-08T13:59:00Z");
await lockDue(deps);
eq(reads, readsBeforeEnd, "not read again before the window ends");
prices = { [opened]: 82500, [Date.parse("2026-10-08T14:00:00Z")]: 81900 };
now = Date.parse("2026-10-08T14:00:04Z");
await lockDue(deps);
eq(lastResult(), `BTC was 81,900 at 14:00 UTC on Binance. Result: NO on "will BTC go above 82k this 30m candle" Card: https://app.oddie.fun/live/twitch/bee_empire/call/N`, "settled on where it ended");
// The reading is kept with the call: its card says it when nobody called it right.
const kept = (await recentCalls("twitch", "1372956063", 1))[0];
eq((await settledCall("twitch", "1372956063", kept.id))?.said, "BTC was 81,900 at 14:00 UTC on Binance.", "...and the reading is kept for the card");

// A PRICE QUESTION THAT NAMES NO COIN (Bee Empire, 29 Nov) takes the one it is handed, in front of his own words.
{
  eq(parsePriceCall("will current 30min candle close Green?"), null, "Bee, 29 Nov: as he typed it, it names no coin and is no price call");
  eq(withCoin("will current 30min candle close Green?", "BTC"), "BTC: will current 30min candle close Green?", "...with the coin in front it is his question, word for word");
  eq(parsePriceCall("BTC: will current 30min candle close Green?"), { kind: "candle", asset: "BTC", size: "30m", which: "current", test: { kind: "green" } }, "...and that is the 30m candle's colour");
  eq(withCoin("will the next 15m candle close red?", "ETH"), "ETH: will the next 15m candle close red?", "whichever coin it is handed");
  eq(withCoin("  will we close the hour green?  ", "SOL"), "SOL: will we close the hour green?", "a candle said as the hour, trimmed");
  eq(withCoin("will it be above 82k in 10 minutes?", "BTC"), "BTC: will it be above 82k in 10 minutes?", "a level at a time");
  eq(withCoin("will it hit 83k this hour?", "HYPE"), "HYPE: will it hit 83k this hour?", "a coin that is read only when shouted");
  eq(withCoin("will BTC close the 30m candle green?", "ETH"), null, "a question that names its coin keeps it");
  eq(withCoin("will btc close the 30m candle green?", "BTC"), null, "...the same coin too: there is nothing to add");
  eq(withCoin("will ETH close the 30m candle above BTC?", "SOL"), null, "two coins are not oddie's to choose between");
  eq(withCoin("will I win this round?", "BTC"), null, "a question no price answers stays the channel's");
  eq(withCoin("will the candle close green?", "BTC"), null, "a candle with no size is still nobody's");
  eq(withCoin("won't the 30m candle close green?", "BTC"), null, "a turned-around question is still left alone");
  eq(withCoin("", "BTC"), null, "nothing is nothing");
}

console.log(`test-price-call: ${checks} checks passed`);

// WHEN IT SETTLES, SAID AS IT OPENS (Bee Empire, 26 Nov): "the next 15m candle"
// opened at 14:51 is the 15:00-15:15 one, and the line says so.
{
  const at = Date.UTC(2026, 10, 26, 14, 51, 20);
  const say = (q: string) => { const pc = parsePriceCall(q); return pc ? settlesText(pc, planFor(pc, at)) : null; };
  eq(say("will BTC close the next 15m candle green?"), "Settles at 15:15 UTC, on the 15:00-15:15 candle.", "the next 15m candle names its own minutes");
  eq(say("will BTC close the hour green?"), "Settles at 15:00 UTC, on the 14:00-15:00 candle.", "...as the hour's does");
  eq(say("will ETH close the daily candle over $4,100"), "Settles at 00:00 UTC, when the daily candle closes.", "a daily candle says when it closes");
  eq(say("will BTC be above 82k in 10 minutes?"), "Settles at 15:01 UTC.", "a price at a time says the time");
  eq(say("will BTC hit 83k in the next 15 min?"), "Settles the moment BTC touches 83,000, or at 15:06 UTC.", "a touch says the moment, or the time");
}
