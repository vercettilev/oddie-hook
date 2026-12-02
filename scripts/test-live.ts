// Live calls in a stream's chat: the commands, who may do what, one call and
// one answer at a time, the clock, the points, and Kick's side of it (the
// payload, the signature, the sealed tokens, a signed webhook end to end).
if (process.env.DATABASE_URL) {
  console.error("refusing to run against a database: unset DATABASE_URL");
  process.exit(1);
}
process.env.LIVE_TOKEN_KEY = "test-key-for-sealing";
import { createSign, generateKeyPairSync, sign as edSign } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import bs58 from "bs58";
import express from "express";
import {
  parseCommand, handleChat, lockDue, remindOpen, sayVotes, pointsFor, pointsAt, earlyShare, LIVE_COPY, SPLIT_GAP_MS, PICK_HELP_GAP_MS, REMIND_GAP_MS, SETTLE_HINT_AFTER_MS, COIN_KEPT_MS,
  EARLY_HALF_LIFE_MS, CALL_OPEN_MAX_MS, STREAM_POLL_MS, CALL_FORGET_MS, _resetLive, _forgetWaits, settleOnScreen, type ChatMessage, type LiveDeps,
  chatVoted, chatVotedOf, aboutStreamer, callPageUrl, CHAT_VOTE_MIN,
} from "../src/live/calls.js";
import { liveStore, saveChannel, channelStandings, allStandings, recentCalls, sealToken, openToken, houseAccounts, _resetLiveStore } from "../src/store/live.js";
import { chatFromKick, verifyKickSignature, subscribeToChannel } from "../src/kick/client.js";
import { kickRouter, kickEngineDeps, _resetKickVoice, withoutLinks, kickSymbols, kickPieces, kickPlain, KICK_MAX_SYMBOLS, type KickChat, type KickSignIn } from "../src/kick/routes.js";
import { setOpsSink, type Alert } from "../src/live/openedMail.js";
import { openFromChat, MARKET_COPY, type ChatMarketDeps } from "../src/live/claims.js";
import {
  cookieValue, OWNER_COOKIE, OWNER_TTL_MS, ownerCookie, ownerKey, ownerKeyFromEnv, ownerToken, verifyOwnerToken,
} from "../src/live/owner.js";
import {
  kickChatSource, sourceUrlKind, sourcePostKey, isWebSourceUrl, claimMention, settleMention, _memMentionOutcome, _memMentionReason,
  createCommunityMarket, markCommunityResolved, kickOpenedSlugs, kickOpenerOf, kickChannelMarkets,
} from "../src/store/markets.js";
import type { Extraction } from "../src/matching/extractClaim.js";
import { _setPace } from "../src/live/pace.js";

// A chat's lines go out a second apart in production; here, at once.
_setPace({ gapMs: 0, retryMs: [0, 0] });

let failures = 0;
const check = (n: string, ok: boolean, d = "") => {
  if (ok) console.log(`  ✓ ${n}`);
  else { failures++; console.log(`  ✗ ${n}${d ? "  " + d : ""}`); }
};

console.log("what a chat line asks for");
{
  check("!yes and !no are answers", parseCommand("!yes")?.kind === "pick" && (parseCommand("!NO lol") as { side: string }).side === "no");
  check("...and so are !evet and !hayır", (parseCommand("!evet") as { side: string }).side === "yes" && (parseCommand("!hayır") as { side: string }).side === "no");
  check("a command must start the line", parseCommand("i'd say !yes") === null && parseCommand("!yesss") === null);
  const o = parseCommand("!call will I win this game?");
  check("!call opens a call that stays open until it is settled", o?.kind === "open" && (o as { minutes: number | null }).minutes === null
    && (o as { question: string }).question === "will I win this game?");
  const f = parseCommand("!call 5m will I win?");
  check("...a length at the start sets the minutes", f?.kind === "open" && (f as { minutes: number }).minutes === 5 && (f as { question: string }).question === "will I win?");
  const q = parseCommand("!call will he hit 5m followers");
  check("...but a number inside the question stays in it", q?.kind === "open" && (q as { minutes: number | null }).minutes === null && /5m followers/.test((q as { question: string }).question));
  check("...never longer than thirty", (parseCommand("!call 90m ok?") as { minutes: number }).minutes === 30);
  check("!call yes and !call no settle", (parseCommand("!call yes") as { outcome: string }).outcome === "yes" && (parseCommand("!call hayir") as { outcome: string }).outcome === "no"
    && (parseCommand("!call yes") as { which: number | null }).which === null);
  check("...and a number names which call waiting", (parseCommand("!call yes 2") as { which: number }).which === 2
    && (parseCommand("!call no #1") as { which: number; outcome: string }).which === 1 && parseCommand("!call no #1")?.kind === "settle");
  check("!result is ordinary chat: viewers never settle a call", parseCommand("!result yes") === null && parseCommand("!result NO") === null
    && parseCommand("!sonuç hayır") === null);
  check("!call cancel cancels, a number names which", parseCommand("!call iptal")?.kind === "cancel"
    && (parseCommand("!call cancel 3") as { which: number }).which === 3);
  check("!call alone asks for help", parseCommand("!call")?.kind === "help");
  check("!call yes/no/cancel with more after it is not a question",
    parseCommand("!call yes in chat (the 13:30 utc candle)")?.kind === "settle-help"
    && parseCommand("!call no way he clutches this")?.kind === "settle-help" && parseCommand("!call cancel that one")?.kind === "settle-help"
    && parseCommand("!call yesterday's high breaks?")?.kind === "open");
  const mk = parseCommand("!oddie BTC above 120k by Friday?");
  check("!oddie is the market door, whatever follows is the claim", mk?.kind === "market" && (mk as { claim: string }).claim === "BTC above 120k by Friday?");
  check("...and bare !oddie is the door with no claim yet", parseCommand("!oddie")?.kind === "market" && (parseCommand("!oddie") as { claim: string }).claim === "");
  check("ordinary chat is ordinary chat", parseCommand("gg ez") === null && parseCommand("!callx hi") === null && parseCommand("!oddiex hi") === null);
}

console.log("\nthe points");
{
  check("right with 20% agreeing is worth 80", pointsFor({ yes: 2, no: 8 }, "yes") === 80);
  check("right with everybody is 1, never 0", pointsFor({ yes: 5, no: 0 }, "yes") === 1);
  check("no answers, no points", pointsFor({ yes: 0, no: 0 }, "no") === 0);
  check("an answer at the start keeps all its points", pointsAt(80, 0) === 80 && earlyShare(0) === 1);
  check("...half an hour in, half", pointsAt(80, EARLY_HALF_LIFE_MS) === 40);
  check("...an hour in, a quarter", pointsAt(80, 2 * EARLY_HALF_LIFE_MS) === 20);
  check("...never below a tenth, and a right answer is never 0", pointsAt(80, 10 * EARLY_HALF_LIFE_MS) === 8 && pointsAt(1, 10 * EARLY_HALF_LIFE_MS) === 1);
  check("...and a wrong one is still 0", pointsAt(0, 0) === 0);
}

// A room: a streamer, a mod, viewers, and a clock we move.
function room() {
  _resetLiveStore(); _resetLive();
  let clock = 1_800_000_000_000;
  const said: Array<{ text: string; replyTo?: string; id: string }> = [];
  const pins: string[] = [];
  let unpins = 0;
  const deps: LiveDeps = {
    store: liveStore,
    now: () => clock,
    say: async (_p, _c, text, replyTo) => { const id = `said-${said.length + 1}`; said.push({ text, replyTo, id }); return id; },
    pin: async (_p, _c, id) => { pins.push(id); },
    unpin: async () => { unpins++; },
    standingsUrl: async () => "https://app.oddie.fun/live/kick/streamer",
    log: () => {},
  };
  let n = 0;
  const line = (who: string, text: string, canRun = false): ChatMessage => ({
    platform: "kick", channelId: "100", messageId: `m${++n}`, senderId: who, senderName: who, canRun, text,
  });
  return { deps, said, pins, unpins: () => unpins, line, tick: (ms: number) => { clock += ms; } };
}

console.log("\nthe room was wrong: the result line says how chat voted (24 Nov)");
{
  check("chat voted when three or more answered and one side led", chatVoted({ yes: 2, no: 1 }) === "yes" && chatVoted({ yes: 1, no: 4 }) === "no" && CHAT_VOTE_MIN === 3);
  check("...two answers are not a vote, and a tie says nothing", chatVoted({ yes: 0, no: 2 }) === null && chatVoted({ yes: 2, no: 2 }) === null && chatVoted({ yes: 0, no: 0 }) === null);
  check("...read the same from what a settle hands back", chatVotedOf("yes", 1, 4) === "no" && chatVotedOf("no", 1, 4) === "yes" && chatVotedOf("yes", 3, 4) === "yes" && chatVotedOf("no", 2, 4) === null);

  check("a room that was right hears the plain line", LIVE_COPY.settled("q?", "yes", 3, 4, 0, "") === 'Result: YES on "q?" Called it: 3 of 4.');
  check("a room that voted the other way hears it before who called it",
    LIVE_COPY.settled("q?", "yes", 1, 4, 0, "", ["a"]) === 'Result: YES on "q?" Chat voted no. Called it: @a.',
    LIVE_COPY.settled("q?", "yes", 1, 4, 0, "", ["a"]));
  check("...also when nobody called it, which is left unsaid", LIVE_COPY.settled("q?", "no", 0, 3, 0, "") === 'Result: NO on "q?" Chat voted yes.');
  check("...two wrong answers hear only the result", LIVE_COPY.settled("q?", "no", 0, 2, 0, "") === 'Result: NO on "q?"');
  check("...and its card link still follows", LIVE_COPY.settled("q?", "no", 0, 2, 0, "https://x/call/1") === 'Result: NO on "q?" Card: https://x/call/1');
  check("...and a tie says nothing about the vote", LIVE_COPY.settled("q?", "yes", 2, 4, 0, "") === 'Result: YES on "q?" Called it: 2 of 4.');

  const mine = LIVE_COPY.settled("will I win this game?", "yes", 1, 4, 0, "", ["a"], "Bee");
  check("a YES the room voted against, on a call about the streamer, is theirs",
    mine === 'Result: YES on "will I win this game?" Chat voted no. Bee didn\'t check the chat. Called it: @a.', mine);
  check("...never on a NO: no jab at a streamer who just lost",
    LIVE_COPY.settled("will I win this game?", "no", 1, 4, 0, "", ["a"], "Bee") === 'Result: NO on "will I win this game?" Chat voted yes. Called it: @a.');
  check("...and never when the room was right", LIVE_COPY.settled("will I win this game?", "yes", 3, 4, 0, "", [], "Bee") === 'Result: YES on "will I win this game?" Called it: 3 of 4.');
  check("no result line reads as a command", [mine, LIVE_COPY.settled("q?", "no", 0, 3, 0, "https://app.oddie.fun/live/kick/s/call/9")].every((l) => parseCommand(l) === null));

  check("a call in the first person is about the streamer", ["will I win this game?", "can i clutch this", "is this my best run?", "I'm cooked?", "who wins, me or chat"].every(aboutStreamer));
  check("...one about somebody else, or a price, is not",
    !["will he win this game?", "Can Vib beat StanCifka?", "will BTC hit 83k in the next 15 min?", "will mina win", "is Imane live"].some(aboutStreamer));

  check("a call's page sits under its channel's", callPageUrl("https://app.oddie.fun/live/kick/streamer", "12") === "https://app.oddie.fun/live/kick/streamer/call/12"
    && callPageUrl("https://app.oddie.fun/live/kick/streamer/", "12") === "https://app.oddie.fun/live/kick/streamer/call/12");
  check("...and where the channel's page is not linked (X, YouTube) neither is the call's",
    callPageUrl("", "12") === "" && !LIVE_COPY.settled("q?", "yes", 1, 4, 0, callPageUrl("", "12"), ["a"]).includes("Card:"));

  // In a room: the streamer's own call, the room against them, and the name the channel goes by.
  const r = room();
  await saveChannel({ platform: "kick", channelId: "100", slug: "streamer", name: "Bee", avatar: null, accessToken: null, refreshToken: null, tokenExpiresAt: null, active: true });
  await handleChat(r.line("mod", "!call will I win this game?", true), r.deps);
  for (const [who, side] of [["a", "!yes"], ["b", "!no"], ["c", "!no"], ["d", "!no"]] as const) await handleChat(r.line(who, side), r.deps);
  await handleChat(r.line("mod", "!call yes", true), r.deps);
  const id = (await recentCalls("kick", "100"))[0]?.id;
  check("in a room, a win the chat voted against names the streamer and links the call's card",
    r.said[r.said.length - 1]?.text === `Result: YES on "will I win this game?" Chat voted no. Bee didn't check the chat. Called it: @a. Card: https://app.oddie.fun/live/kick/streamer/call/${id}`,
    r.said[r.said.length - 1]?.text);

  // The same room and vote, on a call about somebody else: the vote is said, the streamer is not.
  const o = room();
  await saveChannel({ platform: "kick", channelId: "100", slug: "streamer", name: "Bee", avatar: null, accessToken: null, refreshToken: null, tokenExpiresAt: null, active: true });
  await handleChat(o.line("mod", "!call will he win this game?", true), o.deps);
  for (const [who, side] of [["a", "!yes"], ["b", "!no"], ["c", "!no"], ["d", "!no"]] as const) await handleChat(o.line(who, side), o.deps);
  await handleChat(o.line("mod", "!call yes", true), o.deps);
  check("...a call about somebody else says the vote and names nobody",
    /^Result: YES on "will he win this game\?" Chat voted no\. Called it: @a\. Card: /.test(o.said[o.said.length - 1]?.text ?? ""), o.said[o.said.length - 1]?.text);
}

console.log("\na call's first answer is said at once, the rest by the clock (Lev's live, 16 Oct)");
{
  const r = room();
  await handleChat(r.line("mod", "!call will he clutch this?", true), r.deps);
  await handleChat(r.line("spot", "!yes"), r.deps);
  check("the first answer is said at once: the chat sees it counted",
    r.said.length === 2 && r.said[1]?.text === LIVE_COPY.split({ yes: 1, no: 0 }, ["spot"], [], null), r.said[1]?.text);
  await handleChat(r.line("bo", "!no"), r.deps);
  check("an answer inside the next 30 seconds waits", r.said.length === 2);
  check("...and the clock does not say it before the gap is up", (await sayVotes(r.deps)) === 0 && r.said.length === 2);
  r.tick(SPLIT_GAP_MS);
  check("once the gap is up, the clock says who answered and where it stands",
    (await sayVotes(r.deps)) === 1 && r.said[2]?.text === LIVE_COPY.split({ yes: 1, no: 1 }, [], ["bo"], null), r.said[2]?.text);
  r.tick(SPLIT_GAP_MS);
  check("...once: with nobody new, the clock says nothing more", (await sayVotes(r.deps)) === 0 && r.said.length === 3);
  await handleChat(r.line("cy", "!no"), r.deps);
  check("an answer after the gap is still said at once, by the pick", r.said.length === 4 && r.said[3]?.text.startsWith("@cy no → "), r.said[3]?.text);
}

