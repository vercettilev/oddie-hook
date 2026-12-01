/**
 * LONG TAIL DEMO: oddie's live chat engine in a terminal, on real Solana tokens
 * read through CoinGecko's API. No stream, no database, no wallet.
 *
 *   npm run demo:long-tail
 *
 * With COINGECKO_API_KEY set it reads the paid API; without it, CoinGecko's
 * public onchain door (slower, about 30 calls a minute). Type chat lines and
 * press Enter. You are the streamer, so you can open calls; start a line with
 * @name to speak as a viewer:
 *
 *   !check $POPCAT
 *   !call will $POPCAT close the next 1m candle green?
 *   @anna !yes
 *   @bob !no
 *
 * oddie locks the call, waits for the candle to close and for CoinGecko to have
 * every trade in it, and settles it off the pool's own candle. A 1m candle
 * settles within about three minutes.
 */
import { existsSync, readFileSync } from "node:fs";
import readline from "node:readline";

// A .env next to package.json (see .env.example) is read first; the shell's own values win.
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined && m[2] !== "") process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const { handleChat, lockDue } = await import("../src/live/calls.js");
import type { ChatMessage, LiveDeps } from "../src/live/calls.js";
const { liveStore } = await import("../src/store/live.js");
const { tokenDesk } = await import("../src/live/longTail.js");
const { coingeckoDoor } = await import("../src/price/coingecko.js");

if (process.env.DATABASE_URL) {
  console.error("Unset DATABASE_URL first: the demo keeps everything in memory and never writes to a database.");
  process.exit(1);
}

const pins = new Map<string, string>();
const tokens = tokenDesk(undefined, { get: async (k) => pins.get(k) ?? null, set: async (k, v) => { pins.set(k, v); } });
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: "chat> " });
const out = (line: string) => { process.stdout.write(`\r${line}\n`); rl.prompt(true); };

const deps: LiveDeps = {
  store: liveStore,
  now: () => Date.now(),
  say: async (_p, _c, text) => { out(`  oddie> ${text}`); },
  standingsUrl: async () => "",
  log: (line, extra) => { if (process.env.DEMO_LOG) out(`  [log] ${line} ${JSON.stringify(extra ?? {})}`); },
  tokens,
};

let n = 0;
const message = (raw: string): ChatMessage => {
  const viewer = /^@(\w{1,25})\s+(.*)$/.exec(raw.trim());
  const name = viewer ? viewer[1] : "you";
  return {
    platform: "kick", channelId: "long-tail-demo", messageId: `demo-${++n}`,
    senderId: name, senderName: name, canRun: !viewer, text: viewer ? viewer[2] : raw.trim(),
  };
};

out(`oddie long tail demo. Reading Solana tokens through CoinGecko (${coingeckoDoor()} API).`);
out("Try: !check $POPCAT, then !call will $POPCAT close the next 1m candle green?, then @anna !yes");
rl.prompt();

// The engine's clock: locks calls that are due and settles the ones whose number is in.
const tick = setInterval(() => { lockDue(deps).catch((e) => out(`  [tick] ${(e as Error).message}`)); }, 2_000);

rl.on("line", async (raw) => {
  if (!raw.trim()) { rl.prompt(); return; }
  const what = await handleChat(message(raw), deps).catch((e) => `error: ${(e as Error).message}`);
  if (what === "chat") out("  (chat: not a command)");
  else rl.prompt();
});
rl.on("close", () => { clearInterval(tick); process.exit(0); });
