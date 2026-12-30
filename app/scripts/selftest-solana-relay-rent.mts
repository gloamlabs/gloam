/**
 * Self-test: the Solana relay counts a cash out that sets up the recipient's token
 * account apart from everything else (3 a day per private account, whatever IP it
 * comes from, 3 per IP, 60 for everyone), however that address looks
 * first (30 November sweep). Lamports sent to the address beforehand make a bare
 * system account there, and the token program still takes the rest of the rent
 * from the relay, so only an account already set up as a token account (a token
 * program's, with 165 bytes or more) counts as a plain payment.
 *
 * A SOL cash out names no token account, so the relay reads the account it
 * pays instead, and refuses a token account or a program there (17 December).
 *
 * Real route (/api/solana/relay POST), real relay policy and counts (in memory,
 * as outside production without Redis); Helius faked, nothing leaves the process.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-solana-relay-rent.mts
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const APP = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (r: string, ...rest: unknown[]) {
  return r === "server-only" ? `${APP}/scripts/server-only-stub.cjs` : resolve.call(this, r, ...rest);
};
const req = createRequire(`${APP}/package.json`);

const env = process.env as Record<string, string | undefined>;
env.NEXT_PUBLIC_SOLANA_RINGS_ENABLED = "1";
env.NEXT_PUBLIC_SOLANA_RINGS_NETWORK = "mainnet";
env.HELIUS_API_KEY = "poc-helius-key-00000";
delete env.CHAINALYSIS_API_KEY;
env.SCREENING_CHAINALYSIS_ORACLE = "0"; // no live Ethereum read: selftest-screening-oracle covers the oracle
delete env.UPSTASH_REDIS_REST_URL;
delete env.UPSTASH_REDIS_REST_TOKEN;
const kit = await import(req.resolve("@solana/kit"));
{
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  env.GLOAM_SOLANA_RELAYER_SECRET = kit.getBase58Decoder().decode(new Uint8Array([...seed, ...pub]));
}
const { AccountRole, address, appendTransactionMessageInstructions, createTransactionMessage, generateKeyPairSigner, getTransactionEncoder, partiallySignTransactionMessageWithSigners, pipe, setTransactionMessageConfig, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash } = kit;
const { getAssociatedTokenAddress } = await import(`${APP}/node_modules/@heliuslabs/spr/dist/addresses.js`);
const server = await import(`${APP}/src/lib/solanaRings/server.ts`);
const policy = await import(`${APP}/src/lib/solanaRings/relayPolicy.ts`);
const route = await import(`${APP}/src/app/api/solana/relay/route.ts`);
const { transactData } = await import("./solana-pool-data.mjs");

const relayer = (await server.relayerSigner())!;
const owner = await generateKeyPairSigner(); // the attacker's private account (signs the transact)
const wallet = await generateKeyPairSigner(); // the attacker's cash-out wallet
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"; // ggignore
const ata = await getAssociatedTokenAddress(wallet.address, address(USDC), address(TOKEN));

// What the chain says the ATA address holds: nothing, or a bare system account the attacker funded.
let ataState: "missing" | "prefunded" | "token" = "missing";
// What is at the wallet the token account is for: nothing yet, a token account, a program, or no answer.
let holderState: "missing" | "token" | "program" | "down" = "missing";
let sent = 0;
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const body = JSON.parse(String(init.body ?? "{}")) as { id: unknown; method: string; params: unknown[] };
  const reply = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), { headers: { "content-type": "application/json" } });
  if (body.method === "getMultipleAccounts") {
    const v =
      ataState === "missing"
        ? null
        : ataState === "token"
          ? { lamports: 2_039_280, owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: [Buffer.alloc(165).toString("base64"), "base64"], executable: false, rentEpoch: 0, space: 165 } // ggignore
          : { lamports: 890_880, owner: "11111111111111111111111111111111", data: ["", "base64"], executable: false, rentEpoch: 0, space: 0 };
    if (holderState === "down") return new Response("bad gateway", { status: 502 });
    const holder =
      holderState === "missing"
        ? null
        : holderState === "token"
          ? { lamports: 2_039_280, owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: [Buffer.alloc(165).toString("base64"), "base64"], executable: false, rentEpoch: 0, space: 165 } // ggignore
          : { lamports: 1, owner: "BPFLoaderUpgradeab1e11111111111111111111111", data: ["", "base64"], executable: true, rentEpoch: 0, space: 36 };
    return reply({ context: { slot: 1 }, value: (body.params[0] as string[]).map((k) => (k === wallet.address ? holder : v)) });
  }
  if (body.method === "simulateTransaction") {
    return reply({ context: { slot: 1 }, value: { err: null, logs: [] } });
  }
  if (body.method === "sendTransaction") {
    sent++;
    return reply("sig");
  }
  if (body.method === "getSignatureStatuses") return reply({ value: [{ err: null, confirmationStatus: "confirmed", slot: 7 }] });
  return reply(null);
}) as typeof fetch;

const POOL = policy.SHIELDED_POOL_PROGRAM;
async function cashOutWire(from = owner): Promise<string> {
  // A cash out: the pool transact names the destination ATA (as a real withdrawal does), plus the
  // relay-funded CreateIdempotent for that same ATA. The relay reads the transact whole; a new salt makes each one another transaction.
  const transact = {
    programAddress: address(POOL),
    data: transactData({ attested: true, salt: crypto.getRandomValues(new Uint8Array(16)) }),
    accounts: [
      { address: relayer.address, role: AccountRole.WRITABLE_SIGNER },
      { address: from.address, role: AccountRole.READONLY_SIGNER, signer: from },
      { address: ata, role: AccountRole.WRITABLE },
    ],
  };
  const create = {
    programAddress: address(policy.ATA_PROGRAM),
    data: Uint8Array.of(1),
    accounts: [
      { address: relayer.address, role: AccountRole.WRITABLE_SIGNER },
      { address: ata, role: AccountRole.WRITABLE },
      { address: wallet.address, role: AccountRole.READONLY },
      { address: address(USDC), role: AccountRole.READONLY },
      { address: address("11111111111111111111111111111111"), role: AccountRole.READONLY },
      { address: address(TOKEN), role: AccountRole.READONLY },
    ],
  };
  const msg = pipe(
    createTransactionMessage({ version: 1 }),
    (m: never) => setTransactionMessageFeePayer(relayer.address, m),
    (m: never) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: kit.getBase58Decoder().decode(crypto.getRandomValues(new Uint8Array(32))), lastValidBlockHeight: 1_000n }, m),
    (m: never) => setTransactionMessageConfig({ computeUnitLimit: 450_000, priorityFeeLamports: 10_000n }, m),
    (m: never) => appendTransactionMessageInstructions([create, transact], m)
  );
  const tx = await partiallySignTransactionMessageWithSigners(msg as never);
  return Buffer.from(getTransactionEncoder().encode(tx as never)).toString("base64");
}

let IP = "198.51.100.77";
const post = async (from = owner) => {
  const res = await route.POST(new Request("http://localhost/api/solana/relay", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": IP }, body: JSON.stringify({ tx: await cashOutWire(from) }) }));
  return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: { code: string } } };
};

// Policy view: a normal cash out with one ATA, ataAccounts names it.
{
  const w = new Uint8Array(Buffer.from(await cashOutWire(), "base64"));
  const v = policy.checkSponsoredTransaction(w, relayer.address);
  assert.ok(v.ok && v.kind === "transact" && v.ataAccounts.length === 1 && v.ataAccounts[0] === ata, JSON.stringify(v));
  assert.ok(v.ok && v.ataHolders.length === 1 && v.ataHolders[0] === wallet.address, "and ataHolders names the wallet it is for");
  console.log("policy: cash out with relay-funded CreateIdempotent accepted, ataAccounts =", v.ok ? v.ataAccounts : null);
}

assert.equal((policy.checkSponsoredTransaction(new Uint8Array(Buffer.from(await cashOutWire(), "base64")), relayer.address) as { signer?: string }).signer, owner.address, "and signer names the private account");

// 1. Honest classification: ATA missing -> counted as a token account opened, 3 a day.
const t0 = Date.UTC(2026, 10, 30, 1, 0, 0);
let t = t0;
server.ringsRelayClock.now = () => t;
const rentRuns: number[] = [];
for (let i = 0; i < 7; i++) {
  t += 61_000; // stay under the per-minute counts
  rentRuns.push((await post()).status);
}
console.log("ATA missing (counted as rent), 7 cash outs from one IP:", rentRuns.join(","));
assert.deepEqual(rentRuns, [200, 200, 200, 429, 429, 429, 429]);

// 2. Same IP, same day, rent budget used: the address pre-funded with lamports still counts as rent.
ataState = "prefunded";
const prefundRuns: number[] = [];
for (let i = 0; i < 6; i++) {
  t += 61_000;
  prefundRuns.push((await post()).status);
}
console.log("ATA address pre-funded, same IP after its rent budget:", prefundRuns.join(","));
assert.deepEqual(prefundRuns, [429, 429, 429, 429, 429, 429], "a pre-funded address still counts as rent");

// 3. A token account already set up there: a plain payment, not rent.
ataState = "token";
const tokenRuns: number[] = [];
for (let i = 0; i < 3; i++) {
  t += 61_000;
  tokenRuns.push((await post()).status);
}
console.log("token account already there, same IP:", tokenRuns.join(","));
assert.deepEqual(tokenRuns, [200, 200, 200], "an existing token account costs no rent");
assert.equal(sent, 6, "the three rent cash outs and the three payments were sent, nothing else");

// 4. The wallet named for the token account is itself a token account, or a program: refused, nothing
// sent (the money would land in a token account no one can sign for). Solana not answering: refused too.
for (const [state, status, code] of [
  ["token", 422, "not_a_wallet"],
  ["program", 422, "not_a_wallet"],
  ["down", 502, "upstream_unavailable"],
] as const) {
  holderState = state;
  t += 61_000;
  const r = await post();
  console.log(`wallet named for the token account is ${state}:`, r.status, r.body.error?.code);
  assert.equal(r.status, status);
  assert.equal(r.body.error?.code, code);
}
assert.equal(sent, 6, "none of them was sent");
holderState = "missing";
t += 61_000;
assert.equal((await post()).status, 200, "a wallet with nothing at it yet still goes");

// 5. A SOL cash out opens no token account, so it names no holder: the account the pool transact pays
// (right after the SOL interface, as @heliuslabs/spr lays out a SOL withdrawal) is read the same way
// (17 December sweep: only the page's own read guarded it).
async function solCashOutWire(to: string): Promise<string> {
  const transact = {
    programAddress: address(POOL),
    data: transactData({ attested: true, salt: crypto.getRandomValues(new Uint8Array(16)) }),
    accounts: [
      { address: relayer.address, role: AccountRole.WRITABLE_SIGNER },
      { address: owner.address, role: AccountRole.READONLY_SIGNER, signer: owner },
      { address: address(policy.RINGS_SOL_INTERFACE), role: AccountRole.WRITABLE },
      { address: address(to), role: AccountRole.WRITABLE },
    ],
  };
  const msg = pipe(
    createTransactionMessage({ version: 1 }),
    (m: never) => setTransactionMessageFeePayer(relayer.address, m),
    (m: never) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: kit.getBase58Decoder().decode(crypto.getRandomValues(new Uint8Array(32))), lastValidBlockHeight: 1_000n }, m),
    (m: never) => setTransactionMessageConfig({ computeUnitLimit: 450_000, priorityFeeLamports: 10_000n }, m),
    (m: never) => appendTransactionMessageInstructions([transact], m)
  );
  const tx = await partiallySignTransactionMessageWithSigners(msg as never);
  return Buffer.from(getTransactionEncoder().encode(tx as never)).toString("base64");
}
{
  const v = policy.checkSponsoredTransaction(new Uint8Array(Buffer.from(await solCashOutWire(wallet.address), "base64")), relayer.address);
  assert.ok(v.ok && v.kind === "transact" && v.ataAccounts.length === 0, JSON.stringify(v));
  assert.deepEqual(v.ok && v.solRecipients, [wallet.address], "solRecipients names the account the SOL goes to");
  const usdc = policy.checkSponsoredTransaction(new Uint8Array(Buffer.from(await cashOutWire(), "base64")), relayer.address);
  assert.deepEqual(usdc.ok && usdc.solRecipients, [], "a token cash out pays no SOL out");
}
const postSol = async () => {
  const res = await route.POST(
    new Request("http://localhost/api/solana/relay", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.78" }, body: JSON.stringify({ tx: await solCashOutWire(wallet.address) }) })
  );
  return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: { code: string } } };
};
const sentBefore = sent;
for (const [state, status, code] of [
  ["token", 422, "not_a_wallet"],
  ["program", 422, "not_a_wallet"],
  ["down", 502, "upstream_unavailable"],
] as const) {
  holderState = state;
  t += 61_000;
  const r = await postSol();
  console.log(`a SOL cash out to a ${state}:`, r.status, r.body.error?.code);
  assert.deepEqual([r.status, r.body.error?.code], [status, code]);
}
assert.equal(sent, sentBefore, "no SOL cash out to a token account or a program was sent");
holderState = "missing";
t += 61_000;
assert.equal((await postSol()).status, 200, "a SOL cash out to a wallet with nothing at it yet goes");
assert.equal(sent, sentBefore + 1);
// 6. One private account keeps its share whatever IP it comes from, and all of them together stop at
// the day's total: payments, cash outs to a wallet set up already and registrations go on.
{
  ataState = "missing";
  t = t0 + 86_400_000;
  const before = sent;
  const l = server.RINGS_RELAY_LIMITS.tokenAccount;
  const from = async (ip: string, who = owner) => {
    IP = ip;
    t += 61_000;
    return (await post(who)).status;
  };
  const moving: number[] = [];
  for (let i = 0; i < 6; i++) moving.push(await from(`203.0.113.${i + 1}`));
  assert.deepEqual(moving, [200, 200, 200, 429, 429, 429], "one account, a new IP each time: three a day");
  const many: number[] = [];
  for (let i = 0; i < l.allPerDay; i++) many.push(await from(`198.18.0.${i + 1}`, await generateKeyPairSigner()));
  assert.equal(many.filter((x) => x === 200).length, l.allPerDay - 3, "a new account and a new IP each time: the day's total, and the refused ones above used none of it");
  assert.equal(many.at(-1), 429);
  assert.equal(sent - before, l.allPerDay);
  const again = await from("198.18.1.1", await generateKeyPairSigner());
  assert.equal(again, 429);
  ataState = "token";
  assert.equal(await from("198.18.1.2"), 200, "a wallet that holds the coin already is still paid");
  const reg = new Request("http://localhost/api/solana/relay", { headers: { "x-forwarded-for": "198.18.1.3" } });
  assert.equal(await server.ringsRelayRate(reg, "rent", t), "ok", "and an account can still be opened");
  ataState = "missing";
  t += 86_400_000;
  assert.equal(await from("198.18.1.4"), 200, "the next day starts again");
  const nodeEnv = env.NODE_ENV;
  env.NODE_ENV = "production";
  assert.equal(await server.ringsTokenAccountRate(owner.address, t, "mainnet"), "unavailable", "mainnet without the shared count: none");
  env.NODE_ENV = nodeEnv;
  console.log("one account over many IPs:", moving.join(","), "| many accounts over many IPs:", many.filter((x) => x === 200).length, "of", many.length);
}

console.log("solana relay rent: ok (no request left the process)");
