/**
 * THE LONG TAIL IN A STREAM'S CHAT (Long Tail hackathon by CoinGecko API and
 * Superteam, built from 1 Dec 2026).
 *
 * Price calls were read off Binance (src/live/priceCall.ts), which lists a few
 * hundred coins. A memecoin stream talks about tokens that trade only in
 * Solana pools, and its chat could not call any of them: "will $POPCAT close
 * the next 5m candle green?" stayed a question for the mods to settle by hand.
 * Now a cashtag or an address in a call is a token on Solana, read through
 * CoinGecko's onchain API (src/price/coingecko.ts):
 *
 *   FOUND BEFORE IT OPENS. The ticker is looked up on Solana's pools. Which
 *   token "$POPCAT" means is decided by what trades, never by what a pool says
 *   it holds: one search on 1 Dec gave two fake POPCATs with $208M and $213M
 *   "in the pool" and about a thousand dollars traded in a day. A token CoinGecko
 *   lists beats an unlisted twin; two real contenders are asked about instead
 *   of guessed ("paste the address"). A token traded too thin for a fair result
 *   (one wallet could move it) is not called.
 *
 *   KEPT WITH THE CALL. The token and the pool it is read from are kept with
 *   the call (bot_state, `longtail_pin:<call id>`), so the call is about the
 *   same token from its open to its result, across a restart, whatever else
 *   starts trading under the same ticker meanwhile.
 *
 *   SETTLED OFF THE POOL'S OWN CANDLES. A candle call reads the pool's candles
 *   for the token in dollars; a touch or a hold reads every minute of the
 *   window and, with a paid key, the seconds at its two ends; a price "at"
 *   reads the last second before that moment. Onchain trades reach the index
 *   later than an exchange's, so a result waits ONCHAIN_SETTLE_LAG_MS past its
 *   moment before it is final.
 *
 *   !check <token>. Anybody in chat gets a token's card in plain words: the
 *   price and its day, how deep and how old its pool is, whether its creator
 *   can still mint more or freeze wallets, how much the top ten wallets hold,
 *   and buys against sells in the last hour. Every line that carries
 *   CoinGecko's numbers names it.
 */
import { coingeckoOnchain, NotServed, type OCandle, type OnchainApi, type Pool, type TokenMeta, type TokenSafety, type Timeframe } from "../price/coingecko.js";
import { candleMs, priceText, type Candle, type CandleSize, type PriceCall, type PriceSource } from "./priceCall.js";

const envNumber = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

/** A call's token must have traded this much in a day... */
export const MIN_VOLUME_USD = envNumber("LONGTAIL_MIN_VOLUME_USD", 10_000);
/** ...and hold this much in the pool its price is read from. */
export const MIN_RESERVE_USD = envNumber("LONGTAIL_MIN_RESERVE_USD", 10_000);
/** How long after a moment oddie first tries to read it. The index ran from a
 *  few seconds to about three minutes behind the clock on 1 Dec, paid key and
 *  public door alike; past this, a read still waits for the pool's numbers to be
 *  all in (QUIET_CAP_MS). */
export const ONCHAIN_SETTLE_LAG_MS = envNumber("LONGTAIL_SETTLE_LAG_MS", 45_000);
/** A second token under the same ticker with this share of the first's trading makes the ticker ambiguous. */
const AMBIGUOUS_SHARE = 0.3;
const FOUND_KEPT_MS = 5 * 60_000;
const MISSED_KEPT_MS = 60_000;

/** The token a call is about, and the pool its price is read from. */
export interface TokenPin {
  mint: string;
  symbol: string;
  name: string;
  pool: string;
  dex: string | null;
  reserveUsd: number;
  volumeH24: number;
  createdAt: number | null;
  priceUsd: number | null;
  coingeckoId: string | null;
}

export type Found =
  | { ok: true; pin: TokenPin; pool: Pool; marketCapUsd: number | null; fdvUsd: number | null }
  /** none: nothing trades under it; many: two tokens do; thin: too little trades
   *  (the pin is still there, for a card); unread: the source did not answer. */
  | { ok: false; why: "none" | "many" | "unread"; asked: string; mints?: string[] }
  | { ok: false; why: "thin"; asked: string; pin: TokenPin; pool: Pool; marketCapUsd: number | null; fdvUsd: number | null };

