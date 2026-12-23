/**
 * Self-test: a history too long to read in one request is read in parts over
 * several (lib/walkInParts), as the server's copies do it (lib/leafIndexServer
 * behind /api/vault-leaves, lib/vaultHistoryServer behind /api/vault-history).
 * BNB Chain's original vault is the case: about 5 million blocks, read 50,000
 * at a time, did not fit in the routes' 60 s, so nothing was kept and every
 * request started again from the deploy block (13 December 2026).
 *
 * Covers:
 *  - the walk alone: it stops at its deadline and says how far it got; it keeps
 *    each part below the reorg margin and never the last one; carrying on from
 *    what it kept gives the same answer as one walk; a keep that fails does not
 *    stop it
 *  - the server's leaf list on a stand-in chain with a short time limit: the
 *    first requests answer "warming" (503 with Retry-After from the route),
 *    each carries on from where the last stopped, no block is read twice, and
 *    the list it ends with is the chain's
 *  - the vault history the same way, with a deposit missed on the first pass:
 *    the gap shows a few parts later, what was kept is dropped (else every
 *    request would carry on into the same gap and never finish), it reads again
 *    from the deploy block and ends with the chain's history and the board's
 *    messages
 *  - a copy past STALE_OK_MS: the request waits a moment for the refresh, then
 *    gets the old copy while the refresh finishes after the response; a refresh
 *    that fails still answers with the old copy
 * No network: fetch is a stand-in chain.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-walk-in-parts.mts
 */
import assert from "node:assert/strict";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  multicall3Abi,
  parseAbi,
  toHex,
  type Address,
  type Hex,
} from "viem";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.NEXT_PUBLIC_PQ_VAULTS;
for (const k of Object.keys(process.env)) if (k.startsWith("GLOAM_RPC_URL_")) delete process.env[k];

const { walkInParts, WalkUnfinishedError, WALK_PACE } = await import("../src/lib/walkInParts");
const nets = await import("../src/lib/networks");
const { decodeInserts, numberInserts, walkTuning } = await import("../src/lib/leafIndex");
const history = await import("../src/lib/vaultHistory");
const leafServer = await import("../src/lib/leafIndexServer");
const historyServer = await import("../src/lib/vaultHistoryServer");
const { NextRequest } = await import("next/server");
const leavesRoute = await import("../src/app/api/vault-leaves/route");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lc = (s: string) => s.toLowerCase();
const normal = (x: unknown) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

/* ------------------------------------------------------------ the walk alone */

/** A walk over [0, to] whose "chain" is the block numbers themselves, on a clock moved by each read. */
function counting(opts: { to: bigint; part: bigint; keepBelow: bigint; budget: number; failKeep?: boolean }) {
  let clock = 0;
  const reads: [bigint, bigint][] = [];
  const kept: bigint[] = [];
  const run = (start: { toBlock: bigint; data: bigint[] }) =>
    walkInParts<bigint[]>({
      start,
      to: opts.to,
      partBlocks: opts.part,
      deadline: clock + opts.budget,
      keepBelow: opts.keepBelow,
      now: () => clock,
      read: async (from, to) => {
        reads.push([from, to]);
        clock += 10;
        const out: bigint[] = [];
        for (let b = from; b <= to; b++) if (b % 7n === 0n) out.push(b);
        return out;
      },
      add: (before, from, part) => [...before.filter((b) => b < from), ...part],
      keep: async (p) => {
        if (opts.failKeep) throw new Error("store down");
        kept.push(p.toBlock);
        last = p;
      },
    });
  let last: { toBlock: bigint; data: bigint[] } | null = null;
  return { run, reads, kept, lastKept: () => last };
}
const every7 = (to: bigint) => {
  const out: bigint[] = [];
  for (let b = 0n; b <= to; b++) if (b % 7n === 0n) out.push(b);
  return out;
};

