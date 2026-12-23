/**
 * Self-test: /api/solana/rpc sends only Gloam's transactions, on a budget.
 *
 * The 17 December sweep found the proxy forwarding any sendTransaction (and
 * simulateTransaction) to Helius on Gloam's key, 600 calls a minute per IP,
 * whatever the transaction was. Now:
 *
 *  - lib/solanaRings/proxyPolicy ringsTxAllowed: a send or a simulation passes
 *    only base64, and only when the transaction calls the Rings pool or the
 *    user registry at its top level (other programs may sit beside them).
 *    Legacy, version 0 and version 1 messages are read.
 *  - the route: anyone else's transaction is answered -32602 and never leaves
 *    the server, with or without Sec-Fetch-Site; first sends and simulations
 *    have their own budget per IP (RINGS_PROXY_SENDS_PER_IP_PER_MIN), repeat
 *    sends another (RINGS_PROXY_RESENDS_PER_IP_PER_MIN), and a send over it is
 *    answered -32005 (not sent) while the rest of the batch is served.
 *
 * A fake fetch: nothing reaches a host.
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-solana-proxy-send.mts
 */
import assert from "node:assert/strict";
import Module from "node:module";
import { fileURLToPath } from "node:url";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};

const env = process.env as Record<string, string | undefined>;
env.NODE_ENV = "test";
env.NEXT_PUBLIC_SOLANA_RINGS_ENABLED = "1";
env.NEXT_PUBLIC_SOLANA_RINGS_NETWORK = "mainnet";
env.HELIUS_API_KEY = "test-helius-key-not-real";
env.GLOAM_RATE_LIMIT_KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "GLOAM_SOLANA_REBROADCAST_RPC"]) delete env[k];

const kit = await import("@solana/kit");
const proxy = await import("../src/lib/solanaRings/proxyPolicy");
const server = await import("../src/lib/solanaRings/server");
const relay = await import("../src/lib/solanaRings/relayPolicy");
const route = await import("../src/app/api/solana/rpc/route");

let pass = 0;
const ok = (cond: unknown, what: string) => {
  assert.ok(cond, what);
  pass++;
  console.log(`  ok  ${what}`);
};

const POOL = relay.SHIELDED_POOL_PROGRAM;
const REGISTRY = relay.USER_REGISTRY_PROGRAM;
const SYSTEM = "11111111111111111111111111111111";
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const COMPUTE = "ComputeBudget111111111111111111111111111111";
const payer = await kit.generateKeyPairSigner();
const lifetime = { blockhash: "11111111111111111111111111111111" as never, lastValidBlockHeight: 10n };

/** One unsigned transaction calling `programs` in order, as base64 bytes. */
function tx(programs: string[], version: "legacy" | 0 | 1 = 0): string {
  const ixs = programs.map((p) => ({ programAddress: kit.address(p), data: Uint8Array.of(16, 1, 2) }));
  const m = kit.pipe(
    kit.createTransactionMessage({ version: version as 0 }),
    (m) => kit.setTransactionMessageFeePayer(payer.address, m),
    (m) => kit.setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => kit.appendTransactionMessageInstructions(ixs, m)
  );
  return Buffer.from(kit.getTransactionEncoder().encode(kit.compileTransaction(m as never) as never)).toString("base64");
}
const send = (b64: string, extra: Record<string, unknown> = {}) => [b64, { encoding: "base64", ...extra }];

// ---------------------------------------------------------------- the rule

console.log("Which transactions pass");
ok(proxy.topLevelPrograms(tx([COMPUTE, POOL]))?.join() === `${COMPUTE},${POOL}`, "a version 0 message's programs are read in order");
ok(proxy.topLevelPrograms(tx([POOL], 1))?.join() === POOL, "a version 1 message's too");
ok(proxy.topLevelPrograms(tx([REGISTRY], "legacy"))?.join() === REGISTRY, "and a legacy one's");
ok(proxy.topLevelPrograms("not a transaction") === null && proxy.topLevelPrograms("AAAA") === null, "anything else reads as nothing");

ok(proxy.ringsTxAllowed(send(tx([POOL]))), "a pool transaction passes (a payment, a cash out, an add)");
ok(proxy.ringsTxAllowed(send(tx([POOL], 1))), "the SDK's version 1 pool transaction passes");
ok(proxy.ringsTxAllowed(send(tx([COMPUTE, COMPUTE, POOL]))), "a wallet's add, compute budget first, passes");
ok(proxy.ringsTxAllowed(send(tx([REGISTRY, REGISTRY], 1))), "a registration (the user registry) passes");
ok(proxy.ringsTxAllowed(send(tx([POOL, MEMO]))), "another program beside the pool passes (a wallet may add its own checks)");
ok(proxy.ringsTxAllowed(send(tx([POOL]), { skipPreflight: true, maxRetries: 0 })), "a repeat send passes");
ok(!proxy.ringsTxAllowed(send(tx([SYSTEM]))), "a System transfer is refused");
ok(!proxy.ringsTxAllowed(send(tx([MEMO, COMPUTE]))), "a transaction for other programs is refused");
ok(!proxy.ringsTxAllowed(send(Buffer.from("a transfer between two strangers' wallets").toString("base64"))), "bytes that aren't a transaction are refused");
ok(!proxy.ringsTxAllowed([tx([POOL])]), "a send without an encoding (base58 by default) is refused");
ok(!proxy.ringsTxAllowed([tx([POOL]), { encoding: "base58" }]), "a base58 send is refused");
ok(!proxy.ringsTxAllowed([]) && !proxy.ringsTxAllowed(null) && !proxy.ringsTxAllowed([7, { encoding: "base64" }]), "malformed params are refused");
for (const method of ["sendTransaction", "simulateTransaction"]) {
  ok(proxy.ringsRpcCallAllowed({ method, params: send(tx([POOL])) }, "mainnet"), `${method}: a Gloam transaction passes`);
  ok(!proxy.ringsRpcCallAllowed({ method, params: send(tx([SYSTEM])) }, "mainnet"), `${method}: anyone else's is refused`);
}
ok(proxy.ringsRpcCallAllowed({ method: "getSlot", params: [] }, "mainnet"), "reads are unchanged");

