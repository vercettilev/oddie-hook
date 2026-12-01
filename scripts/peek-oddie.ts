// Read-only: how oddie's own calls have done so far (src/live/oddieRecord.ts oddieScore).
// Every call with a result that oddie made a call of its own on: how many it called right,
// those whose reader was handed a record (29-30 Nov) apart from the rest, by how sure oddie
// said it was, beside the room wherever the room took a side, and since 30 Nov the reader's
// own call beside what oddie said after what it learned (src/live/oddieLearn.ts), game by
// game over time (learningCurve), how much has been kept to learn from (momentStats), and its
// silent practice's calibration by game and question (src/live/practice.ts).
// No writes. Run against the live store with: railway run -- npx tsx scripts/peek-oddie.ts
import { momentStats, practiceCalls, settledCalls } from "../src/store/live.js";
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
// ODDIE'S PRACTICE (src/live/practice.ts): by game and question, how far its price was from what happened,
// beside always saying 50 %, and what happened when it said a chance in each band. Its price is what it
// learned where the layer had a say, else the reader's own chance.
const practice = await practiceCalls({ limit: 5000 });
console.log(`\npractice: ${practice.length} calls with their result`);
const groups = new Map<string, typeof practice>();
for (const p of practice) {
  const k = `${p.game ?? "no category"} | ${questionKey(p.question, [p.name, p.slug])}`;
  groups.set(k, [...(groups.get(k) ?? []), p]);
}
const BANDS = [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1.0001];
for (const [k, rows] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
  const priced = rows.filter((p) => (p.learned ?? p.read) !== null);
  const price = (p: (typeof rows)[number]) => (p.learned ?? p.read) as number;
  const y = (p: (typeof rows)[number]) => (p.outcome === "yes" ? 1 : 0);
  const brier = priced.reduce((a, p) => a + (price(p) - y(p)) ** 2, 0) / Math.max(1, priced.length);
  const yesShare = rows.filter((p) => p.outcome === "yes").length / Math.max(1, rows.length);
  console.log(`  ${k}: ${rows.length} calls, yes ${Math.round(yesShare * 100)}%; oddie's price Brier ${brier.toFixed(3)}, 50% says 0.250 (lower is better)`);
  const bands: string[] = [];
  for (let i = 0; i + 1 < BANDS.length; i++) {
    const inBand = priced.filter((p) => price(p) >= BANDS[i] && price(p) < BANDS[i + 1]);
    if (inBand.length) bands.push(`${Math.round(BANDS[i] * 100)}-${Math.min(100, Math.round(BANDS[i + 1] * 100))}%: ${inBand.length}, happened ${Math.round((100 * inBand.filter((p) => p.outcome === "yes").length) / inBand.length)}%`);
  }
  if (bands.length) console.log(`    when oddie said ${bands.join("; ")}`);
}
console.log("\nthe last 20 of its calls, newest first:");
for (const p of past.filter((x) => x.oddie !== null).slice(0, 20)) {
  const chances = p.read !== null ? ` read ${p.read.toFixed(2)}${p.learned !== null ? ` learned ${p.learned.toFixed(2)}` : ""}` : "";
  console.log(`  #${p.id} ${p.platform}/${p.slug ?? p.channelId} ${new Date(p.settledAt).toISOString().slice(0, 16)}Z oddie ${p.oddie} (${p.sure ?? "?"}${chances}) result ${p.outcome}`
    + ` ${p.oddie === p.outcome ? "right" : "wrong"}${p.hadRecord ? " [record]" : ""} room ${p.yes}-${p.no} | ${p.model ?? "model not kept"} | ${p.game ?? "no category"} | ${questionKey(p.question, [p.name, p.slug])}`);
}
process.exit(0);