await test("the walk stops at its deadline, keeps each part below the margin, and carries on to the same answer", async () => {
  const w = counting({ to: 999n, part: 100n, keepBelow: 999n - 64n, budget: 35 });
  const err = await w.run({ toBlock: -1n, data: [] }).then(
    () => null,
    (e: unknown) => e,
  );
  assert.ok(err instanceof WalkUnfinishedError, "stopped with WalkUnfinishedError");
  assert.equal((err as InstanceType<typeof WalkUnfinishedError>).reached, 399n, "four parts read (the clock passed the deadline after the fourth)");
  assert.equal((err as InstanceType<typeof WalkUnfinishedError>).target, 999n);
  assert.deepEqual(w.kept, [99n, 199n, 299n, 399n], "each part kept as it was read");
  // carry on from what was kept, as the next request does
  let at = w.lastKept()!;
  let got: bigint[] | null = null;
  for (let i = 0; i < 5 && !got; i++) {
    try {
      got = await w.run(at);
    } catch (e) {
      assert.ok(e instanceof WalkUnfinishedError);
      at = w.lastKept()!;
    }
  }
  assert.deepEqual(got, every7(999n), "the same answer as one walk");
  const starts = w.reads.map(([f]) => f);
  assert.deepEqual(starts, [...new Set(starts)], "no part read twice");
  assert.ok(!w.kept.includes(999n), "the last part is never kept (the copy itself is)");
  assert.ok(w.kept.every((b) => b <= 999n - 64n), "nothing kept inside the reorg margin");
});

await test("a part is never longer than asked, the last one ends at the head, and nothing is read past it", async () => {
  const w = counting({ to: 250n, part: 100n, keepBelow: 0n, budget: 1_000 });
  const got = await w.run({ toBlock: 9n, data: every7(9n) });
  assert.deepEqual(w.reads, [
    [10n, 109n],
    [110n, 209n],
    [210n, 250n],
  ]);
  assert.deepEqual(got, every7(250n));
  assert.deepEqual(w.kept, [], "nothing kept above keepBelow");
});

await test("a walk already at the head reads nothing; a keep that fails does not stop the walk; a zero part is refused", async () => {
  const done = counting({ to: 50n, part: 10n, keepBelow: 50n, budget: 1_000 });
  assert.deepEqual(await done.run({ toBlock: 50n, data: [7n] }), [7n]);
  assert.equal(done.reads.length, 0);
  const failing = counting({ to: 99n, part: 10n, keepBelow: 99n, budget: 1_000, failKeep: true });
  assert.deepEqual(await failing.run({ toBlock: -1n, data: [] }), every7(99n));
  await assert.rejects(counting({ to: 9n, part: 0n, keepBelow: 0n, budget: 1 }).run({ toBlock: -1n, data: [] }), /at least one block/);
});

/* ------------------------------------------------------------ a stand-in chain */

const NET = nets.getNetwork("robinhood-mainnet");
assert.ok(NET.pool && NET.deployBlock != null && NET.payMemo, "Robinhood Chain mainnet has a vault and a board");
const POOL = NET.pool as Address;
const BOARD = NET.payMemo.address as Address;
const DEPLOY = NET.deployBlock;
const SPAN = walkTuning(NET.chainId, NET.logRange).span;
const BOARD_FROM = history.boardFloor(NET, NET.payMemo)!;

const POOL_ABI = parseAbi([
  "event Shielded(bytes32 indexed commitment, address indexed asset, uint256 amount, uint256 leafIndex, address indexed from)",
  "event Transferred(bytes32 indexed nullifier, bytes32[2] newCommitments)",
  "event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)",
  "function nextIndex() view returns (uint256)",
]);
const MEMO_ABI = parseAbi(["event PaymentMemo(bytes32 indexed paymentCommitment, bytes memo)"]);
const USDG = "0x5fc5360d0400a0fd4f2af552d1bd8a1d9a6f8f4a" as Address;
const ALICE = "0x1111111111111111111111111111111111111111" as Address;