/* -------------------------------------------------------------- words -- */

export const shortMint = (mint: string): string => (mint.length > 10 ? `${mint.slice(0, 4)}…${mint.slice(-4)}` : mint);

/** How chat reads the token: its ticker as a cashtag, or a short address when it has none worth printing. */
export function tokenName(pin: Pick<TokenPin, "symbol" | "mint">): string {
  const s = pin.symbol.replace(/[^A-Za-z0-9]/g, "").slice(0, 15);
  return s ? `$${s.toUpperCase()}` : shortMint(pin.mint);
}

/** The call as the room reads it: the token by its name, whatever address was typed. */
export const shownCall = (pc: PriceCall, pin: TokenPin): PriceCall => ({ ...pc, asset: tokenName(pin) });

export function usd(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(a >= 1e10 ? 0 : 1)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (a >= 1e3) return `$${(n / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K`;
  return `$${Math.round(n)}`;
}

const pct = (n: number): string => `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10}%`;

export function ageText(ms: number): string {
  const h = ms / 3_600_000;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60_000))} minutes`;
  if (h < 48) return `${Math.round(h)} hours`;
  const d = h / 24;
  if (d < 60) return `${Math.round(d)} days`;
  if (d < 730) return `${Math.round(d / 30.4)} months`;
  return `${Math.round(d / 365)} years`;
}

const DEX_NAMES: Record<string, string> = {
  raydium: "Raydium", "raydium-clmm": "Raydium", "raydium-cp": "Raydium", orca: "Orca", meteora: "Meteora",
  "meteora-damm-v2": "Meteora", "meteora-dlmm": "Meteora", pumpswap: "PumpSwap", "pump-fun": "pump.fun", lifinity: "Lifinity",
};
const dexName = (id: string): string => DEX_NAMES[id] ?? id.replace(/[-_].*$/, "").replace(/^./, (c) => c.toUpperCase());

export const LONG_TAIL_COPY = {
  /** In a call's opening line: which token it is, so a wrong one is seen as it opens. */
  pinned: (pin: TokenPin) => `${tokenName(pin)} is ${shortMint(pin.mint)} on Solana${pin.priceUsd === null ? "" : `, $${priceText(pin.priceUsd)} now`} (CoinGecko).`,
  none: (asked: string) => asked.startsWith("$")
    ? `I can't find ${asked} trading on Solana. Paste its address to call it.`
    : "I can't find that address trading on Solana.",
  many: (asked: string, mints: string[]) =>
    `More than one token trades as ${asked}: ${mints.map(shortMint).join(" and ")}. Paste the address of the one you mean.`,
  thin: (pin: TokenPin) =>
    `${tokenName(pin)} trades too thin to settle fairly: ${usd(pin.volumeH24)} in 24h, ${usd(pin.reserveUsd)} in its pool. One wallet could move it.`,
  unread: "Token prices can't be read right now. Try again in a minute.",
  checkHow: "Type !check and a token, like !check $POPCAT or its address.",
  /** A level that reads as a market cap: where the token's price really is. `opens`: the call still opens, the mods' to settle. */
  marketCap: (pin: TokenPin, opens: boolean) =>
    `That reads like a market cap, and ${tokenName(pin)} trades at ${pin.priceUsd === null ? "a few cents or less" : `$${priceText(pin.priceUsd)}`}${opens ? ", so a mod settles this one" : ""}. Ask with a price and oddie settles it.`,
  /** In the opening line of a cashtag question oddie will not settle: why the mods do. */
  byMods: (f: Exclude<Found, { ok: true }>) =>
    f.why === "none" ? `${f.asked} isn't on a Solana pool oddie can read, so a mod settles this one.`
      : f.why === "many" ? `More than one token trades as ${f.asked}, so a mod settles this one. With its address in the question oddie settles it.`
        : f.why === "thin" ? `${tokenName(f.pin)} trades too thin to settle fairly, so a mod settles this one.`
          : "Token prices can't be read right now, so a mod settles this one.",
};

/* A MARKET CAP IS NO PRICE. A memecoin chat counts in market cap: "will $PENGU hit
   300m today?" means a $300M market cap, and read as a price it is $300M a token,
   a call that can only ever be NO. So a token call that says market cap, or names
   a level PRICE_SPAN times past the token's price either way (no memecoin goes
   50x inside one call), is not read as a price: it stays the mods', and the room
   hears why. Not "cap" alone: "no cap" is chat for "honestly". */
