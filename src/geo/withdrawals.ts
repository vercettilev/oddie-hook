/**
 * WHAT A WALLET CAN TAKE OUT, for the withdrawal page a closed country gets
 * (siteAccess.ts). Pure: what the chain holds for the wallet goes in, the rows
 * of the page come out.
 *
 * Four things pay a wallet, and each row names the one it is, because each is
 * a different transaction:
 *
 *   claim    a settled market: a payout, a stake nobody could win, or only the
 *            deposit of a bet that lost
 *   refund   a market nobody settled in 30 days: the whole stake
 *   fee      the opener's share of a settled market
 *   offer    a seat still up for sale: its deposit
 *
 * A bet on a market that is still running is not a row. It is listed apart,
 * with the date its money can come out, so it never reads as gone.
 */
import type { MarketRead, WalletHoldings } from "../chain/oddieChain.js";
import { refundOpensAt } from "../chain/oddieChain.js";
import { payoutLamports } from "../store/economy.js";

export interface WithdrawRow {
  kind: "claim" | "refund" | "fee" | "offer";
  why: "won" | "returned" | "lost" | "unsettled" | "opened" | "offered";
  slug: string;
  question: string;
  /** What arrives in the wallet, before Solana's own fee: the money and, where
   *  an account closes with it, the deposit that account was holding. */
  lamports: number;
}
export interface WaitingRow { question: string; lamports: number; closesAt: number; refundAt: number }
export interface WithdrawList { ready: WithdrawRow[]; waiting: WaitingRow[]; unreadable: number }

export function withdrawList(
  h: WalletHoldings,
  states: ReadonlyMap<string, MarketRead>,
  names: ReadonlyMap<string, { slug: string; question: string }>,
  now: number,
): WithdrawList {
  const ready: WithdrawRow[] = [], waiting: WaitingRow[] = [];
  // Counted and said on the page. "We could not check" and "you have nothing"
  // are opposite facts about somebody's money.
  let unreadable = h.unreadable;

  for (const { market, position, deposit } of h.positions) {
    const read = states.get(market), name = names.get(market);
    if (!read?.ok || !name) { unreadable++; continue; }
    const m = read.state;
    if (position.claimed) continue;
    const side = m.winningSide;
    if (m.resolved && side) {
      const onWinner = side === "yes" ? m.totalYesLamports : m.totalNoLamports;
      const leg = side === "yes" ? position.amountYes : position.amountNo;
      // Nobody on the winning side: the program pays every stake back whole.
      const why = onWinner === 0 ? "returned" : leg > 0 ? "won" : "lost";
      const pays = payoutLamports(why === "returned" ? position.lamports : leg, side, { ...m, winningSide: side });
      ready.push({ kind: "claim", why, ...name, lamports: pays + deposit });
      continue;
    }
    const refundAt = refundOpensAt(m.closeTime);
    if (now > refundAt) ready.push({ kind: "refund", why: "unsettled", ...name, lamports: position.lamports + deposit });
    else waiting.push({ question: name.question, lamports: position.lamports, closesAt: m.closeTime, refundAt });
  }

  for (const { market, state: m } of h.opened) {
    if (!m.resolved || m.creatorFeeClaimed || m.creatorFeeLamports <= 0) continue;
    const name = names.get(market);
    if (!name) { unreadable++; continue; }
    ready.push({ kind: "fee", why: "opened", ...name, lamports: m.creatorFeeLamports });
  }

  for (const { market, deposit } of h.offers) {
    const name = names.get(market);
    if (!name) { unreadable++; continue; }
    ready.push({ kind: "offer", why: "offered", ...name, lamports: deposit });
  }

  ready.sort((a, b) => b.lamports - a.lamports);
  waiting.sort((a, b) => a.closesAt - b.closesAt);
  return { ready, waiting, unreadable };
}