type Log = { address: Address; topics: Hex[]; data: Hex; blockNumber: bigint; transactionHash: Hex; logIndex: number; leaves: number };
let n = 0;
const word = () => toHex(++n, { size: 32 });
const logs: Log[] = [];
let head = DEPLOY;
let leaves = 0;

/** A block `gap` past the head with a deposit, every other one a private send with a message, every third a cash out. */
function grow(blocks: number, gap: bigint) {
  for (let i = 0; i < blocks; i++) {
    head += gap;
    const tx = word();
    let li = 0;
    const push = (address: Address, topics: Hex[], data: Hex, added: number) => {
      leaves += added;
      logs.push({ address, topics, data, blockNumber: head, transactionHash: tx, logIndex: li++, leaves });
    };
    const c = word();
    push(
      POOL,
      encodeEventTopics({ abi: POOL_ABI, eventName: "Shielded", args: { commitment: c, asset: USDG, from: ALICE } }) as Hex[],
      encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [BigInt(1000 + i), BigInt(leaves)]),
      1,
    );
    if (i % 2) {
      const pair = [word(), word()] as [Hex, Hex];
      push(POOL, encodeEventTopics({ abi: POOL_ABI, eventName: "Transferred", args: { nullifier: word() } }) as Hex[], encodeAbiParameters([{ type: "bytes32[2]" }], [pair]), 2);
      if (head >= BOARD_FROM) {
        const memo = toHex(new TextEncoder().encode(`gloam2t.stand-in-${i}`));
        push(BOARD, encodeEventTopics({ abi: MEMO_ABI, eventName: "PaymentMemo", args: { paymentCommitment: pair[0] } }) as Hex[], encodeAbiParameters([{ type: "bytes" }], [memo]), 0);
      }
    }
    if (i % 3 === 2) {
      push(POOL, encodeEventTopics({ abi: POOL_ABI, eventName: "Unshielded", args: { nullifier: word(), asset: USDG, to: ALICE } }) as Hex[], encodeAbiParameters([{ type: "uint256" }], [7n]), 0);
    }
  }
}
const countAt = (block: bigint) => logs.filter((l) => l.blockNumber <= block).reduce((m, l) => Math.max(m, l.leaves), 0);
const asViem = (address: Address) =>
  logs.filter((l) => lc(l.address) === lc(address)).map((l) => ({ ...l, removed: false, blockHash: null, transactionIndex: 0 })) as never;

/** Wait this long before answering each log read (a slow RPC). */
let readDelay = 15;
/** Miss this log the next time a read covers it. */
let dropOnce: Log | null = null;
/** Fail every call while true (an RPC that is down). */
let down = false;
const reads: { address: string; from: bigint; to: bigint }[] = [];

