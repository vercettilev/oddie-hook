/**
 * The long tail (src/live/longTail.ts, src/price/coingecko.ts): a cashtag or an
 * address in a call is a token on Solana, found through CoinGecko before the
 * call opens, pinned to it, and settled off its pool's candles; !check gives a
 * token's card. In memory, no network: the onchain API is a fake.
 */
import assert from "node:assert/strict";
import { cashtagIn, parsePriceCall, priceText, readPriceCall, shortMints, withCoin, withMint, type PriceCall, type PriceSource } from "../src/live/priceCall.js";
import { chooseToken, checkAsset, pricePool, tokenDesk, cardLine, onchainPrices, refusalLine, tokenName, LONG_TAIL_COPY, ONCHAIN_SETTLE_LAG_MS, QUIET_CAP_MS, type PinStore, type TokenPin } from "../src/live/longTail.js";
import { NotServed, type OCandle, type OnchainApi, type Pool, type TokenMeta, type TokenSafety, type Timeframe } from "../src/price/coingecko.js";
import { handleChat, lockDue, _forgetWaits, _resetLive, type ChatMessage, type LiveDeps } from "../src/live/calls.js";
import { liveStore, _resetLiveStore } from "../src/store/live.js";
import { callPageHtml, callPost } from "../src/live/callPage.js";
import { renderCalledItCard } from "../src/card/renderCalledItCard.js";

let checks = 0;
const ok = (cond: unknown, what: string) => { assert.ok(cond, what); checks++; };
const eq = <T>(a: T, b: T, what: string) => { assert.deepEqual(a, b, what); checks++; };

const POPCAT = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr";
const FAKECAT = "Ey9KaeDYPwAUJ5mN1qQvYk2v6V8sQ1t4Hx3uZcR7pump";
const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
/** A made-up address of the right shape: 44 base58 characters, pump.fun style. */
const fakeMint = (head: string): string => (head + "1".repeat(44)).slice(0, 40) + "pump";
const THIN = fakeMint("Thn1nnnnFakeMintAddress");
const TWIN_A = fakeMint("TwnAAAAAFakeMintAddress");
const TWIN_B = fakeMint("TwnBBBBBFakeMintAddress");
const GHOST = fakeMint("GhstGGGGFakeMintAddress");

/* --------------------------------------------------------------- parse -- */

eq(cashtagIn("will $POPCAT close the next 5m candle green?"), "$POPCAT", "a cashtag Binance does not list is looked up");
eq(cashtagIn("will $WIF close the next 5m candle green?"), null, "a coin Binance lists keeps Binance");
eq(cashtagIn("will $POPCAT outrun BTC today?"), null, "a question naming another coin is no token call");
eq(cashtagIn("will $POPCAT or $FARTCOIN pump first?"), null, "two cashtags are two tokens: nobody's to pick");
eq(cashtagIn(`will $POPCAT (${POPCAT}) close green?`), null, "an address already names the token");
eq(parsePriceCall("will $POPCAT close the next 5m candle green?"), null, "a cashtag alone is never a price: a ticker is anybody's");
const pinnedQ = withMint("will $POPCAT close the next 5m candle green?", "$POPCAT", POPCAT);
eq(pinnedQ, `will $POPCAT (${POPCAT}) close the next 5m candle green?`, "the address goes in after the cashtag");
eq(parsePriceCall(pinnedQ), { kind: "candle", asset: POPCAT, size: "5m", which: "next", test: { kind: "green" } }, "with its address it is that token's candle");
eq(parsePriceCall(`will ${POPCAT} be above 0.03 in 10 minutes?`), { kind: "at", asset: POPCAT, when: { kind: "in", minutes: 10 }, test: { kind: "above", level: 0.03 } },
  "an address typed alone is the token, and none of its digits is a level or a length");
