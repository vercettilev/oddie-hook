/**
 * COINGECKO'S ONCHAIN API, FOR THE LONG TAIL (Long Tail hackathon, Dec 2026).
 *
 * A live chat's price calls were read off Binance (src/live/priceCall.ts), so
 * they reached only the coins Binance lists. A memecoin stream's chat talks
 * about tokens no exchange lists: they trade in Solana pools, and CoinGecko's
 * onchain API indexes those pools, their candles down to the second, their
 * trades, and what is known about each token (who can still mint it, who holds
 * it). src/live/longTail.ts turns that into calls and into !check.
 *
 * WHICH DOOR. With COINGECKO_API_KEY the paid API (pro-api.coingecko.com,
 * Analyst plan and up: second candles, more calls a minute). With
 * COINGECKO_DEMO_API_KEY the free Demo plan. With neither, the same onchain
 * data through GeckoTerminal's public API, which CoinGecko serves with no key
 * at about 30 calls a minute: it shares the oracle's queue (src/price/feed.ts)
 * so the two never go over that together. The key only ever travels in a
 * header, never in a URL, a log line or an error.
 */
import { geckoTerminalSlot } from "./feed.js";

const PRO = "https://pro-api.coingecko.com/api/v3/onchain";
const DEMO = "https://api.coingecko.com/api/v3/onchain";
const PUBLIC = "https://api.geckoterminal.com/api/v2";
const NETWORK = "solana";
const TIMEOUT_MS = 10_000;
/** A live chat is waiting on the answer: two short retries with a key. The
 *  public door answers 429 whenever its shared minute is used up (measured
 *  1 Dec, a few seconds after a burst of searches), so it waits longer. */
const BACKOFF_MS: Record<Door, number[]> = { pro: [800, 2_500], demo: [1_500, 4_000], public: [4_000, 10_000, 20_000] };

export type Door = "pro" | "demo" | "public";

function door(): { door: Door; base: string; headers: Record<string, string> } {
  const pro = (process.env.COINGECKO_API_KEY ?? "").trim();
  if (pro) return { door: "pro", base: PRO, headers: { "x-cg-pro-api-key": pro } };
  const demo = (process.env.COINGECKO_DEMO_API_KEY ?? "").trim();
  if (demo) return { door: "demo", base: DEMO, headers: { "x-cg-demo-api-key": demo } };
  return { door: "public", base: PUBLIC, headers: {} };
}

/** Which door the API is read through now, for the boot log. Never the key. */
export const coingeckoDoor = (): Door => door().door;

export class NotFound extends Error {}
/** A request this plan or this door does not serve (a second candle without a paid key). */
export class NotServed extends Error {}