function call(to: string, data: Hex, block: bigint): Hex {
  if (lc(to) !== lc(POOL)) throw new Error("execution reverted");
  decodeFunctionData({ abi: POOL_ABI, data });
  return encodeFunctionResult({ abi: POOL_ABI, functionName: "nextIndex", result: BigInt(countAt(block)) });
}
async function answer(method: string, params: unknown[]): Promise<unknown> {
  if (method === "eth_chainId") return toHex(NET.chainId);
  if (method === "eth_blockNumber") return toHex(head);
  if (method === "eth_getLogs") {
    const f = params[0] as { address: string; fromBlock: Hex; toBlock: Hex };
    const from = BigInt(f.fromBlock);
    const to = BigInt(f.toBlock);
    if (to > head) throw new Error("block range extends beyond current head block");
    reads.push({ address: lc(f.address), from, to });
    await sleep(readDelay);
    return logs
      .filter((l) => lc(l.address) === lc(f.address) && l.blockNumber >= from && l.blockNumber <= to)
      .filter((l) => {
        if (l !== dropOnce) return true;
        dropOnce = null;
        return false;
      })
      .map((l) => ({
        address: l.address,
        topics: l.topics,
        data: l.data,
        blockNumber: toHex(l.blockNumber),
        transactionHash: l.transactionHash,
        logIndex: toHex(l.logIndex),
        blockHash: toHex(l.blockNumber, { size: 32 }),
        transactionIndex: "0x0",
        removed: false,
      }));
  }
  if (method === "eth_call") {
    const [{ to, data }, tag] = params as [{ to: string; data: Hex }, Hex | "latest" | undefined];
    const block = tag === undefined || tag === "latest" ? head : BigInt(tag);
    if (lc(to) === lc("0xca11bde05977b3631167028862be2a173976ca11")) {
      const { args } = decodeFunctionData({ abi: multicall3Abi, data });
      const calls = args[0] as readonly { target: Address; callData: Hex }[];
      return encodeFunctionResult({
        abi: multicall3Abi,
        functionName: "aggregate3",
        result: calls.map((c) => ({ success: true, returnData: call(c.target, c.callData, block) })),
      });
    }
    return call(to, data, block);
  }
  throw new Error(`method not found: ${method}`);
}
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!/^https:\/\//.test(url)) throw new Error(`selftest-walk-in-parts: no network calls allowed (${url})`);
  if (down) return new Response("upstream down", { status: 500 });
  const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] } | { id: number; method: string; params: unknown[] }[];
  const one = async (b: { id: number; method: string; params: unknown[] }) => {
    try {
      return { jsonrpc: "2.0", id: b.id, result: await answer(b.method, b.params ?? []) };
    } catch (e) {
      return { jsonrpc: "2.0", id: b.id, error: { code: -32000, message: (e as Error).message } };
    }
  };
  const out = Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body);
  return new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

// a long history: about 24 log reads at this network's own range
grow(24, SPAN - 3n);
// short parts and a short time limit, so a walk takes several requests
WALK_PACE.partReads = 1n;
WALK_PACE.budgetMs = 60;
WALK_PACE.staleWaitMs = 40;

/** Ask until the copy is there: the errors met on the way, and the copy. */
async function untilDone<T>(get: () => Promise<T>, max = 40) {
  const unfinished: InstanceType<typeof WalkUnfinishedError>[] = [];
  for (let i = 0; i < max; i++) {
    try {
      return { copy: await get(), unfinished };
    } catch (e) {
      if (!(e instanceof WalkUnfinishedError)) throw e;
      unfinished.push(e);
    }
  }
  throw new Error("the walk never finished");
}
/** No block read twice for `address`. */
function readOnce(address: string) {
  const mine = reads.filter((r) => r.address === lc(address)).sort((a, b) => (a.from < b.from ? -1 : 1));
  for (let i = 1; i < mine.length; i++) assert.ok(mine[i]!.from > mine[i - 1]!.to, `blocks ${mine[i]!.from}..${mine[i - 1]!.to} of ${address} read twice`);
  return mine;
}

/* ------------------------------------------------------------ the leaf list */

await test("the leaf list: warming at first, each request carries on, no block read twice, and the list is the chain's", async () => {
  reads.length = 0;
  // the route answers 503 warming while the walk is unfinished
  const res = await leavesRoute.GET(new NextRequest("https://www.gloam.trade/api/vault-leaves?network=robinhood-mainnet"));
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: "warming" });
  assert.equal(res.headers.get("retry-after"), "15");
  assert.equal(res.headers.get("cache-control"), "no-store", "a warming answer is never cached");
  const { copy, unfinished } = await untilDone(() => leafServer.getLeafSnapshot("robinhood-mainnet", () => undefined));
  assert.ok(unfinished.length >= 2, `it took several requests (${unfinished.length + 2})`);
  for (let i = 1; i < unfinished.length; i++) assert.ok(unfinished[i]!.reached > unfinished[i - 1]!.reached, "each request got further");
  assert.ok(copy);
  assert.equal(copy.toBlock, head.toString());
  assert.equal(copy.leafCount, leaves, "the pool's count");
  assert.deepEqual(normal(copy.items), normal(numberInserts(decodeInserts(asViem(POOL)))), "the chain's leaf list");
  const mine = readOnce(POOL);
  assert.equal(mine[0]!.from, DEPLOY, "from the deploy block");
  assert.equal(mine[mine.length - 1]!.to, head, "to the head");
});

