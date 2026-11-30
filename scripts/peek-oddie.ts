// Read-only: how oddie's own calls have done so far (src/live/oddieRecord.ts oddieScore).
// Every call with a result that oddie made a call of its own on: how many it called right,
// those whose reader was handed a record (29-30 Nov) apart from the rest, by how sure oddie
// said it was, beside the room wherever the room took a side, and since 30 Nov the reader's
// own call beside what oddie said after what it learned (src/live/oddieLearn.ts), game by
// game over time (learningCurve), and how much has been kept to learn from (momentStats).
// No writes. Run against the live store with: railway run -- npx tsx scripts/peek-oddie.ts
import { momentStats, settledCalls } from "../src/store/live.js";
import { learningCurve, oddieScore, questionKey } from "../src/live/oddieRecord.js";

const past = await settledCalls({ limit: 5000 });
const s = oddieScore(past);
const of = (x: { calls: number; right: number }) => (x.calls ? `${x.right} right of ${x.calls} (${Math.round((x.right / x.calls) * 100)}%)` : "none yet");
console.log(`calls with a result: ${past.length}`);
console.log(`oddie's own calls: ${of(s)}`);
console.log(`  reader handed a record (29-30 Nov): ${of(s.withRecord)}`);
console.log(`  reader handed the picture alone: ${of(s.pictureOnly)}`);
console.log("by how sure oddie said it was:");
for (const b of s.bySure) console.log(`  ${b.from.toFixed(1)} to ${b.to.toFixed(1)}: ${of(b)}`);
const c = s.againstChat;
console.log(c.calls
  ? `where the room took a side (${c.calls} calls): oddie right ${c.oddieRight}, the room's majority right ${c.chatRight}`
  : "where the room took a side: no such call yet");
// Since 30 Nov (src/live/oddieLearn.ts): the reader's own call beside what oddie said, on the same calls.
const l = s.learning;
console.log(l.calls
  ? `with the reader's own chance kept (${l.calls} calls): the reader alone right ${l.readerRight}, oddie right ${l.right};`
    + ` Brier ${l.readerBrier.toFixed(3)} alone, ${l.brier.toFixed(3)} said (lower is better); turned the reader's side ${l.turned} times, right ${l.turnedRight}`
  : "with the reader's own chance kept: no such call yet");
console.log("\ngame by game, in runs of 25 calls, oldest first (reader alone -> what oddie said; Brier lower is better):");
const pct = (a: number, n: number) => `${Math.round((a / Math.max(1, n)) * 100)}%`;
for (const g of learningCurve(past, 25)) {
  console.log(`  ${g.game}`);
  for (const r of g.runs) {
    console.log(`    ${new Date(r.from).toISOString().slice(0, 10)}..${new Date(r.to).toISOString().slice(0, 10)} ${String(r.calls).padStart(3)} calls:`
      + ` right ${pct(r.readerRight, r.calls)} -> ${pct(r.right, r.calls)}, Brier ${r.readerBrier.toFixed(3)} -> ${r.brier.toFixed(3)}`);
  }
}
const m = await momentStats();
console.log(`\nkept to learn from: ${m.moments} moments of live streams (${m.labeled} with their result), ${m.pictures} pictures`
  + ` (${(m.pictureBytes / 1e6).toFixed(1)} MB), from ${m.channels} streams`);
for (const g of m.games) console.log(`  ${g.game || "no category"}: ${g.moments} moments, ${g.labeled} with their result`);
console.log("\nthe last 20 of its calls, newest first:");
for (const p of past.filter((x) => x.oddie !== null).slice(0, 20)) {
  const chances = p.read !== null ? ` read ${p.read.toFixed(2)}${p.learned !== null ? ` learned ${p.learned.toFixed(2)}` : ""}` : "";
  console.log(`  #${p.id} ${p.platform}/${p.slug ?? p.channelId} ${new Date(p.settledAt).toISOString().slice(0, 16)}Z oddie ${p.oddie} (${p.sure ?? "?"}${chances}) result ${p.outcome}`
    + ` ${p.oddie === p.outcome ? "right" : "wrong"}${p.hadRecord ? " [record]" : ""} room ${p.yes}-${p.no} | ${p.model ?? "model not kept"} | ${p.game ?? "no category"} | ${questionKey(p.question, [p.name, p.slug])}`);
}
process.exit(0);
