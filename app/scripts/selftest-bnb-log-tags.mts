/**
 * Self-test: on BNB Chain the RPC proxy (/api/rpc/56, which reads the server's
 * paid archive RPC) takes a vault log read only between numbered blocks, and
 * the app's own vault reads send numbers.
 *
 * The 17 December sweep found the vault's range cap skipped when a read named
 * a block by tag: earliest..latest, 0x0..latest and 0x0..finalized all went to
 * the archive, the vault's whole history in one call. Now:
 *
 *  - lib/rpcProxyServer bnbLogReadProblem: a vault or memo board read with a
 *    tag at either end is refused as a range a walk splits ("maximum block
 *    range is N"), as a token read already was. A block hash read still passes,
 *    and other networks keep their rules.
 *  - lib/treeSync: the tree's tail read (from a saved copy up to the head) ends
 *    at the head block's number on BNB Chain, and at "latest" elsewhere.
 *
 * The placeholder pool reaches no host: fetch and the chain client are fakes.
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-bnb-log-tags.mts
 */
import assert from "node:assert/strict";

const POOL = "0x89d3042390204f57b8b4F8949D3c2203E4002164";
for (const k of Object.keys(process.env)) if (k.startsWith("NEXT_PUBLIC_BNB_")) delete process.env[k];
for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "GLOAM_RPC_URL_56"]) delete process.env[k];
process.env.NEXT_PUBLIC_BNB_ENABLED = "1";
process.env.NEXT_PUBLIC_BNB_POOL = POOL;
process.env.NEXT_PUBLIC_BNB_DEPLOY_BLOCK = "134300000";
process.env.NEXT_PUBLIC_BNB_LIVE_SINCE = "21 November 2026";

const nets = await import("../src/lib/networks");
const { checkCall } = await import("../src/lib/rpcProxyServer");

let pass = 0;
const ok = (cond: unknown, what: string) => {
  assert.ok(cond, what);
  pass++;
  console.log(`  ok  ${what}`);
};
const hex = (n: bigint) => `0x${n.toString(16)}`;

const bnb = nets.getNetwork("bnb-mainnet");
ok(bnb.chainId === 56 && bnb.logCanary && bnb.pool?.toLowerCase() === POOL.toLowerCase(), "BNB Chain is on, with its pool and the pruned-logs check");

// ---------------------------------------------------------------- the proxy

console.log("The proxy on 56");
const call = (filter: Record<string, unknown>, net = bnb) => checkCall({ jsonrpc: "2.0", id: 1, method: "eth_getLogs", params: [filter] }, net);
const refused = (r: ReturnType<typeof call>) => ("reply" in r ? (r.reply.error?.message ?? "") : null);
const RANGE = new RegExp(`maximum block range is ${bnb.logRange}`);
const vaults = [POOL, ...(bnb.payMemo ? [bnb.payMemo.address] : [])];
for (const address of vaults) {
  const what = address === POOL ? "the vault" : "the memo board";
  for (const [from, to] of [
    ["earliest", "latest"],
    ["0x0", "latest"],
    ["0x0", "finalized"],
    ["0x0", "safe"],
    ["pending", hex(134_300_010n)],
    [hex(134_300_000n), "latest"],
  ]) {
    ok(RANGE.test(refused(call({ address, fromBlock: from, toBlock: to })) ?? ""), `${what} ${from}..${to} is refused as a range a walk splits`);
  }
  ok(RANGE.test(refused(call({ address, fromBlock: hex(134_300_000n) })) ?? ""), `${what} with no toBlock (the node reads that as latest) is refused`);
  ok(RANGE.test(refused(call({ address })) ?? ""), `${what} with no blocks at all is refused`);
  ok(refused(call({ address, fromBlock: hex(134_300_000n), toBlock: hex(134_300_000n + BigInt(bnb.logRange) - 1n) })) === null, `${what} over logRange numbered blocks passes`);
  ok(RANGE.test(refused(call({ address, fromBlock: "0x0", toBlock: hex(0x8000000n) })) ?? ""), `${what} over more numbered blocks is still refused`);
  ok(refused(call({ address, blockHash: `0x${"ab".repeat(32)}` })) === null, `${what} at one block hash passes`);
}
{
  // a token read over a wallet's range needs a wallet in it: an empty topic is a wildcard to the node
  const T = `0x${"dd".repeat(32)}`;
  const wallet = `0x${"0".repeat(24)}${"ab".repeat(20)}`;
  const range = { fromBlock: hex(134_300_000n), toBlock: hex(134_300_000n + BigInt(bnb.logRange) - 1n) };
  const token = bnb.logCanary!.address;
  for (const topics of [[T], [T, null], [T, []], [T, null, []], [T, ""], [T, "0x"], [T, [null]], [T, Array(9).fill(wallet)]])
    ok((refused(call({ address: token, topics, ...range })) ?? "").includes(`maximum block range is ${bnb.logCanary!.blocks}`), `a token read with topics ${JSON.stringify(topics).slice(0, 60)} names no wallet`);
  for (const topics of [[T, wallet], [T, null, wallet], [T, [wallet]]])
    ok(refused(call({ address: token, topics, ...range })) === null, "one that names a wallet passes");
}
{
  const base = nets.getNetwork("base-mainnet");
  ok(refused(call({ address: base.pool, fromBlock: "0x0", toBlock: "latest" }, base)) === null, "other networks keep their rules (no logCanary)");
}

