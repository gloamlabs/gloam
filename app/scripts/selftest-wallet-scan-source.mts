/**
 * Self-test: where a wallet-notes rebuild gets the vault's history
 * (lib/walletScanSource, lib/vaultHistory, lib/vaultHistoryServer behind
 * /api/vault-history, and lib/leafIndex walkLogsPaced).
 *
 * The browser's read client (lib/rhClient over lib/readTransport) and the
 * server's (lib/serverRpc) both run as in the app, against a stand-in chain
 * answered at the fetch level, so every read goes through the real transports.
 * Covers:
 *  - the server's copy: built from the chain, deposits at their own leaf index,
 *    the count checked against the pool's, refreshed from a short overlap, and
 *    read whole again when a refresh doesn't add up
 *  - the kept copy is used when it checks out: one request to the server, which
 *    names only the network, and the chain read only after the copy's last block,
 *    giving the same history as a walk from the deploy block
 *  - a missing copy (404, 503, a dropped request, not JSON) or a wrong one
 *    (another pool, a changed or missing note) falls back to the walk here;
 *    spends are taken from the copy as it stands, and no request to the chain
 *    names a note the scan found (lib/vaultState checks them in the browser)
 *  - a rate limit slows a walk and it finishes; reads in flight stay bounded and
 *    drop to one after a rate limit; only a rate limit that never ends fails it;
 *    a rate limit on the pool's views (the root checks) waits too, and is never
 *    taken for a copy that doesn't check out
 *  - progress: the copy, blocks read up to all of them, the check, the notes
 *  - the same path on every mainnet and testnet with a vault (BNB Chain's server
 *    copy needs GLOAM_RPC_URL_56: without it the server says so and the browser
 *    walks, as selftest-wallet-notes covers)
 * No network.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-wallet-scan-source.mts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import "./browser-shim.mjs";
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
  type PublicClient,
} from "viem";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.NEXT_PUBLIC_PQ_VAULTS;
// BNB Chain on, for its server copy's refusal without GLOAM_RPC_URL_56
process.env.NEXT_PUBLIC_BNB_ENABLED = "1";
process.env.NEXT_PUBLIC_BNB_POOL = "0x89d3042390204f57b8b4F8949D3c2203E4002164";
process.env.NEXT_PUBLIC_BNB_DEPLOY_BLOCK = "134431196";
process.env.NEXT_PUBLIC_BNB_LIVE_SINCE = "19 November 2026";
for (const k of Object.keys(process.env)) if (k.startsWith("GLOAM_RPC_URL_")) delete process.env[k];
process.env.NEXT_PUBLIC_SHOW_TESTNETS = "1";

const win = globalThis.window as unknown as Record<string, unknown>;
win.setTimeout = setTimeout;
win.clearTimeout = clearTimeout;

const sdk = createRequire(import.meta.url)("@gloamtrade/sdk") as typeof import("@gloamtrade/sdk");
const nets = await import("../src/lib/networks");
const { publicClientFor } = await import("../src/lib/rhClient");
const { walkLogsPaced, walkTuning, isRateLimitError } = await import("../src/lib/leafIndex");
const history = await import("../src/lib/vaultHistory");
const source = await import("../src/lib/walletScanSource");
const server = await import("../src/lib/vaultHistoryServer");
const { rebuildProgressText } = await import("../src/lib/walletNotes");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lc = (s: string) => s.toLowerCase();

/* ------------------------------------------------------------ a stand-in chain */

const POOL_ABI = parseAbi([
  "event Shielded(bytes32 indexed commitment, address indexed asset, uint256 amount, uint256 leafIndex, address indexed from)",
  "event Transferred(bytes32 indexed nullifier, bytes32[2] newCommitments)",
  "event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)",
]);
const MEMO_ABI = parseAbi(["event PaymentMemo(bytes32 indexed paymentCommitment, bytes memo)"]);
const MEMO_ABI_WITH_POSTER = parseAbi(["event PaymentMemo(bytes32 indexed paymentCommitment, address indexed poster, bytes memo)"]);
const VIEW_ABI = parseAbi([
  "function currentRoot() view returns (bytes32)",
  "function nextIndex() view returns (uint256)",
  "function isKnownRoot(bytes32 root) view returns (bool)",
  "function isSpent(bytes32 nullifier) view returns (bool)",
]);
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const USDC = "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d" as Address;
const ALICE = "0x1111111111111111111111111111111111111111" as Address;
const BOB = "0x2222222222222222222222222222222222222222" as Address;

