// The real-money geofence: isRestrictedLocation's pure logic, and
// resolveClientCountry's two-path resolution (CDN header first, geoip-lite
// fallback) against a minimal fake Express request — no network, no real IP
// lookups beyond geoip-lite's own bundled offline database.
//
// Run with: npm run test-geo

import { isRestrictedLocation, RESTRICTED_COUNTRIES, RESTRICTED_UA_REGIONS } from "../src/geo/restrictedRegions.js";
import { resolveClientCountry } from "../src/geo/resolveClientCountry.js";
import type { Request } from "express";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) console.log(`  ✓ ${name}`);
  else { failures++; console.error(`  ✗ ${name}`); if (detail) console.error(`      ${detail}`); }
}

const fakeReq = (headers: Record<string, string>, ip: string | null): Request =>
  ({ headers, ip: ip ?? undefined }) as unknown as Request;
// The Cloudflare zone stamps its requests (src/net/edge.ts); the header path only
// counts on a stamped request. Read per call, so setting it here is enough.
const STAMP = "test-zone-stamp";
process.env.ORIGIN_SECRET = STAMP;
const viaCf = (headers: Record<string, string>): Record<string, string> => ({ ...headers, "x-oddie-edge": STAMP });

console.log("\nisRestrictedLocation: the OFAC-comprehensive baseline, nothing more");
{
  check("Cuba is restricted", isRestrictedLocation("CU", null));
  check("Iran is restricted", isRestrictedLocation("IR", null));
  check("North Korea is restricted", isRestrictedLocation("KP", null));
  check("lowercase input still matches (case-insensitive)", isRestrictedLocation("cu", null));
  check("an ordinary country is not restricted", !isRestrictedLocation("US", null));
  check("isRestrictedLocation(null,...) is pure set-membership, not policy — a null country simply isn't IN the set; resolveClientCountry (below) is what decides fail-open vs fail-closed for an unresolved IP",
    !isRestrictedLocation(null, null));
  // The line this whole file exists to get right: comprehensively-embargoed
  // vs. merely-sanctioned. Confirmed via a live OFAC fetch the same day this
  // shipped — Syria dropped off the comprehensive list on 2025-07-01; Russia
  // and Belarus have extensive sectoral sanctions but were NEVER comprehensive.
  check("Syria is NOT on the list (embargo ended 2025-07-01 — do not regress this)",
    !isRestrictedLocation("SY", null));
  check("Russia is NOT on the list (sectoral, not comprehensive)", !isRestrictedLocation("RU", null));
  check("Belarus is NOT on the list (sectoral, not comprehensive)", !isRestrictedLocation("BY", null));
  check("exactly 3 comprehensively-embargoed countries", RESTRICTED_COUNTRIES.size === 3, String(RESTRICTED_COUNTRIES.size));
}

console.log("\nisRestrictedLocation: the Ukraine sub-national carve-out");
{
  check("Crimea (region 43) is restricted", isRestrictedLocation("UA", "43"));
  check("Sevastopol (region 40) is restricted", isRestrictedLocation("UA", "40"));
  check("Donetsk (region 14) is restricted", isRestrictedLocation("UA", "14"));
  check("Luhansk (region 09) is restricted", isRestrictedLocation("UA", "09"));
  check("the rest of Ukraine is NOT restricted (e.g. Kyiv, region 30)", !isRestrictedLocation("UA", "30"));
  check("Ukraine with no region resolved is NOT restricted — the carve-out needs the region to fire",
    !isRestrictedLocation("UA", null));
  check("these region codes only apply under UA — the same code under a different country is not restricted",
    !isRestrictedLocation("US", "43"));
  check("exactly 4 restricted UA regions", RESTRICTED_UA_REGIONS.size === 4, String(RESTRICTED_UA_REGIONS.size));
}