await test("a copy past STALE_OK_MS: a moment's wait, then the old copy while the refresh finishes after the response", async () => {
  const before = await leafServer.getLeafSnapshot("robinhood-mainnet", () => undefined);
  const oldHead = head;
  grow(3, 50n);
  const realNow = Date.now;
  Date.now = () => realNow() + 6 * 60_000; // past STALE_OK_MS (5 minutes)
  try {
    readDelay = 400; // the refresh takes longer than the wait
    const tasks: Promise<void>[] = [];
    const t0 = realNow();
    const stale = await leafServer.getLeafSnapshot("robinhood-mainnet", (t) => void tasks.push(t()));
    const waited = realNow() - t0;
    assert.equal(stale!.toBlock, oldHead.toString(), "the old copy");
    assert.deepEqual(normal(stale), normal(before));
    assert.ok(waited < 300, `answered after the short wait, not the refresh (${waited} ms)`);
    assert.equal(tasks.length, 1, "the refresh goes on after the response");
    await Promise.all(tasks);
    readDelay = 15;
    const fresh = await leafServer.getLeafSnapshot("robinhood-mainnet", () => undefined);
    assert.equal(fresh!.toBlock, head.toString(), "then the refreshed copy");
    assert.equal(fresh!.leafCount, leaves);
    // a refresh that fails: the old copy, no error
    Date.now = () => realNow() + 12 * 60_000;
    grow(1, 5n);
    down = true;
    const still = await leafServer.getLeafSnapshot("robinhood-mainnet", () => undefined);
    down = false;
    assert.equal(still!.toBlock, fresh!.toBlock, "the old copy when the chain cannot be read");
  } finally {
    Date.now = realNow;
    readDelay = 15;
    down = false;
  }
});

/* ------------------------------------------------------------ the vault history */

await test("the history: carried on over several requests, read again from the deploy block when it doesn't add up, then the chain's", async () => {
  reads.length = 0;
  // the first pass misses a deposit from early on: its count will be off at the end
  dropOnce = logs.find((l) => lc(l.address) === lc(POOL) && l.topics.length === 4 && l.blockNumber > DEPLOY + SPAN)!;
  assert.ok(dropOnce);
  const { copy, unfinished } = await untilDone(() => historyServer.getVaultHistory("robinhood-mainnet", () => undefined));
  assert.equal(dropOnce, null, "the log was missed once");
  assert.ok(unfinished.length >= 3, `it took several requests (${unfinished.length + 1})`);
  const fromDeploy = reads.filter((r) => r.address === lc(POOL) && r.from === DEPLOY).length;
  assert.equal(fromDeploy, 2, "read from the deploy block twice: the first pass, and again once it didn't add up");
  assert.ok(copy);
  assert.equal(copy.toBlock, head.toString());
  assert.equal(copy.leafCount, leaves, "the pool's count");
  const truth = history.numberHistory(history.decodeHistory(asViem(POOL)))!;
  assert.deepEqual(normal(copy.events), normal(truth), "the chain's history");
  const memos = history.decodeMemos(asViem(BOARD), NET.payMemo!.emitsPoster ?? false);
  assert.ok(memos.length >= 5, "the board has messages here");
  assert.deepEqual(normal(copy.memos), normal(memos), "the board's messages");
  const parsed = history.parseVaultHistory(normal(copy), { chainId: NET.chainId, pool: POOL, board: BOARD, boardFrom: BOARD_FROM });
  assert.ok(parsed, "a copy the browser accepts");
});

console.log(`selftest-walk-in-parts: ${passed} passed`);
process.exit(0);