eq(parsePriceCall(`will ${POPCAT} hit 0.05 today?`)?.kind, "touch", "a touch on a token reads like a coin's");
eq(withCoin("will $POPCAT close the 5m candle green?", "BTC"), null, "a cashtag question never takes the last call's coin");
eq(shortMints(`call: "will $POPCAT (${POPCAT}) close green?"`), 'call: "will $POPCAT (7GCi…W2hr) close green?"', "the room reads an address by its two ends");
eq(priceText(0.00000004567), "0.00000004567", "a memecoin's fraction of a cent keeps four figures");
eq(priceText(0.02849443), "0.02849443", "...and a price above it reads as before");
eq(checkAsset("popcat"), "$POPCAT", "!check takes a ticker with or without its $");
eq(checkAsset(POPCAT), POPCAT, "...or an address");
eq(checkAsset("??? anything"), null, "...and nothing else");

/* -------------------------------------------------------- which token -- */

const pool = (address: string, base: string, quote: string, volumeH24: number, reserveUsd: number, extra: Partial<Pool> = {}): Pool => ({
  address, name: "", dex: "raydium", baseMint: base, quoteMint: quote, reserveUsd, volumeH24, createdAt: Date.parse("2023-12-12T22:00:11Z"),
  changeH24: -4.1, buysH1: 61, sellsH1: 49, txH24: null, baseFdvUsd: 28_400_000, baseMarketCapUsd: 28_400_000, basePriceUsd: 0.0285, quotePriceUsd: 140, ...extra,
});
const meta = (mint: string, symbol: string, coingeckoId: string | null): TokenMeta => ({ mint, symbol, name: symbol, coingeckoId });

// The search of 1 Dec, as it came back: the real POPCAT's pools, and two fakes
// that say they hold $208M and $213M with about a thousand dollars traded.
const popcatSearch = {
  pools: [
    pool("PoolPopSol", POPCAT, SOL, 118_469, 2_371_591),
    pool("PoolPopUsdc", POPCAT, USDC, 50_729, 472_388),
    pool("PoolFake1", FAKECAT, USDC, 1_105, 208_421_368),
    pool("PoolFake2", "F4keToo1111111111111111111111111111111111", USDC, 23, 213_011_701),
  ],
  tokens: new Map([
    [POPCAT, meta(POPCAT, "POPCAT", "popcat")], [FAKECAT, meta(FAKECAT, "POPCAT", null)],
    ["F4keToo1111111111111111111111111111111111", meta("F4keToo1111111111111111111111111111111111", "POPCAT", null)],
    [SOL, meta(SOL, "SOL", "wrapped-solana")], [USDC, meta(USDC, "USDC", "usd-coin")],
  ]),
};
const pick = chooseToken("$POPCAT", popcatSearch);
ok(pick.ok && pick.meta.mint === POPCAT, "what trades decides the token, never what a pool says it holds");
ok(pick.ok && pick.pool.address === "PoolPopSol", "...and its price is read where it trades most");
const twins = { pools: [pool("PA", TWIN_A, SOL, 90_000, 500_000), pool("PB", TWIN_B, SOL, 60_000, 400_000)],
  tokens: new Map([[TWIN_A, meta(TWIN_A, "TWIN", null)], [TWIN_B, meta(TWIN_B, "TWIN", null)], [SOL, meta(SOL, "SOL", null)]]) };
const twin = chooseToken("$TWIN", twins);
ok(!twin.ok && twin.why === "many", "two tokens trading alike under one ticker are asked about, not guessed");
const listedTwin = chooseToken("$TWIN", { ...twins, tokens: new Map([...twins.tokens, [TWIN_A, meta(TWIN_A, "TWIN", "twin")]]) });
ok(listedTwin.ok && listedTwin.meta.mint === TWIN_A, "...unless one is listed on CoinGecko and the other is not");
ok(!chooseToken("$NOPE", popcatSearch).ok, "a ticker nothing trades under is no token");
// PENGU on 2 Dec, 08:04 UTC: the biggest pool by dollars did not trade that minute; the one that trades most often did.
const penguPools = [
  pool("Humidifi", TWIN_A, USDC, 189_227, 900_000, { txH24: 1_258 }),
  pool("Zerofi", TWIN_A, USDC, 181_028, 700_000, { txH24: 1_817 }),
  pool("Orca", TWIN_A, SOL, 62_047, 300_000, { txH24: 674 }),
  pool("BotDust", TWIN_A, SOL, 900, 12_000, { txH24: 40_000 }),
];
eq(pricePool(penguPools)?.address, "Zerofi", "a token's price is read where it trades most often, among the pools that carry its dollars");
eq(pricePool([pool("A", TWIN_A, SOL, 50_000, 100_000), pool("B", TWIN_A, SOL, 80_000, 100_000)])?.address, "B", "...and by dollars when nothing says how often");