console.log("\nresolveClientCountry: CDN header path (Cloudflare cf-ipcountry)");
{
  const cu = resolveClientCountry(fakeReq(viaCf({ "cf-ipcountry": "CU" }), "203.0.113.1"));
  check("a restricted CDN header is trusted directly, no geoip-lite lookup needed",
    cu.source === "cdn-header" && cu.restricted === true, JSON.stringify(cu));

  const us = resolveClientCountry(fakeReq(viaCf({ "cf-ipcountry": "US" }), "203.0.113.1"));
  check("an allowed CDN header passes through as not restricted",
    us.source === "cdn-header" && us.restricted === false, JSON.stringify(us));

  const unknown = resolveClientCountry(fakeReq(viaCf({ "cf-ipcountry": "XX" }), "8.8.8.8"));
  check("Cloudflare's own 'unknown' marker (XX) is never treated as a real country — falls through to geoip-lite",
    unknown.source !== "cdn-header", JSON.stringify(unknown));

  const tor = resolveClientCountry(fakeReq(viaCf({ "cf-ipcountry": "T1" }), "8.8.8.8"));
  check("Cloudflare's Tor marker (T1) also falls through, not treated as a country",
    tor.source !== "cdn-header", JSON.stringify(tor));

  // The header is just a header: a caller that reaches Railway directly can
  // write any country it likes. Only the zone's stamp makes it count.
  const forged = resolveClientCountry(fakeReq({ "cf-ipcountry": "US" }, "8.8.8.8"));
  check("a cf-ipcountry header on an unstamped (direct) request is ignored — geoip-lite decides",
    forged.source === "geoip-lite" && forged.country === "US", JSON.stringify(forged));
  const forgedAway = resolveClientCountry(fakeReq({ "cf-ipcountry": "DE", "x-oddie-edge": "a-guess" }, "203.0.113.1"));
  check("…and a wrong stamp is no stamp: a forged country cannot move a caller out of where its address puts it",
    forgedAway.source !== "cdn-header", JSON.stringify(forgedAway));
  const behindCf = resolveClientCountry(fakeReq(viaCf({ "cf-connecting-ip": "8.8.8.8" }), "152.233.12.245"));
  check("stamped with no country header, geoip-lite reads the visitor Cloudflare names, not Railway's edge server",
    behindCf.source === "geoip-lite" && behindCf.country === "US", JSON.stringify(behindCf));
  const stampedNoCountry = resolveClientCountry(fakeReq(viaCf({}), "8.8.8.8"));
  check("a stamped request with no country header falls back to geoip-lite on the visitor's address",
    stampedNoCountry.source === "geoip-lite" && stampedNoCountry.country === "US", JSON.stringify(stampedNoCountry));
}

console.log("\nresolveClientCountry: geoip-lite fallback (no CDN header present)");
{
  // 8.8.8.8 (Google Public DNS) is a stable, well-known US-geolocated IP —
  // safe to assert on across environments and geoip-lite database updates.
  const us = resolveClientCountry(fakeReq({}, "8.8.8.8"));
  check("a real public IP resolves via geoip-lite when no CDN header is present",
    us.source === "geoip-lite" && us.country === "US" && us.restricted === false, JSON.stringify(us));

  const noIp = resolveClientCountry(fakeReq({}, null));
  check("no resolvable IP at all -> unresolved, fails CLOSED (restricted — legal-verified real-money policy)",
    noIp.source === "unresolved" && noIp.restricted === true, JSON.stringify(noIp));

  const loopback = resolveClientCountry(fakeReq({}, "127.0.0.1"));
  check("a loopback address (local dev) resolves as unresolved, and is now RESTRICTED by the fail-closed policy — dev needs an explicit cf-ipcountry header to test the allowed path",
    loopback.source === "unresolved" && loopback.restricted === true, JSON.stringify(loopback));
}

