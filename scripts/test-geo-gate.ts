// What a closed country can reach (src/geo/siteAccess.ts), asked of the real
// server over HTTP: the whole product refuses it, the way out for money works
// end to end, and the same requests from anywhere else pass as if there were no
// gate. Solana is a stub in this process: no network, no money.
//
// Run with: npm run test-geo-gate

import { readFileSync, readdirSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import anchor from "@coral-xyz/anchor";

const { web3, BN, BorshAccountsCoder } = anchor;
const { Keypair, PublicKey, Transaction, TransactionInstruction, SystemProgram } = web3;
type Key = InstanceType<typeof PublicKey>;
type Pair = InstanceType<typeof Keypair>;

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string): string => readFileSync(path.join(ROOT, file), "utf8");
let failures = 0;
function check(name: string, ok: boolean, detail: unknown = ""): void {
  if (ok) console.log(`  ✓ ${name}`);
  else { failures++; console.error(`  ✗ ${name}`); if (detail !== "") console.error("     ", detail); }
}

/* ------------------------------------------------------------ a stub Solana -- */
const IDL = JSON.parse(read("src/chain/oddie_chain_idl.json")) as {
  address: string;
  accounts: Array<{ name: string; discriminator: number[] }>;
  types: Array<{ name: string; type: { fields: Array<{ name: string; type: unknown }> } }>;
  instructions: Array<{ name: string; discriminator: number[] }>;
};
const PROGRAM = new PublicKey(IDL.address);
const coder = new BorshAccountsCoder(IDL as unknown as ConstructorParameters<typeof BorshAccountsCoder>[0]);
const ledger = new Map<string, { data: Buffer; lamports: number }>();
const broadcast: string[] = [];
let chainDown = false;

const asAccount = (a: { data: Buffer; lamports: number }) =>
  ({ data: [a.data.toString("base64"), "base64"], executable: false, lamports: a.lamports, owner: PROGRAM.toBase58(), rentEpoch: 0, space: a.data.length });
const ctx = (value: unknown) => ({ context: { slot: 1, apiVersion: "2.0.0" }, value });
const rpc: Record<string, (p: any[]) => unknown> = {
  getProgramAccounts: ([, o]) => {
    const { offset, bytes } = o.filters[0].memcmp as { offset: number; bytes: string };
    const want = new PublicKey(bytes).toBuffer();
    return [...ledger].filter(([, a]) => a.data.subarray(offset, offset + want.length).equals(want))
      .map(([pubkey, a]) => ({ pubkey, account: asAccount(a) }));
  },
  getAccountInfo: ([k]) => ctx(ledger.has(k) ? asAccount(ledger.get(k)!) : null),
  getMultipleAccounts: ([ks]) => ctx((ks as string[]).map((k) => (ledger.has(k) ? asAccount(ledger.get(k)!) : null))),
  getLatestBlockhash: () => ctx({ blockhash: SystemProgram.programId.toBase58(), lastValidBlockHeight: 1_000 }),
  getBlockHeight: () => 10,
  getSignatureStatuses: ([s]) => ctx((s as string[]).map(() => ({ slot: 1, confirmations: 5, err: null, confirmationStatus: "confirmed" }))),
  sendTransaction: ([tx]) => {
    broadcast.push(tx);
    return anchor.utils.bytes.bs58.encode(Transaction.from(Buffer.from(tx, "base64")).signature!);
  },
};
const solana = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; }).on("end", () => {
    if (chainDown) { res.statusCode = 503; return void res.end(); }
    const one = (c: { id: unknown; method: string; params?: any[] }) => (rpc[c.method]
      ? { jsonrpc: "2.0", id: c.id, result: rpc[c.method](c.params ?? []) }
      : { jsonrpc: "2.0", id: c.id, error: { code: -32601, message: `stub has no ${c.method}` } });
    const body = JSON.parse(raw);
    res.setHeader("content-type", "application/json").end(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)));
  });
});
const listen = (s: http.Server): Promise<number> =>
  new Promise((done) => { s.listen(0, "127.0.0.1", () => done((s.address() as { port: number }).port)); });
const rpcPort = await listen(solana);
// The server looks at prices and news as it starts. Not from a test.
const online = globalThis.fetch;
globalThis.fetch = (url, init) => (/^http:\/\/127\.0\.0\.1:/.test(String(url instanceof Request ? url.url : url))
  ? online(url, init) : Promise.reject(new Error("no network in this test")));