/* -------------------------------------------------------- fake source -- */

const STEP: Record<Timeframe, number> = { second: 1, minute: 60, hour: 3_600, day: 86_400 };
let price = (sec: number): number => 0.028 + (sec % 86_400) * 1e-9;   // rising all day: every candle green
let secondsServed = true;
let ohlcvCalls = 0;
let apiCalls = 0;
/** When set (unix seconds), nobody trades from then on: no candle starts after it until somebody does. */
let quietFrom: number | null = null;
/** Up to when the fake index has every trade (ms): CoinGecko's own clock. */
let indexAt: number | null = null;
const candlesOf = (frame: Timeframe, agg: number, before: number, limit: number): OCandle[] => {
  const step = STEP[frame] * agg;
  const last = Math.floor((quietFrom === null ? before : Math.min(before, quietFrom - 1)) / step) * step;
  const out: OCandle[] = [];
  for (let i = limit - 1; i >= 0; i--) {
    const s = last - i * step;
    const o = price(s), c = price(s + step - 1);
    out.push([s, o, Math.max(o, c) + 1e-7, Math.min(o, c) - 1e-7, c, 100]);
  }
  return out;
};
const api: OnchainApi = {
  async searchPools(q) {
    apiCalls++;
    if (q.toUpperCase() === "POPCAT") return popcatSearch;
    if (q.toUpperCase() === "TWIN") return twins;
    if (q.toUpperCase() === "THIN") return { pools: [pool("PoolThin", THIN, SOL, 2_000, 6_000)], tokens: new Map([[THIN, meta(THIN, "THIN", null)]]) };
    if (q.toUpperCase() === "DOWN") throw new Error("coingecko answered 503");
    return { pools: [], tokens: new Map() };
  },
  async token(mint) {
    apiCalls++;
    if (mint === POPCAT) return { ...meta(POPCAT, "POPCAT", "popcat"), priceUsd: 0.0285, fdvUsd: 28_400_000, marketCapUsd: 28_400_000, volumeH24: 170_000, pools: popcatSearch.pools.slice(0, 2) };
    return null;
  },
  async safety(mint): Promise<TokenSafety | null> {
    apiCalls++;
    if (mint === POPCAT) return { mintable: false, freezable: false, honeypot: null, top10Pct: 41.69, holders: 137_266, gtScore: 84 };
    if (mint === THIN) return { mintable: true, freezable: false, honeypot: null, top10Pct: 88, holders: 210, gtScore: 12 };
    return null;
  },
  async ohlcv(_pool, frame, agg, before, limit) {
    ohlcvCalls++;
    if (frame === "second" && !secondsServed) throw new NotServed("coingecko ohlcv answered 401");
    return candlesOf(frame, agg, before, limit);
  },
  // The pool's newest trade the index has: a few seconds ago, unless the index is
  // behind (indexAt) or nobody has traded since quietFrom.
  async newestTrade() {
    const t = indexAt ?? now - 5_000;
    return quietFrom === null ? t : Math.min(t, quietFrom * 1000 - 1);
  },
};
const kept = new Map<string, string>();
const store: PinStore = { get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, v); } };
let now = Date.parse("2026-12-01T18:02:10Z");
const clock = () => now;

/* --------------------------------------------------------------- desk -- */

const desk = tokenDesk(api, store, clock);
const found = await desk.find("$POPCAT");
ok(found.ok && found.pin.mint === POPCAT && found.pin.pool === "PoolPopSol", "the desk finds the real POPCAT");
ok(found.ok && found.pin.priceUsd === 0.0285, "...with its price where it trades");
const before = apiCalls;
await desk.find("$POPCAT");
eq(apiCalls, before, "a token found is kept a few minutes: a busy chat costs one lookup");
const thin = await desk.find("$THIN");
ok(!thin.ok && thin.why === "thin", "a token traded too thin to settle fairly is not called");
eq(refusalLine(thin as Exclude<typeof thin, { ok: true }>), "$THIN trades too thin to settle fairly: $2.0K in 24h, $6.0K in its pool. One wallet could move it.", "...and the room hears why");
const byMint = await desk.find(POPCAT);
ok(byMint.ok && byMint.pin.symbol === "POPCAT", "an address finds its token too");
const down = await desk.find("$DOWN");
ok(!down.ok && down.why === "unread", "a source that does not answer is said as that, never as no token");
const ghost = await desk.find(GHOST);
ok(!ghost.ok && ghost.why === "none", "an address nothing trades is no token");