const CAP_WORDS = /\b(?:mc|mcap|m\.cap|market ?caps?|marketcaps?|fdv)\b/i;
const PRICE_SPAN = 50;

/** The price levels a call names. */
export function levelsOf(pc: PriceCall): number[] {
  if (pc.kind === "touch" || pc.kind === "hold") return [pc.level];
  if (pc.kind === "at") return [pc.test.level];
  if (pc.kind === "candle" && (pc.test.kind === "above" || pc.test.kind === "below")) return [pc.test.level];
  return [];
}

/** Whether a token call's number reads as a market cap rather than its price. */
export function readsAsMarketCap(question: string, pc: PriceCall, priceUsd: number | null): boolean {
  if (CAP_WORDS.test(question)) return true;
  if (priceUsd === null || !(priceUsd > 0)) return false;
  return levelsOf(pc).some((l) => l / priceUsd > PRICE_SPAN || l / priceUsd < 1 / PRICE_SPAN);
}

/** Why a token call did not open, for the room. */
export function refusalLine(f: Exclude<Found, { ok: true }>): string {
  if (f.why === "none") return LONG_TAIL_COPY.none(f.asked);
  if (f.why === "many") return LONG_TAIL_COPY.many(f.asked, f.mints ?? []);
  if (f.why === "thin") return LONG_TAIL_COPY.thin(f.pin);
  return LONG_TAIL_COPY.unread;
}

/** A token's card for !check, in words somebody new to crypto can read. */
export function cardLine(f: Extract<Found, { pin: TokenPin }>, s: TokenSafety | null, now: number): string {
  const { pin, pool } = f;
  const parts: string[] = [];
  const head = [pin.priceUsd === null ? "" : `$${priceText(pin.priceUsd)}`,
    pool.changeH24 === null ? "" : `${pool.changeH24 >= 0 ? "up" : "down"} ${pct(Math.abs(pool.changeH24))} in 24h`].filter(Boolean).join(", ");
  parts.push(`${tokenName(pin)} (${shortMint(pin.mint)})${head ? `: ${head}` : ""}.`);
  const value = f.marketCapUsd ?? f.fdvUsd;
  if (value !== null && value > 0) parts.push(`${f.marketCapUsd !== null ? "Market cap" : "Valued at"} ${usd(value)}.`);
  const age = pin.createdAt === null ? "" : `, pool ${ageText(now - pin.createdAt)} old`;
  parts.push(`Most traded${pin.dex ? ` on ${dexName(pin.dex)}` : ""}: ${usd(pin.reserveUsd)} in the pool, ${usd(pin.volumeH24)} traded in 24h${age}.`);
  if (s) {
    if (s.mintable === false && s.freezable === false) parts.push("Nobody can mint more or freeze wallets.");
    else {
      if (s.mintable) parts.push("Its creator can still mint more.");
      if (s.freezable) parts.push("Its creator can still freeze wallets.");
    }
    if (s.honeypot) parts.push("Flagged as a honeypot: selling may fail.");
    if (s.top10Pct !== null) parts.push(s.top10Pct >= 50 ? `Top 10 wallets hold ${pct(s.top10Pct)}, so a few wallets can move it.` : `Top 10 wallets hold ${pct(s.top10Pct)}.`);
  }
  if (pool.buysH1 !== null && pool.sellsH1 !== null) parts.push(`Last hour: ${pool.buysH1} buys, ${pool.sellsH1} sells.`);
  if (!f.ok) parts.push("Too thin for oddie to settle calls on.");
  parts.push("Source: CoinGecko");
  return parts.join(" ");
}

/* --------------------------------------------------------------- find -- */

/* WHICH OF A TOKEN'S POOLS ITS PRICE IS READ FROM. A candle moves only when its
   pool trades, and a memecoin's trades are spread over many pools: on 2 Dec at
   08:04 UTC PENGU's biggest pool by dollars (HumidiFi, $189K a day, 1,258 trades)
   had no trade at all, so its 1m candle stood still and the call read NO, while
   ZeroFi ($181K, 1,817 trades) traded and closed green. So among the pools that
   carry a real share of the token's dollars (POOL_VOLUME_SHARE of its biggest,
   which keeps a pool of bot dust out), the one that trades most often is read. */