async function getJson(path: string): Promise<any> {
  const d = door();
  const backoff = BACKOFF_MS[d.door];
  let last: Error = new Error("never ran");
  for (let i = 0; i <= backoff.length; i++) {
    if (d.door === "public") await geckoTerminalSlot();
    try {
      const r = await fetch(`${d.base}${path}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: "application/json", "user-agent": "oddie/1.0 (+https://oddie.fun)", ...d.headers },
      });
      if (r.status === 404) throw new NotFound(`coingecko ${path.split("?")[0]} answered 404`);
      if (r.status === 400 || r.status === 401 || r.status === 403) throw new NotServed(`coingecko ${path.split("?")[0]} answered ${r.status}`);
      if (!r.ok) throw new Error(`coingecko ${path.split("?")[0]} answered ${r.status}`);
      return await r.json();
    } catch (e) {
      if (e instanceof NotFound || e instanceof NotServed) throw e;
      last = e as Error;
      if (i < backoff.length) await new Promise((res) => setTimeout(res, backoff[i]));
    }
  }
  throw last;
}

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};
/** "solana_7GCi..." -> "7GCi...": ids arrive namespaced, the paths want the bare address. */
const bare = (id: unknown): string => String(id ?? "").replace(/^[a-z0-9-]+_/i, "");

/** A pool as the search and the token's top pools give it. */
export interface Pool {
  address: string;
  /** "POPCAT / SOL" */
  name: string;
  dex: string | null;
  baseMint: string;
  quoteMint: string;
  /** What the pool holds, in dollars. A fake token can show any number here
   *  (two "POPCAT" pools in one search said $208M and $213M with about $1k
   *  traded in a day), so it never decides which token a ticker means. */
  reserveUsd: number;
  volumeH24: number;
  createdAt: number | null;
  /** Percent, as CoinGecko gives it. */
  changeH24: number | null;
  buysH1: number | null;
  sellsH1: number | null;
  /** Buys and sells in 24h: how often the pool trades, which decides how often its candles move. */
  txH24: number | null;
  baseFdvUsd: number | null;
  baseMarketCapUsd: number | null;
  basePriceUsd: number | null;
  quotePriceUsd: number | null;
}

export interface TokenMeta { mint: string; symbol: string; name: string; coingeckoId: string | null }

export interface TokenData extends TokenMeta {
  priceUsd: number | null;
  fdvUsd: number | null;
  /** Null when CoinGecko has not verified the supply. */
  marketCapUsd: number | null;
  volumeH24: number;
  pools: Pool[];
}

/** What is known about who controls a token and who holds it. */
export interface TokenSafety {
  /** True when somebody can still mint more, false when nobody can, null when not known. */
  mintable: boolean | null;
  freezable: boolean | null;
  honeypot: boolean | null;
  /** The share the ten largest wallets hold, in percent. */
  top10Pct: number | null;
  holders: number | null;
  gtScore: number | null;
}

/** [unix seconds, open, high, low, close, volume], oldest first. */
export type OCandle = [number, number, number, number, number, number];
export type Timeframe = "second" | "minute" | "hour" | "day";

export interface OnchainApi {
  searchPools(query: string): Promise<{ pools: Pool[]; tokens: Map<string, TokenMeta> }>;
  token(mint: string): Promise<TokenData | null>;
  safety(mint: string): Promise<TokenSafety | null>;
  /** Candles of `token`'s price in dollars in `pool`, up to and including the one
   *  holding `before` (unix seconds), oldest first. A quiet stretch between two
   *  trades comes back as candles at the last price; minutes after a pool's last
   *  trade are not there until it trades again. */
  ohlcv(pool: string, frame: Timeframe, aggregate: number, before: number, limit: number, token: string): Promise<OCandle[]>;
  /** When the newest trade CoinGecko has for `pool` happened (ms), or null. */
  newestTrade(pool: string): Promise<number | null>;
}

function poolOf(p: any): Pool | null {
  const a = p?.attributes ?? {};
  const r = p?.relationships ?? {};
  const address = String(a.address ?? bare(p?.id));
  const baseMint = bare(r?.base_token?.data?.id);
  const quoteMint = bare(r?.quote_token?.data?.id);
  if (!address || !baseMint) return null;
  const created = Date.parse(String(a.pool_created_at ?? ""));
  return {
    address, name: String(a.name ?? ""), dex: r?.dex?.data?.id ? String(r.dex.data.id) : null, baseMint, quoteMint,
    reserveUsd: num(a.reserve_in_usd) ?? 0,
    volumeH24: num(a?.volume_usd?.h24) ?? 0,
    createdAt: Number.isFinite(created) ? created : null,
    changeH24: num(a?.price_change_percentage?.h24),
    buysH1: num(a?.transactions?.h1?.buys),
    sellsH1: num(a?.transactions?.h1?.sells),
    txH24: (() => { const b = num(a?.transactions?.h24?.buys), x = num(a?.transactions?.h24?.sells); return b === null && x === null ? null : (b ?? 0) + (x ?? 0); })(),
    baseFdvUsd: num(a.fdv_usd),
    baseMarketCapUsd: num(a.market_cap_usd),
    basePriceUsd: num(a.base_token_price_usd),
    quotePriceUsd: num(a.quote_token_price_usd),
  };
}

function metaOf(t: any): TokenMeta | null {
  const a = t?.attributes ?? {};
  const mint = String(a.address ?? bare(t?.id));
  if (!mint) return null;
  return { mint, symbol: String(a.symbol ?? ""), name: String(a.name ?? ""), coingeckoId: a.coingecko_coin_id ? String(a.coingecko_coin_id) : null };
}

/** "no", null or "" is nobody; an address or "yes" is somebody. */
function authority(v: unknown): boolean | null {
  if (v === null) return false;
  if (v === undefined) return null;
  const s = String(v).trim().toLowerCase();
  if (!s || s === "no" || s === "none") return false;
  if (s === "unknown") return null;
  return true;
}

export const coingeckoOnchain: OnchainApi = {
  async searchPools(query) {
    const q = new URLSearchParams({ query, network: NETWORK, include: "base_token,quote_token,dex", page: "1" });
    const d = await getJson(`/search/pools?${q}`);
    const pools = ((d?.data ?? []) as any[]).map(poolOf).filter((p): p is Pool => p !== null);
    const tokens = new Map<string, TokenMeta>();
    for (const inc of (d?.included ?? []) as any[]) {
      if (inc?.type !== "token") continue;
      const m = metaOf(inc);
      if (m) tokens.set(m.mint, m);
    }
    return { pools, tokens };
  },

  async token(mint) {
    let d: any;
    try {
      d = await getJson(`/networks/${NETWORK}/tokens/${encodeURIComponent(mint)}?include=top_pools`);
    } catch (e) {
      if (e instanceof NotFound) return null;
      throw e;
    }
    const meta = metaOf(d?.data);
    if (!meta) return null;
    const a = d?.data?.attributes ?? {};
    const pools = ((d?.included ?? []) as any[]).filter((x) => x?.type === "pool").map(poolOf).filter((p): p is Pool => p !== null);
    return {
      ...meta,
      priceUsd: num(a.price_usd), fdvUsd: num(a.fdv_usd), marketCapUsd: num(a.market_cap_usd),
      volumeH24: num(a?.volume_usd?.h24) ?? 0, pools,
    };
  },

  async safety(mint) {
    let d: any;
    try {
      d = await getJson(`/networks/${NETWORK}/tokens/${encodeURIComponent(mint)}/info`);
    } catch (e) {
      if (e instanceof NotFound) return null;
      throw e;
    }
    const a = d?.data?.attributes;
    if (!a) return null;
    const honeypot = a.is_honeypot === true || a.is_honeypot === "yes" ? true : a.is_honeypot === false || a.is_honeypot === "no" ? false : null;
    return {
      mintable: authority(a.mint_authority), freezable: authority(a.freeze_authority), honeypot,
      top10Pct: num(a?.holders?.distribution_percentage?.top_10),
      holders: num(a?.holders?.count),
      gtScore: num(a.gt_score),
    };
  },

  async ohlcv(pool, frame, aggregate, before, limit, token) {
    const q = new URLSearchParams({
      aggregate: String(aggregate), before_timestamp: String(Math.floor(before)), limit: String(Math.max(1, Math.min(1000, limit))),
      currency: "usd", token, include_empty_intervals: "true",
    });
    const d = await getJson(`/networks/${NETWORK}/pools/${encodeURIComponent(pool)}/ohlcv/${frame}?${q}`);
    const list: any[] = d?.data?.attributes?.ohlcv_list ?? [];
    return list
      .filter((c) => Array.isArray(c) && c.length >= 5 && c.slice(0, 5).every((x: unknown) => Number.isFinite(Number(x))))
      .map((c) => [Number(c[0]), Number(c[1]), Number(c[2]), Number(c[3]), Number(c[4]), Number(c[5] ?? 0)] as OCandle)
      .sort((x, y) => x[0] - y[0]);
  },

  async newestTrade(pool) {
    const d = await getJson(`/networks/${NETWORK}/pools/${encodeURIComponent(pool)}/trades`);
    let newest: number | null = null;
    for (const t of (d?.data ?? []) as any[]) {
      const at = Date.parse(String(t?.attributes?.block_timestamp ?? ""));
      if (Number.isFinite(at) && (newest === null || at > newest)) newest = at;
    }
    return newest;
  },
};
