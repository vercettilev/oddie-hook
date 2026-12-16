/**
 * Site-wide access policy, independent of the real-money/venue blocklists.
 * Only a verified Türkiye visitor is refused. Keep the existing behavior for
 * every other country, unknown countries, internal calls and direct traffic.
 * The existing CLOUDFLARE_ONLY origin lock remains a separate control.
 */
import type { Request, RequestHandler } from "express";
import { clientIp, cloudflareCountry, peerIp, viaCloudflare } from "../net/edge.js";

type CountryResolver = (req: Request) => { country: string | null };

export function turkeySiteBlock(resolveCountry: CountryResolver): RequestHandler {
  return (req, res, next) => {
    // Do not trust CF headers sent by a caller directly to the origin.
    if (!viaCloudflare(req)) return next();
    const cf = cloudflareCountry(req);

    // Prefer the authenticated Cloudflare country. If it is unavailable, use
    // the existing offline resolver only with a real Cloudflare visitor IP,
    // never with the Railway peer address as a substitute.
    let country = cf;
    if (!cf || cf === "XX" || cf === "T1") {
      const ip = clientIp(req);
      country = ip !== "unknown" && ip !== peerIp(req) ? resolveCountry(req).country : null;
    }
    if (country !== "TR") return next();

    // Before any route, redirect or asset. Never cache a regional denial.
    res.status(403).set("Cache-Control", "private, no-store").type("text")
      .send("Oddie is unavailable in your region.");
  };
}
