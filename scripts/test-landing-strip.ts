// The front door's one line of real activity (src/live/landingStrip.ts) and the
// store read that feeds it (lastSettledCall). Lev, 3 Dec 2026: show that Oddie is
// in use, subtly, never as a count.
import assert from "node:assert/strict";
import { agoText, callStrip, STRIP_SETTLED_MAX_MS } from "../src/live/landingStrip.js";
import { lastSettledCall, liveStore, saveChannel, _resetLiveStore } from "../src/store/live.js";

let checks = 0;
const ok = (cond: unknown, what: string) => { assert.ok(cond, what); checks++; };
const eq = <T>(a: T, b: T, what: string) => { assert.deepEqual(a, b, what); checks++; };

const APP = "https://app.oddie.fun/";
const now = Date.parse("2026-12-03T08:00:00Z");
// Bee's call on 2 Dec, as it settled.
const bee = { id: "65", platform: "twitch", slug: "bee_empire", name: "Bee_Empire",
  question: "Will BTC/USDT close the 14:30-15:00 UTC candle Green?", outcome: "yes" as const, settledAt: Date.parse("2026-12-02T15:00:16Z") };

const settled = callStrip(bee, APP, now);
ok(settled.startsWith('<a class="live live--call" href="https://app.oddie.fun/live/twitch/bee_empire/call/65"><span class="live__q">'),
  "a settled call links to its own page, and the question comes first");
ok(settled.includes("YES &middot; settled by Oddie</span>") && settled.includes("#mk-twitch") && settled.includes("Bee_Empire &middot; Twitch")
  && settled.includes(">See how <i"), "...then how it ended, where it was, and the door; no time on a call settled hours ago");
ok(callStrip({ ...bee, settledAt: now - 12 * 60_000 }, APP, now).includes("YES &middot; settled by Oddie 12 min ago</span>"),
  "...a call settled within the hour says when");
const shownText = (html: string) => html.replace(/<span class="live__q">.*?<\/span>/, "").replace(/<[^>]+>/g, " ");
ok(!/\b(calls?|people|players|SOL|votes?)\b/i.test(shownText(settled)) && !/\b(calls?|people|players|SOL|votes?)\b/i.test(shownText(callStrip({ ...bee, outcome: null, settledAt: null }, APP, now)).replace("Call it", "")),
  "...and nothing counted, settled or live: no calls, people or SOL");
eq(callStrip({ ...bee, settledAt: now - STRIP_SETTLED_MAX_MS - 1 }, APP, now), "", "a call settled more than a day ago is not shown");
eq(callStrip({ ...bee, settledAt: now + 5 * 60_000 }, APP, now), "", "...nor one stamped in the future");
eq(callStrip({ ...bee, outcome: null }, APP, now), "", "...nor a half-settled one, with a time and no outcome");

const live = callStrip({ id: "61", platform: "kick", slug: "isaacbeast", name: "IsaacBeast", question: "will IsaacBeast die in the next 15 minutes?",
  outcome: null, settledAt: null }, APP, now);
ok(live.startsWith('<a class="live live--call" href="https://app.oddie.fun/live/kick/isaacbeast"><span class="live__q">will IsaacBeast die in the next 15 minutes?</span>')
  && live.includes('<span class="live__t">live now</span>') && live.includes(">Call it <i") && live.includes("#mk-kick"),
  "a call taking answers links to the stream's page: the question, live now, where, and the door");

const mint = callStrip({ ...bee, question: "will $PENGU (2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv) close the next 5m candle green?" }, APP, now);
ok(mint.includes("(2zMM…uauv)") && !mint.includes("2zMMhcVQ"), "a token's address is read by its ends, as on every other page");
const nasty = callStrip({ ...bee, slug: "a b", name: '<img src=x onerror="1">', question: 'will "x" <b>win</b>?' }, APP, now);
ok(!nasty.includes("<img") && !nasty.includes("<b>") && nasty.includes("&lt;b&gt;win&lt;/b&gt;") && nasty.includes("/live/twitch/a%20b/call/65"),
  "names, questions and slugs are escaped");
eq(callStrip({ ...bee, platform: "tiktok" }, APP, now), "", "a platform the strip does not know is not shown");
eq([agoText(30_000), agoText(5 * 60_000), agoText(61 * 60_000), agoText(5 * 3_600_000)], ["just now", "5 min ago", "1 hour ago", "5 hours ago"],
  "time reads like a person says it");

// The store: the newest settled call on a connected channel, of any kind, never the house's own.
_resetLiveStore();
const ch = async (channelId: string, slug: string, active = true) => saveChannel({ platform: "kick", channelId, slug, name: slug, avatar: null,
  accessToken: null, refreshToken: null, tokenExpiresAt: null, active });
await ch("1", "isaacbeast"); await ch("2", "levvercetti"); await ch("3", "gone", false); await ch("4", "openroom");
const call = async (channelId: string, q: string, at: number, outcome: "yes" | "no" | null, cancel = false) => {
  const c = await liveStore.open({ platform: "kick", channelId, question: q, openedById: "u", openedByName: "u", openedAt: at, closesAt: at + 60_000, timed: false });
  assert.ok(c, `a call opens in channel ${channelId}`);
  if (cancel) await liveStore.cancel(c.id, at + 1_000);
  else if (outcome) await liveStore.settle(c.id, outcome, 0, at + 2_000);
  return c.id;
};
eq(await lastSettledCall(), null, "nothing settled yet: nothing to show");
const t = now - 3_600_000;
const isaacOld = await call("1", "will IsaacBeast die in the next 15 minutes?", t, "no");
await call("2", "will $PENGU close the next 5m candle green?", t + 60_000, "no");   // the house's own channel
await call("3", "a channel that left", t + 120_000, "yes");                           // not connected any more
await call("1", "canceled", t + 180_000, null, true);
await call("4", "still open", t + 240_000, null);
const last = await lastSettledCall();
ok(last !== null && last.id === isaacOld && last.slug === "isaacbeast" && last.outcome === "no",
  "the last settled call skips the house's own channel, a channel that left, a canceled call and one still open");
const isaacNew = await call("1", "will BTC close the next hour green?", t + 300_000, "yes");
eq((await lastSettledCall())?.id, isaacNew, "...and a price call counts too, it needs no frame");

console.log(`test-landing-strip: ${checks} checks passed`);