// ---------------------------------------------------------------- the route

console.log("The route");
const PUBLIC = "https://api.mainnet-beta.solana.com";
type Seen = { host: "helius" | "public"; methods: string[] };
const realFetch = globalThis.fetch;
const realNow = Date.now;
// one fixed moment, mid-minute, so the per-minute counts never cross a window here
const T = Math.floor(realNow() / 60_000) * 60_000 + 30_000;
Date.now = () => T;

async function post(ip: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: unknown; seen: Seen[] }> {
  const seen: Seen[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const calls = JSON.parse(String(init?.body)) as { id: unknown; method: string }[];
    seen.push({ host: u.startsWith(PUBLIC) ? "public" : "helius", methods: calls.map((c) => c.method) });
    return new Response(JSON.stringify(calls.map((c) => ({ jsonrpc: "2.0", id: c.id, result: "5".repeat(88) }))), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const res = await route.POST(
      new Request("https://gloam.trade/api/solana/rpc", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip, ...headers },
        body: JSON.stringify(body),
      })
    );
    return { status: res.status, json: await res.json(), seen };
  } finally {
    globalThis.fetch = realFetch;
  }
}
const call = (id: number, method: string, params: unknown) => ({ jsonrpc: "2.0", id, method, params });
const sends = (r: { seen: Seen[] }, host: Seen["host"]) => r.seen.filter((s) => s.host === host).reduce((n, s) => n + s.methods.filter((m) => m === "sendTransaction" || m === "simulateTransaction").length, 0);

{
  // The sweep's reproduction: 31 batches of 20 sends of someone else's transaction, no Sec-Fetch-Site (curl, a script).
  const notGloam = Buffer.from("a transfer between two strangers' wallets, nothing to do with Gloam").toString("base64");
  const strangers = tx([SYSTEM]);
  let forwarded = 0;
  let refusedAsNotGloam = 0;
  for (let b = 0; b < 31; b++) {
    const batch = Array.from({ length: 20 }, (_, i) => call(i, "sendTransaction", send(i % 2 ? notGloam : strangers)));
    const r = await post("203.0.113.9", batch);
    forwarded += sends(r, "helius") + sends(r, "public");
    if (r.status === 200) refusedAsNotGloam += (r.json as { error?: { code: number } }[]).filter((x) => x.error?.code === -32602).length;
  }
  ok(forwarded === 0, `31 batches of 20 sends of other transactions: none forwarded (was 600)`);
  ok(refusedAsNotGloam === 600, "each answered -32602 (the SDK reads it as not sent)");
}
{
  const r = await post("203.0.113.10", call(1, "simulateTransaction", send(tx([SYSTEM]))));
  ok(sends(r, "helius") === 0 && (r.json as { error?: { code: number } }).error?.code === -32602, "a simulation of another transaction never reaches Helius");
}
{
  const n = server.RINGS_PROXY_SENDS_PER_IP_PER_MIN;
  const batch = [call(0, "getSlot", []), ...Array.from({ length: 14 }, (_, i) => call(i + 1, "sendTransaction", send(tx([POOL]))))];
  const r = await post("203.0.113.11", batch);
  const replies = r.json as { id: number; result?: string; error?: { code: number } }[];
  ok(sends(r, "helius") === n, `first sends of Gloam transactions: ${n} a minute per IP go to Helius`);
  ok(replies.filter((x) => x.error?.code === -32005).length === 14 - n, "the rest are answered -32005 (rate limited, not sent)");
  ok(replies[0]!.result !== undefined && r.status === 200, "and the read in the same batch is still served");
  const more = await post("203.0.113.11", call(99, "simulateTransaction", send(tx([REGISTRY], 1))));
  ok(sends(more, "helius") === 0 && (more.json as { error?: { code: number } }).error?.code === -32005, "a simulation counts in the same budget");
  const other = await post("203.0.113.12", call(1, "simulateTransaction", send(tx([REGISTRY], 1))));
  ok(sends(other, "helius") === 1, "another IP still simulates a registration");
}
{
  const n = server.RINGS_PROXY_RESENDS_PER_IP_PER_MIN;
  let toPublic = 0;
  let limited = 0;
  for (let b = 0; b < 5; b++) {
    const r = await post("203.0.113.13", Array.from({ length: 20 }, (_, i) => call(i, "sendTransaction", send(tx([POOL]), { skipPreflight: true, maxRetries: 0 }))));
    toPublic += sends(r, "public");
    ok(sends(r, "helius") === 0, `repeat batch ${b + 1}: nothing on Helius`);
    limited += (r.json as { error?: { code: number } }[]).filter((x) => x.error?.code === -32005).length;
  }
  ok(toPublic === n && limited === 100 - n, `repeat sends: ${n} a minute per IP, on a budget of their own`);
  const first = await post("203.0.113.13", call(1, "sendTransaction", send(tx([POOL]))));
  ok(sends(first, "helius") === 1, "a first send is still taken after the repeats are used up");
}

Date.now = realNow;
console.log(`\n${pass} Solana proxy send checks passed`);
process.exit(0);