/* ------------------------------------------------- the real server, as deployed -- */
const spare = http.createServer();
const PORT = await listen(spare);
await new Promise((done) => spare.close(done));
const STAMP = "test-zone-stamp", ADMIN = "test-admin-token";
Object.assign(process.env, {
  PORT: String(PORT), PUBLIC_BASE_URL: "https://oddie.fun", APP_HOST: "app.oddie.fun", APP_OPEN: "true", DATABASE_URL: "",
  ORIGIN_SECRET: STAMP, CLOUDFLARE_ONLY: "true", ODDIE_ADMIN_TOKEN: ADMIN,
  ONCHAIN_ENABLED: "true", SOLANA_RPC_URL: `http://127.0.0.1:${rpcPort}`, SOLANA_CLUSTER: "mainnet-beta",
  SOLANA_ADMIN_SECRET_KEY: JSON.stringify([...Keypair.generate().secretKey]),
});
await import("../src/server.js");
const { createCommunityMarket, setCommunityOnchain } = await import("../src/store/markets.js");
const { WALLET_OFFSET, isWithdrawalIx, REFUND_AFTER_CLOSE_SECS } = await import("../src/chain/oddieChain.js");
const { withdrawList } = await import("../src/geo/withdrawals.js");

interface Answer { status: number; headers: http.IncomingHttpHeaders; body: string; json: any }
/** Where a request comes from: what Cloudflare stamps on it, or nothing at all. */
const FROM: Record<string, Record<string, string>> = {
  TR: { "x-oddie-edge": STAMP, "cf-connecting-ip": "88.228.10.10", "cf-ipcountry": "TR" },
  DE: { "x-oddie-edge": STAMP, "cf-connecting-ip": "88.198.10.10", "cf-ipcountry": "DE" },
  US: { "x-oddie-edge": STAMP, "cf-connecting-ip": "8.8.8.8", "cf-ipcountry": "US" },
  // Cloudflare could not place it, and neither can the offline database.
  unknown: { "x-oddie-edge": STAMP, "cf-connecting-ip": "203.0.113.7", "cf-ipcountry": "XX" },
  // Railway's own network: a health check, the service calling itself.
  internal: {},
};
function ask(from: string, method: string, url: string, o: { host?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Answer> {
  const body = o.body === undefined ? undefined : JSON.stringify(o.body);
  return new Promise((done, fail) => {
    const req = http.request({
      host: "127.0.0.1", port: PORT, method, path: url,
      headers: { host: o.host ?? "app.oddie.fun", ...FROM[from], ...(body ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) } : {}), ...o.headers },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c)).on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json: any = null;
        try { json = JSON.parse(text); } catch { /* a page */ }
        done({ status: res.statusCode!, headers: res.headers, body: text, json });
      });
    });
    req.on("error", fail).end(body);
  });
}
for (let i = 0; ; i++) {
  try { await ask("internal", "GET", "/api/edge"); break; }
  catch (e) { if (i > 200) throw e; await new Promise((r) => setTimeout(r, 50)); }
}

const refusedJson = (a: Answer): boolean => a.status === 451 && a.json?.reason === "geo-blocked" && a.headers["cache-control"] === "private, no-store";
const refusedPage = (a: Answer): boolean =>
  a.status === 451 && a.headers["cache-control"] === "private, no-store" && a.body.includes('href="https://app.oddie.fun/withdraw"');

/** Everything that answers a closed country. Written out here and not imported,
 *  so opening one more door means saying so twice. */
const OPEN = new Set([
  "GET /withdraw", "GET /api/withdraw", "GET /api/edge",
  "GET /brand/mark.webp", "GET /fonts/anton-latin.woff2", "GET /fonts/nunito-latin.woff2",
  "POST /api/chain/claim/prepare", "POST /api/chain/refund/prepare", "POST /api/chain/creator-fee/prepare",
  "POST /api/chain/listing/cancel", "POST /api/chain/submit",
  "POST /live/kick/webhook", "POST /live/twitch/webhook",
]);