console.log("\na timed call, start to finish");
{
  const r = room();
  check("a viewer cannot open a call, and hears nothing about it",
    (await handleChat(r.line("v1", "!call will he win?"), r.deps)) === "not-allowed" && r.said.length === 0);
  check("the streamer or a mod can", (await handleChat(r.line("mod", "!call 3m will he win this game?", true), r.deps)) === "opened");
  check("...and the room hears how to answer, how long, and where the standings are",
    r.said[0]?.text === LIVE_COPY.opened("will he win this game?", 3, "https://app.oddie.fun/live/kick/streamer")
    && /^call: "will he win this game\?" Type !yes or !no, locks in 3 min/.test(r.said[0]?.text ?? ""));
  check("a call with no length says what to type and that early answers score more",
    LIVE_COPY.opened("Can Ondřej beat Stan?", null, "") === 'call: "Can Ondřej beat Stan?" Type !yes or !no, earlier calls score more');
  check("...and the line is pinned where the platform can", r.pins.length === 1 && r.pins[0] === r.said[0]?.id);
  for (const [who, side] of [["a", "!yes"], ["b", "!no"], ["c", "!no"], ["d", "!no"], ["e", "!no"]] as const) await handleChat(r.line(who, side), r.deps);
  check("one answer per person, and it is final", (await handleChat(r.line("a", "!no"), r.deps)) === "already-picked");
  check("the first answer is said at once", r.said[1]?.text === "@a yes → 100% yes, 3 min left", r.said[1]?.text);
  check("...and the split is not repeated on every answer", r.said.length === 2);
  r.tick(SPLIT_GAP_MS);
  await handleChat(r.line("f", "!yes"), r.deps);
  check("...but the room hears who answered since, by name, and where it stands", r.said[2]?.text === "@f yes · @b @c @d +1 no → 67% no, 3 min left", r.said[2]?.text);
  r.tick(3 * 60_000);
  check("after the time is up an answer is late", (await handleChat(r.line("g", "!yes"), r.deps)) === "late");
  check("...and the call locks, said once", r.said.filter((s) => s.text.startsWith("Calls are locked")).length === 1);
  await lockDue(r.deps);
  check("the clock does not lock it twice", r.said.filter((s) => s.text.startsWith("Calls are locked")).length === 1);
  check("a viewer cannot settle", (await handleChat(r.line("a", "!call yes"), r.deps)) === "not-allowed");
  // Live, 8 Oct: a streamer pasted a DM line and it opened as a question on stream.
  const pasted = "!call yes in chat (the 13:30 utc candle closed at 82,182 on binance)";
  const before = r.said.length;
  check("a settle word with a sentence after it neither opens nor settles",
    (await handleChat(r.line("mod", pasted, true), r.deps)) === "settle-help");
  check("...the mod hears how to settle, as a reply",
    r.said.length === before + 1 && r.said[before]?.text === LIVE_COPY.settleOnly);
  check("...a viewer's is still chat", (await handleChat(r.line("a", pasted), r.deps)) === "not-allowed" && r.said.length === before + 1);
  check("the mod settles", (await handleChat(r.line("mod", "!call yes", true), r.deps)) === "settled");
  // Two said yes and four said no: the room voted against the result, and the line says so (24 Nov).
  check("...and the room hears which call, how chat voted against it, who was right, and where its card is",
    r.said[r.said.length - 1]?.text === `Result: YES on "will he win this game?" Chat voted no. Called it: @a @f. Card: https://app.oddie.fun/live/kick/streamer/call/${(await recentCalls("kick", "100"))[0]?.id}`,
    r.said[r.said.length - 1]?.text);
  const st = await channelStandings("kick", "100");
  check("the standings count only the right answers", st.length === 6 && st[0].points === 67 && st.filter((s) => s.points > 0).length === 2);
  check("...and the later right answer scored a little less", st.find((s) => s.userId === "f")?.points === 66, JSON.stringify(st.find((s) => s.userId === "f")));
  const twice = r.line("mod", "!call no", true);
  check("a settled call is not settled again: the mod hears how calls work, as a reply",
    (await handleChat(twice, r.deps)) === "pick-help" && r.said[r.said.length - 1]?.text === LIVE_COPY.pickHelp
    && r.said[r.said.length - 1]?.replyTo === twice.messageId);
  check("the next call can open", (await handleChat(r.line("mod", "!call 1m next round?", true), r.deps)) === "opened");
  check("...a mod can cancel it", (await handleChat(r.line("mod", "!call cancel", true), r.deps)) === "canceled");
  const rec = await recentCalls("kick", "100");
  check("a canceled call leaves no trace in the results", rec.length === 1 && rec[0].outcome === "yes");
}
{
  const r = room();
  await handleChat(r.line("owner", "!call 2m clutch this round?", true), r.deps);
  r.tick(2 * 60_000 + 1);
  check("the clock locks a call whose time is up", (await lockDue(r.deps)) === 1 && /Calls are locked for this one/.test(r.said[1]?.text ?? ""));
  check("a new call opens while the old one waits for its result",
    (await handleChat(r.line("owner", "!call again?", true), r.deps)) === "opened" && r.said[2]?.text.startsWith('call: "again?"'));
  const which = r.line("owner", "!call no", true);
  check("with two waiting, a bare !call no asks which, as a reply",
    (await handleChat(which, r.deps)) === "which" && r.said[3]?.text === LIVE_COPY.which("no", ["clutch this round?", "again?"]) && r.said[3]?.replyTo === which.messageId,
    r.said[3]?.text);
  check("...!call no 1 settles the oldest", (await handleChat(r.line("owner", "!call no 1", true), r.deps)) === "settled"
    && r.said[4]?.text.startsWith(`Result: NO on "clutch this round?" The next one opens with !call`), r.said[4]?.text);
  check("...and then the one left needs no number", (await handleChat(r.line("owner", "!call yes", true), r.deps)) === "settled"
    && r.said[5]?.text.startsWith(`Result: YES on "again?"`));
  check("with nothing waiting, a settle settles nothing: the runner hears how calls work",
    (await handleChat(r.line("owner", "!call yes 3", true), r.deps)) === "pick-help" && r.said.length === 7 && r.said[6]?.text === LIVE_COPY.pickHelp,
    JSON.stringify(r.said.slice(6)));
}
{
  const r = room();
  await handleChat(r.line("mod", "!call will he win?", true), r.deps);
  await handleChat(r.line("a", "!yes"), r.deps);
  const out = await handleChat(r.line("mod", "!call no", true), r.deps);
  check("settling an open call locks it first", out === "settled" && r.said.some((x) => /^Result: NO on "will he win\?"/.test(x.text)), JSON.stringify(r.said.map((x) => x.text)));
  check("...and a result nobody called never says so", r.said.every((x) => !/nobody/i.test(x.text)), JSON.stringify(r.said.map((x) => x.text)));
  check("the copy never says nobody", Object.values(LIVE_COPY).every((v) => typeof v !== "string" || !/nobody/i.test(v)));
}

console.log("\na call open until it is settled (8 Oct: \"before the stream ends?\" locking in three minutes read as broken)");
{
  const r = room();
  await handleChat(r.line("owner", "!call btc reclaims 82.5k before the stream ends?", true), r.deps);
  check("the room hears it in one short line, with no lock time",
    r.said[0]?.text === LIVE_COPY.opened("btc reclaims 82.5k before the stream ends?", null, "https://app.oddie.fun/live/kick/streamer")
    && !/locks in/.test(r.said[0]?.text ?? ""), r.said[0]?.text);
  await handleChat(r.line("a", "!yes"), r.deps);
  r.tick(2 * 60 * 60_000);
  check("two hours on, an answer still counts", (await handleChat(r.line("b", "!no"), r.deps)) === "picked");
  check("...the split says no clock", r.said[r.said.length - 1]?.text === "@b no → 50% yes", r.said[r.said.length - 1]?.text);
  check("...and the clock does not lock it", (await lockDue(r.deps)) === 0);
  await handleChat(r.line("owner", "!call yes", true), r.deps);
  const st = await channelStandings("kick", "100");
  check("settled, the early right answer keeps its points", st.find((x) => x.userId === "a")?.points === 50, JSON.stringify(st));
  check("...the pin comes down with the call", r.unpins() === 1);
}
{
  const r = room();
  await handleChat(r.line("owner", "!call nobody settles this?", true), r.deps);
  r.tick(CALL_OPEN_MAX_MS);
  check("a call nobody ever settles stops taking answers after twelve hours", (await lockDue(r.deps)) === 1);
}

console.log("\na new call takes the room; the old one waits for its result");
{
  const r = room();
  await handleChat(r.line("owner", "!call btc above 83k tonight?", true), r.deps);
  for (const [who, side] of [["a", "!yes"], ["b", "!no"], ["c", "!yes"]] as const) await handleChat(r.line(who, side), r.deps);
  check("a second !call opens", (await handleChat(r.line("mod", "!call this candle closes green?", true), r.deps)) === "opened");
  const sw = r.said.findIndex((x) => x.text.startsWith("Locked "));
  check("...after the room hears the first one locked, with its answers kept",
    sw >= 0 && r.said[sw].text === LIVE_COPY.switched("btc above 83k tonight?", { yes: 2, no: 1 }) && /67% YES from 3 calls\. It waits for its result/.test(r.said[sw].text),
    r.said[sw]?.text);
  check("...and the new one is pinned", r.pins.length === 2);
  check("!yes now goes to the new call", (await handleChat(r.line("a", "!no"), r.deps)) === "picked");
  const waiting = await liveStore.unsettled("kick", "100");
  check("both wait, oldest first, one taking answers", waiting.length === 2 && waiting[0].question === "btc above 83k tonight?"
    && waiting[0].lockedAt !== null && waiting[1].lockedAt === null);
  check("a bare !call cancel cancels the one taking answers", (await handleChat(r.line("mod", "!call cancel", true), r.deps)) === "canceled"
    && (await liveStore.unsettled("kick", "100")).length === 1);
  check("...the first still settles, alone, with no number", (await handleChat(r.line("owner", "!call yes", true), r.deps)) === "settled"
    && r.said[r.said.length - 1]?.text.startsWith(`Result: YES on "btc above 83k tonight?" Called it: @a @c`), r.said[r.said.length - 1]?.text);
  const r2 = room();
  await handleChat(r2.line("owner", "!call one?", true), r2.deps);
  await handleChat(r2.line("owner", "!call two?", true), r2.deps);
  check("a number that names no call asks which", (await handleChat(r2.line("owner", "!call yes 5", true), r2.deps)) === "which");
  check("...and so does a bare cancel with only waiting calls", (await handleChat(r2.line("owner", "!call no 2", true), r2.deps)) === "settled"
    && (await handleChat(r2.line("owner", "!call open?", true), r2.deps)) === "opened"
    && (await handleChat(r2.line("owner", "!call 1m quick?", true), r2.deps)) === "opened"
    && (await liveStore.unsettled("kick", "100")).length === 3);
}

console.log("\nthe leaderboard: every channel's votes in one table (Lev, 8 Oct)");
{
  _resetLiveStore(); _resetLive();
  await saveChannel({ platform: "twitch", channelId: "7", slug: "bee_empire", name: "Bee", avatar: null,
    accessToken: "t", refreshToken: null, tokenExpiresAt: null, active: true });
  const t0 = 1_800_000_000_000;
  const vote = async (platform: "kick" | "twitch", channelId: string, at: number, picks: Array<[string, "yes" | "no"]>, outcome: "yes" | "no") => {
    const c = (await liveStore.open({ platform, channelId, question: "green?", openedById: "s", openedByName: "s", openedAt: at, closesAt: at + 60_000, timed: true }))!;
    for (const [who, side] of picks) await liveStore.pick(c, who, who, side, at);
    await liveStore.settle(c.id, outcome, 50, at + 60_000);
  };
  await vote("twitch", "7", t0, [["litre46", "no"], ["bee", "yes"]], "no");
  await vote("twitch", "7", t0 + 600_000, [["litre46", "yes"], ["bee", "yes"]], "yes");
  await vote("kick", "100", t0 + 1_200_000, [["litre46", "yes"]], "yes");
  const all = await allStandings();
  const tw = all.find((r) => r.platform === "twitch" && r.userId === "litre46");
  check("one row per person per platform, points summed over that platform's channels",
    all.length === 3 && tw?.points === 100 && tw.right === 2 && tw.calls === 2, JSON.stringify(all));
  check("...each names the channel it was last called in, by its slug", tw?.channel === "bee_empire"
    && all.find((r) => r.platform === "kick")?.channel === "100");
  check("...best first", all[0].points >= all[1].points && all[1].points >= all[2].points);
  check("the house never ranks: oddie's own account and the founder's test votes stay off the board", await (async () => {
    await vote("kick", "131980691", t0 + 1_500_000, [["oddiefun", "yes"], ["LevVercetti", "yes"]], "yes");
    return (await allStandings()).every((r) => !["oddiefun", "levvercetti"].includes(r.username.toLowerCase()));
  })());
  check("...nor any handle HOUSE_ACCOUNTS_EXTRA names, written any way", (() => {
    process.env.HOUSE_ACCOUNTS_EXTRA = " house_extra_test , @Second_House ,";
    const named = houseAccounts();
    delete process.env.HOUSE_ACCOUNTS_EXTRA;
    return named.includes("house_extra_test") && named.includes("second_house") && named.includes("oddiefun")
      && !named.includes("") && !houseAccounts().includes("second_house");
  })());
  check("an open vote counts for nobody yet", await (async () => {
    await liveStore.open({ platform: "twitch", channelId: "7", question: "open?", openedById: "s", openedByName: "s", openedAt: t0 + 2_000_000, closesAt: t0 + 2_060_000, timed: true });
    return (await allStandings()).length === 3;
  })());
}

console.log("\nthe same question again, while it takes answers (8 Oct: a candle call typed twice opened its twin)");
{
  const r = room();
  await handleChat(r.line("owner", "!call will I win this game?", true), r.deps);
  await handleChat(r.line("a", "!yes"), r.deps);
  r.tick(60_000);
  check("the same question again is said again, not opened twice",
    (await handleChat(r.line("owner", "!call Will I win this game", true), r.deps)) === "again"
    && r.said[r.said.length - 1]?.text === LIVE_COPY.reminder("will I win this game?", { yes: 1, no: 0 }, null), r.said[r.said.length - 1]?.text);
  check("...pinned again, its answers kept, one call taking them",
    r.pins.length === 2 && (await liveStore.unsettled("kick", "100")).length === 1 && !r.said.some((x) => x.text.startsWith("Locked ")));
  check("a different question still takes the room", (await handleChat(r.line("owner", "!call will I win the next one?", true), r.deps)) === "opened"
    && (await liveStore.unsettled("kick", "100")).length === 2);
}

console.log("\nseen later: the reminder, and the pin again");
{
  const r = room();
  await handleChat(r.line("owner", "!call will he win the final?", true), r.deps);
  await handleChat(r.line("a", "!yes"), r.deps);
  r.tick(REMIND_GAP_MS);
  check("a quiet room is not talked at", (await remindOpen(r.deps)) === 0);
  await handleChat(r.line("v", "gg that was close"), r.deps);
  const before = r.said.length;
  check("a room that moved hears the call again after a quarter hour", (await remindOpen(r.deps)) === 1
    && r.said[before]?.text === 'still open: "will he win the final?" 100% yes. !yes or !no', r.said[before]?.text);
  check("...and the reminder is pinned", r.pins[r.pins.length - 1] === r.said[before]?.id && r.pins.length === 2);
  await handleChat(r.line("v", "lol"), r.deps);
  check("...not again right away", (await remindOpen(r.deps)) === 0);
  r.tick(REMIND_GAP_MS);
  check("...nor a quarter hour on if nothing was said since it", (await remindOpen(r.deps)) === 0);
  await handleChat(r.line("v", "anyone?"), r.deps);
  check("...but again once chat moved", (await remindOpen(r.deps)) === 1);
  await handleChat(r.line("owner", "!call 5m quick one?", true), r.deps);
  r.tick(REMIND_GAP_MS);
  await handleChat(r.line("v", "go go"), r.deps);
  check("a short timed call is not reminded", (await remindOpen(r.deps)) === 0);
  const r2 = room();
  await handleChat(r2.line("owner", "!call quiet one?", true), r2.deps);
  r2.tick(REMIND_GAP_MS);
  check("oddie's own line coming back is not a command, nor the room moving",
    (await handleChat({ ...r2.line("oddiefun", LIVE_COPY.marketHelp), fromOddie: true }, r2.deps)) === "own" && (await remindOpen(r2.deps)) === 0);
  check("no line of oddie's reads as a command, even echoed back as the channel",
    [LIVE_COPY.marketHelp, LIVE_COPY.help, LIVE_COPY.pickHelp, LIVE_COPY.hello, LIVE_COPY.canceled, LIVE_COPY.settleFirst("q"), LIVE_COPY.which("yes", ["a"]),
      LIVE_COPY.opened("q", null, "u"), LIVE_COPY.reminder("q", { yes: 1, no: 0 }, null), LIVE_COPY.switched("q", { yes: 0, no: 0 }),
      LIVE_COPY.split({ yes: 1, no: 1 }, ["a"], ["b"], null), LIVE_COPY.locked({ yes: 0, no: 0 }), LIVE_COPY.settled("q", "yes", 1, 2, 50, "u"), MARKET_COPY.unmarketable]
      .every((t) => parseCommand(t) === null));
  // A streamer's first try copies the first command it sees (IsaacBeast, 24 Nov:
  // two bare !oddie and no !call), so the hello opens on a whole !call.
  check("the hello shows a whole !call first, the market after",
    LIVE_COPY.hello.includes("!call will I win this game?") && LIVE_COPY.hello.indexOf("!call") < LIVE_COPY.hello.indexOf("!oddie")
    && LIVE_COPY.helloCalls.includes("!call will I win this game?") && !LIVE_COPY.helloCalls.includes("!oddie"));
  check("the reminder copy never says bet, gambling, free or real money",
    !/\bbet(s|ting)?\b|gambl|\bfree\b|real money|real sol/i.test(LIVE_COPY.reminder("q", { yes: 1, no: 1 }, 60_000) + LIVE_COPY.switched("q", { yes: 1, no: 0 }) + LIVE_COPY.which("yes", ["a", "b"])
      + LIVE_COPY.reminder("q", { yes: 1, no: 1 }, null, "IsaacBeast")));
}