const card = await desk.check("$POPCAT");
ok(card.startsWith("$POPCAT (7GCi…W2hr): $0.0285, down 4.1% in 24h. Market cap $28M."), `the card starts with the price and its day: ${card}`);
ok(card.includes("Most traded on Raydium: $2.4M in the pool, $118K traded in 24h, pool"), `...where it trades and how deep: ${card}`);
ok(card.includes("Nobody can mint more or freeze wallets. Top 10 wallets hold 42%. Last hour: 61 buys, 49 sells."), `...who controls it and who holds it, in words: ${card}`);
ok(card.endsWith("Source: CoinGecko"), "...and whose numbers they are");
const thinCard = await desk.check("thin");
ok(thinCard.includes("Its creator can still mint more.") && thinCard.includes("Top 10 wallets hold 88%, so a few wallets can move it.") && thinCard.includes("Too thin for oddie to settle calls on."),
  `a thin token still gets its card, with what to watch out for: ${thinCard}`);
eq(await desk.check("???"), LONG_TAIL_COPY.checkHow, "!check with no token says how");
eq(await desk.check("$NOPE"), LONG_TAIL_COPY.none("$NOPE"), "...and with one nothing trades, says so");

/* ------------------------------------------------------------- prices -- */

const pin = (found as { pin: TokenPin }).pin;
const src = onchainPrices(pin, api, clock);
eq(src.venue, "CoinGecko", "the result line names CoinGecko");
eq(src.settleLagMs, ONCHAIN_SETTLE_LAG_MS, "an onchain number is final only after the index has it");
const c5 = Date.parse("2026-12-01T18:05:00Z");
now = c5 + 5 * 60_000 + 10_000;
eq(await src.candle("$POPCAT", "5m", c5), null, "a candle the index may still be filling is not read");
now = c5 + 5 * 60_000 + ONCHAIN_SETTLE_LAG_MS;
const k5 = await src.candle("$POPCAT", "5m", c5);
eq(k5, { open: price(c5 / 1000 - 1), close: price(c5 / 1000 + 299) }, "a 5m candle is the pool's 5m candle in dollars, opening where the one before it closed, as charts draw it");
const c30 = Date.parse("2026-12-01T17:30:00Z");
eq(await src.candle("$POPCAT", "30m", c30), { open: price(c30 / 1000 - 1), close: price(c30 / 1000 + 1799) }, "a 30m candle is made of the pool's two 15m candles");
const t = Date.parse("2026-12-01T18:03:30Z");
eq(await src.priceAt("$POPCAT", t), price(t / 1000 - 1), "a price at a moment is the last second before it");
secondsServed = false;
const plain = onchainPrices(pin, api, clock);
eq(await plain.priceAt("$POPCAT", t), price(Date.parse("2026-12-01T18:02:00Z") / 1000 + 59), "with no second candles at the door, the last whole minute before it");
secondsServed = true;
const ex = await src.extremes("$POPCAT", Date.parse("2026-12-01T18:02:10Z"), Date.parse("2026-12-01T18:04:20Z"));
ok(ex && ex.low <= price(Date.parse("2026-12-01T18:02:10Z") / 1000) && ex.high >= price(Date.parse("2026-12-01T18:04:19Z") / 1000), "a window's high and low cover its seconds at both ends");
ok(ex && ex.low >= price(Date.parse("2026-12-01T18:02:10Z") / 1000) - 2e-7, "...and nothing before it opened");
ok((await src.highBefore!("$POPCAT", t))! >= price(t / 1000 - 1), "an all-time high reaches back through days, hours, minutes and seconds");