type Log = { address: Address; topics: Hex[]; data: Hex; blockNumber: bigint; transactionHash: Hex; logIndex: number };
const rand32 = () => toHex(crypto.getRandomValues(new Uint8Array(32))) as Hex;
const field = async () => sdk.fieldToHex(await sdk.randomSecretField()) as Hex;

class Chain {
  logs: Log[] = [];
  head: bigint;
  tree = new sdk.IncrementalMerkleTreePoseidon();
  /** The root and leaf count after each block that inserted. */
  roots: { block: bigint; root: Hex; count: number }[] = [];
  spent = new Map<string, bigint>();
  private li = 0;
  private tx: Hex = rand32();
  constructor(
    readonly chainId: number,
    readonly pool: Address,
    readonly board: Address | null,
    start: bigint,
    /** The first testnet board also indexed the poster. */
    readonly emitsPoster = false,
  ) {
    this.head = start;
  }
  async init() {
    await this.tree.init();
    this.roots.push({ block: 0n, root: sdk.fieldToHex(this.tree.currentRoot) as Hex, count: 0 });
    return this;
  }
  /** Move to a new block `gap` past the head; what follows lands in it. */
  next(gap = 1n) {
    this.head += gap;
    this.li = 0;
    this.tx = rand32();
  }
  private push(address: Address, topics: Hex[], data: Hex) {
    this.logs.push({ address, topics, data, blockNumber: this.head, transactionHash: this.tx, logIndex: this.li++ });
  }
  private async insert(c: Hex) {
    await this.tree.insert(BigInt(c));
    const root = sdk.fieldToHex(this.tree.currentRoot) as Hex;
    const last = this.roots[this.roots.length - 1]!;
    if (last.block === this.head) Object.assign(last, { root, count: this.tree.nextIndex });
    else this.roots.push({ block: this.head, root, count: this.tree.nextIndex });
  }
  async shield(from: Address, amount: bigint) {
    const c = await field();
    const topics = encodeEventTopics({ abi: POOL_ABI, eventName: "Shielded", args: { commitment: c, asset: USDC, from } }) as Hex[];
    this.push(this.pool, topics, encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [amount, BigInt(this.tree.nextIndex)]));
    await this.insert(c);
    return c;
  }
  async transfer(memo?: string) {
    const n = rand32();
    const cs = [await field(), await field()] as [Hex, Hex];
    const topics = encodeEventTopics({ abi: POOL_ABI, eventName: "Transferred", args: { nullifier: n } }) as Hex[];
    this.push(this.pool, topics, encodeAbiParameters([{ type: "bytes32[2]" }], [cs]));
    await this.insert(cs[0]);
    await this.insert(cs[1]);
    this.spent.set(lc(n), this.head);
    if (memo && this.board) {
      const mt = (
        this.emitsPoster
          ? encodeEventTopics({ abi: MEMO_ABI_WITH_POSTER, eventName: "PaymentMemo", args: { paymentCommitment: cs[0], poster: ALICE } })
          : encodeEventTopics({ abi: MEMO_ABI, eventName: "PaymentMemo", args: { paymentCommitment: cs[0] } })
      ) as Hex[];
      this.push(this.board, mt, encodeAbiParameters([{ type: "bytes" }], [toHex(new TextEncoder().encode(memo))]));
    }
    return { nullifier: n, commitments: cs };
  }
  unshield(to: Address, amount: bigint) {
    const n = rand32();
    const topics = encodeEventTopics({ abi: POOL_ABI, eventName: "Unshielded", args: { nullifier: n, asset: USDC, to } }) as Hex[];
    this.push(this.pool, topics, encodeAbiParameters([{ type: "uint256" }], [amount]));
    this.spent.set(lc(n), this.head);
    return n;
  }
  /** Some of everything, over `blocks` blocks `gap` apart. */
  async fill(blocks: number, gap: bigint) {
    for (let i = 0; i < blocks; i++) {
      this.next(gap);
      await this.shield(i % 2 ? ALICE : BOB, BigInt(1000 + i));
      if (i % 2) await this.transfer(`gloam2t.stand-in-${this.chainId}-${i}`);
      if (i % 3 === 2) this.unshield(ALICE, BigInt(10 + i));
    }
  }
  at(block: bigint) {
    let r = this.roots[0]!;
    for (const x of this.roots) if (x.block <= block) r = x;
    return r;
  }
  call(to: string, data: Hex, block: bigint): Hex {
    if (lc(to) !== lc(this.pool)) throw new Error("execution reverted");
    const { functionName, args } = decodeFunctionData({ abi: VIEW_ABI, data });
    const at = this.at(block);
    if (functionName === "currentRoot") return encodeFunctionResult({ abi: VIEW_ABI, functionName, result: at.root });
    if (functionName === "nextIndex") return encodeFunctionResult({ abi: VIEW_ABI, functionName, result: BigInt(at.count) });
    if (functionName === "isKnownRoot") {
      const known = this.roots.some((r) => r.block <= block && lc(r.root) === lc(args![0] as string));
      return encodeFunctionResult({ abi: VIEW_ABI, functionName, result: known });
    }
    const when = this.spent.get(lc(args![0] as string));
    return encodeFunctionResult({ abi: VIEW_ABI, functionName: "isSpent", result: when !== undefined && when <= block });
  }
  rpc(method: string, params: unknown[]): unknown {
    if (method === "eth_chainId") return toHex(this.chainId);
    if (method === "eth_blockNumber") return toHex(this.head);
    if (method === "eth_getLogs") {
      const f = params[0] as { address: string; fromBlock: Hex; toBlock: Hex | "latest" };
      const from = BigInt(f.fromBlock);
      const to = f.toBlock === "latest" ? this.head : BigInt(f.toBlock);
      if (to > this.head) throw new Error("block range extends beyond current head block");
      return this.logs
        .filter((l) => lc(l.address) === lc(f.address) && l.blockNumber >= from && l.blockNumber <= to)
        .filter((l) => !dropLog?.(l))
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
      const block = tag === undefined || tag === "latest" ? this.head : BigInt(tag);
      if (block > this.head) throw new Error("header not found");
      if (lc(to) === MULTICALL3) {
        const { args } = decodeFunctionData({ abi: multicall3Abi, data });
        const calls = args[0] as readonly { target: Address; callData: Hex }[];
        return encodeFunctionResult({
          abi: multicall3Abi,
          functionName: "aggregate3",
          result: calls.map((c) => ({ success: true, returnData: this.call(c.target, c.callData, block) })),
        });
      }
      return this.call(to, data, block);
    }
    throw new Error(`method not found: ${method}`);
  }
  /** The vault's events up to `to`, decoded as the app decodes them (the ground truth for comparisons). */
  truth() {
    const logs = (address: Address | null) =>
      this.logs
        .filter((l) => address && lc(l.address) === lc(address))
        .map((l) => ({ ...l, removed: false, blockHash: null, transactionIndex: 0 })) as never;
    return history.scanEventsOf(history.numberHistory(history.decodeHistory(logs(this.pool)))!, history.decodeMemos(logs(this.board), this.emitsPoster));
  }
}