console.log("\nnot on screen yet: half an hour on, the reminder says who settles it (Lev, 25 Nov: IsaacBeast's first call hung 70 minutes)");
{
  const r = room();
  await saveChannel({ platform: "kick", channelId: "100", slug: "isaacbeast", name: "IsaacBeast", avatar: null,
    accessToken: "tok", refreshToken: null, tokenExpiresAt: null, active: true });
  await handleChat(r.line("owner", "!call will isaac die in the next mission", true), r.deps);
  await handleChat(r.line("a", "!yes"), r.deps);
  await handleChat(r.line("b", "!no"), r.deps);
  r.tick(REMIND_GAP_MS);
  await handleChat(r.line("v", "he is low"), r.deps);
  let before = r.said.length;
  check("a quarter hour in, the reminder is the plain one", (await remindOpen(r.deps)) === 1
    && r.said[before]?.text === 'still open: "will isaac die in the next mission" 50% yes. !yes or !no', r.said[before]?.text);
  r.tick(SETTLE_HINT_AFTER_MS - REMIND_GAP_MS);
  await handleChat(r.line("v", "still going"), r.deps);
  before = r.said.length;
  check("half an hour in, it says the streamer, by name, or a mod settles it",
    (await remindOpen(r.deps)) === 1
    && r.said[before]?.text === 'still open: "will isaac die in the next mission" 50% yes. !yes or !no. Not on screen yet: IsaacBeast or a mod settles it with !call yes or !call no',
    r.said[before]?.text);
  check("...and the line is never read back as a command", parseCommand(r.said[before]?.text ?? "") === null);
  await handleChat(r.line("owner", "!call no", true), r.deps);
  check("...which settles it, as any !call no does", (await liveStore.unsettled("kick", "100")).length === 0);

  // A channel without a name in the store is "the streamer".
  const r2 = room();
  await handleChat(r2.line("owner", "!call will I clutch this?", true), r2.deps);
  r2.tick(SETTLE_HINT_AFTER_MS);
  await handleChat(r2.line("v", "come on"), r2.deps);
  before = r2.said.length;
  await remindOpen(r2.deps);
  check("a channel the store cannot name is \"the streamer\"", (r2.said[before]?.text ?? "").endsWith("Not on screen yet: the streamer or a mod settles it with !call yes or !call no"),
    r2.said[before]?.text);

  // Settled by their own source, or not read off a screen: the reminder stays plain.
  const plain = async (platform: "kick" | "youtube", question: string) => {
    const r3 = room();
    const at = (t: string, who = "owner", run = true) => ({ ...r3.line(who, t, run), platform });
    await handleChat(at(question), r3.deps);
    r3.tick(SETTLE_HINT_AFTER_MS);
    await handleChat(at("chat moves", "v", false), r3.deps);
    const from = r3.said.length;
    await remindOpen(r3.deps);
    return r3.said.slice(from).map((x) => x.text).join(" | ");
  };
  const yt = await plain("youtube", "!call will I win this game?");
  check("on YouTube, where the screen is not read, the reminder stays plain", yt.startsWith("still open:") && !yt.includes("Not on screen"), yt);
  const price = await plain("kick", "!call will BTC hit 83k in the next 15 min?");
  check("a price call, settled by its price, is never told it is not on screen", !price.includes("Not on screen"), price);
}

console.log("\nviewers never settle a call (Lev, 19 Oct: one viewer's !result closed the answers and decided it)");
{
  const r = room();
  await handleChat(r.line("owner", "!call clutch this round?", true), r.deps);
  await handleChat(r.line("a", "!yes"), r.deps);
  const n0 = r.said.length;
  check("a viewer's !result is ordinary chat: oddie says nothing", (await handleChat(r.line("v1", "!result yes"), r.deps)) === "chat" && r.said.length === n0);
  check("...the answers stay open", (await handleChat(r.line("b", "!no"), r.deps)) === "picked");
  r.tick(5 * 60_000); await lockDue(r.deps);
  check("...and the call waits for the screen or a mod", (await liveStore.unsettled("kick", "100")).length === 1);
  check("a mod's !call yes settles it", (await handleChat(r.line("owner", "!call yes", true), r.deps)) === "settled");
  check("the reminder only says how to answer",
    LIVE_COPY.reminder("clutch this round?", { yes: 0, no: 0 }, null) === 'still open: "clutch this round?". !yes or !no');
  check("no line of oddie's tells anybody to type !result", !/!result/.test(LIVE_COPY.help + LIVE_COPY.reminder("q", { yes: 1, no: 0 }, null)));
}

console.log("\nthe stream ends");
{
  const r = room();
  let live: boolean | null = true;
  r.deps.streamLive = async () => live;
  await handleChat(r.line("owner", "!call will he win the final?", true), r.deps);
  await handleChat(r.line("a", "!yes"), r.deps);
  await handleChat(r.line("owner", "!call nobody settles this?", true), r.deps);
  await lockDue(r.deps);
  live = null;
  r.tick(STREAM_POLL_MS); await lockDue(r.deps);
  check("a platform that does not answer ends nothing", (await liveStore.unsettled("kick", "100")).length === 2);
  live = false;
  r.tick(STREAM_POLL_MS); await lockDue(r.deps);
  check("a live channel gone dark cancels the moments nobody settled, no points",
    r.said.some((x) => x.text === LIVE_COPY.noResult("will he win the final?")) && r.said.some((x) => x.text === LIVE_COPY.noResult("nobody settles this?"))
    && (await liveStore.unsettled("kick", "100")).length === 0);
  check("...and nobody scored", (await channelStandings("kick", "100")).every((x) => x.points === 0));
}
{
  const r = room();
  let live = true;
  r.deps.streamLive = async () => live;
  await handleChat(r.line("owner", "!call clutch?", true), r.deps);
  await lockDue(r.deps);
  await handleChat(r.line("a", "!result yes"), r.deps);
  live = false;
  r.tick(STREAM_POLL_MS / 2); await lockDue(r.deps);
  r.tick(STREAM_POLL_MS / 2); await lockDue(r.deps);
  check("a viewer's !result changes nothing when the stream ends: canceled, no points",
    r.said.some((x) => x.text === LIVE_COPY.noResult("clutch?")) && (await liveStore.unsettled("kick", "100")).length === 0,
    JSON.stringify(r.said.map((x) => x.text).slice(-2)));
}
{
  const r = room();
  r.deps.streamLive = async () => false;
  await handleChat(r.line("owner", "!call offline test?", true), r.deps);
  await lockDue(r.deps); r.tick(STREAM_POLL_MS); await lockDue(r.deps);
  check("a channel never seen live is not ended by the clock", (await liveStore.unsettled("kick", "100")).length === 1);
  r.tick(CALL_FORGET_MS); await lockDue(r.deps);
  check("...a call nobody settled in a day is put away quietly", (await liveStore.unsettled("kick", "100")).length === 0
    && !r.said.some((x) => x.text.startsWith("No result")));
}

console.log("\na restart forgets the waits, the store does not");
{
  const r = room();
  const t0 = Date.parse("2026-10-08T13:43:11Z");
  r.tick(t0 - r.deps.now());
  let reads = 0;
  r.deps.prices = { venue: "Binance",
    async candle() { reads++; return { open: 82362.01, close: 82182.01 }; },
    async priceAt() { return null; }, async extremes() { return null; } };
  await handleChat(r.line("owner", "!call will BTC close current 30min candle above 82k?", true), r.deps);
  await handleChat(r.line("a", "!yes"), r.deps);
  r.tick(3 * 60_000 + 1_000); await lockDue(r.deps);
  _forgetWaits();
  r.tick(Date.parse("2026-10-08T14:00:05Z") - r.deps.now()); await lockDue(r.deps);
  r.tick(STREAM_POLL_MS); await lockDue(r.deps);
  const last = r.said[r.said.length - 1]?.text ?? "";
  check("a locked price call gets its wait back and settles itself", reads >= 1 && /Result: YES on "will BTC close current 30min candle above 82k\?"/.test(last), last);
}

console.log("\n!yes or !no with nothing open");
{
  // Live on 8 Oct: the first Twitch pilot typed one with a market open in chat
  // and no call, and heard nothing.
  const r = room();
  check("a viewer's is chat, and nothing is said", (await handleChat(r.line("v1", "!no"), r.deps)) === "no-open-call" && r.said.length === 0);
  const first = r.line("owner", "!no", true);
  check("the streamer or a mod hears how !yes and !no work, as a reply",
    (await handleChat(first, r.deps)) === "pick-help" && r.said.length === 1
    && r.said[0]?.text === LIVE_COPY.pickHelp && r.said[0]?.replyTo === first.messageId, JSON.stringify(r.said));
  r.tick(60_000);
  check("...once: not again in that channel for a while, whoever asks",
    (await handleChat(r.line("owner", "!yes", true), r.deps)) === "no-open-call"
    && (await handleChat(r.line("mod", "!evet", true), r.deps)) === "no-open-call" && r.said.length === 1);
  check("...while another channel's runner still hears it",
    (await handleChat({ ...r.line("mod", "!yes", true), channelId: "200" }, r.deps)) === "pick-help" && r.said.length === 2);
  r.tick(PICK_HELP_GAP_MS - 60_000 - 1);
  check("...nor a moment before ten minutes are up", (await handleChat(r.line("mod", "!no", true), r.deps)) === "no-open-call" && r.said.length === 2);
  r.tick(1);
  check("...and the first channel hears it again ten minutes on",
    (await handleChat(r.line("mod", "!no", true), r.deps)) === "pick-help" && r.said.length === 3);
  check("the copy never says bet, gambling, free or real money",
    Object.values(LIVE_COPY).every((v) => typeof v !== "string" || !/\bbet(s|ting)?\b|gambl|\bfree\b|real money|real sol/i.test(v)));

  await handleChat(r.line("mod", "!call 1m clutch this round?", true), r.deps);
  check("a runner's !yes on an open call is an answer like anybody's", (await handleChat(r.line("owner", "!yes", true), r.deps)) === "picked");
  r.tick(60_000);
  await lockDue(r.deps);
  const said = r.said.length;
  const settle = r.line("owner", "!yes", true);
  check("on a locked call, a runner's !yes hears how to settle it",
    (await handleChat(settle, r.deps)) === "pick-help" && r.said.length === said + 1
    && r.said[said]?.text === LIVE_COPY.settleFirst("clutch this round?") && r.said[said]?.replyTo === settle.messageId, JSON.stringify(r.said[said]));
  check("...a viewer's late one is still chat",
    (await handleChat(r.line("v2", "!yes"), r.deps)) === "no-open-call" && r.said.length === said + 1);
  check("...and the runner hears it once", (await handleChat(r.line("mod", "!no", true), r.deps)) === "no-open-call" && r.said.length === said + 1);
  check("the call still settles", (await handleChat(r.line("owner", "!call yes", true), r.deps)) === "settled");

  // Live on 8 Oct, nineteen seconds after the pilot's !no: a !call settle with
  // nothing to settle, and silence again.
  check("a runner's settle with nothing waiting shares the same ten minutes",
    (await handleChat(r.line("mod", "!call yes", true), r.deps)) === "no-call" && r.said.length === said + 2);
  r.tick(PICK_HELP_GAP_MS);
  const empty = r.line("owner", "!call cancel", true);
  check("...and past them hears how calls work, as a reply",
    (await handleChat(empty, r.deps)) === "pick-help" && r.said.length === said + 3
    && r.said[said + 2]?.text === LIVE_COPY.pickHelp && r.said[said + 2]?.replyTo === empty.messageId, JSON.stringify(r.said[said + 2]));
  check("...while a viewer's is still refused in silence",
    (await handleChat(r.line("v3", "!call yes"), r.deps)) === "not-allowed" && r.said.length === said + 3);
}

console.log("\nKick's side");
{
  const payload = {
    message_id: "unique_message_id_123",
    broadcaster: { is_anonymous: false, user_id: 123456789, username: "broadcaster_name", channel_slug: "broadcaster_channel", identity: null },
    sender: { is_anonymous: false, user_id: 987654321, username: "sender_name",
      identity: { username_color: "#FF5733", badges: [{ text: "Moderator", type: "moderator" }, { text: "Subscriber", type: "subscriber", count: 3 }] } },
    content: "!oddie will I win? [emote:37226:KEKW]",
    created_at: "2025-01-14T16:08:06Z",
  };
  const m = chatFromKick(payload);
  check("Kick's documented chat payload becomes a chat line", m?.channelId === "123456789" && m?.senderId === "987654321" && m?.senderName === "sender_name");
  check("...a moderator may run calls", m?.canRun === true);
  check("...emotes are not part of the words", m?.text === "!oddie will I win?");
  const viewer = chatFromKick({ ...payload, sender: { ...payload.sender, identity: { badges: [{ type: "subscriber" }] } } });
  check("...a subscriber may only answer", viewer?.canRun === false);
  const owner = chatFromKick({ ...payload, sender: { ...payload.sender, user_id: 123456789, identity: null } });
  check("...the channel's owner may run calls", owner?.canRun === true);
  // Lev's own Kick account runs calls in every connected chat, as on X (26 Nov).
  const lev = chatFromKick({ ...payload, sender: { ...payload.sender, user_id: 132108626, username: "levvercetti", identity: { badges: [] } } });
  check("...so does Lev's own Kick account, by its id, in every connected chat", lev?.canRun === true);
  const operatorsBefore = process.env.KICK_LIVE_OPERATORS;
  process.env.KICK_LIVE_OPERATORS = "555, 777";
  const listed = chatFromKick({ ...payload, sender: { ...payload.sender, user_id: 777, identity: null } });
  const unlisted = chatFromKick({ ...payload, sender: { ...payload.sender, user_id: 132108626, identity: null } });
  process.env.KICK_LIVE_OPERATORS = "";
  const nobody = chatFromKick({ ...payload, sender: { ...payload.sender, user_id: 132108626, identity: null } });
  if (operatorsBefore === undefined) delete process.env.KICK_LIVE_OPERATORS; else process.env.KICK_LIVE_OPERATORS = operatorsBefore;
  check("...KICK_LIVE_OPERATORS names them instead, and empty names nobody", listed?.canRun === true && unlisted?.canRun === false && nobody?.canRun === false);
  check("...and anything else is ignored", chatFromKick({ hello: 1 }) === null);

  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const sign = (id: string, ts: string, body: string) => createSign("RSA-SHA256").update(`${id}.${ts}.${body}`).sign(privateKey, "base64");
  const body = JSON.stringify(payload);
  const sig = sign("01J", "2026-09-29T10:00:00Z", body);
  check("a signature Kick made verifies", verifyKickSignature(pem, "01J", "2026-09-29T10:00:00Z", body, sig));
  check("...and not over a changed body", !verifyKickSignature(pem, "01J", "2026-09-29T10:00:00Z", body.replace("will I", "wont I"), sig));
  check("...nor with another message id", !verifyKickSignature(pem, "01K", "2026-09-29T10:00:00Z", body, sig));

  const sealed = sealToken("kick", "secret-access-token");
  check("a streamer's token is sealed before it is stored", !sealed.includes("secret-access-token") && openToken("kick", sealed) === "secret-access-token");
  const [iv, tag, cipher] = sealed.split(".");
  const tampered = [iv, tag, (cipher[0] === "A" ? "B" : "A") + cipher.slice(1)].join(".");
  check("...and a tampered seal opens to nothing", openToken("kick", tampered) === null);

  // A signed webhook, end to end, through the real router.
  _resetLiveStore(); _resetLive();
  await saveChannel({ platform: "kick", channelId: "123456789", slug: "broadcaster_channel", name: "Streamer", avatar: null,
    accessToken: "t", refreshToken: null, tokenExpiresAt: null, active: true });
  const said: string[] = [];
  const app = express();
  const jsonBody = express.json();
  app.use((req, res, next) => (req.path === "/live/kick/webhook" ? next() : jsonBody(req, res, next)));
  app.use(kickRouter({
    appBaseUrl: "https://app.oddie.fun", pageHtml: () => "<p>page</p>", pageOpen: () => true, pageClosed: (res) => { res.status(404).end(); },
    log: () => {}, publicKey: async () => pem,
    engine: { store: liveStore, now: () => Date.now(), say: async (_p, _c, t) => { said.push(t); },
      standingsUrl: async () => "https://app.oddie.fun/live/kick/broadcaster_channel", log: () => {} },
  }));
  const server = app.listen(0);
  const port = (server.address() as AddressInfo).port;
  const post = async (b: string, over: Record<string, string> = {}) => {
    const ts = new Date().toISOString();
    const id = `01H${Math.random().toString(36).slice(2, 10)}`;
    return fetch(`http://127.0.0.1:${port}/live/kick/webhook`, {
      method: "POST", body: b,
      headers: { "content-type": "application/json", "Kick-Event-Message-Id": id, "Kick-Event-Message-Timestamp": ts,
        "Kick-Event-Signature": sign(id, ts, b), "Kick-Event-Type": "chat.message.sent", "Kick-Event-Version": "1", ...over },
    });
  };
  // A quick vote through the real route; !oddie is the market door now.
  const ok = await post(JSON.stringify({ ...payload, content: "!call will I win? [emote:37226:KEKW]" }));
  await new Promise((res) => setTimeout(res, 50));
  check("a signed chat line opens a call through the real route", ok.status === 200 && (await liveStore.current("kick", "123456789"))?.question === "will I win?"
    && said[0]?.startsWith('call: "will I win?"'), `${ok.status} ${said[0]}`);
  const forged = await post(JSON.stringify({ ...payload, message_id: "x2", content: "!call cancel" }), { "Kick-Event-Signature": sig });
  check("a forged one is refused", forged.status === 401 && (await liveStore.current("kick", "123456789")) !== null);
  const api = await fetch(`http://127.0.0.1:${port}/api/live/kick/broadcaster_channel`).then((x) => x.json()) as { current?: { question: string } };
  check("the page reads the running call", api.current?.question === "will I win?");
  server.close();
}