// A pool's numbers up to a moment are whole once it shows a trade after it: the index runs behind.
const c1 = Date.parse("2026-12-01T18:20:00Z");
now = c1 + 60_000 + ONCHAIN_SETTLE_LAG_MS + 20_000;
indexAt = c1 + 30_000;
eq(await src.candle("$POPCAT", "1m", c1), null, "a candle the pool's index has not passed is not read, however long ago it closed");
eq(await src.priceAt("$POPCAT", c1 + 45_000), null, "...nor a price after the pool's newest trade");
now += 16_000;
indexAt = null;
ok(await src.candle("$POPCAT", "1m", c1), "once the pool shows a trade after it, it is");
// A quiet pool: nobody trades from 18:40:00 on. Its minutes are not there, and
// nothing says whether that is nobody trading or the index behind, until QUIET_CAP_MS.
const q30 = Date.parse("2026-12-01T18:30:00Z");
quietFrom = Date.parse("2026-12-01T18:40:00Z") / 1000;
now = q30 + 30 * 60_000 + ONCHAIN_SETTLE_LAG_MS + 20_000;
eq(await src.candle("$POPCAT", "30m", q30), null, "a quiet pool's candle waits: a missing minute may be the index behind");
now = q30 + 30 * 60_000 + QUIET_CAP_MS + 1_000;
eq(await src.candle("$POPCAT", "30m", q30), { open: price(q30 / 1000 - 1), close: price(Date.parse("2026-12-01T18:44:59Z") / 1000) },
  "past the quiet cap, the end of a candle nobody traded in stands at the last trade");
const q1 = Date.parse("2026-12-01T18:50:00Z");
now = q1 + 60_000 + QUIET_CAP_MS + 1_000;
const flat = await src.candle("$POPCAT", "1m", q1);
ok(flat && flat.open === flat.close, `a candle with no trade at all is flat at the last price, so neither green nor red: ${JSON.stringify(flat)}`);
eq(await src.priceAt("$POPCAT", q1 + 30_000), price(Date.parse("2026-12-01T18:39:59Z") / 1000), "a price in a quiet stretch is the last trade's, however long ago");
const still = await src.extremes("$POPCAT", q1, q1 + 60_000);
ok(still && still.high === still.low, "a window nobody traded in has one price: no touch in it");
// A NO that rests on nothing happening waits for the window to be whole; a touch seen is said at once.
const touchQ: PriceCall = { kind: "touch", asset: "$POPCAT", level: 1, dir: "up", until: { kind: "in", minutes: 1 } };
const plan1 = { from: q1, to: q1 + 60_000 };
now = q1 + 60_000 + ONCHAIN_SETTLE_LAG_MS + 5_000;
eq(await readPriceCall(touchQ, plan1, q1, onchainPrices(pin, api, clock), now), null, "no NO while the pool's trades may still be coming in");
now = q1 + 60_000 + QUIET_CAP_MS + 1_000;
eq((await readPriceCall(touchQ, plan1, q1, onchainPrices(pin, api, clock), now) as { outcome: string } | null)?.outcome, "no", "...and NO once they are all in");
quietFrom = null;
const lowTouch: PriceCall = { kind: "touch", asset: "$POPCAT", level: 0.0001, dir: "down", until: { kind: "in", minutes: 60 } };
now = Date.parse("2026-12-01T19:30:00Z");
indexAt = Date.parse("2026-12-01T19:00:00Z");
eq(await readPriceCall({ ...lowTouch, level: 1, dir: "up" }, { from: now - 20 * 60_000, to: now + 40 * 60_000 }, now - 20 * 60_000, onchainPrices(pin, api, clock), now), "wait",
  "on the way, what is in so far is read: nothing touched yet is a wait, never a NO");
indexAt = null;

/* ------------------------------------------------------------- engine -- */