console.log("\nTürkiye: every page, route and file of the product");
{
  const sources = ["src/server.ts", ...(readdirSync(path.join(ROOT, "src"), { recursive: true }) as string[])
    .filter((f) => f.endsWith(".ts") && f !== "server.ts").map((f) => `src/${f}`)];
  const routes = new Set<string>();
  for (const file of sources) {
    for (const [, verb, , route] of read(file).matchAll(/\b(?:app|r|router)\.(get|post|put|delete|patch|all)\(\s*(["'`])(\/[^"'`]*)\2/g)) {
      const at = route.replace(/\$\{platform\}/g, "kick").replace(/:[a-zA-Z]+(\([^)]*\))?/g, "x").replace(/\*/g, "x");
      routes.add(`${verb === "all" ? "GET" : verb.toUpperCase()} ${at}`);
    }
  }
  check("the sweep found the server's routes", routes.size > 120 && routes.has("POST /api/chain/position/prepare") && routes.has("GET /live/kick/x"), routes.size);
  const unresolved = [...routes].filter((r) => r.includes("${"));
  check("…and could read every path", unresolved.length === 0, unresolved);

  const leaks: string[] = [];
  for (const call of routes) {
    if (OPEN.has(call)) continue;
    const [method, url] = call.split(" ");
    const a = await ask("TR", method, url, method === "GET" ? {} : { body: {} });
    const ok = method !== "GET" || url.startsWith("/api/") ? refusedJson(a) : /\/overlay$/.test(url) ? a.status === 451 && a.body === "" : refusedPage(a);
    if (!ok) leaks.push(`${call} -> ${a.status}`);
  }
  check(`none of them answers (${routes.size} routes)`, leaks.length === 0, leaks);

  const files = (readdirSync(path.join(ROOT, "public"), { recursive: true, withFileTypes: true }))
    .filter((f) => f.isFile()).map((f) => "/" + path.relative(path.join(ROOT, "public"), path.join(f.parentPath, f.name)));
  const served: string[] = [];
  for (const f of files) if (!OPEN.has(`GET ${f}`) && !refusedPage(await ask("TR", "GET", encodeURI(f)))) served.push(f);
  check(`nor any file in public/ (${files.length})`, files.length > 20 && served.length === 0, served);

  for (const host of ["oddie.fun", "app.oddie.fun"]) {
    check(`the front door of ${host} is the notice, not a redirect`, refusedPage(await ask("TR", "GET", "/", { host })));
  }
  check("a market's page too", refusedPage(await ask("TR", "GET", "/m/some-market-abc123")));
  check("HEAD is refused like GET", (await ask("TR", "HEAD", "/")).status === 451);
  check("so is a method nobody uses", refusedJson(await ask("TR", "OPTIONS", "/api/v1/markets")));
}

console.log("\nTürkiye: no second spelling of an open door, and no way to say you are elsewhere");
{
  const spellings = ["/api/chain/submit/", "/API/chain/submit", "//api/chain/submit", "/api/chain/claim%2Fprepare", "/api/chain/submit/../position/prepare", "/api/chain/position/prepare?x=/api/chain/submit"];
  for (const s of spellings) check(`POST ${s}`, refusedJson(await ask("TR", "POST", s, { body: {} })));
  for (const s of ["/withdraw/", "/Withdraw", "/withdraw/..%2fprofile", "/brand/../app/you.html", "/brand/mark.webp/../../landing.html"]) {
    check(`GET ${s}`, refusedPage(await ask("TR", "GET", s)));
  }
  check("X-HTTP-Method-Override changes nothing", refusedJson(await ask("TR", "POST", "/api/chain/ensure", { body: {}, headers: { "x-http-method-override": "GET" } })));
  check("another country in X-Forwarded-For changes nothing", refusedPage(await ask("TR", "GET", "/", { headers: { "x-forwarded-for": "8.8.8.8" } })));
  // trust proxy 1: from a loopback socket, X-Forwarded-For is the address Railway saw.
  const around = { "x-forwarded-for": "152.233.12.245", "cf-ipcountry": "DE", "cf-connecting-ip": "88.198.10.10" };
  check("around Cloudflare, with its headers written by hand: 403", (await ask("internal", "GET", "/", { headers: around })).status === 403);
  check("…and with a guessed stamp", (await ask("internal", "GET", "/", { headers: { ...around, "x-oddie-edge": "a-guess" } })).status === 403);
  check("a wrong admin token opens nothing", refusedJson(await ask("TR", "GET", "/api/community/list", { headers: { "x-oddie-admin": "test-admin-tokeN" } })));
}

console.log("\nEverywhere else, and wherever nobody can say where: nothing changed");
{
  const landing = await ask("internal", "GET", "/", { host: "oddie.fun" });
  check("the landing is served", landing.status === 200 && landing.body.length > 5_000 && !landing.body.includes("Not available in your country"), landing.status);
  const pages: Array<[string, string]> = [["oddie.fun", "/"], ["app.oddie.fun", "/"], ["app.oddie.fun", "/profile"], ["app.oddie.fun", "/live"], ["oddie.fun", "/terms"], ["app.oddie.fun", "/chain.js"], ["app.oddie.fun", "/api/chain/status"]];
  for (const from of ["DE", "US", "unknown"]) {
    const off: string[] = [];
    for (const [host, url] of pages) {
      const a = await ask(from, "GET", url, { host }), b = await ask("internal", "GET", url, { host });
      if (a.status !== 200 || b.status !== 200 || a.headers["cache-control"] !== b.headers["cache-control"] || a.body.length !== b.body.length) off.push(`${host}${url} ${a.status}/${b.status}`);
    }
    check(`${from}: the same pages, files and answers`, off.length === 0, off);
    check(`${from}: the host split still redirects`, (await ask(from, "GET", "/profile", { host: "oddie.fun" })).headers.location === "https://app.oddie.fun/profile");
    const gone = [await ask(from, "GET", "/withdraw"), await ask(from, "GET", "/api/withdraw?wallet=x")];
    check(`${from}: the withdrawal page does not exist`, gone.every((a) => a.status === 404 && /Cannot GET/.test(a.body)), gone.map((a) => a.status));
    const status = (await ask(from, "GET", "/api/chain/status")).json;
    check(`${from}: betting is on`, status.enabled === true && !("geoBlocked" in status), status);
    const stake = await ask(from, "POST", "/api/chain/position/prepare", { body: {} });
    check(`${from}: the stake route answers`, stake.status !== 451, stake.status);
  }
}

/* ----------------------------------------------------------------- the money -- */
const now = Math.floor(Date.now() / 1000), DAY = 86_400, DEPOSIT = 1_107_440;
const pda = (...seeds: Array<string | Key>): Key =>
  PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === "string" ? Buffer.from(s) : s.toBuffer())), PROGRAM)[0];
