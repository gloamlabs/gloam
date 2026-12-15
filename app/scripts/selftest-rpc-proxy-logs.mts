/**
 * Self-test: log reads and gloam.trade's RPC proxy on Robinhood Chain
 * (lib/rpcList, lib/rpcProxyServer), 13 Dec 2026.
 *
 * Between 06:12 and 06:23 UTC one wallet's public history on Robinhood Chain
 * (lib/walletActivity) sent about a hundred eth_getLogs to /api/rpc/4663, 62 of
 * them answered 502, and Vercel's 5xx alert fired. The wallet's other reads
 * stayed on the public RPC, which answered them; the proxy got only log
 * ranges the public RPC had refused. The browser's list asked the proxy after
 * that refusal, and the walk split on the public RPC's own answer whatever the
 * proxy said, so each of those reads was wasted: on the server dRPC's free
 * plan refused the range (HTTP 400, more than 10,000 blocks), then the same
 * public RPC answered, or, batched, failed in a shape viem could not read
 * (UnknownRpcError, a 502 with no code, status or words to say why).
 * Checked here:
 *
 *  - a log range a public RPC refused is thrown for the walk to split without
 *    asking the proxy; any other answer, or a public RPC that fails as a node,
 *    still goes on to the proxy;
 *  - a 4,000,000-block walk that the public RPC takes 100,000 blocks at a time
 *    splits to its size and never asks the proxy (it asked 63 times before);
 *  - the proxy's batched upstream reads a whole-request JSON-RPC error (a rate
 *    limit with HTTP 429, an error with HTTP 200) or a list that leaves a call
 *    out as the node said it: 429 reaches the browser as rate limited (-32005),
 *    an answer with 200 as each call's answer, and the log names the status;
 *  - a range the private RPC refuses with an HTTP 400 (dRPC's free plan) reads
 *    as a range refusal from its own words: no gloam_rpc_private_refused line,
 *    the read goes on to the public RPC, and the private RPC is kept.
 *
 * Nothing reaches any host: fetch is stubbed.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-rpc-proxy-logs.mts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { toHex } from "viem";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};

const env = process.env as Record<string, string | undefined>;
env.NODE_ENV = "test";
env.GLOAM_RATE_LIMIT_KEY = randomBytes(32).toString("hex");
delete env.UPSTASH_REDIS_REST_URL;
delete env.UPSTASH_REDIS_REST_TOKEN;
delete env.GLOAM_RPC_URL_4663;

const ORIGIN = "https://gloam.trade";
const RH = 4663;
const RH_PUBLIC = "https://rpc.mainnet.chain.robinhood.com";
const PRIVATE = "https://private.selftest.invalid/rpc";
const PROXY = `${ORIGIN}/api/rpc/${RH}`;
const TOKEN = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const HEAD = 136_000_000n;

type RpcReq = { jsonrpc: "2.0"; id: number; method: string; params?: unknown[] };
type Reply = { jsonrpc: "2.0"; id: number | string | null; result?: unknown; error?: { code: number; message: string; data?: unknown } };
type Filter = { fromBlock?: string; toBlock?: string };

/**
 * How the public RPC answers a log read, as seen from the browser and the server alike:
 *  - "limit": ranges over 100,000 blocks refused, as Robinhood Chain's RPC refuses a query with several values in a position;
 *  - "other": a JSON-RPC answer that is no range refusal;
 *  - "drop": the host is unreachable (a blocked host, a refused IP).
 */