const said: string[] = [];
const logged: string[] = [];
const binance: PriceSource = { venue: "Binance", candle: async () => null, priceAt: async () => null, extremes: async () => null };
let engineDesk = tokenDesk(api, store, clock);
const deps: LiveDeps = {
  store: liveStore, now: clock,
  say: async (_p, _c, text) => { said.push(text); },
  standingsUrl: async () => "https://app.oddie.fun/live/kick/memecoin_mike",
  log: (line) => { logged.push(line); },
  prices: binance,
  get tokens() { return engineDesk; },
};
const msg = (text: string, senderId: string, canRun = false): ChatMessage => ({
  platform: "kick", channelId: "4242", messageId: `m${Math.random()}`, senderId, senderName: senderId, canRun, text,
});
const last = () => said[said.length - 1];
const opened = Date.parse("2026-12-01T18:02:10Z");
const reset = () => { _resetLive(); _resetLiveStore(); said.length = 0; logged.length = 0; kept.clear(); engineDesk = tokenDesk(api, store, clock); now = opened; };

// A memecoin stream, start to finish: nobody settles it by hand.
reset();
eq(await handleChat(msg("!call will $POPCAT close the next 5m candle green?", "mike", true), deps), "opened", "a cashtag call opens");
ok(said[0].startsWith('call: "will $POPCAT (7GCi…W2hr) close the next 5m candle green?" $POPCAT is 7GCi…W2hr on Solana, $0.0285 now (CoinGecko). Settles at 18:10 UTC, on the 18:05-18:10 candle.'),
  `...and the room hears which token, where its price comes from and when it settles: ${said[0]}`);
ok(!said.some((s) => s.includes(POPCAT)), "no line carries the whole address");
const call = await liveStore.current("kick", "4242");
eq(call?.question, `will $POPCAT (${POPCAT}) close the next 5m candle green?`, "the call keeps the token's address in its question");
ok(kept.has(`longtail_pin:${call!.id}`), "...and its pool beside it");
await handleChat(msg("!yes", "anna"), deps);
await handleChat(msg("!no", "bob"), deps);
now = opened + 3 * 60_000 + 1_000;
await lockDue(deps);
ok(last().endsWith("oddie settles it when the 5m candle closes."), `locks, and says it settles itself: ${last()}`);
// A restart between the lock and the result: the wait is gone, the pin is not.
_forgetWaits();
engineDesk = tokenDesk(api, store, clock);
now = Date.parse("2026-12-01T18:10:00Z") + ONCHAIN_SETTLE_LAG_MS + 5_000;
await lockDue(deps);
await lockDue(deps);
const result = said.find((s) => s.startsWith("$POPCAT 5m candle opened"));
ok(result && /^\$POPCAT 5m candle opened 0\.028\d+, closed 0\.028\d+ on CoinGecko\. Result: YES/.test(result), `settles off the pool's own candle, across a restart: ${result}`);
ok(result?.includes('"will $POPCAT (7GCi…W2hr) close the next'), `...naming the token as the room read it, its address cut at the ends and never through the middle: ${result}`);
ok(result?.includes("Called it: @anna."), "...and who called it");
const settled = (await liveStore.unsettled("kick", "4242")).length;
eq(settled, 0, "...and nothing is left waiting");

// A cashtag nothing on Solana answers to stays the mods', as before.
reset();
eq(await handleChat(msg("!call 3m will $TON be above 2 in 10 minutes?", "mike", true), deps), "opened", "a cashtag oddie cannot find still opens");
ok(said[0].includes("$TON isn't on a Solana pool oddie can read, so a mod settles this one."), `...and says the mods settle it: ${said[0]}`);
eq((await liveStore.current("kick", "4242"))?.question, "will $TON be above 2 in 10 minutes?", "...with the question as it was asked");
await handleChat(msg("!yes", "anna"), deps);
now = opened + 3 * 60_000 + 1_000;
await lockDue(deps);
ok(last().includes("Mods settle it with !call yes or !call no."), `...and the lock hands it to them: ${last()}`);

// Two tokens alike under one ticker, or one too thin: the mods', with the reason.
reset();
await handleChat(msg("!call will $TWIN close the next 5m candle green?", "mike", true), deps);
ok(said[0].includes("More than one token trades as $TWIN, so a mod settles this one."), `twins: ${said[0]}`);
reset();
await handleChat(msg("!call will $THIN close the next 5m candle green?", "mike", true), deps);
ok(said[0].includes("$THIN trades too thin to settle fairly, so a mod settles this one."), `thin: ${said[0]}`);

