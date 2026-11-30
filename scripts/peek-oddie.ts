// Read-only: how oddie's own calls have done so far (src/live/oddieRecord.ts oddieScore).
// Every call with a result that oddie made a call of its own on: how many it called right,
// those made with a record in hand apart from those made from the picture alone, by how
// sure the reader said it was, and beside the room wherever the room took a side.
// No writes. Run against the live store with: railway run -- npx tsx scripts/peek-oddie.ts
import { settledCalls } from "../src/store/live.js";
import { oddieScore, questionKey } from "../src/live/oddieRecord.js";

const past = await settledCalls({ limit: 5000 });
const s = oddieScore(past);
const of = (x: { calls: number; right: number }) => (x.calls ? `${x.right} right of ${x.calls} (${Math.round((x.right / x.calls) * 100)}%)` : "none yet");
console.log(`calls with a result: ${past.length}`);
console.log(`oddie's own calls: ${of(s)}`);
console.log(`  with a record in hand: ${of(s.withRecord)}`);
console.log(`  from the picture alone: ${of(s.pictureOnly)}`);
console.log("by how sure the reader said it was:");
for (const b of s.bySure) console.log(`  ${b.from.toFixed(1)} to ${b.to.toFixed(1)}: ${of(b)}`);
const c = s.againstChat;
console.log(c.calls
  ? `where the room took a side (${c.calls} calls): oddie right ${c.oddieRight}, the room's majority right ${c.chatRight}`
  : "where the room took a side: no such call yet");
console.log("\nthe last 20 of its calls, newest first:");
for (const p of past.filter((x) => x.oddie !== null).slice(0, 20)) {
  console.log(`  #${p.id} ${p.platform}/${p.slug ?? p.channelId} ${new Date(p.settledAt).toISOString().slice(0, 16)}Z oddie ${p.oddie} (${p.sure ?? "?"}) result ${p.outcome}`
    + ` ${p.oddie === p.outcome ? "right" : "wrong"}${p.hadRecord ? " [record]" : ""} room ${p.yes}-${p.no} | ${p.model ?? "model not kept"} | ${questionKey(p.question, [p.name, p.slug])}`);
}
process.exit(0);
