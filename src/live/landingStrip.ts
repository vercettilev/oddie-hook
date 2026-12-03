// THE FRONT DOOR'S ONE LINE OF REAL ACTIVITY (Lev, 3 Dec 2026: show that Oddie
// is in use, subtly, never as a count). Drawn by the server into the hero's
// live strip (src/server.ts renderLanding) when no market is closing soon: a
// call taking answers on a connected stream, or else the last call Oddie
// settled, for a day after it settled. Never a number of people, calls or
// SOL: today's numbers are small, and a count is the one thing on the page a
// visitor would read as the size of the product. The question leads (Lev,
// 9 Oct: no "Live" label in front of it), then where it is, then the door.
// A settled call older than a day is not shown at all: "settled 4 days ago"
// on the front door says the room went quiet.
import { shortMints } from "./priceCall.js";

export type StripPlatform = "kick" | "twitch" | "x" | "youtube";
export interface StripCall {
  id: string;
  /** A platform the strip does not know is not shown. */
  platform: StripPlatform | string;
  slug: string;
  name: string | null;
  question: string;
  /** Set once the call is settled; a call still taking answers has neither. */
  outcome: "yes" | "no" | null;
  settledAt: number | null;
}

/** How long a settled call may stand in the strip. */
export const STRIP_SETTLED_MAX_MS = 24 * 60 * 60_000;

const WHERE: Record<StripPlatform, string> = { kick: "Kick", twitch: "Twitch", x: "X Live", youtube: "YouTube Live" };
const esc = (s: string): string => s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]!));

/** "just now", "12 min ago", "1 hour ago", "5 hours ago". */
export function agoText(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 2) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return `${h} ${h === 1 ? "hour" : "hours"} ago`;
}

/** The strip for one call, or "" when it should not be shown. */
export function callStrip(c: StripCall, appBase: string, now: number): string {
  if (!(c.platform in WHERE)) return "";
  const page = `${appBase.replace(/\/+$/, "")}/live/${c.platform}/${encodeURIComponent(c.slug)}`;
  const at = `<span class="live__at"><svg class="mk" width="14" height="14" aria-hidden="true"><use href="#mk-${c.platform}"/></svg>`
    + `${esc(c.name || c.slug)} &middot; ${WHERE[c.platform as StripPlatform]}</span>`;
  const q = `<span class="live__q">${esc(shortMints(c.question))}</span>`;
  if (c.outcome !== null || c.settledAt !== null) {
    if (c.outcome === null || c.settledAt === null) return "";
    const age = now - c.settledAt;
    if (age > STRIP_SETTLED_MAX_MS || age < -60_000) return "";
    // The time only while it is fresh: "settled by Oddie 17 hours ago" is true, and it tells a stranger
    // the room calls once a day. Older than an hour, the line just says who settled it.
    const when = age < 60 * 60_000 ? ` ${agoText(age)}` : "";
    return `<a class="live live--call" href="${esc(`${page}/call/${encodeURIComponent(c.id)}`)}">${q}`
      + `<span class="live__t">${c.outcome.toUpperCase()} &middot; settled by Oddie${when}</span>${at}`
      + `<span class="live__go">See how <i aria-hidden="true">&rarr;</i></span></a>`;
  }
  return `<a class="live live--call" href="${esc(page)}">${q}<span class="live__t">live now</span>${at}`
    + `<span class="live__go">Call it <i aria-hidden="true">&rarr;</i></span></a>`;
}