/* ------------------------------------------------------------ fetch: the chain's RPCs and gloam.trade's copy */

let chain: Chain;
let dropLog: ((l: Log) => boolean) | null = null;
/** Answer a getLogs with HTTP 429 while this says so. */
let limit: (() => boolean) | null = null;
/** Answer an eth_call (the pool's views) with HTTP 429 while this says so. */
let limitCalls: (() => boolean) | null = null;
let serveCopy: (url: string) => Promise<Response> = async () => new Response("not found", { status: 404 });
const seen = {
  getLogs: [] as { address: string; from: bigint; to: bigint; inFlight: number; at: number }[],
  copy: [] as { url: string; credentials?: string }[],
  http429: 0,
  /** Every request body sent to an RPC, as sent. */
  bodies: [] as string[],
};
/** The request bodies sent to an RPC that hold `hex` (a nullifier or a commitment), with or without 0x. */
const sentWith = (hex: string) => seen.bodies.filter((b) => b.toLowerCase().includes(lc(hex).replace(/^0x/, "")));
let inFlight = 0;
let maxInFlight = 0;
let callsInFlight = 0;
let maxCallsInFlight = 0;
function resetSeen() {
  seen.getLogs = [];
  seen.copy = [];
  seen.http429 = 0;
  seen.bodies = [];
  maxInFlight = 0;
  maxCallsInFlight = 0;
}

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.startsWith("/api/vault-history")) {
    seen.copy.push({ url, credentials: init?.credentials });
    return serveCopy(url);
  }
  if (!/^https:\/\//.test(url)) throw new Error(`selftest-wallet-scan-source: no network calls allowed (${url})`);
  seen.bodies.push(String(init?.body));
  const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
  if (Array.isArray(body)) throw new Error("no batches here");
  const isLogs = body.method === "eth_getLogs";
  const isCall = body.method === "eth_call";
  if (isCall) maxCallsInFlight = Math.max(maxCallsInFlight, ++callsInFlight);
  if (isLogs) {
    const f = body.params[0] as { address: string; fromBlock: Hex; toBlock: Hex };
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    seen.getLogs.push({ address: lc(f.address), from: BigInt(f.fromBlock), to: f.toBlock === ("latest" as Hex) ? chain.head : BigInt(f.toBlock), inFlight, at: Date.now() });
  }
  try {
    await sleep(2); // let reads overlap, as they do over a network
    if ((isLogs && limit?.()) || (isCall && limitCalls?.())) {
      seen.http429++;
      return new Response("Too Many Requests", { status: 429, statusText: "Too Many Requests" });
    }
    let payload: unknown;
    try {
      payload = { jsonrpc: "2.0", id: body.id, result: chain.rpc(body.method, body.params) };
    } catch (e) {
      payload = { jsonrpc: "2.0", id: body.id, error: { code: -32000, message: (e as Error).message } };
    }
    return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
  } finally {
    if (isLogs) inFlight--;
    if (isCall) callsInFlight--;
  }
}) as typeof fetch;