const POOL_VOLUME_SHARE = 0.25;
export function pricePool(pools: Pool[]): Pool | null {
  const top = Math.max(0, ...pools.map((p) => p.volumeH24));
  const real = pools.filter((p) => p.volumeH24 >= POOL_VOLUME_SHARE * top);
  return real.sort((a, b) => (b.txH24 ?? 0) - (a.txH24 ?? 0) || b.volumeH24 - a.volumeH24)[0] ?? null;
}

/** The token a cashtag means among the pools a search returned, by what trades. */
export function chooseToken(ticker: string, res: { pools: Pool[]; tokens: Map<string, TokenMeta> }):
  { ok: true; meta: TokenMeta; pool: Pool } | { ok: false; why: "none" | "many"; mints?: string[] } {
  const want = ticker.replace(/^\$/, "").toLowerCase();
  const byMint = new Map<string, { meta: TokenMeta; volume: number; pools: Pool[] }>();
  for (const p of res.pools) {
    for (const mint of [p.baseMint, p.quoteMint]) {
      const meta = res.tokens.get(mint);
      if (!meta || meta.symbol.trim().toLowerCase() !== want) continue;
      const seen = byMint.get(mint);
      if (!seen) byMint.set(mint, { meta, volume: p.volumeH24, pools: [p] });
      else { seen.volume += p.volumeH24; seen.pools.push(p); }
    }
  }
  const ranked = [...byMint.values()].sort((a, b) => b.volume - a.volume);
  const [top, next] = ranked;
  if (!top) return { ok: false, why: "none" };
  const listedOverUnlisted = !!top.meta.coingeckoId && !next?.meta.coingeckoId;
  if (next && next.volume >= AMBIGUOUS_SHARE * top.volume && !listedOverUnlisted) return { ok: false, why: "many", mints: [top.meta.mint, next.meta.mint] };
  return { ok: true, meta: top.meta, pool: pricePool(top.pools)! };
}

/** The token's price in a pool, whichever side of it the token is on. */
const priceIn = (p: Pool, mint: string): number | null => (p.baseMint === mint ? p.basePriceUsd : p.quoteMint === mint ? p.quotePriceUsd : null);

function pinOfPool(meta: TokenMeta, p: Pool): TokenPin {
  return {
    mint: meta.mint, symbol: meta.symbol, name: meta.name, pool: p.address, dex: p.dex, reserveUsd: p.reserveUsd,
    volumeH24: p.volumeH24, createdAt: p.createdAt, priceUsd: priceIn(p, meta.mint), coingeckoId: meta.coingeckoId,
  };
}

/** What a !check names: an address, or a ticker with or without its "$". */
export function checkAsset(query: string): string | null {
  const q = query.trim().split(/\s+/)[0] ?? "";
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q)) return q;
  const t = /^\$?([A-Za-z][A-Za-z0-9]{0,14})$/.exec(q);
  return t ? `$${t[1].toUpperCase()}` : null;
}

/* ------------------------------------------------------------- prices -- */

const FRAME_SEC: Record<Timeframe, number> = { second: 1, minute: 60, hour: 3_600, day: 86_400 };
/** A candle size as the pool's candles make it: a timeframe, its aggregate, and how many of those. */
const MAKES: Record<CandleSize, [Timeframe, number, number]> = {
  "1m": ["minute", 1, 1], "3m": ["minute", 1, 3], "5m": ["minute", 5, 1], "15m": ["minute", 15, 1], "30m": ["minute", 15, 2],
  "1h": ["hour", 1, 1], "2h": ["hour", 1, 2], "4h": ["hour", 4, 1], "6h": ["hour", 1, 6], "8h": ["hour", 4, 2], "12h": ["hour", 12, 1], "1d": ["day", 1, 1],
};

/* WHEN A POOL'S NUMBERS ARE ALL IN. A pool's candles cannot tell a minute nobody
   traded from a minute the index has not reached: after a quiet pool's last
   trade its minutes are simply not there until it trades again. On 1 Dec
   POPCAT's main pool had no trade from 18:10 to 18:18 UTC, and a call on the
   18:13 candle waited for a candle that was never coming. Nor is there one clock
   for the whole index: the same minute it ran 45 seconds behind on one busy
   pool and nearly three minutes on another (18:38 UTC, paid key; 5 to 45
   seconds a quarter of an hour earlier). So a pool's numbers up to a moment are
   taken as whole once that pool shows a trade after it, or once QUIET_CAP_MS has
   passed with none: longer than the index was ever seen behind, so by then a
   missing minute is a minute nobody traded, and the price stood where it last
   traded. */