let publicLogs: "limit" | "other" | "drop" = "limit";
/** How the server's batched request to the public RPC is answered (its whole body), or null to answer each call. */
let publicWhole: { status: number; body: unknown } | null = null;
/** How the private RPC answers a log read, when GLOAM_RPC_URL_4663 is set. */
let privateLogs: "dRPC-400" | "ok" = "dRPC-400";
const asked: string[] = [];
const spans: bigint[] = [];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function answer(r: RpcReq): Reply {
  if (r.method === "eth_chainId") return { jsonrpc: "2.0", id: r.id, result: toHex(RH) };
  if (r.method === "eth_blockNumber") return { jsonrpc: "2.0", id: r.id, result: toHex(HEAD) };
  if (r.method !== "eth_getLogs") return { jsonrpc: "2.0", id: r.id, result: toHex(5) };
  const f = (r.params?.[0] ?? {}) as Filter;
  const span = BigInt(f.toBlock!) - BigInt(f.fromBlock!) + 1n;
  if (publicLogs === "other") return { jsonrpc: "2.0", id: r.id, error: { code: -32000, message: "header not found" } };
  if (span > 100_000n) {
    return {
      jsonrpc: "2.0",
      id: r.id,
      error: { code: -32602, message: `query spans ${span} blocks, but only 100000 are allowed for this request; narrow the block range, or send one value per position` },
    };
  }
  spans.push(span);
  return { jsonrpc: "2.0", id: r.id, result: [] };
}

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = (typeof input === "string" ? input : input instanceof URL ? input.href : input.url).replace(/\/$/, "");
  const body = JSON.parse(String(init?.body)) as RpcReq | RpcReq[];
  const list = Array.isArray(body) ? body : [body];
  if (url === PROXY) {
    asked.push(...list.map((r) => `proxy:${r.method}`));
    return route.POST(new Request(url, { method: "POST", headers: init?.headers, body: init?.body }), { params: Promise.resolve({ chainId: String(RH) }) });
  }
  if (url === RH_PUBLIC) {
    // the server batches its reads here (BATCH_UPSTREAM); the browser's history client does not
    const side = Array.isArray(body) ? "server-public" : "public";
    asked.push(...list.map((r) => `${side}:${r.method}`));
    if (publicLogs === "drop" && side === "public") throw new TypeError("fetch failed");
    if (publicWhole && side === "server-public" && list.some((r) => r.method === "eth_getLogs")) return json(publicWhole.status, publicWhole.body);
    const out = list.map(answer);
    return json(200, Array.isArray(body) ? out : out[0]);
  }
  if (url === PRIVATE.replace(/\/$/, "")) {
    asked.push(...list.map((r) => `private:${r.method}`));
    if (privateLogs === "dRPC-400" && list.some((r) => r.method === "eth_getLogs")) {
      // dRPC's keyed endpoint: an HTTP 400 that is not a JSON-RPC answer
      return json(400, { message: "ranges over 10000 blocks are not supported on free plan", code: 35 });
    }
    const out = list.map((r) => (r.method === "eth_getLogs" ? { jsonrpc: "2.0", id: r.id, result: [] } : answer(r)));
    return json(200, Array.isArray(body) ? out : out[0]);
  }
  throw new Error(`selftest-rpc-proxy-logs: no network calls allowed (${url})`);
}) as typeof fetch;

// the fetch stub above reaches the route only once a test runs, after this import
const route = await import("../src/app/api/rpc/[chainId]/route");
const proxyLib = await import("../src/lib/rpcProxyServer");
const { rpcListTransport, isResting, resetRpcRest } = await import("../src/lib/rpcList");
const { resetRpcChecks } = await import("../src/lib/serverRpc");
const { getLogsSafe } = await import("../src/lib/logRange");
const { getNetwork } = await import("../src/lib/networks");

/** Every warning line, so a check can say which were written. */
const warned: string[] = [];
const warn = console.warn;
console.warn = (...args: unknown[]) => {
  warned.push(args.map(String).join(" "));
};

let n = 0;
async function ok(name: string, fn: () => Promise<void> | void) {
  asked.length = 0;
  spans.length = 0;
  warned.length = 0;
  publicLogs = "limit";
  publicWhole = null;
  privateLogs = "dRPC-400";
  resetRpcRest();
  resetRpcChecks();
  proxyLib.setUpstreamForTest(RH, null);
  await fn();
  n++;
  warn(`ok  ${name}`);
}