console.log("\nthe market door: !oddie <claim>, like a tag on X or Telegram");
{
  const good = (q: string): Extraction => ({ question: q, resolution_criteria: "CoinGecko daily close.", price_claim: null,
    close_time: "2026-10-03T23:59:00Z", close_time_inferred: false, category: "Crypto", resolvability: "clean",
    appropriate: true, reason: "clean", hook: "BTC to 120k by Friday?" } as Extraction);
  const world = (over: Partial<ChatMarketDeps> = {}) => {
    const said: string[] = []; const opened: Array<{ openerId: string; sourceUrl: string; creatorWallet: string | null }> = [];
    let opens = 0;
    const deps: ChatMarketDeps = {
      extract: async () => good("Will BTC close above $120k on Friday, October 3, 2026?"),
      existingMarket: async () => null,
      openMarket: async (i) => {
        opened.push({ openerId: i.openerId, sourceUrl: i.sourceUrl, creatorWallet: i.creatorWallet ?? null });
        return { ok: true, slug: `m${++opens}` } as never;
      },
      claim: (k, a) => claimMention(k, a),
      settle: (k, o, x) => settleMention(k, o, x),
      openedToday: async () => 0,
      dailyCap: 5,
      sourceFor: (m) => kickChatSource(m.channelSlug ?? m.channelId, m.messageId),
      say: async (_m, t) => { said.push(t); },
      baseUrl: "https://app.oddie.fun",
      log: () => {},
      ...over,
    };
    return { deps, said, opened };
  };
  const viewer = (id: string, text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
    platform: "kick", channelId: "131980691", channelSlug: "oddiefun", messageId: id, senderId: "viewer1", senderName: "viewer1",
    canRun: false, text, ...extra,
  });
  const w = world();
  const out = await openFromChat(viewer("0f1e2d3c-aaaa-bbbb-cccc-000000000001", "!oddie BTC above 120k by Friday?"), "BTC above 120k by Friday?", w.deps);
  check("anybody in chat opens a real market", out === "market-opened" && w.opened.length === 1);
  check("...opened by the channel, so the channel's 2%", w.opened[0]?.openerId === "kick:131980691");
  check("...with the chat message as its source, never a link", sourceUrlKind(w.opened[0]?.sourceUrl) === "kick"
    && !isWebSourceUrl(w.opened[0]?.sourceUrl) && /^kick-chat:oddiefun\//.test(w.opened[0]?.sourceUrl ?? ""));
  check("...and the chat hears the link and who earns from it",
    w.said[0] === MARKET_COPY.opened("BTC to 120k by Friday?", "https://app.oddie.fun/m/m1", "oddiefun") && /earns 2% of the pool/.test(w.said[0] ?? ""));
  check("...recorded once", _memMentionOutcome("kick:131980691:0f1e2d3c-aaaa-bbbb-cccc-000000000001") === "replied");
  check("the same message is never handled twice",
    (await openFromChat(viewer("0f1e2d3c-aaaa-bbbb-cccc-000000000001", "x"), "BTC above 120k by Friday?", w.deps)) === "already-handled" && w.opened.length === 1);

  const capped = world({ openedToday: async () => 5 });
  check("a viewer gets a few a day", (await openFromChat(viewer("id-2", "x"), "claim", capped.deps)) === "cap" && capped.said[0] === MARKET_COPY.cap(5));
  const mod = world({ openedToday: async () => 50 });
  check("...the channel's owner and mods as many as they like", (await openFromChat(viewer("id-3", "x", { canRun: true }), "claim", mod.deps)) === "market-opened");
  const vibes = world({ extract: async () => ({ ...good(""), question: "", resolvability: "unresolvable" } as Extraction) });
  check("a claim with no yes, no or date is explained, not opened",
    (await openFromChat(viewer("id-4", "x"), "vibes are good", vibes.deps)) === "unmarketable" && vibes.said[0] === MARKET_COPY.unmarketable && vibes.opened.length === 0);
  const down = world({ extract: async () => { throw new Error("extract 529 overloaded"); } });
  check("a model outage asks for another go", (await openFromChat(viewer("id-5", "x"), "claim", down.deps)) === "later" && down.said[0] === MARKET_COPY.later);
  /* THE CLAIM ALREADY HAD A MARKET, opened from another chat or post. The mint
     hands back that market with existed set; the chat is pointed at it and the
     row is NOT recorded as "opened", which the daily cap and this channel's own
     list both count. Live on 30 Sep: one BTC market was "opened" four times. */
  const twin = world({ openMarket: async () => ({ ok: true, slug: "btc-120k", existed: true, question: "Will BTC close above $120k on Friday?" }) as never });
  const tw = await openFromChat(viewer("id-twin", "x"), "BTC above 120k by Friday?", twin.deps);
  check("a claim that matches an open market points at it", tw === "existing"
    && twin.said[0] === MARKET_COPY.existing("Will BTC close above $120k on Friday?", "https://app.oddie.fun/m/btc-120k"), `${tw} ${twin.said[0]}`);
  check("...and says nothing about this channel earning from it", !/earns 2%/.test(twin.said[0] ?? ""));
  check("...and is recorded as existing, never as opened", _memMentionReason("kick:131980691:id-twin") === "existing",
    String(_memMentionReason("kick:131980691:id-twin")));
  /* A PRICE CLAIM READ AT ITS CLOSE. Live on 12 Oct, Bee's "Solana above $100
     in october?" came out as "at any point in October" with SOL at $108. The
     mint now reads it where October ends and opens it under new words
     (src/price/index.ts readAtOpen); the chat hears those, never the
     extraction's. */
  const reread = world({
    extract: async () => ({ ...good("Will Solana (SOL) trade above $100 at any point in October 2026?"), hook: "SOL above $100 in Oct?" } as Extraction),
    openMarket: async () => ({ ok: true, slug: "sol-100", question: "Will $SOL be above $100 at the end of October 2026?", hook: "SOL above $100 at end of Oct?" }) as never,
  });
  await openFromChat(viewer("id-reread", "x", { channelSlug: "bee_empire" }), "Solana above $100 in october?", reread.deps);
  check("a market read at its close is announced in its own words",
    reread.said[0] === MARKET_COPY.opened("SOL above $100 at end of Oct?", "https://app.oddie.fun/m/sol-100", "bee_empire"), reread.said[0]);
  const noHook = world({ openMarket: async () => ({ ok: true, slug: "sol-100b", question: "Will $SOL be above $100 at the end of October 2026?", hook: null }) as never });
  await openFromChat(viewer("id-reread-2", "x"), "Solana above $100 in october?", noHook.deps);
  check("...and with no headline of its own, by its question, never the extraction's headline",
    noHook.said[0] === MARKET_COPY.opened("Will $SOL be above $100 at the end of October 2026?", "https://app.oddie.fun/m/sol-100b", "oddiefun"), noHook.said[0]);
  const linked = world({ payoutWallet: async (id) => (id === "kick:131980691" ? "Wal1etOfTheStreamer" : null) });
  await openFromChat(viewer("id-7", "x"), "claim", linked.deps);
  check("a channel that linked a wallet is named on the market from the start", linked.opened[0]?.creatorWallet === "Wal1etOfTheStreamer");
  check("...and one that has not opens it unnamed, to be named when it links", w.opened[0]?.creatorWallet === null);
  const known = world({ existingMarket: async () => ({ slug: "known", question: "Will BTC close above $120k?" }) });
  check("a claim that already has a market points at it", (await openFromChat(viewer("id-6", "x"), "claim", known.deps)) === "existing"
    && /app\.oddie\.fun\/m\/known/.test(known.said[0] ?? "") && known.opened.length === 0);

  // Through the engine: under a message, a bare !oddie means that message.
  const r = room();
  let asked = "";
  r.deps.market = async (_m, claim) => { asked = claim; return "market-opened"; };
  const replied = await handleChat({ ...r.line("v9", "!oddie"), replyText: "ETH flips BTC this year" }, r.deps);
  check("a bare !oddie under a message opens a market on that message", replied === "market-opened" && asked === "ETH flips BTC this year");
  delete r.deps.market;
  check("...and a bare !oddie on its own says how", (await handleChat(r.line("v9", "!oddie"), r.deps)) === "market-help"
    && r.said[r.said.length - 1]?.text === LIVE_COPY.marketHelp);

  check("a Kick message id in another shape is hashed, never refused", /^kick-chat:oddiefun\/[0-9a-f]{32}$/.test(kickChatSource("OddieFun", "unique_message_id_123")));
  check("...and one message is one source", sourcePostKey(kickChatSource("oddiefun", "0F1E2D3C-AAAA-BBBB-CCCC-000000000001"))
    === sourcePostKey(kickChatSource("ODDIEFUN", "0f1e2d3c-aaaa-bbbb-cccc-000000000001")));
}

console.log("\nwhen Kick will not take a bot line");
{
  _resetLiveStore(); _resetKickVoice();
  const alerts: Alert[] = [];
  setOpsSink((e) => { if (e.kind === "alert") alerts.push(e); });
  for (const id of ["555", "777"]) {
    await saveChannel({ platform: "kick", channelId: id, slug: `c${id}`, name: "C", avatar: null,
      accessToken: "tok", refreshToken: null, tokenExpiresAt: null, active: true });
  }
  const sent: string[] = [];
  const fail = (status: number) => { const e = new Error(`kick POST /chat ${status}`) as Error & { status?: number }; e.status = status; return e; };
  const chat: KickChat = {
    bot: async (_t, text) => { sent.push(`bot:${text}`); throw fail(404); },
    user: async (_t, ch, text) => { sent.push(`user:${ch}:${text}`); },
  };
  const deps = kickEngineDeps({ appBaseUrl: "https://app.oddie.fun", log: () => {} }, chat);
  await deps.say("kick", "555", "hello");
  await deps.say("kick", "555", "again");
  check("a line Kick refuses from the bot is never said as the channel's own account: with oddie's voice not connected, nothing is said (Lev, 25 Nov)",
    sent.join("|") === "bot:hello", sent.join("|"));
  check("...and once refused there, the bot is not asked again in that channel", sent.filter((x) => x.startsWith("bot:")).length === 1);
  check("...and the operator hears once that oddie's Kick voice is not connected, with the link that connects it",
    alerts.length === 1 && /is not connected/.test(alerts[0].title) && alerts[0].link?.[1] === "https://app.oddie.fun/live/kick/connect"
    && /says nothing in Kick chats/.test(alerts[0].text), JSON.stringify(alerts));
  const other = kickEngineDeps({ appBaseUrl: "https://app.oddie.fun", log: () => {} }, {
    bot: async () => { throw fail(500); }, user: async () => { sent.push("user:777"); },
  });
  let threw = false;
  try { await other.say("kick", "777", "x"); } catch { threw = true; }
  check("...but an outage is an outage, not a reason to speak as the streamer", threw && !sent.includes("user:777"));
  setOpsSink(null);
}

console.log("\noddie speaks as itself in every chat, and never as the streamer (Lev, 25 Nov)");
{
  _resetLiveStore(); _resetKickVoice();
  const alerts: Alert[] = [];
  setOpsSink((e) => { if (e.kind === "alert") alerts.push(e); });
  const logs: string[] = [];
  await saveChannel({ platform: "kick", channelId: "131980691", slug: "oddiefun", name: "oddiefun", avatar: null,
    accessToken: "voice-tok", refreshToken: null, tokenExpiresAt: null, active: true });
  await saveChannel({ platform: "kick", channelId: "900", slug: "levvercetti", name: "levvercetti", avatar: null,
    accessToken: "lev-tok", refreshToken: null, tokenExpiresAt: null, active: true });
  const sent: string[] = [];
  const fail = (status: number) => { const e = new Error(`kick POST /chat ${status}`) as Error & { status?: number }; e.status = status; return e; };
  let refuse: number | null = null;
  const chat: KickChat = {
    bot: async (t, text) => { sent.push(`bot:${t}:${text}`); throw fail(404); },
    user: async (t, ch, text, reply) => {
      if (refuse && t === "voice-tok") throw fail(refuse);
      sent.push(`user:${t}:${ch}:${text}${reply ? `:re:${reply}` : ""}`);
    },
  };
  const deps = kickEngineDeps({ appBaseUrl: "https://app.oddie.fun", log: () => {}, voice: "oddiefun" }, chat);
  await deps.say("kick", "900", "Market open", "msg-1");
  check("a line in a streamer's chat comes from oddie's own account, not the streamer's",
    sent.join("|") === "user:voice-tok:900:Market open:re:msg-1", sent.join("|"));
  sent.length = 0;
  await deps.say("kick", "131980691", "hello");
  check("...and in oddie's own chat, oddie's account is the channel's", sent.some((x) => x === "user:voice-tok:131980691:hello") && !sent.some((x) => x.includes(":900:")), sent.join("|"));
  sent.length = 0;
  refuse = 403;
  const other = kickEngineDeps({ appBaseUrl: "https://app.oddie.fun", log: (l) => { logs.push(l); }, voice: "oddiefun" }, chat);
  for (const [id, slug] of [["901", "strict"], ["902", "isaacbeast"]]) {
    await saveChannel({ platform: "kick", channelId: id, slug, name: slug === "isaacbeast" ? "IsaacBeast" : slug, avatar: null,
      accessToken: `${slug}-tok`, refreshToken: null, tokenExpiresAt: null, active: true });
  }
  await other.say("kick", "901", "one");
  check("a chat that refuses oddie's account hears nothing: never the streamer's own account",
    !sent.some((x) => x.startsWith("user:strict-tok")), sent.join("|"));
  check("...the log says which line was not said, and why",
    logs.includes("kick voice cannot post here") && logs.includes("kick line not said, oddie's own account cannot speak here"), logs.join(" | "));
  const m = alerts[0];
  check("...and the operator gets one mail: which chat, Kick's reason, and the channel to follow",
    alerts.length === 1 && m?.title === "Oddie can't talk in strict's Kick chat" && /kick POST \/chat 403/.test(m.text)
    && /follow it and accept its chat rules/.test(m.text) && /says nothing in that chat/.test(m.text) && m.link?.[1] === "https://kick.com/strict",
    JSON.stringify(m));
  refuse = null; sent.length = 0;
  await other.say("kick", "901", "two");
  check("...and oddie's account is not asked again there straight away, nor the streamer's", sent.every((x) => !x.startsWith("user:")), sent.join("|"));
  check("...nor is a second mail sent for it", alerts.length === 1, JSON.stringify(alerts.map((a) => a.title)));
  refuse = 403; sent.length = 0;
  await other.say("kick", "902", "hi");
  check("another chat that refuses oddie is a mail of its own, named for its channel",
    alerts.length === 2 && alerts[1].title === "Oddie can't talk in IsaacBeast's Kick chat" && alerts[1].link?.[1] === "https://kick.com/isaacbeast"
    && !sent.some((x) => x.startsWith("user:isaacbeast-tok")), JSON.stringify({ titles: alerts.map((a) => a.title), sent }));
  // Ten minutes on the voice is asked there again; refused again inside six hours, nobody is mailed twice.
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 11 * 60_000;
    sent.length = 0;
    await other.say("kick", "902", "again later");
    check("ten minutes on, oddie's account is asked there again, and refused again it mails nobody inside six hours",
      alerts.length === 2 && !sent.some((x) => x.startsWith("user:isaacbeast-tok")), JSON.stringify({ titles: alerts.map((a) => a.title), sent }));
    Date.now = () => realNow() + 7 * 60 * 60_000;
    await other.say("kick", "902", "the next evening");
    check("...and still refused six hours on, the operator hears again", alerts.length === 3 && alerts[2].title === alerts[1].title,
      JSON.stringify(alerts.map((a) => a.title)));
  } finally { Date.now = realNow; _setPace({ gapMs: 0, retryMs: [0, 0] }); }
  refuse = null;
  const noReply: string[] = [];
  const replyShy = kickEngineDeps({ appBaseUrl: "https://app.oddie.fun", log: () => {}, voice: "oddiefun" }, {
    bot: async () => { throw fail(404); },
    user: async (t, ch, text, reply) => { if (t === "voice-tok" && reply) throw fail(400); noReply.push(`${t}:${ch}:${text}:${reply ?? "-"}`); },
  });
  await replyShy.say("kick", "900", "still said", "msg-2");
  check("a reply Kick will not take across channels still goes out from oddie, as a plain line",
    noReply.join("|") === "voice-tok:900:still said:-", noReply.join("|"));
  // "Too quickly" is no refusal (live on Twitch, 8 Oct): waited out, never benched.
  let slow = 0;
  const quick = kickEngineDeps({ appBaseUrl: "https://app.oddie.fun", log: () => {}, voice: "oddiefun" }, {
    bot: async () => { throw fail(404); },
    user: async (t, ch, text) => { if (t === "voice-tok" && slow > 0) { slow--; throw fail(429); } sent.push(`user:${t}:${ch}:${text}`); },
  });
  sent.length = 0; slow = 1;
  await quick.say("kick", "900", "patient");
  check("a 429 is waited out and the line still comes from oddie's account", sent.join("|") === "user:voice-tok:900:patient", sent.join("|"));
  sent.length = 0; slow = 5;
  await quick.say("kick", "900", "handed on");
  slow = 0;
  await quick.say("kick", "900", "mine again");
  check("...still too quick after waiting: that one line is not said, never as the channel's, and the next is oddie's again",
    sent.join("|") === "user:voice-tok:900:mine again", sent.join("|"));
  const mails = alerts.length;
  const plain = kickEngineDeps({ appBaseUrl: "https://app.oddie.fun", log: () => {}, voice: "" }, chat);
  sent.length = 0;
  await plain.say("kick", "900", "old way");
  check("with no voice set, nothing is said in a streamer's chat, never the streamer's own account, and nobody is mailed for a choice",
    !sent.some((x) => x.startsWith("user:")) && alerts.length === mails, sent.join("|"));
  setOpsSink(null);
}