const staker = Keypair.generate(), other = Keypair.generate();
let n = 0;
async function put(key: Key, name: string, value: object): Promise<void> {
  ledger.set(key.toBase58(), { data: await coder.encode(name, value), lamports: DEPOSIT });
}
async function market(question: string, o: { closes?: number; won?: "yes" | "no"; yes?: number; no?: number; creator?: Key; fee?: number } = {}): Promise<{ key: Key; slug: string }> {
  const key = Keypair.generate().publicKey, pool = (o.yes ?? 0) + (o.no ?? 0), fee = o.fee ?? (o.won ? Math.floor(pool * 0.02) : 0);
  await put(key, "Market", {
    authority: Keypair.generate().publicKey, creator: o.creator ?? SystemProgram.programId, market_id: new BN(++n), question_hash: Array(32).fill(0),
    close_time: new BN(o.closes ?? now - DAY), resolved: !!o.won, winning_side: o.won === "no" ? 1 : 0, total_yes: new BN(o.yes ?? 0), total_no: new BN(o.no ?? 0),
    creator_fee_bps: 200, creator_fee_lamports: new BN(fee), creator_fee_claimed: false, protocol_fee_bps: 200, protocol_fee_lamports: new BN(fee),
    protocol_fee_claimed: false, bump: 1, vault_bump: 1, criteria_hash: Array(32).fill(0),
  });
  const made = await createCommunityMarket({ question, closeTime: now + DAY, marketId: n });
  await setCommunityOnchain(made.slug, key.toBase58(), "sig");
  return { key, slug: made.slug };
}
const position = (m: Key, owner: Key, yes: number, no: number): Promise<void> =>
  put(pda("position", m, owner), "Position", { market: m, owner, amount_yes: new BN(yes), amount_no: new BN(no), claimed: false, bump: 1 });
const signed = (txBase64: string, by: Pair): string => {
  const tx = Transaction.from(Buffer.from(txBase64, "base64"));
  tx.sign(by);
  return tx.serialize().toString("base64");
};

