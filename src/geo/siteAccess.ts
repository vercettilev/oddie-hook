/**
 * ODDIE, SEEN FROM A COUNTRY THE OPERATOR HAS CLOSED.
 *
 * From a country in OPERATOR_BLOCKED_COUNTRIES (restrictedRegions.ts) nothing
 * of the product answers: no landing, no market, no API. What is left is the
 * way out for money that is already here: one page, and the calls that take
 * money OUT of a market.
 *
 * A LIST OF WHAT IS OPEN, NOT OF WHAT IS SHUT. Exact method, exact path, so a
 * route added tomorrow is closed there without anybody remembering this file.
 *
 * Everybody else gets next() and nothing more: no header, no redirect, no log
 * line. That includes a visitor whose country could not be determined.
 *
 * The country is resolveClientCountry's answer, so Cloudflare's header counts
 * only on a request its zone stamped (src/net/edge.ts).
 */
import { readFileSync } from "node:fs";
import type { Request, RequestHandler, Response } from "express";
import { resolveClientCountry } from "./resolveClientCountry.js";
import { isOperatorBlocked } from "./restrictedRegions.js";

const file = (name: string): string => readFileSync(new URL(name, import.meta.url), "utf8");
const CLOSED_HTML = file("./closed.html");
const WITHDRAW_HTML = file("./withdraw.html");

/** What the withdrawal page is drawn with, what it reads, and what it sends.
 *  The last one is a relay that also carries stakes, so from a closed country
 *  it asks one more question (isWithdrawalTx in oddieChain.ts). */
const WAY_OUT: ReadonlySet<string> = new Set([
  "GET /brand/mark.webp",
  "GET /fonts/anton-latin.woff2",
  "GET /fonts/nunito-latin.woff2",
  "GET /api/withdraw",
  "POST /api/chain/claim/prepare",
  "POST /api/chain/refund/prepare",
  "POST /api/chain/creator-fee/prepare",
  "POST /api/chain/listing/cancel",
  "POST /api/chain/submit",
]);

/** Kick and Twitch call these themselves and sign every byte. They are not
 *  visitors, and one address filed under the wrong country would silence the
 *  bot for everybody. */
const SIGNED_WEBHOOKS: ReadonlySet<string> = new Set([
  "POST /live/kick/webhook",
  "POST /live/twitch/webhook",
]);

/** The closed country this request comes from, or null: open, or unknown. */
export function operatorBlockedCountry(req: Request): string | null {
  const { country } = resolveClientCountry(req);
  return isOperatorBlocked(country) ? country : null;
}

/** The one refusal every API answers with. Never stored, by a browser or by
 *  Cloudflare: the next person to ask may be somewhere else. */
export function refuseBlocked(res: Response): void {
  res.status(451).set("Cache-Control", "private, no-store")
    .json({ ok: false, error: "not available in your country", reason: "geo-blocked" });
}

function page(res: Response, status: number, html: string): void {
  res.status(status).set("Cache-Control", "private, no-store").set("X-Robots-Tag", "noindex, nofollow").type("html").send(html);
}

/** For a route that exists only there. To everybody else its path answers what
 *  it answered before the route was added. */
export const whereBlocked: RequestHandler = (req, _res, next) => (operatorBlockedCountry(req) ? next() : next("route"));

/**
 * The gate. `isOperator`: the request carries the admin token. Markets are
 * settled by hand and from wherever the operator is, and everybody's payout
 * waits on that. The token opens the gate, not the stake routes: those refuse
 * a closed country on their own.
 */
export function siteAccess(d: { isOperator(req: Request): boolean; withdrawUrl(): string }): RequestHandler {
  return (req, res, next) => {
    if (!operatorBlockedCountry(req)) return next();
    const call = `${req.method === "HEAD" ? "GET" : req.method} ${req.path}`;
    if (call === "GET /withdraw") return page(res, 200, WITHDRAW_HTML);
    if (WAY_OUT.has(call) || SIGNED_WEBHOOKS.has(call) || d.isOperator(req)) return next();
    if (!call.startsWith("GET ") || req.path.startsWith("/api/")) return refuseBlocked(res);
    // An overlay sits on top of somebody's stream in OBS. It goes blank there
    // rather than painting the notice over the picture.
    if (/\/overlay\/?$/.test(req.path)) return page(res, 451, "");
    page(res, 451, CLOSED_HTML.replace("__WITHDRAW_URL__", d.withdrawUrl()));
  };
}