console.log("\na Kick chat that takes no links (26 Nov, IsaacBeast's: 400 NO_LINKS_ERROR)");
{
  _resetLiveStore(); _resetKickVoice();
  const alerts: Alert[] = [];
  setOpsSink((e) => { if (e.kind === "alert") alerts.push(e); });
  const logs: string[] = [];
  await saveChannel({ platform: "kick", channelId: "131980691", slug: "oddiefun", name: "oddiefun", avatar: null,
    accessToken: "voice-tok", refreshToken: null, tokenExpiresAt: null, active: true });
  for (const [id, slug] of [["72486", "isaacbeast"], ["903", "linksok"]]) {
    await saveChannel({ platform: "kick", channelId: id, slug, name: slug, avatar: null, accessToken: `${slug}-tok`, refreshToken: null, tokenExpiresAt: null, active: true });
  }
  const q = "will we hit 20 viewers in the next 30 minutes?";
  const opened = LIVE_COPY.opened(q, 3, "https://app.oddie.fun/live/kick/isaacbeast");
  const result = LIVE_COPY.settled(q, "no", 0, 0, 0, "https://app.oddie.fun/live/kick/isaacbeast/call/38");
  check("a line without links: the opening ends where its page began",
    withoutLinks(opened) === `call: "${q}" Type !yes or !no, locks in 3 min`, withoutLinks(opened));
  check("...the result keeps everything but its card",
    withoutLinks(result) === `Result: NO on "${q}" The next one opens with !call`
    && withoutLinks(LIVE_COPY.settled("q?", "yes", 1, 2, 0, "https://app.oddie.fun/live/kick/x/call/9", ["a"])) === 'Result: YES on "q?" Called it: @a',
    withoutLinks(result));
  check("...and a line with no link is left as it is", withoutLinks("Calls are locked for this one. The next one is yours.") === "Calls are locked for this one. The next one is yours.");
  const marketLine = MARKET_COPY.opened("PENGU above $0.004445?", "https://app.oddie.fun/m/will-pengu-be-above-0004445-at-e3c427", "Levvercetti");
  check("a market's line without its link still says where to take a side (2 Dec, Levvercetti's chat)",
    withoutLinks(marketLine, "Levvercetti's page on Oddie") === `Market open: "PENGU above $0.004445?" Take YES or NO on Levvercetti's page on Oddie (Levvercetti earns 2% of the pool)`
    && withoutLinks(marketLine) === `Market open: "PENGU above $0.004445?" Take YES or NO on Oddie (Levvercetti earns 2% of the pool)`,
    withoutLinks(marketLine, "Levvercetti's page on Oddie"));
  const tried: string[] = [];
  const noLinksError = () => {
    const e = new Error('kick POST /chat 400 {"data":"NO_LINKS_ERROR","message":"Bad Request"}') as Error & { status?: number };
    e.status = 400; return e;
  };
  let blockAll = false;
  const chat: KickChat = {
    bot: async () => { const e = new Error("kick POST /chat 404") as Error & { status?: number }; e.status = 404; throw e; },
    user: async (_t, ch, text) => { tried.push(`${ch}:${text}`); if (ch === "72486" && (blockAll || /https?:\/\//.test(text))) throw noLinksError(); },
  };
  const deps = kickEngineDeps({ appBaseUrl: "https://app.oddie.fun", log: (l) => { logs.push(l); }, voice: "oddiefun" }, chat);
  await deps.say("kick", "72486", opened);
  check("a line Kick refuses for its link is said again without it, from oddie's account",
    tried.join(" | ") === `72486:${opened} | 72486:${withoutLinks(opened)}`, tried.join(" | "));
  check("...nobody is mailed and the chat is not benched",
    alerts.length === 0 && !logs.includes("kick voice cannot post here") && logs.includes("kick chat takes no links, oddie says it without them"), logs.join(" | "));
  tried.length = 0;
  await deps.say("kick", "72486", result);
  check("...and from then on that chat's lines go out without links the first time",
    tried.join(" | ") === `72486:${withoutLinks(result)}`, tried.join(" | "));
  tried.length = 0;
  await deps.say("kick", "903", result);
  check("...while a chat that takes links still gets the card", tried.join(" | ") === `903:${result}`, tried.join(" | "));
  tried.length = 0;
  const isaacMarket = MARKET_COPY.opened("q?", "https://app.oddie.fun/m/q-1", "isaacbeast");
  await deps.say("kick", "72486", isaacMarket);
  check("...and a market's line in a chat without links names the channel's page on Oddie instead",
    tried.join(" | ") === `72486:Market open: "q?" Take YES or NO on isaacbeast's page on Oddie (isaacbeast earns 2% of the pool)`, tried.join(" | "));
  tried.length = 0; logs.length = 0; blockAll = true;
  await deps.say("kick", "72486", "Calls are locked for this one. The next one is yours.");
  check("a line with no link refused all the same is a refusal like any other: benched and mailed once",
    tried.length === 1 && logs.includes("kick voice cannot post here") && alerts.length === 1 && alerts[0].title === "Oddie can't talk in isaacbeast's Kick chat",
    JSON.stringify({ tried, logs, alerts: alerts.map((a) => a.title) }));
  setOpsSink(null);
}

console.log("\na Kick line with too many symbols (2 Dec, Levvercetti's !check card: 400 MAX_SPECIAL_CHARS_ERROR)");
{
  _resetLiveStore(); _resetKickVoice();
  const alerts: Alert[] = [];
  setOpsSink((e) => { if (e.kind === "alert") alerts.push(e); });
  const logs: string[] = [];
  await saveChannel({ platform: "kick", channelId: "131980691", slug: "oddiefun", name: "oddiefun", avatar: null,
    accessToken: "voice-tok", refreshToken: null, tokenExpiresAt: null, active: true });
  await saveChannel({ platform: "kick", channelId: "132108626", slug: "levvercetti", name: "Levvercetti", avatar: null,
    accessToken: "lev-tok", refreshToken: null, tokenExpiresAt: null, active: true });
  // The card Kick refused on 2 Dec, word for word, and a line it took in IsaacBeast's chat that morning.
  const card = "$POPCAT (7GCi…W2hr): $0.0281876, down 1.7% in 24h. Market cap $28M. Most traded on Raydium: $469K in the pool, $39K traded in 24h, pool 3 years old. Nobody can mint more or freeze wallets. Top 10 wallets hold 42%. Last hour: 44 buys, 6 sells. Source: CoinGecko";
  const taken = '15 min, still alive. Result: NO on "will IsaacBeast die in the next 15 minutes?" oddie called it. The next one opens with !call. Card: https://app.oddie.fun/live/kick/isaacbeast/call/61';
  check("symbols are counted outside links, '…' among them: 26 in the refused card, 10 in a result line Kick took (20 with its link), 5 in another",
    kickSymbols(card) === 26 && kickSymbols(taken) === 10 && kickSymbols("oddie says NO: ps5 home menu. Think it's wrong? !yes") === 5,
    JSON.stringify([kickSymbols(card), kickSymbols(taken)]));
  check("...and the card's first third, refused too, has 11 that way", kickSymbols(card.slice(0, card.indexOf(" Market cap"))) === 11);
  const plainCard = kickPlain(card);
  check("the card said plainer: no '…', '$', '%' or brackets, the same words otherwise",
    plainCard === "POPCAT 7GCi..W2hr: 0.0281876 USD, down 1.7 percent in 24h. Market cap 28M USD. Most traded on Raydium: 469K USD in the pool, 39K USD traded in 24h, pool 3 years old. Nobody can mint more or freeze wallets. Top 10 wallets hold 42 percent. Last hour: 44 buys, 6 sells. Source: CoinGecko",
    plainCard);
  check("...links stay as they are", kickPlain("Card: https://app.oddie.fun/m/x-1?a=$5&b=(2)%") === "Card: https://app.oddie.fun/m/x-1?a=$5&b=(2)%");
  check("...a bracket that ends a sentence becomes a comma, as said in Levvercetti's chat on 2 Dec",
    kickPlain("$PENGU is 2zMM…uauv on Solana, $0.00446071 now (CoinGecko).") === "PENGU is 2zMM..uauv on Solana, 0.00446071 USD now, CoinGecko.",
    kickPlain("$PENGU is 2zMM…uauv on Solana, $0.00446071 now (CoinGecko)."));
  const pieces = kickPieces(plainCard);
  check("the plain card cut into pieces of at most 10 symbols, nothing lost or reordered",
    pieces.length >= 2 && pieces.every((p) => kickSymbols(p) <= KICK_MAX_SYMBOLS) && pieces.join(" ") === plainCard, JSON.stringify(pieces));
  check("...a line within the limit stays one line",
    kickPieces(taken).length === 1 && kickPieces("Calls are locked for this one. The next one is yours.").length === 1);
  const opening = LIVE_COPY.opened("will $PENGU (2zMM…uauv) close the next 5m candle green?", 5, "https://app.oddie.fun/live/kick/levvercetti");
  const openingPieces = kickPieces(kickPlain(opening));
  check("a token call's opening, plainer and in pieces, keeps the question and how to answer together and puts the standings after",
    openingPieces.length === 2 && openingPieces[0] === 'call: "will PENGU 2zMM..uauv close the next 5m candle green?" Type !yes or !no, locks in 5 min.'
    && openingPieces[1] === "Standings: https://app.oddie.fun/live/kick/levvercetti", JSON.stringify(openingPieces));
  const market = MARKET_COPY.opened("PENGU above $0.004456 at 14:00 UTC?",
    "https://app.oddie.fun/m/will-pengu-be-above-0004456-at-1400-utc-today-ab12cd", "Levvercetti");
  const plainMarket = kickPlain(market);
  check("a market's line said plainer keeps its page and the channel's 2%, in words",
    plainMarket === 'Market open: "PENGU above 0.004456 USD at 14:00 UTC?" Take YES or NO: https://app.oddie.fun/m/will-pengu-be-above-0004456-at-1400-utc-today-ab12cd Levvercetti earns 2 percent of the pool',
    plainMarket);
  const phrasey = "Odds now: YES 62%, NO 38%, pool $1.20, 4 takers, closes 14:00 UTC; Levvercetti earns 2%";
  const phrasePieces = kickPieces(phrasey);
  check("one sentence with no sentence end is cut between its phrases, never inside one",
    kickSymbols(phrasey) > KICK_MAX_SYMBOLS && phrasePieces.length === 2 && phrasePieces.every((p) => kickSymbols(p) <= KICK_MAX_SYMBOLS)
    && phrasePieces.join(" ") === phrasey && phrasePieces.every((p) => /[,:;]$/.test(p) || p === phrasePieces[phrasePieces.length - 1]),
    JSON.stringify(phrasePieces));
  // Kick does not say which characters it counts. Whatever its rule, the line gets through, said as plainly as it has to be.
  const tried: string[] = [];
  const said: { text: string; reply: string }[] = [];
  const symbolsError = () => {
    const e = new Error('kick POST /chat 400 {"data":"MAX_SPECIAL_CHARS_ERROR","message":"Bad Request"}') as Error & { status?: number };
    e.status = 400; return e;
  };
  const outsideLinks = (t: string) => t.replace(/https?:\/\/\S+/g, "");
  const rules: [string, (t: string) => boolean][] = [
    ["every symbol counts, 10 at most", (t) => kickSymbols(t) > KICK_MAX_SYMBOLS],
    ["'…' is refused", (t) => outsideLinks(t).includes("…")],
    ["'$', '%' and brackets count, 3 at most", (t) => [...outsideLinks(t)].filter((c) => "$%()".includes(c)).length > 3],
  ];
  let refuses = rules[0][1];
  const chat: KickChat = {
    bot: async () => { const e = new Error("kick POST /chat 404") as Error & { status?: number }; e.status = 404; throw e; },
    user: async (_t, _ch, text, reply) => {
      tried.push(text);
      if (refuses(text)) throw symbolsError();
      said.push({ text, reply: reply ?? "-" });
    },
  };
  const deps = kickEngineDeps({ appBaseUrl: "https://app.oddie.fun", log: (l) => { logs.push(l); }, voice: "oddiefun" }, chat);
  for (const [name, rule] of rules) {
    refuses = rule;
    for (const [what, line, reply] of [["the card", card, "msg-check"], ["the market's line", market, "msg-oddie"], ["the token call's opening", opening, "msg-call"]] as const) {
      said.length = 0; tried.length = 0; logs.length = 0;
      await deps.say("kick", "132108626", line, reply);
      const heard = said.map((x) => x.text).join(" ");
      const ok = said.length > 0 && said.every((x) => !rule(x.text)) && said[0].reply === reply && said.slice(1).every((x) => x.reply === "-")
        && (heard === line || heard === kickPlain(line)) && tried.filter((t) => t === line).length === 1;
      check(`Kick that refuses lines where ${name}: ${what} gets through whole, the reply on its first line`, ok, JSON.stringify({ said, tried }));
    }
  }
  check("...nobody is mailed and the chat is never benched", alerts.length === 0 && !logs.includes("kick voice cannot post here"), logs.join(" | "));
  refuses = rules[0][1];
  said.length = 0;
  await deps.say("kick", "132108626", "Calls are locked for this one. The next one is yours.");
  check("a line Kick takes goes out exactly as written", said.map((x) => x.text).join(" | ") === "Calls are locked for this one. The next one is yours.", JSON.stringify(said));
  said.length = 0; logs.length = 0;
  await deps.say("kick", "132108626", `Odds: ${"$".repeat(12)}`);
  await deps.say("kick", "132108626", "after it");
  check("a word Kick will not take even plain and alone: nothing of that line is said, not a part, and still nobody is mailed or benched",
    said.map((x) => x.text).join(" | ") === "after it" && alerts.length === 0 && !logs.includes("kick voice cannot post here")
    && logs.includes("kick line not said, too many symbols for Kick even in pieces"), JSON.stringify({ said, logs }));
  setOpsSink(null);
}

console.log("\noddie's Kick voice signed out (23-24 Nov: three lines as IsaacBeast, and nobody told)");
{
  _resetLiveStore(); _resetKickVoice();
  await saveChannel({ platform: "kick", channelId: "131980691", slug: "oddiefun", name: "oddiefun", avatar: null,
    accessToken: "voice-tok", refreshToken: "dead-refresh", tokenExpiresAt: Date.now() - 1_000, active: true });
  await saveChannel({ platform: "kick", channelId: "900", slug: "levvercetti", name: "levvercetti", avatar: null,
    accessToken: "lev-tok", refreshToken: null, tokenExpiresAt: null, active: true });
  const sent: string[] = [];
  const logs: string[] = [];
  const alerts: Alert[] = [];
  setOpsSink((e) => { if (e.kind === "alert") alerts.push(e); });
  const fail = (status: number) => { const e = new Error(`kick POST /chat ${status}`) as Error & { status?: number }; e.status = status; return e; };
  const chat: KickChat = {
    bot: async () => { throw fail(404); },
    user: async (t, ch, text) => { sent.push(`user:${t}:${ch}:${text}`); },
  };
  const realFetch = globalThis.fetch;
  let tokenCalls = 0;
  let idServer: "refuses" | "down" = "refuses";
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("id.kick.com/oauth/token")) {
      tokenCalls++;
      if (idServer === "down") throw new TypeError("fetch failed");
      return new Response("invalid_grant", { status: 400 });
    }
    return realFetch(url, init);
  }) as typeof fetch;
  try {
    const deps = kickEngineDeps({ appBaseUrl: "https://app.oddie.fun", log: (l) => { logs.push(l); }, voice: "oddiefun" }, chat);
    await deps.say("kick", "900", "line one");
    check("a voice whose sign-in Kick will not refresh says nothing in the streamer's chat, never as the streamer", sent.length === 0, sent.join("|"));
    const a = alerts[0];
    check("...says so in the log and mails the operator, with the link that fixes it",
      logs.some((l) => l.startsWith("kick voice is signed out")) && alerts.length === 1 && a?.kind === "alert"
      && a.link?.[1] === "https://app.oddie.fun/live/kick/connect" && /oddiefun/.test(a.title) && /kick token 400/.test(a.text)
      && /says nothing in Kick chats/.test(a.text), JSON.stringify(a));
    await deps.say("kick", "900", "line two");
    check("...then rests: the next line asks Kick for no token, mails nothing more, and is not said either",
      tokenCalls === 1 && alerts.length === 1 && sent.length === 0, `${tokenCalls} token calls, ${alerts.length} mails, ${sent.join("|")}`);
    _resetKickVoice(); idServer = "down"; sent.length = 0; logs.length = 0;
    await deps.say("kick", "900", "line three");
    check("Kick's sign-in server not answering is a slow moment, not a lost sign-in: the line is not said and nobody is mailed",
      logs.some((l) => l.startsWith("kick voice slowed down")) && !logs.some((l) => l.startsWith("kick voice is signed out")) && alerts.length === 1
      && sent.length === 0, logs.join(" | "));
  } finally {
    globalThis.fetch = realFetch;
    setOpsSink(null);
    _resetKickVoice();
  }
}