// ---------------------------------------------------------------- the tree's tail read

console.log("The tree's tail read");
const HEAD = 135_000_000n;
const store = new Map<string, string>();
const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
// a page: the tree sync fetches the server's copy only there
const location = { hostname: "gloam.trade", href: "https://gloam.trade/app" };
Object.assign(globalThis, { window: { localStorage, location, addEventListener: () => {}, removeEventListener: () => {} }, localStorage });
const tree = await import("../src/lib/treeSync");
const { root: emptyRoot } = await tree.rootsOfInserts([]);

async function tailRead(net: typeof bnb): Promise<unknown> {
  const pool = net.pool!;
  const reads: { fromBlock?: unknown; toBlock?: unknown }[] = [];
  // the server's copy of the leaf list: empty, a hundred blocks behind the head
  globalThis.fetch = (async (url: string | URL) => {
    assert.ok(String(url).startsWith("/api/vault-leaves"), `only the leaf list is fetched (${String(url)})`);
    return new Response(JSON.stringify({ v: 1, chainId: net.chainId, pool, deployBlock: "0", toBlock: (HEAD - 100n).toString(), items: [], leafCount: 0, at: Date.now() }));
  }) as typeof fetch;
  const client = {
    chain: { id: net.chainId },
    getBlockNumber: async () => HEAD,
    getLogs: async (args: { fromBlock?: unknown; toBlock?: unknown }) => {
      reads.push({ fromBlock: args.fromBlock, toBlock: args.toBlock });
      return [];
    },
    readContract: async (args: { functionName: string }) => {
      if (args.functionName === "currentRoot") return emptyRoot;
      if (args.functionName === "isKnownRoot") return true;
      if (args.functionName === "nextIndex") return 0n;
      throw new Error(args.functionName);
    },
  };
  const synced = await tree.syncShieldTree(client as never, net);
  ok(synced && synced.leafCount === 0, `${net.key}: the tree syncs from the server's copy`);
  ok(reads.length === 1 && reads[0]!.fromBlock === HEAD - 99n, `${net.key}: one tail read, from the block after the copy`);
  return reads[0]!.toBlock;
}
ok((await tailRead(bnb)) === HEAD, "BNB Chain: the tail read ends at the head block's number, which the proxy takes");
ok((await tailRead(nets.getNetwork("base-mainnet"))) === "latest", "Base: the tail read still ends at latest (one call, no head wait)");

console.log(`\n${pass} BNB log tag checks passed`);
process.exit(0);