const won = await market("Did the winner win?", { won: "yes", yes: 100_000_000, no: 300_000_000 });
const lost = await market("Did the other side win?", { won: "no", yes: 100_000_000, no: 100_000_000 });
const nobody = await market("Was nobody on the winning side?", { won: "no", yes: 50_000_000 });
const stale = await market("Did nobody settle this one?", { closes: now - 31 * DAY, yes: 70_000_000 });
const open = await market("Is this one still running?", { closes: now + DAY, yes: 20_000_000 });
const mine = await market("Did I open this one?", { won: "yes", yes: 10_000_000, no: 190_000_000, creator: staker.publicKey, fee: 4_000_000 });
const seat = await market("Is this seat for sale?", { closes: now + DAY, yes: 30_000_000 });
for (const [m, yes] of [[won, 50_000_000], [lost, 60_000_000], [nobody, 50_000_000], [stale, 70_000_000], [open, 20_000_000]] as const) await position(m.key, staker.publicKey, yes, 0);
await position(won.key, other.publicKey, 50_000_000, 0);
await position(seat.key, other.publicKey, 30_000_000, 0);
await put(pda("listing", seat.key, staker.publicKey), "Listing", { market: seat.key, seller: staker.publicKey, side: 0, amount: new BN(30_000_000), expires_at: new BN(now), bump: 1 });