// A market cap is no price: "hit 50m" on a $0.0285 token would be a NO that can never be anything else.
reset();
eq(await handleChat(msg("!call will $POPCAT hit 50m today?", "mike", true), deps), "opened", "a market-cap call still opens");
ok(said[0].includes("That reads like a market cap, and $POPCAT trades at $0.0285, so a mod settles this one."), `...for the mods, saying where the price is: ${said[0]}`);
eq((await liveStore.current("kick", "4242"))?.question, "will $POPCAT hit 50m today?", "...with no address written in, so nothing reads it as a price");
reset();
await handleChat(msg("!call will $POPCAT go above 0.03 mcap this hour?", "mike", true), deps);
ok(said[0].includes("That reads like a market cap"), `"mcap" says it outright: ${said[0]}`);
reset();
await handleChat(msg("!call will $POPCAT go above 0.03 this hour no cap?", "mike", true), deps);
ok(said[0].includes("$POPCAT is 7GCi…W2hr on Solana"), `"no cap" is no market cap: ${said[0]}`);
reset();
eq(await handleChat(msg(`!call will ${POPCAT} hit 50m today?`, "mike", true), deps), "token-refused", "an address with a market-cap level does not open");
eq(last(), "That reads like a market cap, and $POPCAT trades at $0.0285. Ask with a price and oddie settles it.", "...and says where the price is");

// An address typed in the question is that token; one nothing trades does not open.
reset();
eq(await handleChat(msg(`!call will ${POPCAT} be above 0.03 in 10 minutes?`, "mike", true), deps), "opened", "an address opens as its token");
ok(said[0].includes("$POPCAT is 7GCi…W2hr on Solana") && said[0].includes("Settles at 18:12 UTC."), `...named by its ticker: ${said[0]}`);
reset();
eq(await handleChat(msg(`!call will ${GHOST} be above 0.03 in 10 minutes?`, "mike", true), deps), "token-refused", "an address nothing trades does not open");
eq(last(), "I can't find that address trading on Solana.", "...and the room hears why");

// !check: anybody's, a card in words, not fifty of them a minute.
reset();
eq(await handleChat(msg("!check $POPCAT", "anna"), deps), "check", "a viewer checks a token");
ok(last().startsWith("$POPCAT (7GCi…W2hr): $0.0285"), `...and gets its card: ${last()}`);
now += 2_000;
eq(await handleChat(msg("!check popcat", "bob"), deps), "check-quiet", "the room hears one card at a time");
now += 10_000;
eq(await handleChat(msg("!check popcat", "bob"), deps), "check", "...and the next one after a few seconds");
now += 11_000;
eq(await handleChat(msg("!check thin", "anna"), deps), "check-quiet", "one person gets a card a minute");

// Pages and cards read a token's address by its ends too, and keep its case when the question is shouted.
const tokenQ = `will $PENGU (2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv) close the next 5m candle green?`;
const html = callPageHtml("<html><head><title>oddie</title></head></html>", { question: tokenQ, outcome: "no", yes: 1, no: 0 }, "twitch",
  { slug: "levvercetti", name: "levvercetti" }, "https://app.oddie.fun/live/twitch/levvercetti/call/63", "https://app.oddie.fun/card.png");
ok(html.includes("NO: will $PENGU (2zMM…uauv) close the next 5m candle green?") && !html.includes("2zMMhcVQ"), "a call's page names the token by its address's ends");
ok(callPost({ question: tokenQ, outcome: "no", yes: 1, no: 0 }, "twitch", { slug: "levvercetti", name: "levvercetti" }).includes("(2zMM…uauv)"), "...and so does the post it writes");
const svg = renderCalledItCard({ question: tokenQ, outcome: "no", channel: "levvercetti", where: "Twitch", calledIt: [], frameJpeg: null, chatVoted: null, how: "$PENGU 5m candle opened 0.00446013, closed 0.00445984 on CoinGecko." });
ok(svg.includes("2zMM…uauv") && svg.includes("$PENGU") && !svg.includes("2ZMM"), "the card shouts the question and keeps the address's own case");

console.log(`test-long-tail: ${checks} checks passed`);