console.log("\na reply Kick will not take, on every path (Twitch, 1 Nov: two results never reached a chat)");
{
  _resetLiveStore();
  await saveChannel({ platform: "kick", channelId: "131980691", slug: "oddiefun", name: "oddiefun", avatar: null,
    accessToken: "voice-tok", refreshToken: null, tokenExpiresAt: null, active: true });
  for (const [id, tok] of [["960", "bot-ok"], ["961", "no-bot"], ["962", "plain"], ["963", "down"], ["964", "shut"]]) {
    await saveChannel({ platform: "kick", channelId: id, slug: `k${id}`, name: `k${id}`, avatar: null,
      accessToken: tok, refreshToken: null, tokenExpiresAt: null, active: true });
  }
  const fail = (status: number) => { const e = new Error(`kick POST /chat ${status}`) as Error & { status?: number }; e.status = status; return e; };
  // Kick refuses a reply to the line the market was opened from; the rest is as live.
  const OLD = "opened-yesterday";
  const tries: string[] = [];
  const sent: string[] = [];
  let expired = 0;
  const chat: KickChat = {
    bot: async (t, text, reply) => {
      tries.push(`bot:${t}:${reply ?? "-"}`);
      if (t === "no-bot") throw fail(404);
      if (t === "down") throw fail(500);
      if (t === "shut" || reply === OLD) throw fail(400);
      sent.push(`bot:${t}:${text}:${reply ?? "-"}`);
    },
    user: async (t, ch, text, reply) => {
      tries.push(`user:${t}:${ch}:${reply ?? "-"}`);
      if (t === "voice-tok" && expired > 0) { expired--; throw fail(401); }
      if (t === "shut" || reply === OLD) throw fail(400);
      sent.push(`user:${t}:${ch}:${text}:${reply ?? "-"}`);
    },
  };
  const logs: string[] = [];
  const own = kickEngineDeps({ appBaseUrl: "https://app.oddie.fun", log: (l) => { logs.push(l); }, voice: "" }, chat);
  const result = `It's NO: "NEAR above $5?" Winners collect at https://app.oddie.fun/m/near-above-5`;
  const reset = () => { tries.length = 0; sent.length = 0; logs.length = 0; };
  /** One line said, and the error it ended in: a lost line is a failed check, not a crash. */
  const say = (deps: LiveDeps, channel: string, text: string, replyTo?: string) =>
    deps.say("kick", channel, text, replyTo).then(() => null, (e) => e as Error & { status?: number });

  let lost = await say(own, "960", result, OLD);
  check("the channel's bot, refused the reply, says the result once more on its own",
    !lost && sent.join("|") === `bot:bot-ok:${result}:-` && tries.join("|") === `bot:bot-ok:${OLD}|bot:bot-ok:-`, lost?.message ?? tries.join("|"));
  check("...and the bot is not benched in that channel for it",
    !logs.includes("kick bot cannot post here") && logs.includes("kick reply refused, the line goes on its own"), logs.join("|"));
  reset();
  await say(own, "960", "the next line");
  check("...so the next line is the bot's too", sent.join("|") === "bot:bot-ok:the next line:-", sent.join("|"));
  reset();
  await say(own, "960", "a fresh answer", "just-now");
  check("a reply Kick takes is still a reply, asked once", tries.join("|") === "bot:bot-ok:just-now" && sent.length === 1, tries.join("|"));

  reset();
  lost = await say(own, "961", result, OLD);
  check("where the bot cannot post and oddie has no voice, nothing is said: never the channel's account (Lev, 25 Nov)",
    !lost && sent.length === 0 && tries.join("|") === `bot:no-bot:${OLD}`, lost?.message ?? tries.join("|"));
  reset();
  lost = await say(own, "963", result, OLD);
  check("an outage is not the reply's fault: asked once, never again without it", lost?.status === 500 && tries.join("|") === `bot:down:${OLD}`, tries.join("|"));
  reset();
  lost = await say(own, "964", result, OLD);
  check("refused on its own as well, the bot is asked twice and the line is not said: never the channel's account",
    !lost && tries.join("|") === `bot:shut:${OLD}|bot:shut:-` && sent.length === 0, lost?.message ?? tries.join("|"));

  reset();
  const voiced = kickEngineDeps({ appBaseUrl: "https://app.oddie.fun", log: (l) => { logs.push(l); }, voice: "oddiefun" }, chat);
  expired = 1;
  lost = await say(voiced, "962", result, OLD);
  check("oddie's account, its token refreshed on the way, still says the result itself, on its own",
    !lost && sent.join("|") === `user:voice-tok:962:${result}:-` && !logs.includes("kick voice cannot post here"),
    lost?.message ?? `${tries.join("|")} ${logs.join("|")}`);
}