console.log("\nREGIME 2 · the venue list (Jupiter ToU §1), and the contractual gate over it");
{
  const {
    VENUE_RESTRICTED_COUNTRIES, VENUE_RESTRICTED_UA_REGIONS,
    isVenueRestrictedLocation, venueRealMoneyAllowed, VENUE_TERMS_CLEARED,
  } = await import("../src/geo/restrictedRegions.js");

  // Every jurisdiction named in §1, transcribed. If this drifts from the
  // quoted clause in restrictedRegions.ts, one of the two is wrong.
  const named: Array<[string, string]> = [
    ["US", "United States"], ["TW", "Republic of China (read literally)"], ["CN", "China (read as most terms mean it)"],
    ["SG", "Singapore"], ["MM", "Myanmar"], ["CI", "Cote d'Ivoire"], ["CU", "Cuba"],
    ["CD", "DR Congo"], ["IR", "Iran"], ["IQ", "Iraq"], ["LY", "Libya"], ["ML", "Mali"],
    ["NI", "Nicaragua"], ["KP", "North Korea"], ["SO", "Somalia"], ["SD", "Sudan"],
    ["SY", "Syria"], ["YE", "Yemen"], ["ZW", "Zimbabwe"],
  ];
  for (const [cc, label] of named) {
    check(`${label} (${cc}) is venue-restricted`, isVenueRestrictedLocation(cc, null));
  }
  check("exactly the 19 countries in §1 (incl. both readings of 'Republic of China')",
    VENUE_RESTRICTED_COUNTRIES.size === 19, String(VENUE_RESTRICTED_COUNTRIES.size));
  check("Crimea/Sevastopol/Donetsk/Luhansk carried over", VENUE_RESTRICTED_UA_REGIONS.size === 4);
  check("the rest of Ukraine is not venue-restricted", !isVenueRestrictedLocation("UA", "30"));

  // The US block is what makes Polymarket's state list moot — and it is the
  // ONLY reason this regime is implementable, since our IP data resolves a US
  // state for barely 30% of US addresses.
  check("the US is blocked WHOLESALE, which subsumes Polymarket's 8 state blocks",
    ["AZ", "IL", "MA", "MD", "MI", "MT", "NV", "OH", "CA", "NY"].every((s) => isVenueRestrictedLocation("US", s)));

  // The two lists answer different questions and must NOT be synced.
  check("Syria is venue-restricted (source is stricter than the law)…", isVenueRestrictedLocation("SY", null));
  check("…while staying OFF the OFAC baseline, which is about the law", !isRestrictedLocation("SY", null));
  check("the US is venue-restricted but NOT on the OFAC baseline",
    isVenueRestrictedLocation("US", null) && !isRestrictedLocation("US", null));

  // The contractual gate sits ABOVE geography. Counsel cleared §3.2(d)/§7.3/
  // §7.5 on 2026-08-03, so it is now open and GEOGRAPHY alone decides.
  check("VENUE_TERMS_CLEARED is true — counsel cleared §3.2(d)/§7.3/§7.5", VENUE_TERMS_CLEARED === true);
  check("an allowed, resolved location is permitted now the terms are cleared",
    venueRealMoneyAllowed({ country: "GB", region: null, restricted: false }) === true);

  // The three refusals that must survive the clearance. If a future edit to
  // VENUE_TERMS_CLEARED ever makes these pass, the geo gate has been lost.
  check("the US is still refused — wholesale, per Jupiter ToU §1",
    venueRealMoneyAllowed({ country: "US", region: "CA", restricted: false }) === false);
  check("an UNRESOLVED location is still refused (fail-closed, inherited)",
    venueRealMoneyAllowed({ country: null, region: null, restricted: true }) === false);
  check("a sanctioned UA oblast is still refused",
    venueRealMoneyAllowed({ country: "UA", region: "43", restricted: false }) === false);
  check("...while the rest of Ukraine is permitted",
    venueRealMoneyAllowed({ country: "UA", region: "30", restricted: false }) === true);
}

console.log("\nGEOBLOCK_LIST_VERIFIED: the legal sign-off gate");
{
  check("the list is marked verified (set only after counsel reviewed the exact CU/IR/KP + UA-region contents)",
    RESTRICTED_COUNTRIES.size === 3 && RESTRICTED_UA_REGIONS.size === 4);
  const { GEOBLOCK_LIST_VERIFIED } = await import("../src/geo/restrictedRegions.js");
  check("GEOBLOCK_LIST_VERIFIED is true", GEOBLOCK_LIST_VERIFIED === true);
  check("the US is not in the restricted set", !isRestrictedLocation("US", null));
}

console.log("\nOPERATOR block: Türkiye, enforced on the community surface");
{
  const { isOperatorBlocked, OPERATOR_BLOCKED_COUNTRIES } = await import("../src/geo/restrictedRegions.js");
  check("TR is operator-blocked", isOperatorBlocked("TR") && isOperatorBlocked("tr"));
  check("an ordinary country is not", !isOperatorBlocked("DE") && !isOperatorBlocked("US"));
  check("an unresolved country is not (community stays open, as before)", !isOperatorBlocked(null));
  check("the operator block does not touch the counsel-verified list", !RESTRICTED_COUNTRIES.has("TR") && OPERATOR_BLOCKED_COUNTRIES.has("TR"));
  const viaHeader = resolveClientCountry(fakeReq(viaCf({ "cf-ipcountry": "TR" }), "203.0.113.1"));
  check("a Cloudflare TR request resolves to a blocked country", isOperatorBlocked(viaHeader.country), JSON.stringify(viaHeader));
}

console.log(failures === 0 ? "\nall geo checks passed.\n" : `\n${failures} geo check(s) FAILED.\n`);
process.exit(failures === 0 ? 0 : 1);