const json = (x: unknown) => new Response(JSON.stringify(x), { headers: { "Content-Type": "application/json" } });
/** A copy as the route sends it. */
const wire = (h: unknown) => JSON.parse(JSON.stringify(h)) as Record<string, unknown> & { events: Record<string, unknown>[]; memos: unknown[]; toBlock: string; leafCount: number };
/** Inserts the copy lists, renumbered as a well-formed copy would be. */
function renumber(copy: ReturnType<typeof wire>) {
  let i = 0;
  for (const e of copy.events) {
    if (e.k === "u") continue;
    e.i = i;
    i += (e.c as unknown[]).length;
  }
  copy.leafCount = i;
  return copy;
}
const normal = (x: unknown) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

/* ------------------------------------------------------------ the paced walk, alone */

type FakeLog = { blockNumber: bigint; logIndex: number };
function walkClient(opts: { failFirst?: number; failAlways?: boolean; maxSpan?: bigint; otherErrors?: number }) {
  const calls: { from: bigint; to: bigint; inFlight: number }[] = [];
  let live = 0;
  let failed = 0;
  let other = 0;
  const client = {
    async getLogs({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) {
      live++;
      calls.push({ from: fromBlock, to: toBlock, inFlight: live });
      try {
        await sleep(3);
        if (opts.failAlways || failed < (opts.failFirst ?? 0)) {
          failed++;
          throw Object.assign(new Error("HTTP request failed."), { status: 429, details: "Too Many Requests" });
        }
        if (other < (opts.otherErrors ?? 0)) {
          other++;
          throw new Error("socket hang up");
        }
        if (opts.maxSpan && toBlock - fromBlock + 1n > opts.maxSpan) throw new Error(`block range too large, only ${opts.maxSpan} are allowed`);
        const out: FakeLog[] = [];
        for (let b = fromBlock; b <= toBlock; b++) if (b % 100n === 0n) out.push({ blockNumber: b, logIndex: 0 });
        return out;
      } finally {
        live--;
      }
    },
  };
  return { client: client as unknown as PublicClient, calls };
}
const tuning = { span: 1_000n, parallel: 3, spacingMs: 0 };

await test("a paced walk keeps reads in flight bounded and reports every block", async () => {
  const { client, calls } = walkClient({});
  const progress: [bigint, bigint][] = [];
  const logs = await walkLogsPaced(client, ALICE, 1n, 20_000n, tuning, { onProgress: (d, t) => progress.push([d, t]) });
  assert.equal(logs.length, 200, "every log, none twice");
  assert.ok(logs.every((l, i) => i === 0 || (l.blockNumber as bigint) > (logs[i - 1]!.blockNumber as bigint)), "in chain order");
  assert.equal(calls.length, 20);
  assert.ok(Math.max(...calls.map((c) => c.inFlight)) <= 3, "never more than `parallel` in flight");
  assert.ok(progress.every(([d], i) => i === 0 || d > progress[i - 1]![0]), "progress only goes up");
  assert.deepEqual(progress[progress.length - 1], [20_000n, 20_000n], "ends at every block");
});

await test("a rate limit slows the walk instead of ending it, one read at a time after it", async () => {
  const { client, calls } = walkClient({ failFirst: 4 });
  const t0 = Date.now();
  const logs = await walkLogsPaced(client, ALICE, 1n, 12_000n, tuning, { firstWaitMs: 40, maxWaitMs: 200 });
  assert.equal(logs.length, 120, "finished, with every log");
  assert.ok(Date.now() - t0 >= 40, "it waited");
  assert.equal(calls.length, 12 + 4, "each refused read tried again");
  assert.deepEqual(calls.slice(0, 3).map((c) => c.inFlight), [1, 2, 3], "three in flight at first");
  // the three were turned away, then the walk goes one read at a time, and takes more after a run of answers
  assert.deepEqual(calls.slice(3, 6).map((c) => c.inFlight), [1, 1, 1], "after a rate limit, one read at a time");
  assert.ok(Math.max(...calls.map((c) => c.inFlight)) <= 3, "never more than `parallel`");
});

await test("only a rate limit that never ends fails the walk, with the rate limit as the error", async () => {
  const { client } = walkClient({ failAlways: true });
  let got: unknown = null;
  const progress: bigint[] = [];
  await walkLogsPaced(client, ALICE, 1n, 5_000n, tuning, { rateLimitTries: 3, firstWaitMs: 5, maxWaitMs: 10, onProgress: (d) => progress.push(d) }).catch((e) => (got = e));
  assert.ok(got && isRateLimitError(got), "a rate limit, which the card says as a busy network");
  assert.equal(progress.length, 0, "no partial list");
  assert.ok(isRateLimitError({ message: "failed", cause: { cause: { status: 429 } } }), "found in a cause");
  assert.ok(!isRateLimitError(new Error("block range 133429067 to 133529067 is too wide")), "a block number with 429 in it is not one");
});

await test("a range the node calls too wide is split to the size it names; other errors are tried three times", async () => {
  const split = walkClient({ maxSpan: 250n });
  assert.equal((await walkLogsPaced(split.client, ALICE, 1n, 3_000n, tuning)).length, 30);
  assert.ok(split.calls.filter((c) => c.to - c.from + 1n <= 250n).length >= 12, "read in parts of 250");
  const flaky = walkClient({ otherErrors: 2 });
  assert.equal((await walkLogsPaced(flaky.client, ALICE, 1n, 1_000n, tuning)).length, 10, "two failures, then an answer");
  const broken = walkClient({ otherErrors: 99 });
  await assert.rejects(walkLogsPaced(broken.client, ALICE, 1n, 1_000n, tuning), /socket hang up/);
});

/* ------------------------------------------------------------ Robinhood Chain mainnet */

const RH = nets.getNetwork("robinhood-mainnet");
assert.ok(RH.pool && RH.payMemo && RH.deployBlock, "Robinhood Chain mainnet has a vault and a board");
const rhFloor = history.boardFloor(RH, RH.payMemo)!;
chain = await new Chain(RH.chainId, RH.pool!, RH.payMemo!.address, rhFloor + 1_000_000n).init();
await chain.fill(24, 600_000n); // about 14M blocks of history: several reads at 5M a read
const rhClient = publicClientFor(RH);
const bg: { task: Promise<void> | null } = { task: null };
const background = (t: () => Promise<void>) => void (bg.task = t());

let copyAtFirst: ReturnType<typeof wire>;
await test("the server's copy: every event with its nullifier, the board's messages, numbered and counted", async () => {
  resetSeen();
  const h = await server.getVaultHistory("robinhood-mainnet", background);
  assert.ok(h);
  copyAtFirst = wire(h);
  const parsed = history.parseVaultHistory(copyAtFirst, { chainId: RH.chainId, pool: RH.pool!, board: RH.payMemo!.address, boardFrom: rhFloor });
  assert.ok(parsed, "a copy the browser accepts");
  assert.equal(parsed!.leafCount, chain.tree.nextIndex, "the pool's count");
  assert.equal(parsed!.toBlock, chain.head.toString());
  assert.equal(parsed!.events.filter((e) => e.k === "u").length, 8, "cash outs, with their nullifiers");
  assert.ok(parsed!.events.filter((e) => e.k !== "s").every((e) => e.n), "every spend names its nullifier");
  assert.equal(parsed!.memos.length, 12, "the board's messages");
  assert.deepEqual(normal(history.scanEventsOf(parsed!.events, parsed!.memos)), normal(chain.truth()), "what the chain shows");
  const first = (a: string) => seen.getLogs.filter((g) => g.address === lc(a)).reduce((m, g) => (g.from < m ? g.from : m), 1n << 64n);
  assert.equal(first(RH.pool!), RH.deployBlock, "the vault read from its deploy block");
  assert.equal(first(RH.payMemo!.address), rhFloor, "the board from where its messages can start");
  assert.ok(seen.getLogs.length <= 12, `a few wide reads (${seen.getLogs.length})`);
});

const H1 = chain.head;
await chain.fill(3, 40n); // after the copy
await test("the copy is used when it checks out: one request, then only the blocks after it", async () => {
  resetSeen();
  serveCopy = async () => json(copyAtFirst);
  const steps: string[] = [];
  const got = await source.readScanHistory(rhClient, RH, { onProgress: (p) => steps.push(p.step) });
  assert.equal(got.from, "copy");
  assert.equal(got.toBlock, chain.head);
  assert.deepEqual(seen.copy, [{ url: "/api/vault-history?network=robinhood-mainnet", credentials: "omit" }], "names the network and nothing else");
  assert.ok(seen.getLogs.length > 0 && seen.getLogs.every((g) => g.from > H1), "the chain is read only after the copy");
  assert.ok(seen.getLogs.length <= 2, "the vault and the board, a read each");
  assert.deepEqual(normal(got.events), normal(chain.truth()), "the same history as the chain's");
  assert.deepEqual([...new Set(steps)], ["copy", "chain", "check"]);
});

await test("the server refreshes from a short overlap, and reads it all again when a refresh doesn't add up", async () => {
  await sleep(2_100); // past FRESH_MS: the next answer hands a refresh to the background
  resetSeen();
  const stale = await server.getVaultHistory("robinhood-mainnet", background);
  assert.equal(stale!.toBlock, H1.toString(), "answered from the kept copy at once");
  await bg.task;
  assert.ok(seen.getLogs.every((g) => g.from === H1 - 63n), "the refresh reads from 64 blocks back");
  const fresh = await server.getVaultHistory("robinhood-mainnet", background);
  assert.equal(fresh!.toBlock, chain.head.toString());
  assert.equal(fresh!.leafCount, chain.tree.nextIndex);
  // a refresh that misses a log: its count is off, so the whole history is read again
  const H2 = chain.head;
  await chain.fill(2, 10n);
  const dropped = chain.logs.find((l) => l.blockNumber > H2 && lc(l.address) === lc(RH.pool!) && l.topics.length === 2)!;
  let drops = 1; // the refresh's read misses it once; the full read that follows gets it
  dropLog = (l) => l === dropped && drops-- > 0;
  await sleep(2_100);
  resetSeen();
  await server.getVaultHistory("robinhood-mainnet", background);
  await bg.task;
  dropLog = null;
  assert.ok(seen.getLogs.some((g) => g.from === RH.deployBlock), "read again from the deploy block");
  const again = await server.getVaultHistory("robinhood-mainnet", background);
  assert.equal(again!.leafCount, chain.tree.nextIndex, "and it adds up");
  assert.deepEqual(normal(history.scanEventsOf(again!.events, again!.memos)), normal(chain.truth()));
});

/** The browser's rebuild against a copy, expecting the walk from the deploy block. */
async function expectWalk(why: string, copy: (url: string) => Promise<Response>) {
  resetSeen();
  serveCopy = copy;
  const got = await source.readScanHistory(rhClient, RH);
  assert.equal(got.from, "chain", why);
  assert.ok(seen.getLogs.some((g) => g.from === RH.deployBlock), `${why}: walked from the deploy block`);
  assert.deepEqual(normal(got.events), normal(chain.truth()), `${why}: the chain's history`);
}

await test("no copy, or a broken answer: the browser walks the chain itself", async () => {
  await expectWalk("404", async () => new Response("{}", { status: 404 }));
  await expectWalk("503", async () => json({ error: "unavailable" }));
  await expectWalk("a dropped request", async () => {
    throw new TypeError("Failed to fetch");
  });
  await expectWalk("not JSON", async () => new Response("<html>", { headers: { "Content-Type": "text/html" } }));
});

await test("a wrong copy: the browser walks the chain itself", async () => {
  const fresh = () => wire(copyAtFirst);
  await expectWalk("another pool", async () => json({ ...fresh(), pool: "0x89d3042390204f57b8b4F8949D3c2203E4002164" }));
  await expectWalk("another chain", async () => json({ ...fresh(), chainId: 1 }));
  await expectWalk("another board", async () => json({ ...fresh(), board: BOB }));
  const changed = fresh();
  (changed.events.find((e) => e.k === "t")!.c as Hex[])[1] = await field();
  await expectWalk("a changed note", async () => json(changed));
  const missing = fresh();
  missing.events.splice(missing.events.findIndex((e) => e.k === "t"), 1);
  await expectWalk("a missing note, renumbered", async () => json(renumber(missing)));
  const gap = fresh();
  gap.events.splice(gap.events.findIndex((e) => e.k === "t"), 1);
  await expectWalk("a missing note, numbered as before", async () => json(gap));
  await expectWalk("a deposit at the wrong leaf", async () => {
    const c = fresh();
    const s = c.events.filter((e) => e.k === "s");
    [s[1]!.c, s[2]!.c] = [s[2]!.c, s[1]!.c];
    return json(c);
  });
});

await test("spends are taken from the copy as it stands: no read to the chain names a found note", async () => {
  serveCopy = async () => json(copyAtFirst);
  const truth = chain.truth();
  const cashedOut = truth.unshields[0]!.nullifier;
  const sent = truth.transfers[0]!.nullifier;
  const unspent = rand32();
  /** A scan that found three notes: one cashed out, one sent, one not spent. */
  const scan = async (events: Awaited<ReturnType<typeof source.readScanHistory>>["events"]) => {
    const spent = new Set([...events.unshields, ...events.transfers].map((x) => lc(x.nullifier)));
    return { notes: [cashedOut, sent, unspent].map((n) => ({ nullifier: n, spent: spent.has(lc(n)) })), unread: [] };
  };
  resetSeen();
  const honest = await source.scanVaultHistory(rhClient, RH, scan);
  assert.equal(honest.from, "copy", "a copy that matches the pool is used");
  assert.deepEqual(honest.result.notes.map((n) => n.spent), [true, true, false]);
  for (const n of [cashedOut, sent, unspent]) assert.deepEqual(sentWith(n), [], "no request to the chain names a found note");

  // A copy that leaves out a cash out still matches the pool's root (a cash out adds
  // no note), so that note reads as unspent until a spend of it fails at the vault.
  // Only the server that serves the app could do this, and it serves the app's code.
  // A copy that leaves out a transfer does not match: its new notes are missing.
  const hiding = wire(copyAtFirst);
  hiding.events = hiding.events.filter((e) => !(e.k === "t" && lc(e.n as string) === lc(sent)));
  serveCopy = async () => json(hiding);
  resetSeen();
  const caught = await source.scanVaultHistory(rhClient, RH, scan);
  assert.equal(caught.from, "chain", "a hidden transfer: the copy doesn't match the pool, the browser walks");
  assert.deepEqual(caught.result.notes.map((n) => n.spent), [true, true, false], "the chain's answer");
  for (const n of [cashedOut, sent, unspent]) assert.deepEqual(sentWith(n), [], "the walk names no found note either");
});

await test("429s from the chain slow the walk and it finishes, through the app's own read client", async () => {
  serveCopy = async () => new Response("{}", { status: 404 });
  resetSeen();
  const until = Date.now() + 700;
  limit = () => Date.now() < until;
  const progress: { done: number; total: number }[] = [];
  const t0 = Date.now();
  const got = await source.readScanHistory(rhClient, RH, { onProgress: (p) => p.step === "chain" && progress.push(p) });
  limit = null;
  assert.ok(seen.http429 > 0, "the chain turned reads away");
  assert.ok(Date.now() - t0 >= 1_000, "and the walk waited");
  assert.equal(got.from, "chain");
  assert.deepEqual(normal(got.events), normal(chain.truth()), "every event, none lost");
  assert.ok(maxInFlight <= walkTuning(RH.chainId, RH.logRange).parallel, `reads in flight stay bounded (${maxInFlight})`);
  const last = progress[progress.length - 1]!;
  assert.equal(last.done, last.total, "progress reaches every block");
  assert.ok(progress.every((p, i) => i === 0 || p.done >= progress[i - 1]!.done), "and only goes up");
});

await test("429s on the pool's views wait: the copy is still used", async () => {
  serveCopy = async () => json(copyAtFirst);
  const truth = chain.truth();
  const said = [...truth.transfers.slice(0, 6), ...truth.unshields.slice(0, 6)].map((x) => x.nullifier);
  const scan = async () => ({ notes: said.map((n) => ({ nullifier: n, spent: true })), unread: [] });
  resetSeen();
  const until = Date.now() + 1_500;
  limitCalls = () => Date.now() < until;
  const got = await source.scanVaultHistory(rhClient, RH, scan);
  limitCalls = null;
  assert.ok(seen.http429 > 0, "the pool's views were turned away");
  assert.equal(got.from, "copy", "a rate limit is not a copy that doesn't check out");
  assert.ok(!seen.getLogs.some((g) => g.from === RH.deployBlock), "no walk from the deploy block");
  for (const n of said) assert.deepEqual(sentWith(n), [], "no request names a found note");
});

await test("what the card says while it looks", () => {
  const texts = [
    rebuildProgressText({ step: "copy" }),
    rebuildProgressText({ step: "chain", done: 0, total: 0 }),
    rebuildProgressText({ step: "chain", done: 40, total: 100 }),
    rebuildProgressText({ step: "chain", done: 100, total: 100 }),
    rebuildProgressText({ step: "check" }),
    rebuildProgressText({ step: "notes" }),
  ];
  assert.deepEqual(texts, [
    "Reading the vault history…",
    "Reading the vault history… 0%",
    "Reading the vault history… 40%",
    "Reading the vault history… 99%",
    "Checking it against the vault…",
    "Looking for your notes…",
  ]);
  assert.ok(texts.every((t) => !t.includes("—")), "no em dashes");
});

/* ------------------------------------------------------------ every network with a vault */

const keys = nets.NETWORK_KEYS.filter((k) => {
  const n = nets.getNetwork(k);
  return n.pool && n.deployBlock !== null && nets.isNetworkWritable(n) && !n.logCanary;
});
for (const k of ["robinhood-mainnet", "tempo-mainnet", "base-mainnet", "ethereum-mainnet", "elysium-mainnet", "robinhood", "tempo", "base", "ethereum"]) {
  assert.ok(keys.includes(k as never), `${k} is checked here`);
}

await test(`the same path on ${keys.length} networks: the copy when it checks out, the walk when there is none`, async () => {
  // Robinhood Chain mainnet is above, its server copy already kept
  for (const key of keys.filter((k) => k !== "robinhood-mainnet")) {
    const net = nets.getNetwork(key);
    const floor = history.boardFloor(net, net.payMemo) ?? net.deployBlock!;
    const span = walkTuning(net.chainId, net.logRange).span;
    chain = await new Chain(net.chainId, net.pool!, net.payMemo?.address ?? null, floor + 10n, net.payMemo?.emitsPoster ?? false).init();
    await chain.fill(6, span / 3n + 7n); // two reads or so at the network's own range
    const copy = wire(await server.getVaultHistory(key, () => undefined));
    await chain.fill(2, 5n);
    const client = publicClientFor(net);
    resetSeen();
    serveCopy = async () => json(copy);
    const viaCopy = await source.readScanHistory(client, net);
    assert.equal(viaCopy.from, "copy", `${key}: the copy`);
    assert.deepEqual(seen.copy.map((c) => c.url), [`/api/vault-history?network=${key}`], `${key}: names the network`);
    assert.ok(seen.getLogs.every((g) => g.from > BigInt(copy.toBlock)), `${key}: reads only after the copy`);
    assert.deepEqual(normal(viaCopy.events), normal(chain.truth()), `${key}: the chain's history`);
    serveCopy = async () => new Response("{}", { status: 503 });
    const walked = await source.readScanHistory(client, net);
    assert.equal(walked.from, "chain", `${key}: the walk`);
    assert.deepEqual(normal(walked.events), normal(chain.truth()), `${key}: the same history walked`);
  }
});

await test("a chain without Multicall3 (Elysium): the copy is used, a 429 slows its check, and no read names a note", async () => {
  const net = nets.getNetwork("elysium-mainnet");
  assert.ok(!net.chain.contracts?.multicall3, "Elysium mainnet has no Multicall3 in its definition");
  // the server keeps a copy of the chain above: this one goes on past its last block
  const before = await server.getVaultHistory("elysium-mainnet", () => undefined);
  chain = await new Chain(net.chainId, net.pool!, net.payMemo?.address ?? null, BigInt(before!.toBlock) + 100n).init();
  await chain.fill(30, 50n);
  // the first answer is the old copy; the refresh in the background finds it doesn't add up and reads this chain
  const tasks: Promise<void>[] = [];
  await sleep(2_100);
  await server.getVaultHistory("elysium-mainnet", (t) => void tasks.push(t()));
  await Promise.all(tasks);
  const copy = wire(await server.getVaultHistory("elysium-mainnet", () => undefined));
  assert.equal(copy.leafCount, chain.tree.nextIndex, "the copy is of this chain");
  serveCopy = async () => json(copy);
  const truth = chain.truth();
  const said = [...truth.transfers, ...truth.unshields].map((x) => ({ nullifier: x.nullifier, spent: true }));
  assert.ok(said.length >= 20);
  const scan = async () => ({ notes: said, unread: [{ nullifier: rand32() }] });
  resetSeen();
  const until = Date.now() + 800;
  limitCalls = () => Date.now() < until;
  const got = await source.scanVaultHistory(publicClientFor(net), net, scan);
  limitCalls = null;
  assert.equal(got.from, "copy");
  assert.ok(seen.http429 > 0, "the chain turned reads away");
  for (const { nullifier } of said) assert.deepEqual(sentWith(nullifier), [], "no request names a found note");
});

await test("BNB Chain: no server copy without GLOAM_RPC_URL_56 (the route answers 503 and the browser walks)", async () => {
  const bnb = nets.getNetwork("bnb-mainnet");
  assert.ok(bnb.pool && bnb.logCanary, "BNB Chain is on for this test");
  await assert.rejects(server.getVaultHistory("bnb-mainnet", () => undefined), /needs GLOAM_RPC_URL_56/);
});

console.log(`selftest-wallet-scan-source: ${passed} passed`);
process.exit(0);
