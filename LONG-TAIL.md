# Long Tail: any Solana token, called in a stream's chat

Built for **Long Tail**, the Solana hackathon by CoinGecko API and Superteam
(1 to 15 Dec 2026), on top of oddie's live chat engine.

## Before 1 Dec

oddie runs calls in livestream chats on Kick, Twitch and X. A mod types
`!call <question>`, the chat answers `!yes` or `!no`, and oddie settles the call
itself when it can read the answer. For a price it read Binance, so a chat could
only call the few dozen coins Binance lists. A memecoin stream's chat talks about
tokens that trade only in Solana pools, and none of them could be called: the mods
had to settle every one by hand.

## What is new since 1 Dec

1. **Any Solana token, by cashtag or address.**
   `!call will $POPCAT close the next 5m candle green?` opens a call oddie settles
   itself. So do touches (`will $FARTCOIN hit 0.1 this hour?`), holds, a price at a
   time, and new all-time highs, the same shapes oddie already read for BTC.
2. **The right token.** A ticker is anybody's. One search for POPCAT on 1 Dec
   returned the real token and two fakes whose pools claimed $208M and $213M of
   liquidity with about $1,100 traded in a day. oddie picks the token by what
   actually trades, prefers a token CoinGecko lists over an unlisted twin, asks for
   the address when two real tokens share a ticker, and does not settle a token
   that trades too thin to be fair (one wallet could move it). The token's address
   is written into the call, so the call stays about that token until its result,
   across restarts.