export const QUIET_CAP_MS = envNumber("LONGTAIL_QUIET_CAP_MS", 6 * 60_000);
const NEWEST_KEPT_MS = 10_000;
const newest = new WeakMap<OnchainApi, Map<string, { at: number; t: number | null; pending: Promise<number | null> | null }>>();

/** When the newest trade CoinGecko has for `pool` happened (ms), asked at most every NEWEST_KEPT_MS. */
export async function newestTradeIn(api: OnchainApi, pool: string, now: () => number = Date.now): Promise<number | null> {
  let byPool = newest.get(api);
  if (!byPool) { byPool = new Map(); newest.set(api, byPool); }
  let e = byPool.get(pool);
  if (!e) { e = { at: 0, t: null, pending: null }; byPool.set(pool, e); }
  if (e.t !== null && now() - e.at < NEWEST_KEPT_MS) return e.t;
  const entry = e;
  entry.pending ??= api.newestTrade(pool).catch(() => null).then((t) => {
    entry.t = t;
    entry.at = now();
    entry.pending = null;
    return t;
  });
  return entry.pending;
}

/** A pinned token's price, read off its pool on CoinGecko. The asset each method
 *  is handed is only the name the room reads: the pin says which token. */
export function onchainPrices(pin: TokenPin, api: OnchainApi = coingeckoOnchain, now: () => number = Date.now): PriceSource {
  const sec = (t: number) => Math.floor(t / 1000);
  // Second candles are a paid door's; once the door refuses one, minutes it is.
  let seconds = true;
  const lag = ONCHAIN_SETTLE_LAG_MS;
  /** True once every trade in the pool up to `t` is in: a trade after it is, or it has been quiet past QUIET_CAP_MS. */
  const reached = async (t: number) => {
    if (now() >= t + QUIET_CAP_MS) return true;
    const last = await newestTradeIn(api, pin.pool, now);
    return last !== null && last >= t;
  };

  /** Every candle in [from, to), paged back from `to`, oldest first. */
  async function range(frame: Timeframe, agg: number, from: number, to: number): Promise<OCandle[]> {
    const step = FRAME_SEC[frame] * agg;
    const got = new Map<number, OCandle>();
    let before = sec(to - 1);
    for (let page = 0; page < 6 && before >= sec(from); page++) {
      const want = Math.min(1000, Math.floor((before - sec(from)) / step) + 1);
      const ks = await api.ohlcv(pin.pool, frame, agg, before, want, pin.mint);
      if (!ks.length) break;
      for (const k of ks) if (k[0] >= sec(from) && k[0] < sec(to)) got.set(k[0], k);
      if (ks[0][0] <= sec(from) || ks.length < want) break;
      before = ks[0][0] - 1;
    }
    return [...got.values()].sort((a, b) => a[0] - b[0]);
  }

  /** The seconds in [from, to), or null where the door has no second candles. */
  async function secondsIn(from: number, to: number): Promise<OCandle[] | null> {
    if (!seconds || to <= from) return seconds ? [] : null;
    try { return await range("second", 1, from, to); }
    catch (e) {
      if (e instanceof NotServed) { seconds = false; return null; }
      throw e;
    }
  }

  /** The close of the last candle before `t` (a candle boundary), however long ago the pool last traded. */
  async function closeBefore(frame: Timeframe, agg: number, t: number): Promise<number | null> {
    const ks = await api.ohlcv(pin.pool, frame, agg, sec(t) - 1, 1, pin.mint);
    const k = ks[ks.length - 1];
    return k && k[0] * 1000 < t ? k[4] : null;
  }

  /** The last trade's price before `t`: by the second where the door has them, else the last whole minute. */
  async function priceBefore(t: number): Promise<number | null> {
    const s = await secondsIn(t - 60_000, t);
    if (s?.length) return s[s.length - 1][4];
    return closeBefore("minute", 1, Math.floor(t / 60_000) * 60_000);
  }

  return {
    venue: "CoinGecko",
    settleLagMs: lag,
    complete: reached,
    async candle(_asset, size, openAt): Promise<Candle | null> {
      const ms = candleMs(size);
      // Only the finished candle, once the index has every trade in it.
      if (now() < openAt + ms + lag || !(await reached(openAt + ms))) return null;
      const [frame, agg, parts] = MAKES[size];
      const step = FRAME_SEC[frame] * agg;
      // The candle before it comes too. A pool's candle opens where the one before
      // it closed, as every chart draws it: asked alone, the same candle came back
      // opening at its first trade instead (1 Dec, POPCAT 17:55, 0.028515 alone
      // and 0.028494 with the candles before it), and green or red would hang on
      // how the question was asked. With the candle before, it never does.
      const ks = await range(frame, agg, openAt - step * 1000, openAt + ms);
      const own = ks.filter((k) => k[0] >= sec(openAt));
      // Its pieces in order from its start. Pieces missing at its end are a
      // stretch nobody traded: the price stood at the last trade.
      if (own.length > parts || own.some((k, i) => k[0] !== sec(openAt) + i * step)) return null;
      const prev = ks.find((k) => k[0] === sec(openAt) - step);
      const before = prev ? prev[4] : await closeBefore(frame, agg, openAt);
      const open = before ?? own[0]?.[1] ?? null;
      const close = own.length ? own[own.length - 1][4] : before;
      // A pool that had not traded by then has no candle.
      return open === null || close === null ? null : { open, close };
    },
    async priceAt(_asset, t) {
      if (!(await reached(t))) return null;
      return priceBefore(t);
    },
    // What is in so far: a touch seen is a touch. Whether it is all in is complete()'s to say.
    async extremes(_asset, from, to) {
      // Whole minutes as minutes, the edges by the second, as on Binance: a
      // trade a few seconds before the call opened is not one the room called.
      const fm = Math.ceil(from / 60_000) * 60_000;
      const tm = Math.floor(to / 60_000) * 60_000;
      const ks: OCandle[] = [];
      if (fm < tm) {
        ks.push(...await range("minute", 1, fm, tm));
        ks.push(...((await secondsIn(from, fm)) ?? []), ...((await secondsIn(tm, to)) ?? []));
      } else {
        const s = await secondsIn(from, to);
        // No seconds at this door: the minute it falls in, the nearest the pool can say.
        ks.push(...(s ?? await range("minute", 1, Math.floor(from / 60_000) * 60_000, Math.ceil(to / 60_000) * 60_000)));
      }
      if (!ks.length) {
        // Nobody traded in it: the price stood where it was.
        const p = await priceBefore(from);
        return p === null ? null : { high: p, low: p };
      }
      let high = -Infinity;
      let low = Infinity;
      for (const k of ks) { high = Math.max(high, k[2]); low = Math.min(low, k[3]); }
      return Number.isFinite(high) && Number.isFinite(low) ? { high, low } : null;
    },
    async highBefore(_asset, t) {
      // Days before today (as far back as the pool goes), hours before this one, minutes, then seconds.
      const day = Math.floor(t / 86_400_000) * 86_400_000;
      const hour = Math.floor(t / 3_600_000) * 3_600_000;
      const minute = Math.floor(t / 60_000) * 60_000;
      const ks = [
        ...await range("day", 1, day - 999 * 86_400_000, day),
        ...await range("hour", 1, day, hour),
        ...await range("minute", 1, hour, minute),
        ...((await secondsIn(minute, t)) ?? []),
      ];
      if (!ks.length) return null;
      const high = Math.max(...ks.map((k) => k[2]));
      return Number.isFinite(high) ? high : null;
    },
  };
}