console.log("\na streamer's 2%: which channel, which wallet, which markets");
{
  // Which channel: a cookie from the end of Kick's own sign-in, never a link.
  const key = ownerKey("k1");
  const tok = ownerToken("131980691", key, 1_000);
  check("the owner token names the channel it was issued to", verifyOwnerToken(tok, key, 2_000) === "131980691");
  check("...and nothing once its week is up", verifyOwnerToken(tok, key, 1_000 + OWNER_TTL_MS) === null);
  check("...nor under another key", verifyOwnerToken(tok, ownerKey("k2"), 2_000) === null);
  const [pl, mac] = tok.split(".");
  const swapped = Buffer.from(JSON.stringify({ c: "777", e: 9e15 })).toString("base64url");
  check("...nor with the channel changed", verifyOwnerToken(`${swapped}.${mac}`, key, 2_000) === null);
  check("...and anything malformed is null, never a throw",
    verifyOwnerToken("", key) === null && verifyOwnerToken("a.b.c", key) === null && verifyOwnerToken(`${pl}.`, key) === null);
  const line = ownerCookie(tok, true);
  check("the cookie is HttpOnly, host-only, same-site, and sent only to the channel API",
    /HttpOnly/.test(line) && /SameSite=Lax/.test(line) && /; Secure/.test(line) && /Path=\/api\/live\/kick;/.test(line) && !/Domain=/i.test(line));
  check("...and read back from a Cookie header", cookieValue(`a=1; ${OWNER_COOKIE}=${tok}; b=2`, OWNER_COOKIE) === tok
    && cookieValue("a=1", OWNER_COOKIE) === null);
}
{
  // Signing in again must not subscribe twice: Kick does not say what a
  // second subscription does, and a chat delivered twice is answered twice.
  const realFetch = globalThis.fetch;
  const calls: string[] = [];
  const kickApi = (have: string[] | "down") => (async (url: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push(`${method} ${String(url).replace("https://api.kick.com/public/v1", "")}${init?.body ? ` ${String(init.body)}` : ""}`);
    if (method === "GET") {
      if (have === "down") return new Response("down", { status: 503 });
      return new Response(JSON.stringify({ data: have.map((event) => ({ event, method: "webhook", version: 1 })) }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  }) as typeof fetch;
  try {
    globalThis.fetch = kickApi(["chat.message.sent", "livestream.status.updated"]);
    const all = await subscribeToChannel("tok", "131980691");
    check("signing in again subscribes to nothing already there", all.added.length === 0 && !calls.some((c) => c.startsWith("POST")), calls.join(" | "));
    check("...having asked about this channel", calls[0]?.includes("broadcaster_user_id=131980691") ?? false, calls[0]);
    calls.length = 0;
    globalThis.fetch = kickApi(["livestream.status.updated"]);
    const one = await subscribeToChannel("tok", "131980691");
    check("...only to what is missing", one.added.join() === "chat.message.sent"
      && calls.some((c) => c.startsWith("POST") && c.includes("chat.message.sent") && !c.includes("livestream")), calls.join(" | "));
    calls.length = 0;
    globalThis.fetch = kickApi("down");
    const blind = await subscribeToChannel("tok", "131980691");
    check("...and a list Kick will not show subscribes to all, as a first connect does", blind.added.length === 2, calls.join(" | "));
  } finally { globalThis.fetch = realFetch; }
}
{
  process.env.KICK_CLIENT_ID = "test-client";
  process.env.KICK_CLIENT_SECRET = "test-secret";
  _resetLiveStore(); _resetLive();
  const said: string[] = [];
  const saved: Array<[string, string]> = [];
  const named: Array<[string, string]> = [];
  const wallets = new Map<string, string>();
  let subscribed = 0;
  const signIn: KickSignIn = {
    exchangeCode: async () => ({ accessToken: "acc", refreshToken: "ref", expiresAt: Date.now() + 3_600_000 }),
    me: async () => ({ userId: "424242", name: "Streamer", avatar: null }),
    myChannel: async () => ({ slug: "streamer" }),
    subscribe: async () => { subscribed++; return { added: [] }; },
  };
  const app = express();
  app.use(express.json());
  app.use(kickRouter({
    appBaseUrl: "https://app.oddie.fun", pageHtml: () => "<p>page</p>", pageOpen: () => true, pageClosed: (res) => { res.status(404).end(); },
    log: () => {}, signIn,
    engine: { store: liveStore, now: () => Date.now(), say: async (_p, _c, t) => { said.push(t); }, standingsUrl: async () => "", log: () => {} },
    channelMarkets: (id, n) => kickChannelMarkets(id, n),
    payout: {
      domain: () => "app.oddie.fun",
      wallet: async (id) => wallets.get(id) ?? null,
      setWallet: async (id, w) => { saved.push([id, w]); wallets.set(id, w); },
      openedSlugs: (id) => kickOpenedSlugs(id),
      nameMarkets: async (id, w) => { named.push([id, w]); return { onRow: 0, onChain: 0, seen: 0 }; },
    },
  }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const signInOnce = async () => {
    const go = await fetch(`${base}/live/kick/connect`, { redirect: "manual" });
    const state = new URL(go.headers.get("location") ?? "http://x").searchParams.get("state") ?? "";
    return fetch(`${base}/live/kick/callback?state=${state}&code=abc`, { redirect: "manual" });
  };
  const first = await signInOnce();
  const setCookie = first.headers.get("set-cookie") ?? "";
  const cookie = setCookie.split(";")[0];
  check("Kick's sign-in ends with the owner cookie, and the page's address carries no token",
    cookie.startsWith(`${OWNER_COOKIE}=`) && /HttpOnly/.test(setCookie)
    && first.headers.get("location") === "https://app.oddie.fun/live/kick/streamer?connected=1", `${first.status} ${first.headers.get("location")} ${setCookie}`);
  check("...and oddie says hello in the new chat", said.filter((t) => t === LIVE_COPY.hello).length === 1);
  const again = await signInOnce();
  check("signing in again to manage the 2% is not a second hello",
    said.filter((t) => t === LIVE_COPY.hello).length === 1 && again.headers.get("location") === "https://app.oddie.fun/live/kick/streamer"
    && (again.headers.get("set-cookie") ?? "").startsWith(`${OWNER_COOKIE}=`) && subscribed === 2);

  // The markets: two opened in this chat, one opened in another channel, and a
  // pointer from this chat to that one, which makes it no more this channel's.
  const future = Math.floor(Date.now() / 1000) + 3 * 86_400;
  const m1 = await createCommunityMarket({ question: "Will BTC close above $88k on Friday?", closeTime: future });
  const m2 = await createCommunityMarket({ question: "Will ETH close above $5k on Friday?", closeTime: future });
  const m3 = await createCommunityMarket({ question: "Will the other stream win?", closeTime: future });
  const open = async (key: string, author: string, slug: string, reason: string) => {
    await claimMention(key, author); await settleMention(key, "replied", { slug, reason });
  };
  await open("kick:424242:msg-a", "kick:viewer7", m1.slug, "opened");
  await open("kick:424242:msg-b", "kick:viewer8", m2.slug, "opened");
  await open("kick:424242:msg-c", "kick:viewer9", m3.slug, "existing");
  await open("kick:777:msg-d", "kick:viewer9", m3.slug, "opened");
  await markCommunityResolved(m1.slug, "yes");
  check("a channel's markets are the ones opened in its chat", JSON.stringify(await kickOpenedSlugs("424242")) === JSON.stringify([m1.slug, m2.slug]));
  check("...a market's opener is its channel, whoever typed the claim",
    (await kickOpenerOf(m2.slug)) === "kick:424242" && (await kickOpenerOf(m3.slug)) === "kick:777");
  check("...and a market from anywhere else has none", (await kickOpenerOf("no-such-market")) === null);
  const listed = await kickChannelMarkets("424242", 10);
  check("the page lists them newest first, with where each stands",
    listed.map((m) => m.slug).join() === [m2.slug, m1.slug].join() && listed[0]?.outcome === null && listed[1]?.outcome === "yes");

  type Api = { owner?: { wallet: string | null; markets: number; callsOnly?: boolean }; markets?: Array<{ slug: string }> };
  const read = (c?: string) => fetch(`${base}/api/live/kick/streamer`, { headers: c ? { cookie: c } : {} }).then((r) => r.json() as Promise<Api>);
  const pub = await read();
  check("everybody sees the markets from this chat", pub.markets?.length === 2);
  check("...and only the streamer sees where the 2% goes", pub.owner === undefined);
  const mine = await read(cookie);
  check("the streamer's own browser sees their 2% waiting for a wallet", mine.owner?.wallet === null && mine.owner?.markets === 2);
  check("...a Kick channel keeps its markets, so the page asks for the wallet", mine.owner?.callsOnly === false);
  await liveStore.setMarkets!("kick", "424242", false);
  check("...with markets off, the page shows calls instead of a wallet", (await read(cookie)).owner?.callsOnly === true);
  await liveStore.setMarkets!("kick", "424242", true);
  const otherCookie = `${OWNER_COOKIE}=${ownerToken("777", ownerKeyFromEnv() as Buffer)}`;
  check("...another channel's streamer does not", (await read(otherCookie)).owner === undefined);

  // Which wallet: a signature on the challenge every wallet sign-in signs.
  const addressOf = (k: ReturnType<typeof generateKeyPairSync>) =>
    bs58.encode(Buffer.from(k.publicKey.export({ format: "jwk" }).x as string, "base64url"));
  const kp = generateKeyPairSync("ed25519");
  const address = addressOf(kp);
  const signWith = (k: ReturnType<typeof generateKeyPairSync>, m: string) => edSign(null, Buffer.from(m, "utf8"), k.privateKey).toString("hex");
  const post = (path: string, body: unknown, c: string | null = cookie) => fetch(`${base}/api/live/kick/wallet/${path}`, {
    method: "POST", headers: { "content-type": "application/json", ...(c ? { cookie: c } : {}) }, body: JSON.stringify(body),
  });
  const challenge = async () => (await post("challenge", { address })).json() as Promise<{ nonce: string; message: string }>;
  check("no Kick sign-in, no challenge", (await post("challenge", { address }, null)).status === 401);
  const c1 = await challenge();
  check("the streamer signs the same challenge as every wallet sign-in", /app\.oddie\.fun/.test(c1.message) && c1.message.includes(address));
  const stranger = generateKeyPairSync("ed25519");
  const forged = await post("link", { address, nonce: c1.nonce, signature: signWith(stranger, c1.message) });
  check("a signature from another key is refused, and nothing is saved", forged.status === 401 && saved.length === 0);
  const c2 = await challenge();
  check("a challenge made for one channel cannot link another",
    (await post("link", { address, nonce: c2.nonce, signature: signWith(kp, c2.message) }, otherCookie)).status === 400 && saved.length === 0);
  const c3 = await challenge();
  const good = await post("link", { address, nonce: c3.nonce, signature: signWith(kp, c3.message) });
  const gj = await good.json() as { ok?: boolean; wallet?: string; markets?: number };
  await new Promise((r) => setTimeout(r, 20));
  check("a streamer's signature links their wallet to the channel", good.status === 200 && gj.ok === true && gj.markets === 2
    && saved.length === 1 && saved[0][0] === "kick:424242" && saved[0][1] === address, JSON.stringify(gj));
  check("...and every market from their chat is pointed at it", named.length === 1 && named[0][0] === "424242" && named[0][1] === address);
  check("...a challenge answers once", (await post("link", { address, nonce: c3.nonce, signature: signWith(kp, c3.message) })).status === 400 && saved.length === 1);
  check("...and their page shows where it goes", (await read(cookie)).owner?.wallet === address);
  const other = generateKeyPairSync("ed25519");
  const c4 = await challenge();
  check("a signature for another address than the one challenged is refused",
    (await post("link", { address: addressOf(other), nonce: c4.nonce, signature: signWith(other, c4.message) })).status === 400 && saved.length === 1);
  server.close();
}

console.log("\nthe lines no memory test reaches");
{
  const server = readFileSync("src/server.ts", "utf8");
  check("the JSON parser leaves the webhooks' bytes alone", /RAW_WEBHOOKS = new Set\(\["\/live\/kick\/webhook", "\/live\/twitch\/webhook"\]\)/.test(server)
    && /RAW_WEBHOOKS\.has\(req\.path\) \? next\(\) : jsonBody\(req, res, next\)/.test(server)
    && !/^app\.use\(express\.json\(\)\);$/m.test(server));
  check("the live pages are app pages", /\(m\|market\|w\|u\|live\)/.test(server) && /\|following\|live\)/.test(server));
  check("the Kick, Twitch, YouTube and X live routers are mounted, and the clock runs only where one of them is set up",
    /app\.use\(kickRouter\(\{/.test(server) && /app\.use\(twitchRouter\(\{/.test(server) && /app\.use\(youtubeRouter\(\{/.test(server)
    && /app\.use\(xLive\.router\)/.test(server)
    && /if \(kickConfigured\(\) \|\| twitchConfigured\(\) \|\| youtubeConfigured\(\) \|\| xLiveConfigured\(\)\) \{[\s\S]{0,2600}lockDue\(clock\)/.test(server));
  const store = readFileSync("src/store/live.ts", "utf8");
  check("the leaderboard's SQL groups by platform and person, names the last channel, and never says RIGHT bare",
    /WHERE c\.settled_at IS NOT NULL AND COALESCE\(lower\(p\.username\), ''\) <> ALL\(\$2::text\[\]\) AND c\.settled_at >= \$3 AND c\.settled_at < \$4\s+GROUP BY c\.platform, p\.user_id ORDER BY points DESC, right_count DESC LIMIT \$1`, \[n, houseAccounts\(\), new Date\(range\.since \?\? 0\), new Date\(range\.until \?\? FAR\)\]/.test(store)
    && /\(array_agg\(COALESCE\(ch\.slug, c\.channel_id\) ORDER BY c\.settled_at DESC\)\)\[1\] AS channel/.test(store)
    && /app\.get\("\/api\/live\/standings"/.test(server));
  check("one call taking answers per channel is the database's rule, and the old one-unsettled index goes",
    /CREATE UNIQUE INDEX IF NOT EXISTS live_call_one_voting ON live_call \(platform, channel_id\)\s+WHERE locked_at IS NULL AND settled_at IS NULL AND canceled_at IS NULL/.test(store)
    && /DROP INDEX IF EXISTS live_call_one_open;/.test(store) && !/CREATE UNIQUE INDEX IF NOT EXISTS live_call_one_open/.test(store));
  check("the reminder runs with the lock clock", /remindOpen\(clock\)/.test(server));
  check("one answer per person is the primary key", /PRIMARY KEY \(call_id, platform, user_id\)/.test(store));
  check("no column is called `right`: RIGHT is reserved, and ORDER BY right is a syntax error Postgres found live",
    !/\bAS right\b/.test(store) && !/ORDER BY[^`]*\bright\b/.test(store));
  check("an answer lands only in a call that is still open", /WHERE EXISTS \(SELECT 1 FROM live_call WHERE id = \$1 AND locked_at IS NULL/.test(store));
  const routes = readFileSync("src/kick/routes.ts", "utf8");
  check("the market door is the same machinery as X and Telegram, the channel is the opener, a viewer's day is capped",
    /extract: \(text: string\) => runExtract\(text\)/.test(server) && /payee: input\.openerId/.test(server)
    && /dailyCap: KICK_MARKETS_PER_DAY/.test(server) && /markets: kickMarkets,/.test(server));
  check("a market opened on Kick names its channel on its page", /platform: "kick", handle: m\[1\], url: `https:\/\/kick\.com\/\$\{m\[1\]\}`/.test(server));
  check("...and its result goes back to that chat", /kickThreadsForSlug\(slug\)/.test(server) && /Winners collect at/.test(server));
  const page = readFileSync("public/app/market.html", "utf8");
  check("the market page says 18+ next to the buttons on a stream's market", /\(m\.origin === "kick" \|\| m\.origin === "twitch"\)\) html \+= '<p class="adult">18\+ only/.test(page)
    && /function kickChip\(handle\)/.test(page));
  check("a webhook older than ten minutes is refused, and each message is handled once",
    /age <= WEBHOOK_MAX_AGE_MS/.test(routes) && /if \(seen\.has\(id\)\) return;/.test(routes));
  check("a streamer's wallet names the markets from their chat: at creation, at the mint, and when they link",
    /payoutWallet: \(openerId: string\) => personWallet\(openerId\)/.test(server)
    && /creatorWallet: input\.creatorWallet \?\? null/.test(server)
    && /const channel = await kickOpenerOf\(slug\)[^\n]*\n\s*if \(channel\) return personWallet\(channel\);/.test(server)
    && /nameMarkets: async \(channelId, wallet\) => nameOpenedMarkets\(await kickOpenedSlugs\(channelId\)/.test(server)
    && /setWallet: \(personId, wallet\) => setPersonWallet\(personId, wallet\)/.test(server)
    && /channelMarkets: \(channelId, limit\) => kickChannelMarkets\(channelId, limit\)/.test(server));
  check("the owner proof travels only as a cookie: the redirect after Kick's sign-in carries no token",
    /res\.redirect\(`\$\{base\}\/live\/kick\/\$\{encodeURIComponent\(ch\.slug\)\}\$\{fresh \? "\?connected=1" : ""\}`\)/.test(routes));
  // Memory tests never run SQL: the database's copy of "only an opening makes
  // a market the channel's" is read off the source.
  const mstore = readFileSync("src/store/markets.ts", "utf8");
  const sqlOf = (fn: string) => {
    const i = mstore.indexOf(`export async function ${fn}(`);
    return i < 0 ? "" : mstore.slice(i, mstore.indexOf("\n}\n", i)).split("await ensureSchema();")[1] ?? "";
  };
  check("in the database too, only an opening makes a market a channel's, never a pointer to it",
    ["streamOpenedSlugs", "streamOpenerOf", "streamChannelMarkets"].every((f) => /outcome = 'replied' AND reason = 'opened'/.test(sqlOf(f))));
  const live = readFileSync("public/app/live.html", "utf8");
  check("...and the channel page never reads one from its address",
    !/\.get\("t"\)/.test(live) && /"\/api\/live\/" \+ P \+ "\/wallet\/link"/.test(live));
  check("the streamer page says what !oddie does now, and !call is the quick vote",
    /!oddie BTC above 120k by Friday\?/.test(live) && /!call will I win this round\?/.test(live) && !/!oddie yes/.test(live));
}

console.log("\nthis stream's best callers (Lev, 26 Oct)");
{
  const r = room();
  const last = () => r.said[r.said.length - 1]?.text ?? "";
  const topAfter = (from: number) => r.said.slice(from).find((s) => s.text.startsWith("top callers this stream"))?.text ?? "";
  check("!top before any result: none yet, and how to get on it",
    (await handleChat(r.line("v1", "!top"), r.deps)) === "top" && last() === LIVE_COPY.streamTopNone, last());
  check("...and a room asking again within the minute hears nothing", (await handleChat(r.line("v2", "!top"), r.deps)) === "top-quiet");
  // First result: ana right at once, bo right ten minutes on, cy wrong, the house right too.
  await handleChat(r.line("mod", "!call first game?", true), r.deps);
  await handleChat(r.line("ana", "!yes"), r.deps);
  r.tick(10 * 60_000);
  for (const [who, side] of [["bo", "!yes"], ["cy", "!no"], ["levvercetti", "!yes"]] as const) await handleChat(r.line(who, side), r.deps);
  let from = r.said.length;
  await handleChat(r.line("mod", "!call yes", true), r.deps);
  check("the stream's first result says no best callers yet: one result is the result line", topAfter(from) === "");
  // Second result: cy right against half the room.
  r.tick(5 * 60_000);
  await handleChat(r.line("mod", "!call second game?", true), r.deps);
  await handleChat(r.line("cy", "!no"), r.deps);
  await handleChat(r.line("bo", "!yes"), r.deps);
  r.tick(60_000);
  from = r.said.length;
  await handleChat(r.line("mod", "!call no", true), r.deps);
  const top = topAfter(from);
  check("from the second result on, the room hears its best three by points, best first, the house never",
    top === "top callers this stream: @cy 50 pts · @ana 25 pts · @bo 20 pts", top);
  check("...said after the result line, not before it", r.said[from]?.text.startsWith("Result: NO on") === true && r.said[from + 1]?.text === top, r.said[from]?.text);
  check("!top says the same", (await handleChat(r.line("v3", "!top"), r.deps)) === "top" && last() === top, last());
  // Four hours on: the next stream starts from nothing.
  r.tick(4 * 60 * 60_000);
  check("hours after the last result, !top is a new stream's: none yet",
    (await handleChat(r.line("v4", "!top"), r.deps)) === "top" && last() === LIVE_COPY.streamTopNone, last());
  await handleChat(r.line("mod", "!call new stream?", true), r.deps);
  await handleChat(r.line("dee", "!yes"), r.deps);
  await handleChat(r.line("cy", "!no"), r.deps);
  from = r.said.length;
  await handleChat(r.line("mod", "!call yes", true), r.deps);
  check("...whose first result says no best callers", topAfter(from) === "");
  r.tick(5 * 60_000);
  await handleChat(r.line("mod", "!call again?", true), r.deps);
  await handleChat(r.line("dee", "!yes"), r.deps);
  from = r.said.length;
  await handleChat(r.line("mod", "!call yes", true), r.deps);
  const next = topAfter(from);
  check("...and whose best callers are its own: last stream's points stay with it", /^top callers this stream: @dee \d+ pts$/.test(next), next);
  const long = LIVE_COPY.streamTop([{ username: "a".repeat(15), points: 1000 }, { username: "b".repeat(15), points: 999 }, { username: "c".repeat(15), points: 998 }]);
  check("the line fits X live chat's 140 characters at its longest", long.length <= 140, String(long.length));
}

console.log("\na call is a question: a typo or a word opens nothing (Bee Empire, 26 Nov)");
{
  check("a word or two with no question mark is no call",
    parseCommand("!call cancle")?.kind === "not-question" && parseCommand("!call end")?.kind === "not-question"
    && parseCommand("!call gg ez")?.kind === "not-question" && parseCommand("!call cancle 1")?.kind === "not-question");
  check("...while a short one asked as a question, or three words, still opens",
    parseCommand("!call win?")?.kind === "open" && parseCommand("!call will I win")?.kind === "open" && parseCommand("!call 5m clutch?")?.kind === "open");
  const r = room();
  check("the streamer's typo opens nothing, and the line says how to end a call or ask one",
    (await handleChat(r.line("owner", "!call cancle", true), r.deps)) === "not-question" && (await liveStore.unsettled("kick", "100")).length === 0
    && r.said.at(-1)?.text === LIVE_COPY.notQuestion("cancle") && /!call cancel/.test(LIVE_COPY.notQuestion("cancle")));
  check("...a line no bot reads as a command", !LIVE_COPY.notQuestion("cancle").startsWith("!") && parseCommand(LIVE_COPY.notQuestion("cancle")) === null);
  const before = r.said.length;
  check("...and a viewer's typo, nothing at all", (await handleChat(r.line("viewer", "!call cancle"), r.deps)) === "not-allowed" && r.said.length === before);
}
{
  // A price call says when it settles as it opens, and so does every round of its repeat.
  const r = room();
  const P = "will BTC close the next 15m candle green?";
  await handleChat(r.line("owner", `!call repeat ${P}`, true), r.deps);
  check("a price call's opening line says when it settles, and on which candle",
    r.said.some((x) => x.text.startsWith(`call: "${P}" Settles at 08:30 UTC, on the 08:15-08:30 candle. Type !yes or !no`)), r.said.map((x) => x.text).join(" | "));
  await handleChat(r.line("owner", "!call yes", true), r.deps);
  check("...and so does the next round of its repeat",
    r.said.some((x) => x.text.startsWith(`round 2: "${P}" Settles at 08:30 UTC, on the 08:15-08:30 candle. Type !yes or !no`)), r.said.map((x) => x.text).join(" | "));
}

console.log("\na call that comes back after every result: !call repeat (Lev, 4 Nov)");
{
  const p = parseCommand("!call repeat will I win this round?");
  check("!call repeat opens the question and marks it to come back",
    p?.kind === "open" && p.question === "will I win this round?" && p.minutes === null && p.repeat === true, JSON.stringify(p));
  const t = parseCommand("!call repeat 5m will BTC close the next 5m candle green?");
  check("...a length after it still counts", t?.kind === "open" && t.minutes === 5 && t.repeat === true, JSON.stringify(t));
  check("bare, it brings the channel's last call back (26 Nov); with a result word, it says how instead",
    parseCommand("!call repeat")?.kind === "repeat-last" && parseCommand("!call tekrar")?.kind === "repeat-last" && parseCommand("!call repeat yes")?.kind === "repeat-help");
  check("!call stop ends a repeat", parseCommand("!call stop")?.kind === "stop");
  const plain = parseCommand("!call will I repeat this?");
  check("...and the word inside a question is just a word", plain?.kind === "open" && !plain.repeat, JSON.stringify(plain));
  check("no line about it starts with a command",
    [LIVE_COPY.next("q?", 2, null), LIVE_COPY.repeatOn, LIVE_COPY.repeatOff, LIVE_COPY.repeatNone, LIVE_COPY.repeatHow].every((s) => !s.startsWith("!")));
}
{
  const r = room();
  const Q = "will I win this round?";
  await handleChat(r.line("owner", `!call repeat ${Q}`, true), r.deps);
  check("the first round opens like any call, and says it comes back",
    r.said.some((x) => x.text.startsWith(`call: "${Q}"`)) && r.said.some((x) => x.text === LIVE_COPY.repeatOn));
  await handleChat(r.line("a", "!yes"), r.deps);
  r.tick(60_000);
  await handleChat(r.line("owner", "!call yes", true), r.deps);
  const open2 = await liveStore.current("kick", "100");
  check("its result opens round 2: the same question, taking answers again",
    open2?.question === Q && r.said.some((x) => x.text === LIVE_COPY.next(Q, 2, null)), JSON.stringify(r.said.slice(-3).map((x) => x.text)));
  await handleChat(r.line("b", "!no"), r.deps);
  check("...and its answers are its own", JSON.stringify(await liveStore.tally(open2?.id ?? "")) === JSON.stringify({ yes: 0, no: 1 }));
  _resetLive();
  r.tick(60_000);
  await handleChat(r.line("owner", "!call no", true), r.deps);
  check("a restart mid-show still opens the next round: the store keeps the repeat",
    r.said.some((x) => x.text === LIVE_COPY.next(Q, 3, null)) && (await liveStore.repeat?.("kick", "100"))?.round === 3);
  await handleChat(r.line("owner", "!call stop", true), r.deps);
  check("!call stop: the round open now keeps going", r.said.some((x) => x.text === LIVE_COPY.repeatOff) && (await liveStore.current("kick", "100"))?.question === Q);
  r.tick(60_000);
  await handleChat(r.line("owner", "!call yes", true), r.deps);
  check("...and no round opens after its result", (await liveStore.unsettled("kick", "100")).length === 0);
  await handleChat(r.line("owner", "!call stop", true), r.deps);
  check("...a second !call stop says nothing repeats", r.said.some((x) => x.text === LIVE_COPY.repeatNone));
  await handleChat(r.line("a", "!call repeat will I win?"), r.deps);
  check("viewers cannot start one", (await liveStore.unsettled("kick", "100")).length === 0);
}
{
  // A round nobody answered: the next opens by itself, so its line says nothing about !call (26 Nov).
  const r = room();
  const Q = "will I win this round?";
  await handleChat(r.line("owner", `!call repeat ${Q}`, true), r.deps);
  r.tick(60_000);
  await handleChat(r.line("owner", "!call no", true), r.deps);
  const first = r.said.find((x) => x.text.startsWith(`Result: NO on "${Q}"`))?.text ?? "";
  check("a repeat round nobody answered never tells chat to open the next with !call: it opens by itself",
    first !== "" && !first.includes("The next one opens with !call") && r.said.some((x) => x.text === LIVE_COPY.next(Q, 2, null)), first);
  await handleChat(r.line("owner", "!call stop", true), r.deps);
  r.tick(60_000);
  await handleChat(r.line("owner", "!call no", true), r.deps);
  const last = [...r.said].reverse().find((x) => x.text.startsWith(`Result: NO on "${Q}"`))?.text ?? "";
  check("...while after !call stop, the last round's line says it again", last !== first && last.includes("The next one opens with !call"), last);
}
{
  // A bare !call repeat (Bee Empire, 26 Nov: "!call repeat last command ... makes more sense"):
  // the last call comes back after every result without typing it again.
  const r = room();
  const Q = "will I win this round?";
  check("bare, with no call before it, it says how", (await handleChat(r.line("owner", "!call repeat", true), r.deps)) === "repeat-help"
    && r.said.at(-1)?.text === LIVE_COPY.repeatHow);
  await handleChat(r.line("owner", `!call ${Q}`, true), r.deps);
  const first = await liveStore.current("kick", "100");
  check("...after a call still taking answers, that call is round 1 and nothing new opens",
    (await handleChat(r.line("owner", "!call repeat", true), r.deps)) === "repeat-on" && r.said.at(-1)?.text === LIVE_COPY.repeatOn
    && (await liveStore.unsettled("kick", "100")).length === 1 && (await liveStore.repeat?.("kick", "100"))?.question === Q);
  r.tick(60_000);
  await handleChat(r.line("owner", "!call yes", true), r.deps);
  const second = await liveStore.current("kick", "100");
  check("...its result opens the next round", second !== null && second.id !== first?.id && second.question === Q
    && r.said.some((x) => x.text === LIVE_COPY.next(Q, 2, null)));
  await handleChat(r.line("owner", "!call stop", true), r.deps);
  r.tick(60_000);
  await handleChat(r.line("owner", "!call no", true), r.deps);
  check("...and !call stop still ends it", (await liveStore.unsettled("kick", "100")).length === 0);
  // oddie's own match call in between is never "the last call".
  const match = await liveStore.open({ platform: "kick", channelId: "100", question: "will nova win this match?", openedById: "oddie", openedByName: "oddie",
    openedAt: 1_800_000_000_000 + 10 * 60_000, closesAt: 1_800_000_000_000 + 60 * 60_000, timed: false, matchId: "m-1" });
  await liveStore.cancel(match!.id, 1_800_000_000_000 + 11 * 60_000);
  r.tick(60_000);
  await handleChat(r.line("mod", "!call repeat", true), r.deps);
  const again = await liveStore.current("kick", "100");
  check("after a call that ended, it opens it again now as round 1, past oddie's own match call",
    again !== null && again.question === Q && (await liveStore.repeat?.("kick", "100"))?.round === 1 && (await liveStore.repeat?.("kick", "100"))?.byName === "mod");
  check("...and a viewer cannot", (await handleChat(r.line("viewer", "!call repeat"), r.deps)) === "not-allowed");
}
{
  // The call Bee runs: its repeat is still a price call oddie settles itself, never a plain three-minute one.
  const r = room();
  const P = "will BTC close the next 15m candle green?";
  await handleChat(r.line("owner", `!call ${P}`, true), r.deps);
  await handleChat(r.line("owner", "!call cancel", true), r.deps);
  await handleChat(r.line("owner", "!call repeat", true), r.deps);
  const c = await liveStore.current("kick", "100");
  const rep = await liveStore.repeat?.("kick", "100");
  check("a price call brought back is the price call again: answers for three minutes, its length from the question",
    c !== null && c.question === P && c.closesAt - c.openedAt === 3 * 60_000 && rep?.minutes === null, JSON.stringify({ c, rep }));
  const s2 = room();
  await handleChat(s2.line("owner", "!call 5m will I win?", true), s2.deps);
  await handleChat(s2.line("owner", "!call cancel", true), s2.deps);
  await handleChat(s2.line("owner", "!call repeat", true), s2.deps);
  const t = await liveStore.current("kick", "100");
  check("...and a call asked with a length keeps it", t !== null && t.question === "will I win?" && t.closesAt - t.openedAt === 5 * 60_000
    && (await liveStore.repeat?.("kick", "100"))?.minutes === 5, JSON.stringify(t));
  const v = room();
  await handleChat(v.line("owner", "!call will we hit 30 viewers in the next 30 minutes?", true), v.deps);
  await handleChat(v.line("owner", "!call cancel", true), v.deps);
  check("...but a viewer count never comes back (a count reached stays reached): it says how instead",
    (await handleChat(v.line("owner", "!call repeat", true), v.deps)) === "repeat-help" && (await liveStore.unsettled("kick", "100")).length === 0
    && !(await liveStore.repeat?.("kick", "100")));
}
{
  const r = room();
  await handleChat(r.line("owner", "!call repeat clutch this round?", true), r.deps);
  await handleChat(r.line("owner", "!call cancel", true), r.deps);
  check("canceling the repeating call ends the repeat", (await liveStore.repeat?.("kick", "100")) === null && (await liveStore.unsettled("kick", "100")).length === 0);

  await handleChat(r.line("owner", "!call repeat clutch this round?", true), r.deps);
  await handleChat(r.line("owner", "!call who wins the map?", true), r.deps);
  check("a different question ends the repeat", (await liveStore.repeat?.("kick", "100")) === null);
  await handleChat(r.line("owner", "!call yes 1", true), r.deps);
  const left = await liveStore.unsettled("kick", "100");
  check("...so the old round's result opens nothing", left.length === 1 && left[0].question === "who wins the map?", JSON.stringify(left.map((c) => c.question)));
}
{
  const r = room();
  const Q = "will Aleksa extract this run?";
  await handleChat(r.line("owner", `!call repeat ${Q}`, true), r.deps);
  const first = await liveStore.current("kick", "100");
  r.tick(5 * 60_000);
  await settleOnScreen(first!, "no", "MISSION FAILED", r.deps);
  check("a result read off the screen opens the next round too", (await liveStore.current("kick", "100"))?.question === Q
    && r.said.some((x) => x.text === LIVE_COPY.next(Q, 2, null)));
}
{
  const r = room();
  let live: boolean | null = true;
  r.deps.streamLive = async () => live;
  await handleChat(r.line("owner", "!call repeat will I win this round?", true), r.deps);
  await lockDue(r.deps);
  live = false;
  r.tick(STREAM_POLL_MS); await lockDue(r.deps);
  check("the stream ending cancels the round and ends the repeat",
    (await liveStore.unsettled("kick", "100")).length === 0 && (await liveStore.repeat?.("kick", "100")) === null);
}
{
  const r = room();
  let live: boolean | null = true;
  r.deps.streamLive = async () => live;
  await handleChat(r.line("owner", "!call repeat last game of the night?", true), r.deps);
  live = false;
  await handleChat(r.line("owner", "!call yes", true), r.deps);
  check("a result after the stream went dark opens no round, and ends the repeat",
    (await liveStore.unsettled("kick", "100")).length === 0 && (await liveStore.repeat?.("kick", "100")) === null);
}

console.log("\na price question that names no coin takes the coin of the channel's last call (Bee Empire, 29 Nov)");
{
  // The night it comes from. The stream's last call was BTC's hour; then, at 18:43 UTC, his own
  // "will current 30min candle close Green?". It opened as a moment for the mods, the candle closed
  // with nothing said, and he canceled it nineteen minutes later with two of the room's answers on it.
  const Q = "will current 30min candle close Green?";
  const NAMED = `BTC: ${Q}`;
  const asked: Array<{ asset: string; size: string; openAt: number }> = [];
  const candles = (r: ReturnType<typeof room>, open: number, close: number) => {
    r.deps.prices = { venue: "Binance",
      async candle(asset, size, openAt) { asked.push({ asset, size, openAt }); return { open, close }; },
      async priceAt() { return null; }, async extremes() { return null; } };
  };
  const at = (r: ReturnType<typeof room>, iso: string) => r.tick(Date.parse(iso) - r.deps.now());
  const said = (r: ReturnType<typeof room>) => r.said.map((x) => x.text).join(" | ");

  const r = room();
  candles(r, 58728.63, 58644.56);
  at(r, "2026-11-29T08:41:00Z");
  await handleChat(r.line("lev", "!call will BTC close the next hour green?", true), r.deps);
  at(r, "2026-11-29T10:00:05Z"); await lockDue(r.deps);
  check("(the stream's earlier call, BTC's hour, has its result)", (await liveStore.unsettled("kick", "100")).length === 0, said(r));
  at(r, "2026-11-29T18:43:10Z");
  const before = r.said.length;
  asked.length = 0;
  candles(r, 58701.0, 58650.5);
  check("his question opens", (await handleChat(r.line("bee", `!call ${Q}`, true), r.deps)) === "opened");
  const open = await liveStore.current("kick", "100");
  check("...as the question he typed with the coin in front, which every later line and the result carry", open?.question === NAMED, open?.question);
  check("...the opening line says whose coin it is and which candle settles it",
    r.said[before]?.text.startsWith(`call: "${NAMED}" ${LIVE_COPY.readAs("BTC")} Settles at 19:00 UTC, on the 18:30-19:00 candle. Type !yes or !no, locks in 3 min`), r.said[before]?.text);
  check("...in words that say the coin was not his and where it came from", LIVE_COPY.readAs("BTC") === "No coin named, so it's BTC, like the last call here.");
  await handleChat(r.line("a", "!yes"), r.deps);
  await handleChat(r.line("b", "!no"), r.deps);
  check("the same words again while it takes answers bring it back up: no second call",
    (await handleChat(r.line("bee", `!call ${Q}`, true), r.deps)) === "again" && (await liveStore.unsettled("kick", "100")).length === 1);
  r.tick(3 * 60_000 + 1_000); await lockDue(r.deps);
  check("...nothing is read before the candle closes", asked.length === 0, JSON.stringify(asked));
  at(r, "2026-11-29T19:00:05Z"); await lockDue(r.deps);
  const last = r.said[r.said.length - 1]?.text ?? "";
  check("the candle closes and oddie settles it from BTC's 30m candle, with nobody typing a result",
    /^BTC 30m candle opened 58,701, closed 58,650\.5 on Binance\. Result: NO on "BTC: will current 30min candle close Green\?"/.test(last)
    && asked.length === 1 && asked[0].asset === "BTC" && asked[0].size === "30m" && asked[0].openAt === Date.parse("2026-11-29T18:30:00Z"), `${last} ${JSON.stringify(asked)}`);
  check("...the room's two answers are scored, not thrown away with a canceled call", /Called it: @b\b/.test(last) && (await liveStore.unsettled("kick", "100")).length === 0, last);

  // The next round of a repeat is the named question again, a price call again.
  at(r, "2026-11-29T19:07:39Z");
  await handleChat(r.line("bee", "!call repeat will the next 5m candle close green?", true), r.deps);
  at(r, "2026-11-29T19:15:05Z"); await lockDue(r.deps);
  check("a repeat keeps the coin: its second round opens as the named question and says its candle",
    r.said.some((x) => x.text.startsWith(`round 2: "BTC: will the next 5m candle close green?" Settles at 19:25 UTC, on the 19:20-19:25 candle.`)), said(r));
}
{
  const Q = "will current 30min candle close Green?";
  const opensAs = async (r: ReturnType<typeof room>, q = Q) => {
    const n = r.said.length;
    const out = await handleChat(r.line("bee", `!call ${q}`, true), r.deps);
    return { out, question: (await liveStore.current("kick", "100"))?.question ?? null, line: r.said[n]?.text ?? "" };
  };
  const none = { venue: "Binance", async candle() { return null; }, async priceAt() { return null; }, async extremes() { return null; } };

  let r = room(); r.deps.prices = none;
  let o = await opensAs(r);
  check("on a channel with no call before it, the question opens as he typed it and stays the channel's to settle",
    o.out === "opened" && o.question === Q && !o.line.includes("Settles") && !o.line.includes("No coin named"), `${o.question} ${o.line}`);

  r = room(); r.deps.prices = none;
  await handleChat(r.line("bee", "!call will I win this round?", true), r.deps);
  await handleChat(r.line("bee", "!call no", true), r.deps);
  o = await opensAs(r);
  check("...and after a call that was no price call: there is no coin to take", o.question === Q && !o.line.includes("Settles"), `${o.question} ${o.line}`);

  r = room(); r.deps.prices = none;
  await handleChat(r.line("bee", "!call will ETH close the next hour green?", true), r.deps);
  await handleChat(r.line("bee", "!call cancel", true), r.deps);
  o = await opensAs(r);
  check("the coin is the last call's, whatever became of that call: ETH after an ETH call he canceled",
    o.question === `ETH: ${Q}` && o.line.includes(LIVE_COPY.readAs("ETH")), `${o.question} ${o.line}`);

  r = room(); r.deps.prices = none;
  await handleChat(r.line("bee", "!call will BTC close the next hour green?", true), r.deps);
  await handleChat(r.line("bee", "!call cancel", true), r.deps);
  r.tick(COIN_KEPT_MS);
  o = await opensAs(r);
  check("a week on, the last call's coin still stands in", COIN_KEPT_MS === 7 * 24 * 60 * 60_000 && o.question === `BTC: ${Q}`, o.question ?? "");
  await handleChat(r.line("bee", "!call cancel", true), r.deps);

  r = room(); r.deps.prices = none;
  await handleChat(r.line("bee", "!call will BTC close the next hour green?", true), r.deps);
  await handleChat(r.line("bee", "!call cancel", true), r.deps);
  r.tick(COIN_KEPT_MS + 1_000);
  o = await opensAs(r);
  check("...a second past that it does not: the stream may be on another chart by now", o.question === Q && !o.line.includes("Settles"), `${o.question} ${o.line}`);

  r = room(); r.deps.prices = none;
  await handleChat(r.line("bee", "!call will BTC close the next hour green?", true), r.deps);
  await handleChat(r.line("bee", "!call cancel", true), r.deps);
  o = await opensAs(r, "will SOL close the next 15m candle red?");
  check("a question that names its own coin keeps it", o.question === "will SOL close the next 15m candle red?" && !o.line.includes("No coin named") && o.line.includes("Settles at"), `${o.question} ${o.line}`);
  await handleChat(r.line("bee", "!call cancel", true), r.deps);
  o = await opensAs(r, "will btc close the next 15m candle green?");
  check("...the last call's coin too, as he typed it: nothing is put in front of a coin", o.question === "will btc close the next 15m candle green?" && !o.line.includes("No coin named"), `${o.question} ${o.line}`);
  await handleChat(r.line("bee", "!call cancel", true), r.deps);
  o = await opensAs(r, `5m ${Q}`);
  check("a length of his own does not hide whose coin it is: the line still says it",
    o.question === `BTC: ${Q}` && o.line.startsWith(`call: "BTC: ${Q}" ${LIVE_COPY.readAs("BTC")} Type !yes or !no, locks in 5 min`), `${o.question} ${o.line}`);
  await handleChat(r.line("bee", "!call cancel", true), r.deps);
  o = await opensAs(r, "will I clutch this one?");
  check("...and a question no price answers is not touched, even right after a price call", o.question === "will I clutch this one?" && !o.line.includes("No coin named"), `${o.question} ${o.line}`);
}

console.log(failures ? `\n${failures} failure(s)\n` : "\nall live checks passed.\n");
process.exit(failures ? 1 : 0);