let ipSeq = 0;
function post(body: unknown) {
  return route.POST(
    new Request(PROXY, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${++ipSeq % 250}` },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ chainId: String(RH) }) },
  );
}
const logsCall = (id: number, from: bigint, to: bigint) => ({
  jsonrpc: "2.0",
  id,
  method: "eth_getLogs",
  params: [{ address: TOKEN, fromBlock: toHex(from), toBlock: toHex(to) }],
});

// The browser's list for the wallet history: the public RPC, then the proxy (lib/walletActivity's client).
const browserList = () => rpcListTransport([RH_PUBLIC], { timeout: 1_000, retryCount: 4, retryDelay: 1 }, { proxy: PROXY })({});
const wide = { address: TOKEN, fromBlock: toHex(HEAD - 4_000_000n), toBlock: toHex(HEAD - 21n) };

// ------------------------------------------------------------------ the browser's list

await ok("a log range the public RPC refused is thrown for the walk to split; the proxy is not asked", async () => {
  const tr = browserList();
  await assert.rejects(tr.request({ method: "eth_getLogs", params: [wide] }), (e: Error & { code?: number; details?: string }) => {
    assert.equal(e.code, -32602);
    assert.match(String(e.details), /only 100000 are allowed/, "the public RPC's own words, which the walk splits on");
    return true;
  });
  assert.deepEqual(asked, ["public:eth_getLogs"], "no proxy round trip for a range the public RPC refused");
  assert.equal(isResting(RH_PUBLIC), false, "an answer about the range does not rest the public RPC");
});

await ok("any other answer from the public RPC, or a public RPC that fails as a node, still goes on to the proxy", async () => {
  proxyLib.setUpstreamForTest(RH, (async () => []) as never);
  publicLogs = "other";
  const tr = browserList();
  assert.deepEqual(await tr.request({ method: "eth_getLogs", params: [wide] }), [], "the proxy served what the public RPC would not");
  assert.deepEqual(asked, ["public:eth_getLogs", "proxy:eth_getLogs"]);
  asked.length = 0;
  publicLogs = "drop";
  assert.deepEqual(await tr.request({ method: "eth_getLogs", params: [wide] }), []);
  assert.deepEqual(asked, ["public:eth_getLogs", "proxy:eth_getLogs"], "a blocked public RPC: the proxy is the way through");
  assert.equal(isResting(RH_PUBLIC), true);
});

await ok("a 4,000,000-block walk the public RPC takes 100,000 blocks at a time splits to its size and never asks the proxy", async () => {
  const tr = browserList();
  const to = HEAD - 21n;
  const from = to - 4_000_000n + 1n;
  const logs = await getLogsSafe(
    (a, b) => tr.request({ method: "eth_getLogs", params: [{ address: TOKEN, fromBlock: toHex(a), toBlock: toHex(b) }] }) as Promise<unknown[]>,
    from,
    to,
  );
  assert.deepEqual(logs, []);
  assert.equal(spans.reduce((s, x) => s + x, 0n), 4_000_000n, "every block read once");
  assert.ok(spans.every((s) => s <= 100_000n));
  assert.equal(asked.filter((a) => a.startsWith("proxy:")).length, 0, "it asked the proxy once per refusal before: 63 times");
  assert.equal(asked.filter((a) => a === "public:eth_getLogs").length, 127, "63 refusals and 64 reads, each asked once");
});

// ------------------------------------------------------------------ the proxy's batched upstream

await ok("the upstream rate limits the whole batch (HTTP 429, one JSON-RPC error): the browser hears rate limited, the log says 429", async () => {
  publicWhole = { status: 429, body: { jsonrpc: "2.0", id: null, error: { code: -32016, message: "over rate limit" } } };
  const res = await post(logsCall(1, HEAD - 50_000n, HEAD - 21n));
  assert.equal(res.status, 502, "no call got an answer from any node");
  const reply = (await res.json()) as Reply;
  assert.deepEqual(reply.error, { code: -32005, message: "Upstream RPC is rate limited" }, "a busy node, not a dead one: the browser rests the proxy and a walk waits");
  const line = warned.find((w) => w.startsWith("gloam_rpc_proxy_upstream"));
  assert.ok(line, warned.join("\n"));
  assert.match(line, /"error":"HttpRequestError"/, "not UnknownRpcError");
  assert.match(line, /"status":429/);
});

await ok("a whole-batch JSON-RPC error with HTTP 200 is each call's answer; a list that leaves a call out is a failed node", async () => {
  publicWhole = { status: 200, body: { jsonrpc: "2.0", id: null, error: { code: -32000, message: "upstream busy, try again" } } };
  const res = await post([logsCall(1, HEAD - 50_000n, HEAD - 21n), logsCall(2, HEAD - 90_000n, HEAD - 50_001n)]);
  assert.equal(res.status, 200, "the node answered");
  const replies = (await res.json()) as Reply[];
  assert.deepEqual(
    replies.map((r) => [r.id, r.error?.code, r.error?.message]),
    [
      [1, -32000, "upstream busy, try again"],
      [2, -32000, "upstream busy, try again"],
    ],
  );
  assert.equal(warned.filter((w) => w.startsWith("gloam_rpc_proxy_upstream")).length, 0);
  warned.length = 0;
  publicWhole = { status: 200, body: [] };
  const empty = await post(logsCall(3, HEAD - 50_000n, HEAD - 21n));
  assert.equal(empty.status, 502);
  assert.equal(((await empty.json()) as Reply).error?.code, -32603);
  const line = warned.find((w) => w.startsWith("gloam_rpc_proxy_upstream"));
  assert.match(String(line), /"error":"HttpRequestError","status":200/);
});

await ok("a full batch answer passes as it came, one upstream request for the batch", async () => {
  const res = await post([logsCall(1, HEAD - 50_000n, HEAD - 21n), { jsonrpc: "2.0", id: 2, method: "eth_blockNumber", params: [] }, logsCall(3, HEAD - 4_000_000n, HEAD - 21n)]);
  assert.equal(res.status, 200);
  const replies = (await res.json()) as Reply[];
  assert.deepEqual(replies[0]!.result, []);
  assert.equal(replies[1]!.result, toHex(HEAD));
  assert.equal(replies[2]!.error?.code, -32602, "a range refusal keeps its code and words for the walk");
  assert.match(String(replies[2]!.error?.message), /only 100000 are allowed/);
  assert.equal(asked.filter((a) => a.startsWith("server-public:")).length, 3, "the three calls in one request");
});

await ok("a range the private RPC refuses with an HTTP 400 (dRPC's free plan) goes to the public RPC, unlogged, and the private RPC is kept", async () => {
  env.GLOAM_RPC_URL_4663 = PRIVATE;
  try {
    proxyLib.setUpstreamForTest(RH, null);
    const res = await post(logsCall(1, HEAD - 4_000_000n, HEAD - 4_000_000n + 99_999n));
    assert.equal(res.status, 200);
    assert.deepEqual(((await res.json()) as Reply).result, [], "the public RPC answered");
    assert.ok(asked.includes("private:eth_getLogs") && asked.includes("server-public:eth_getLogs"), asked.join(","));
    assert.equal(asked.filter((a) => a === "private:eth_getLogs").length, 1, "a range refusal is not retried");
    assert.deepEqual(warned.filter((w) => w.startsWith("gloam_rpc_")), [], "a refused range is no refusal to log, and no failed node");
    asked.length = 0;
    const next = await post({ jsonrpc: "2.0", id: 2, method: "eth_blockNumber", params: [] });
    assert.equal(((await next.json()) as Reply).result, toHex(HEAD));
    assert.deepEqual(asked, ["private:eth_blockNumber"], "the next call still goes to the private RPC");
    // a range it serves stays there
    privateLogs = "ok";
    asked.length = 0;
    await post(logsCall(3, HEAD - 5_000n, HEAD - 21n));
    assert.deepEqual(asked, ["private:eth_getLogs"]);
  } finally {
    delete env.GLOAM_RPC_URL_4663;
    proxyLib.setUpstreamForTest(RH, null);
  }
});

await ok("the wallet history's client is the list above: the public RPC, then the proxy (lib/walletActivity)", async () => {
  const { readFileSync } = await import("node:fs");
  const activity = readFileSync(new URL("../src/lib/walletActivity.ts", import.meta.url), "utf8");
  assert.ok(activity.includes("clientFor(n, { proxyFallback: true })"));
  assert.deepEqual(getNetwork("robinhood-mainnet").chain.rpcUrls.default.http, [RH_PUBLIC]);
});

console.warn = warn;
console.log(`\nrpc-proxy-logs: ${n} checks passed`);