/** A source that has no number for anything: a call whose token could not be
 *  found again goes back to the mods, as any unread price call does. */
export const NO_PRICES: PriceSource = {
  venue: "CoinGecko", settleLagMs: ONCHAIN_SETTLE_LAG_MS,
  // Nothing to wait for: the call goes back to the mods on the usual clock.
  candle: async () => null, priceAt: async () => null, extremes: async () => null,
};

/* --------------------------------------------------------------- desk -- */

export interface PinStore { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<void> }

/** bot_state, loaded when first needed, so the engine does not pull in the database to start. */
const botStatePins: PinStore = {
  async get(k) { return (await import("../store/markets.js")).botStateGet(k); },
  async set(k, v) { return (await import("../store/markets.js")).botStateSet(k, v); },
};

/** Everything the engine asks about tokens (src/live/calls.ts). */
export interface TokenDesk {
  /** The token a call names, ready to pin, or why not. */
  find(asset: string): Promise<Found>;
  keep(callId: string, pin: TokenPin): Promise<void>;
  pinOf(callId: string): Promise<TokenPin | null>;
  prices(pin: TokenPin): PriceSource;
  /** The !check card, or why there is none. */
  check(query: string): Promise<string>;
}

const pinKey = (callId: string) => `longtail_pin:${callId}`;