console.log("\nTürkiye: the withdrawal page");
{
  for (const host of ["oddie.fun", "app.oddie.fun"]) {
    const a = await ask("TR", "GET", "/withdraw", { host });
    check(`${host}/withdraw opens, is never stored and never indexed`,
      a.status === 200 && a.headers["cache-control"] === "private, no-store" && a.headers["x-robots-tag"] === "noindex, nofollow" && a.body.includes("Withdraw your money"), a.status);
  }
  const html = (await ask("TR", "GET", "/withdraw")).body;
  let parses = true;
  for (const [, js] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) try { new Script(js); } catch (e) { parses = false; console.error(e); }
  check("its script parses", parses && /<script>/.test(html));
  const needs = [...new Set([...html.matchAll(/["'(](\/(?:api|brand|fonts)\/[\w\-./]+)/g)].map((m) => m[1]))];
  const shut: string[] = [];
  for (const url of needs) if ((await ask("TR", url.startsWith("/api/chain/") ? "POST" : "GET", url, url.startsWith("/api/chain/") ? { body: {} } : {})).status === 451) shut.push(url);
  check(`everything it asks for answers there (${needs.length})`, needs.length >= 9 && shut.length === 0, shut);
  check("it has no way into the product", !/href="(?!\/brand\/|mailto:)/.test(html) && !/position\/prepare|listing\/(take|prepare)/.test(html));

  const a = await ask("TR", "GET", `/api/withdraw?wallet=${staker.publicKey.toBase58()}`);
  const rows = (a.json?.ready ?? []).map((r: any) => `${r.kind}/${r.why} ${r.slug === won.slug ? "won" : ""}${r.lamports}`);
  check("it lists everything this wallet can take out, largest first, and to the lamport", a.status === 200 && JSON.stringify(rows) === JSON.stringify([
    // Half of the winning side: half of the pool, less 2% and 2%.
    `claim/won won${192_000_000 + DEPOSIT}`, `refund/unsettled ${70_000_000 + DEPOSIT}`, `claim/returned ${50_000_000 + DEPOSIT}`,
    "fee/opened 4000000", `claim/lost ${DEPOSIT}`, `offer/offered ${DEPOSIT}`,
  ]), a.json);
  check("a bet that is still running is listed apart, with the day its money can come back", a.json?.waiting?.length === 1
    && a.json.waiting[0].lamports === 20_000_000 && a.json.waiting[0].refundAt === now + DAY + REFUND_AFTER_CLOSE_SECS, a.json?.waiting);
  check("…and nothing went unread", a.json?.unreadable === 0 && a.headers["cache-control"] === "private, no-store");
  check("a wallet with nothing here gets an empty list", JSON.stringify((await ask("TR", "GET", `/api/withdraw?wallet=${Keypair.generate().publicKey.toBase58()}`)).json)
    === JSON.stringify({ ok: true, cluster: "mainnet-beta", ready: [], waiting: [], unreadable: 0 }));
  check("a made-up address is a 400", (await ask("TR", "GET", "/api/withdraw?wallet=nope")).status === 400);
  chainDown = true;
  const down = await ask("TR", "GET", `/api/withdraw?wallet=${staker.publicKey.toBase58()}`);
  chainDown = false;
  check("a chain that does not answer is a 503, never an empty list", down.status === 503 && down.json?.ok === false, down.json);
}

console.log("\nTürkiye: each withdrawal, from the button to the network");
{
  const ways: Array<[string, string, object]> = [
    ["winnings", "/api/chain/claim/prepare", { slug: won.slug, userPubkey: staker.publicKey.toBase58() }],
    ["the deposit of a lost bet", "/api/chain/claim/prepare", { slug: lost.slug, userPubkey: staker.publicKey.toBase58() }],
    ["a stake nobody could win", "/api/chain/claim/prepare", { slug: nobody.slug, userPubkey: staker.publicKey.toBase58() }],
    ["a stake nobody settled in 30 days", "/api/chain/refund/prepare", { slug: stale.slug, userPubkey: staker.publicKey.toBase58() }],
    ["an opener's share", "/api/chain/creator-fee/prepare", { slug: mine.slug, creatorPubkey: staker.publicKey.toBase58() }],
    ["the deposit of an offer", "/api/chain/listing/cancel", { slug: seat.slug, sellerPubkey: staker.publicKey.toBase58() }],
  ];
  for (const [what, url, body] of ways) {
    const made = await ask("TR", "POST", url, { body });
    const before = broadcast.length, tx = made.json?.ok ? signed(made.json.txBase64, staker) : "";
    const sent = tx ? await ask("TR", "POST", "/api/chain/submit", { body: { txBase64: tx } }) : made;
    check(what, sent.json?.ok === true && sent.json.confirmed === true && broadcast.length === before + 1 && broadcast.at(-1) === tx, sent.json);
  }
  check("a bet still running cannot be taken out early", (await ask("TR", "POST", "/api/chain/refund/prepare", { body: { slug: open.slug, userPubkey: staker.publicKey.toBase58() } })).json?.reason === "not-yet-open");
}

console.log("\nThe relay: withdrawals from Türkiye, and nothing else");
{
  const body = { slug: open.slug, userPubkey: staker.publicKey.toBase58(), side: "yes", lamports: 10_000_000 };
  check("no stake is built there", refusedJson(await ask("TR", "POST", "/api/chain/position/prepare", { body })));
  check("…not even with the admin token", refusedJson(await ask("TR", "POST", "/api/chain/position/prepare", { body, headers: { "x-oddie-admin": ADMIN } })));
  const stake = await ask("DE", "POST", "/api/chain/position/prepare", { body });
  check("the same stake is built in Germany", stake.json?.ok === true, stake.json);
  const tx = signed(stake.json.txBase64, staker);
  let before = broadcast.length;
  check("…and cannot be sent from Türkiye", refusedJson(await ask("TR", "POST", "/api/chain/submit", { body: { txBase64: tx } })) && broadcast.length === before);
  check("…or with the admin token", refusedJson(await ask("TR", "POST", "/api/chain/submit", { body: { txBase64: tx }, headers: { "x-oddie-admin": ADMIN } })) && broadcast.length === before);
  check("…and goes out from Germany", (await ask("DE", "POST", "/api/chain/submit", { body: { txBase64: tx } })).json?.ok === true && broadcast.length === before + 1);

  const ix = (data: number[]) => new TransactionInstruction({ programId: PROGRAM, keys: [{ pubkey: staker.publicKey, isSigner: true, isWritable: true }], data: Buffer.from(data) });
  const envelope = (...list: InstanceType<typeof TransactionInstruction>[]): string => {
    const t = new Transaction({ feePayer: staker.publicKey, recentBlockhash: SystemProgram.programId.toBase58() }).add(...list);
    t.sign(staker);
    return t.serialize().toString("base64");
  };
  before = broadcast.length;
  const passed: string[] = [];
  for (const i of IDL.instructions) {
    const a = await ask("TR", "POST", "/api/chain/submit", { body: { txBase64: envelope(ix(i.discriminator)) } });
    if (!refusedJson(a)) passed.push(i.name);
  }
  check("of everything the program can do, four instructions pass", JSON.stringify(passed) === JSON.stringify(["cancel_listing", "claim_creator_fee", "claim_winnings", "refund_after_deadline"]), passed);
  check("…the same four the check names", JSON.stringify(IDL.instructions.filter((i) => isWithdrawalIx(Buffer.from(i.discriminator))).map((i) => i.name)) === JSON.stringify(passed));
  before = broadcast.length;
  const claim = IDL.instructions.find((i) => i.name === "claim_winnings")!.discriminator, take = IDL.instructions.find((i) => i.name === "take_position")!.discriminator;
  check("a stake behind a withdrawal does not", refusedJson(await ask("TR", "POST", "/api/chain/submit", { body: { txBase64: envelope(ix(claim), ix(take)) } })));
  const rider = await ask("TR", "POST", "/api/chain/submit", { body: { txBase64: envelope(ix(claim), SystemProgram.transfer({ fromPubkey: staker.publicKey, toPubkey: other.publicKey, lamports: 1 })) } });
  check("nor a transfer behind one", rider.status === 400 && rider.json?.error === "not-our-program", rider.json);
  check("nor bytes that are not a transaction", refusedJson(await ask("TR", "POST", "/api/chain/submit", { body: { txBase64: "A".repeat(200) } })));
  check("none of these reached Solana", broadcast.length === before);
}

console.log("\nTürkiye: the operator, and the platforms' own calls");
{
  const admin = { "x-oddie-admin": ADMIN };
  const all = await ask("TR", "GET", "/api/community/list", { headers: admin });
  check("the admin token reads from there", all.status === 200 && all.json !== null, all.status);
  const { slug } = await createCommunityMarket({ question: "Is this one settled by hand?", closeTime: now + DAY, marketId: ++n });
  const settle = { slug, outcome: "yes" };
  check("…and settles nothing without it", refusedJson(await ask("TR", "POST", "/api/community/resolve", { body: settle })));
  const settled = await ask("TR", "POST", "/api/community/resolve", { headers: admin, body: settle });
  check("…and settles a market with it, because markets are settled by hand", settled.json?.ok === true, settled.json);
  for (const p of ["kick", "twitch"]) {
    const hook = await ask("TR", "POST", `/live/${p}/webhook`, { body: {} });
    check(`${p}'s webhook reaches its own signature check`, hook.status !== 451 && hook.status >= 400, hook.status);
  }
}

console.log("\nWhat the list is made of");
{
  const second = (type: string): string => { const f = IDL.types.find((t) => t.name === type)!.type.fields; return f[0].type === "pubkey" && f[1].type === "pubkey" ? f[1].name : "?"; };
  check("a wallet sits at the same place in all three accounts", WALLET_OFFSET === 40 && second("Position") === "owner" && second("Listing") === "seller" && second("Market") === "creator");
  const state = { resolved: true, authority: null, closeTime: now, winningSide: "yes" as const, totalYesLamports: 10, totalNoLamports: 0, creator: null, creatorFeeBps: 0, creatorFeeLamports: 0, creatorFeeClaimed: false, protocolFeeBps: 0, protocolFeeLamports: 0, protocolFeeClaimed: false, criteriaHash: null };
  const held = (claimed: boolean) => ({ positions: [{ market: "m", deposit: 1, position: { amountYes: 10, amountNo: 5, side: null, lamports: 15, claimed } }], offers: [], opened: [], unreadable: 0 });
  const names = new Map([["m", { slug: "m", question: "?" }]]);
  const run = (read: any, named = names, claimed = false, at = now) => withdrawList(held(claimed), new Map([["m", read]]), named, at);
  check("both sides held: only the winning leg pays", run({ ok: true, state }).ready[0]?.lamports === 11);
  check("a market that could not be read is counted, not dropped", run({ ok: false, reason: "unreadable" }).unreadable === 1);
  check("so is one whose name we do not have", run({ ok: true, state }, new Map()).unreadable === 1);
  check("a claimed bet is not offered again", run({ ok: true, state }, names, true).ready.length === 0);
  const unsettled = { ok: true, state: { ...state, resolved: false, winningSide: null } };
  const opens = now + REFUND_AFTER_CLOSE_SECS;
  check("the refund opens the second the program opens it", run(unsettled, names, false, opens).ready.length === 0 && run(unsettled, names, false, opens + 1).ready[0]?.lamports === 16);
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nall geo gate checks passed.");
process.exit(failures ? 1 : 0);