3. **Settled off the token's own pool.** Candles come through CoinGecko from the
   Solana pool where the token trades most often, among the pools that carry a
   real share of its dollars (a candle only moves when its pool trades, and a
   memecoin's trades are spread over many pools): minutes, hours and days, and
   seconds at the edges of a window with a paid key. A candle opens where the one before it
   closed, as every chart draws it. A result is read once CoinGecko's index has
   passed its moment: oddie reads the index's clock off a pool that trades every
   second, because a quiet memecoin pool's candles cannot say whether a minute is
   missing because nobody traded or because the index is behind. Past the index,
   a minute with no trade is a minute the price stood still.
4. **`!check <token>`.** Anybody in the chat gets a token's card in plain words:
   its price and its day, how deep and how old its pool is, whether its creator can
   still mint more or freeze wallets, how much the ten biggest wallets hold, and
   buys against sells in the last hour.
5. **A terminal demo**, so the whole thing runs without a stream (below).

The new code: [`src/price/coingecko.ts`](src/price/coingecko.ts),
[`src/live/longTail.ts`](src/live/longTail.ts),
[`scripts/test-long-tail.ts`](scripts/test-long-tail.ts) and
[`scripts/long-tail-demo.ts`](scripts/long-tail-demo.ts), wired into the engine in
[`src/live/priceCall.ts`](src/live/priceCall.ts) (cashtags and addresses) and
[`src/live/calls.ts`](src/live/calls.ts) (the lookup before a call opens, the
token pinned to it, its price source, `!check`).

## What it looks like

A live call in a Twitch chat on 2 Dec 2026: the chat called PENGU's next 5m
candle, and oddie read it off PENGU's busiest pool through CoinGecko and settled
it by itself. The card it made, and the call's page with CoinGecko's credit
under the card ([the page](https://app.oddie.fun/live/twitch/levvercetti/call/63)):

![The call's card: will $PENGU (2zMM…uauv) close the next 5m candle green? NO. $PENGU 5m candle opened 0.00446013, closed 0.00445984 on CoinGecko.](docs/long-tail/call-card.png)

![The call's page on app.oddie.fun, with "Price data by CoinGecko" under the card](docs/long-tail/call-page.jpg)

## How the CoinGecko API is used

| Endpoint | What oddie does with it |
| --- | --- |
| `GET /onchain/search/pools` (`network=solana`, `include=base_token,quote_token,dex`) | Which token a cashtag means (grouped by token, ranked by 24h volume, CoinGecko listing as the tie-breaker), and which of its pools trades most often |
| `GET /onchain/networks/solana/tokens/{address}` (`include=top_pools`) | A token named by its address: price, market cap, the pool to read it from |
| `GET /onchain/networks/solana/tokens/{address}/info` | `!check`: mint and freeze authority, honeypot flag, the top 10 wallets' share |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/{second,minute,hour,day}` (`token={address}`, `include_empty_intervals=true`) | Every result: a candle's open and close, a window's high and low, the price at a moment, the all-time high before a call |
| `GET /onchain/networks/solana/pools/{pool}/trades` | Whether a pool's numbers are all in: a trade after the moment a result is about |

With `COINGECKO_API_KEY` oddie reads `pro-api.coingecko.com` (header
`x-cg-pro-api-key`, never in a URL or a log). With `COINGECKO_DEMO_API_KEY` it reads
the Demo plan. With neither it reads CoinGecko's public onchain API, which has the
same data at about 30 calls a minute and no second candles.

Every chat line built on CoinGecko's numbers names it: "on CoinGecko" in a result,
"(CoinGecko)" when a call opens, "Source: CoinGecko" on a card.

## How Solana is used

- The tokens are Solana tokens. A call is pinned to the token's mint address and
  read off a Solana DEX pool (Raydium, Orca, Meteora, PumpSwap and the rest
  CoinGecko indexes).
- oddie's markets live on its Solana program
  [`3SYG7hzQBYGc853BGTxcBtTLefESaP9DqP5aHbvgnYsu`](https://explorer.solana.com/address/3SYG7hzQBYGc853BGTxcBtTLefESaP9DqP5aHbvgnYsu):
  `!oddie <claim>` in a chat opens a pari-mutuel market in SOL, and a claim about a
  token's price settles from that token's onchain candles.

## Run it

Node 20 or later.

```bash
npm install
cp .env.example .env      # optional: put a CoinGecko API key in it
npm run demo:long-tail
```

You type as the streamer; start a line with `@name` to type as a viewer:

```
!check $POPCAT
!call will $POPCAT close the next 1m candle green?
@anna !yes
@bob !no
```

A 1m candle call settles a minute or so after its candle closes, and a few
minutes later when the pool is quiet (a pool's numbers are taken as all in once it
shows a trade after the candle, or after six quiet minutes). A session on real
data through a paid key, 1 Dec 2026 (nobody traded PENGU's main pool in that
minute, so the candle stood still and the answer was NO):

```
chat> !check $POPCAT
  oddie> $POPCAT (7GCi…W2hr): $0.02839232, up 5.6% in 24h. Market cap $28M. Most traded on Raydium: $2.4M in the pool, $120K traded in 24h, pool 3 years old. Nobody can mint more or freeze wallets. Top 10 wallets hold 42%. Last hour: 41 buys, 26 sells. Source: CoinGecko
chat> !call will $PENGU close the next 1m candle green?
  oddie> call: "will $PENGU (2zMM…uauv) close the next 1m candle green?" $PENGU is 2zMM…uauv on Solana, $0.00452363 now (CoinGecko). Settles at 18:43 UTC, on the 18:42-18:43 candle. Type !yes or !no, locks in 2 min
chat> @anna !yes
  oddie> @anna yes → 100% yes, 2 min left
chat> @bob !no
chat> @carla !yes
  oddie> Calls are locked: 67% YES from 3 calls. oddie settles it when the 1m candle closes.
  oddie> $PENGU 1m candle opened 0.00452363, closed 0.00452363 on CoinGecko. Result: NO on "will $PENGU (2zMM…uauv) close the next 1m candle…" Chat voted yes. Called it: @bob.
```

Tests, offline, with a fake API: `npm run test-long-tail`. The whole suite:
`npm test`.

## Limits

- oddie settles a token only if the pool it is read from did at least $10K in
  24h and holds at least $10K (`LONGTAIL_MIN_VOLUME_USD`, `LONGTAIL_MIN_RESERVE_USD`).
  Below that a cashtag call still opens and a mod settles it; a typed address
  does not open.
- A cashtag oddie cannot tell apart from a twin is left to the mods too; with the
  address in the question oddie settles it.
- Market cap questions ("will it hit 10m mc?") are not read yet: ask with a price.
- Without a paid key there are no second candles, so the edges of a window are
  read to the minute.
- A memecoin pool can go a minute without a trade, and its 1m candle then
  stands still (neither green nor red). Calls on 5m candles and longer say more.