export function tokenDesk(api: OnchainApi = coingeckoOnchain, store: PinStore = botStatePins, now: () => number = Date.now): TokenDesk {
  const found = new Map<string, { at: number; f: Found }>();
  const pins = new Map<string, TokenPin>();

  async function lookUp(asset: string): Promise<Found> {
    const kept = found.get(asset);
    if (kept && now() - kept.at < (kept.f.ok ? FOUND_KEPT_MS : MISSED_KEPT_MS)) return kept.f;
    let f: Found;
    try {
      if (asset.startsWith("$")) {
        const res = await api.searchPools(asset.slice(1));
        const pick = chooseToken(asset, res);
        if (!pick.ok) f = { ok: false, why: pick.why, asked: asset, mints: pick.mints };
        else {
          const base = pick.pool.baseMint === pick.meta.mint;
          f = graded(pinOfPool(pick.meta, pick.pool), pick.pool, base ? pick.pool.baseMarketCapUsd : null, base ? pick.pool.baseFdvUsd : null, asset);
        }
      } else {
        const t = await api.token(asset);
        let pools = (t?.pools ?? []).filter((p) => p.baseMint === asset || p.quoteMint === asset);
        // A token answered without its pools: the search knows them by the address too.
        if (t && !pools.length) pools = (await api.searchPools(asset)).pools.filter((p) => p.baseMint === asset || p.quoteMint === asset);
        const pool = pricePool(pools);
        if (!t || !pool) f = { ok: false, why: "none", asked: asset };
        else {
          const pin = pinOfPool(t, pool);
          if (t.priceUsd !== null) pin.priceUsd = t.priceUsd;
          f = graded(pin, pool, t.marketCapUsd, t.fdvUsd, asset);
        }
      }
    } catch {
      return { ok: false, why: "unread", asked: asset };
    }
    found.set(asset, { at: now(), f });
    if (found.size > 500) for (const k of [...found.keys()].slice(0, 250)) found.delete(k);
    return f;
  }

  function graded(pin: TokenPin, pool: Pool, marketCapUsd: number | null, fdvUsd: number | null, asked: string): Found {
    if (pin.volumeH24 < MIN_VOLUME_USD || pin.reserveUsd < MIN_RESERVE_USD) return { ok: false, why: "thin", asked, pin, pool, marketCapUsd, fdvUsd };
    return { ok: true, pin, pool, marketCapUsd, fdvUsd };
  }

  return {
    find: lookUp,
    async keep(callId, pin) {
      pins.set(callId, pin);
      if (pins.size > 2000) for (const k of [...pins.keys()].slice(0, 1000)) pins.delete(k);
      await store.set(pinKey(callId), JSON.stringify(pin));
    },
    async pinOf(callId) {
      const mem = pins.get(callId);
      if (mem) return mem;
      const raw = await store.get(pinKey(callId));
      if (!raw) return null;
      try {
        const pin = JSON.parse(raw) as TokenPin;
        if (!pin?.mint || !pin?.pool) return null;
        pins.set(callId, pin);
        return pin;
      } catch { return null; }
    },
    prices: (pin) => onchainPrices(pin, api, now),
    async check(query) {
      const asset = checkAsset(query);
      if (!asset) return LONG_TAIL_COPY.checkHow;
      const f = await lookUp(asset);
      if (!f.ok && f.why !== "thin") return refusalLine(f);
      const card = f as Extract<Found, { pin: TokenPin }>;
      const safety = await api.safety(card.pin.mint).catch(() => null);
      return cardLine(card, safety, now());
    },
  };
}

/** The desk the live engines use: CoinGecko's API, pins in bot_state. */
export const liveTokens: TokenDesk = tokenDesk();
