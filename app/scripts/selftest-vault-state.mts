/**
 * Self-test: no note leaves the browser when it checks its balance or a
 * payment message (lib/vaultState, through the app's own read client,
 * lib/rhClient publicClientFor, over its real transports).
 *
 * A report on 14 Dec 2026 showed two leaks. The balance sync sent every
 * unspent note's nullifier to a public RPC in one Multicall3 isSpent call, so
 * whoever ran the RPC learned the whole set and could later tie each spend to
 * this IP. And anyone who knew a Gloam address could post a made-up payment
 * message to it: the receiver's app asked the RPC about the commitment the
 * message named, so the poster could watch for that read and tie the address
 * to the IP. Now each vault's spends and notes are read from its logs (the
 * same reads for any visitor) and kept here, and every note is checked
 * against them in the browser.
 *
 * Against a stand-in Robinhood Chain answered at the fetch level, with its new
 * (post-quantum) vault and the old one it moved from:
 *  - the balance sync (lib/spentCheck markSpentNotes and Home's
 *    lib/balanceCheckRun checkSpentOn) marks the spent notes in both vaults,
 *    and no request to an RPC holds any note's nullifier or commitment
 *  - a payment pass (lib/autoReceive) sends the same requests whether the
 *    board holds nothing for this address, a made-up message, or a real
 *    payment: the poster of a message can't tell a read of it from any other
 *  - a read that names one note and went around the read client (an eth_call,
 *    alone or inside a Multicall3 batch) is refused before it is sent
 *  - a block taken back by the chain takes its spend with it, and a new page
 *    reads on from the sets it kept, a few blocks back, not from the vault's
 *    first block
 * No network.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-vault-state.mts
 */
import assert from "node:assert/strict";
import { localStorage } from "./browser-shim.mjs";
import {
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  getAddress,
  multicall3Abi,
  parseAbi,
  toHex,
  type Address,
  type Hex,
} from "viem";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
process.env.NEXT_PUBLIC_PQ_VAULTS = "1";
const win = globalThis.window as unknown as Record<string, unknown>;
win.setTimeout = setTimeout;
win.clearTimeout = clearTimeout;
localStorage.setItem("gloam.network", "robinhood-mainnet");

const nets = await import("../src/lib/networks");
const { POOL_HISTORY_ABI, tookIn } = await import("../src/lib/vaultHistory");
const vaultState = await import("../src/lib/vaultState");
const { publicClientFor } = await import("../src/lib/rhClient");
const { markSpentNotes } = await import("../src/lib/spentCheck");
const { checkSpentOn } = await import("../src/lib/balanceCheckRun");

const rh = nets.getNetwork("robinhood-mainnet");
assert.equal(rh.proofSystem, "pq", "Robinhood Chain points at its post-quantum vault in this test");
const NEW = rh.pool!;
const OLD = rh.legacyVault!.pool;
const BOARD = rh.payMemo!.address;
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const ETH = "0x0000000000000000000000000000000000000000" as Address;
const lc = (s: string) => s.toLowerCase();

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const rand32 = () => toHex(crypto.getRandomValues(new Uint8Array(32))) as Hex;

/* ------------------------------------------------------------ the stand-in chain */

let HEAD = [rh.deployBlock!, rh.legacyVault!.deployBlock, rh.payMemo!.deployBlock].reduce((a, b) => (a > b ? a : b)) + 3_000n;
type ChainLog = { address: Address; block: bigint; topics: Hex[]; data: Hex; tx: Hex; index: number };
const logs: ChainLog[] = [];
let logIndex = 0;
function addLog(address: Address, block: bigint, topics: Hex[], data: Hex): ChainLog {
  const l = { address, block, topics, data, tx: toHex(++logIndex, { size: 32 }), index: logIndex };
  logs.push(l);
  return l;
}
/** A deposit into `vault` of the note with `commitment`, at `block`. */
function deposit(vault: Address, commitment: Hex, block: bigint) {
  return addLog(
    vault,
    block,
    encodeEventTopics({ abi: POOL_HISTORY_ABI, eventName: "Shielded", args: { commitment, asset: ETH, from: ETH } }) as Hex[],
    encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [1n, BigInt(logIndex)])
  );
}
/** A spend in `vault` of the note with `nullifier`, at `block` (a transfer, with two new notes). */
function spend(vault: Address, nullifier: Hex, block: bigint) {
  return addLog(
    vault,
    block,
    encodeEventTopics({ abi: POOL_HISTORY_ABI, eventName: "Transferred", args: { nullifier } }) as Hex[],
    encodeAbiParameters([{ type: "bytes32[2]" }], [[rand32(), rand32()]])
  );
}

/** Every request sent to an RPC, as sent, with the method and (for getLogs) the address and range. */
const sent: { body: string; method: string; address?: string; from?: bigint; to?: bigint }[] = [];
/** The requests that hold `hex` (a nullifier or a commitment), with or without 0x. */
const sentWith = (hex: string) => sent.filter((r) => lc(r.body).includes(lc(hex).replace(/^0x/, "")));
/** A request as the RPC sees it, without the id the client numbers it by. */
const shape = (r: (typeof sent)[number]) => {
  const one = (b: { method: string; params?: unknown }) => JSON.stringify([b.method, b.params ?? null]);
  const body = JSON.parse(r.body) as unknown;
  return Array.isArray(body) ? body.map(one).join("|") : one(body as never);
};

function answer(method: string, params: unknown[]): unknown {
  if (method === "eth_chainId") return toHex(rh.chainId);
  if (method === "eth_blockNumber") return toHex(HEAD);
  if (method === "eth_getLogs") {
    const f = params[0] as { address?: string | string[]; fromBlock?: Hex; toBlock?: Hex };
    const addrs = [f.address ?? []].flat().map(lc);
    const from = BigInt(f.fromBlock ?? "0x0");
    const to = f.toBlock && f.toBlock !== ("latest" as Hex) ? BigInt(f.toBlock) : HEAD;
    if (to > HEAD) throw new Error("block range extends beyond current head block");
    return logs
      .filter((l) => addrs.includes(lc(l.address)) && l.block >= from && l.block <= to)
      .map((l) => ({
        address: l.address,
        topics: l.topics,
        data: l.data,
        blockNumber: toHex(l.block),
        blockHash: toHex(l.block, { size: 32 }),
        transactionHash: l.tx,
        transactionIndex: "0x0",
        logIndex: toHex(l.index),
        removed: false,
      }));
  }
  if (method === "eth_getTransactionReceipt") {
    const l = logs.find((x) => x.tx === params[0]);
    if (!l) return null;
    const at = { blockNumber: toHex(l.block), blockHash: toHex(l.block, { size: 32 }), transactionHash: l.tx, transactionIndex: "0x0" };
    return { ...at, status: "0x1", type: "0x2", from: ETH, to: l.address, contractAddress: null, gasUsed: "0x1", cumulativeGasUsed: "0x1", effectiveGasPrice: "0x1", logsBloom: "0x", logs: [{ ...at, address: l.address, topics: l.topics, data: l.data, logIndex: toHex(l.index), removed: false }] };
  }
  // the vault's other views (the tree a payment that lands is placed in): not part of this test
  if (method === "eth_call") throw new Error("execution reverted");
  throw new Error(`method not found: ${method}`);
}

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  // gloam.trade's copy of the vault history: none here, the browser reads the logs itself
  if (url.startsWith("/api/vault-history")) return new Response("{}", { status: 404 });
  if (!/^https:\/\//.test(url)) throw new Error(`selftest-vault-state: no network calls allowed (${url})`);
  const text = String(init?.body);
  const body = JSON.parse(text) as { id: number; method: string; params?: unknown[] } | { id: number; method: string; params?: unknown[] }[];
  const one = (b: { id: number; method: string; params?: unknown[] }) => {
    const f = (b.params?.[0] ?? {}) as { address?: string; fromBlock?: Hex; toBlock?: Hex };
    sent.push({
      body: JSON.stringify(b),
      method: b.method,
      ...(b.method === "eth_getLogs" ? { address: lc(String(f.address)), from: BigInt(f.fromBlock ?? "0x0"), to: f.toBlock ? BigInt(f.toBlock) : HEAD } : {}),
    });
    try {
      return { jsonrpc: "2.0", id: b.id, result: answer(b.method, b.params ?? []) };
    } catch (e) {
      return { jsonrpc: "2.0", id: b.id, error: { code: -32000, message: (e as Error).message } };
    }
  };
  const out = Array.isArray(body) ? body.map(one) : one(body);
  return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const client = publicClientFor(rh);

/* ------------------------------------------------------------ notes in both vaults */

const note = (pool: Address, n: number) => ({
  id: `n-${n}`,
  chainId: rh.chainId,
  pool,
  asset: ETH,
  amountWei: "1000",
  commitment: rand32(),
  nullifier: rand32(),
  secret: rand32(),
  status: "open",
  createdAt: 0,
  source: "local",
});
const notes = [note(NEW, 1), note(NEW, 2), note(NEW, 3), note(OLD, 4), note(OLD, 5)];
for (const n of notes) deposit(n.pool, n.commitment as Hex, HEAD - 2_000n);
// spent elsewhere: one in each vault, one of them in the last few blocks
spend(NEW, notes[1]!.nullifier as Hex, HEAD - 3n);
spend(OLD, notes[4]!.nullifier as Hex, HEAD - 1_500n);
// other people's notes and spends, which the logs carry too
for (let i = 0; i < 20; i++) {
  deposit(i % 2 ? NEW : OLD, rand32(), HEAD - 1_900n + BigInt(i));
  spend(i % 2 ? NEW : OLD, rand32(), HEAD - 1_000n + BigInt(i));
}

const noteHexes = (list: readonly { commitment: string; nullifier: string }[]) => list.flatMap((n) => [n.commitment, n.nullifier]);

await test("the balance sync marks the spent notes in both vaults, and no request names a note", async () => {
  const at = sent.length;
  const marked: string[] = [];
  const any = await markSpentNotes(client, notes as never, { chainId: rh.chainId, pool: NEW }, (id) => marked.push(id));
  assert.equal(any, true);
  const old = await markSpentNotes(client, notes as never, { chainId: rh.chainId, pool: OLD }, (id) => marked.push(id));
  assert.equal(old, true);
  assert.deepEqual(marked.sort(), ["n-2", "n-5"], "the spent note in each vault, no other");
  for (const h of noteHexes(notes)) assert.deepEqual(sentWith(h), [], `nothing sent names ${h.slice(0, 10)}`);
  const reads = sent.slice(at);
  assert.ok(reads.some((r) => r.method === "eth_getLogs" && r.address === lc(NEW)), "the new vault's logs were read");
  assert.ok(reads.some((r) => r.method === "eth_getLogs" && r.address === lc(OLD)), "the old vault's logs were read");
  assert.ok(!reads.some((r) => r.method === "eth_call"), "no call to the chain at all");
});

await test("Home's check of a network, across both of its vaults, names no note either", async () => {
  const marked: string[] = [];
  const ok = await checkSpentOn(rh as never, "0x1111111111111111111111111111111111111111", {
    clientFor: () => client,
    notesOf: (_a, scope) => notes.filter((n) => lc(n.pool) === lc(scope.pool)) as never,
    markSpent: (id) => marked.push(id),
    receive: async () => undefined,
    boardRead: () => true,
    markChecked: () => undefined,
    sleep: async () => undefined,
    canRun: () => true,
  });
  assert.equal(ok, true, "every answer came back");
  assert.deepEqual(marked.sort(), ["n-2", "n-5"]);
  for (const h of noteHexes(notes)) assert.deepEqual(sentWith(h), [], "nothing sent names a note");
});

await test("an old note whose own move has its money at an escrow is not written off by that check", async () => {
  const deps = (moveHolds: () => Promise<boolean>) => {
    const marked: string[] = [];
    return {
      marked,
      clientFor: () => client,
      notesOf: (_a: string, scope: { pool: string }) => notes.filter((n) => lc(n.pool) === lc(scope.pool)) as never,
      markSpent: (id: string) => void marked.push(id),
      moveHolds,
      receive: async () => undefined,
      boardRead: () => true,
      markChecked: () => undefined,
      sleep: async () => undefined,
      canRun: () => true,
    };
  };
  const who = "0x1111111111111111111111111111111111111111";
  const asked: string[] = [];
  const held = deps(async () => true);
  await checkSpentOn(rh as never, who, { ...held, moveHolds: async (_n, note) => (asked.push(note.id), true) });
  assert.deepEqual(held.marked.length, 1, "only the note in the vault in use is marked");
  assert.equal(asked.length, 1, "only the old vault's spent note is asked about");
  assert.ok(!held.marked.includes(asked[0]!));
  const failed = deps(async () => { throw new Error("rpc down"); });
  await checkSpentOn(rh as never, who, failed);
  assert.ok(!failed.marked.includes(asked[0]!), "nor when the escrow can't be read");
  const gone = deps(async () => false);
  await checkSpentOn(rh as never, who, gone);
  assert.deepEqual(gone.marked.sort(), ["n-2", "n-5"], "with nothing waiting, it is marked as before");
});

await test("a read that names one note and went around the read client is refused before it is sent", async () => {
  const at = sent.length;
  const n = notes[0]!.nullifier as Hex;
  const isSpent = encodeFunctionData({ abi: parseAbi(["function isSpent(bytes32) view returns (bool)"]), functionName: "isSpent", args: [n] });
  const seen = encodeFunctionData({ abi: parseAbi(["function commitmentSeen(bytes32) view returns (bool)"]), functionName: "commitmentSeen", args: [notes[0]!.commitment as Hex] });
  await assert.rejects(client.call({ to: NEW, data: isSpent }), (e: unknown) => String((e as Error)?.message ?? e).includes("never sent to an RPC") || (e as { cause?: unknown }).cause instanceof vaultState.VaultNoteReadError);
  await assert.rejects(client.call({ to: OLD, data: seen }));
  const batch = encodeFunctionData({
    abi: multicall3Abi,
    functionName: "aggregate3",
    args: [[{ target: getAddress(MULTICALL3), allowFailure: true, callData: "0x" }, { target: NEW, allowFailure: true, callData: isSpent }]],
  });
  await assert.rejects(client.request({ method: "eth_call", params: [{ to: MULTICALL3 as Address, data: batch }, "latest"] } as never));
  assert.equal(sent.length, at, "nothing went out");
  // the read client itself answers from the vault's logs
  assert.equal(await client.readContract({ address: NEW, abi: parseAbi(["function isSpent(bytes32) view returns (bool)"]), functionName: "isSpent", args: [n] }), false);
  assert.equal(
    await client.readContract({ address: OLD, abi: parseAbi(["function commitmentSeen(bytes32) view returns (bool)"]), functionName: "commitmentSeen", args: [notes[4]!.commitment as Hex] }),
    true
  );
  assert.ok(!sent.slice(at).some((r) => r.method === "eth_call"), "still no call to the chain");
});

await test("a block the chain takes back takes its spend with it; a new page reads on from what it kept", async () => {
  const lookup = await vaultState.syncVaultState(client, rh, { head: HEAD });
  assert.equal(lookup!.isSpent(notes[1]!.nullifier as Hex), true, "spent three blocks ago");
  // the chain drops that block and goes on
  const gone = logs.findIndex((l) => l.block === HEAD - 3n && lc(l.address) === lc(NEW) && l.topics[1] && lc(l.topics[1]) === lc(notes[1]!.nullifier));
  assert.ok(gone >= 0);
  logs.splice(gone, 1);
  HEAD += 5n;
  const after = await vaultState.syncVaultState(client, rh, { head: HEAD });
  assert.equal(after!.isSpent(notes[1]!.nullifier as Hex), false, "the spend went with its block");
  // a new page: the sets come back from storage, and only the last blocks are read
  vaultState.resetVaultStateForTest({ keepStorage: true });
  HEAD += 3n;
  const at = sent.length;
  const kept = await vaultState.syncVaultState(client, rh, { head: HEAD });
  assert.equal(kept!.isSpent(notes[4]!.nullifier as Hex), false, "another vault's spend is not this one's");
  assert.equal(kept!.commitmentSeen(notes[0]!.commitment as Hex), true, "kept from the first read");
  const reads = sent.slice(at).filter((r) => r.method === "eth_getLogs");
  assert.ok(reads.length > 0, "the new blocks were read");
  assert.ok(reads.every((r) => r.from! >= HEAD - 8n - vaultState.VAULT_STATE_OVERLAP), "from a few blocks back, not the vault's first block");
  assert.ok(!sent.slice(at).some((r) => lc(r.body).includes("/api/vault-history")), "and no copy asked for");
  // with storage cleared too, the vault is read from its first block again
  vaultState.resetVaultStateForTest();
  const at2 = sent.length;
  await vaultState.syncVaultState(client, rh, { head: HEAD });
  assert.ok(sent.slice(at2).some((r) => r.method === "eth_getLogs" && r.from === rh.deployBlock), "read from the vault's first block");
});

await test("what a transaction did shows from its receipt on, though the copy was read a moment before it", async () => {
  const seen = (c: Hex) => client.readContract({ address: NEW, abi: parseAbi(["function commitmentSeen(bytes32) view returns (bool)"]), functionName: "commitmentSeen", args: [c] });
  const back = rand32();
  assert.equal(await seen(back), false, "the copy is fresh, and hasn't got it");
  HEAD += 1n;
  const l = deposit(NEW, back, HEAD);
  const receipt = await client.waitForTransactionReceipt({ hash: l.tx, pollingInterval: 20 });
  assert.equal(await seen(back), true, "a refund that came back is never read as not there");
  // and the receipt says it by itself, for its own vault alone
  assert.equal(tookIn(receipt.logs, NEW, back), true);
  assert.equal(tookIn(receipt.logs, OLD, back), false);
  assert.equal(tookIn(receipt.logs, NEW, rand32()), false);
});

/* ------------------------------------------------------------ a payment message, real or made up */

const slot = await import("../src/lib/accountSlot");
const scope = await import("../src/lib/accountScope");
slot.enforceAccountScope(true);
scope.setPageReload(() => {});
const noteVault = await import("../src/lib/noteVault");
const receive = await import("../src/lib/receiveTag");
const pkg = await import("../src/lib/notePackage");
const poseidon = await import("../src/lib/poseidon");
const notePos = await import("../src/lib/notePoseidon");
const memo = await import("../src/lib/payMemo");
const auto = await import("../src/lib/autoReceive");
const { resetReceiveCursors } = await import("../src/lib/receiveCursor");

const ME = getAddress("0x2222222222222222222222222222222222222222");
await scope.signInAs(ME);
await noteVault.unlockNoteVault();
const myTag = (await receive.getOrCreateReceiveIdentity()).tag;

const memoEvent = parseAbi(["event PaymentMemo(bytes32 indexed paymentCommitment, bytes memo)"]);
/** A payment's code posted to this address, for a note of `wei` with a secret the poster knows. */
async function postPayment(wei: bigint, inVault: boolean) {
  const secret = poseidon.fieldToHex(BigInt(`0x${Buffer.from(crypto.getRandomValues(new Uint8Array(31))).toString("hex")}`)) as Hex;
  const commitment = lc(poseidon.fieldToHex(await notePos.noteCommitmentPoseidon(poseidon.hexToField(secret), wei, ETH))) as Hex;
  const nullifier = lc(poseidon.fieldToHex(await notePos.noteNullifierPoseidon(poseidon.hexToField(secret), poseidon.hexToField(commitment)))) as Hex;
  const plain = pkg.encodeNotePackage(pkg.buildNotePackage({ pool: NEW, asset: ETH, amountWei: wei.toString(), secret, commitment, chainId: rh.chainId }));
  const ticket = await receive.encryptTicketForTag(plain, myTag);
  if (inVault) deposit(NEW, commitment, HEAD - 2n);
  const topics = encodeEventTopics({ abi: memoEvent, eventName: "PaymentMemo", args: { paymentCommitment: commitment } }) as Hex[];
  const posted = addLog(BOARD, HEAD - 1n, topics, encodeAbiParameters([{ type: "bytes" }], [memo.ticketToMemoBytes(ticket)]));
  return { commitment, nullifier, posted };
}

/** One payment pass on a fresh page at the same head: the requests it sent, as the RPC sees them. */
async function pass(): Promise<{ landed: number; shapes: string[]; requests: typeof sent }> {
  vaultState.resetVaultStateForTest();
  resetReceiveCursors();
  const at = sent.length;
  const landed = await auto.receiveWaitingPayments(rh, ME, { client, force: true });
  const requests = sent.slice(at);
  return { landed: landed.length, shapes: requests.map(shape).sort(), requests };
}

await test("a made-up payment message makes the app ask nothing it wouldn't ask anyway", async () => {
  const quiet = await pass();
  assert.equal(quiet.landed, 0);
  // someone who knows this Gloam address posts a message for a note nobody paid in
  const fake = await postPayment(5_000n, false);
  const forged = await pass();
  assert.equal(forged.landed, 0, "nothing lands");
  assert.deepEqual(sentWith(fake.commitment), [], "the message's commitment is never sent");
  assert.deepEqual(sentWith(fake.nullifier), [], "nor its nullifier");
  assert.deepEqual(forged.shapes, quiet.shapes, "the same requests, read for read, as with no message at all");
  assert.ok(!forged.requests.some((r) => r.method === "eth_call"), "no call to the chain");
  logs.splice(logs.indexOf(fake.posted), 1);
});

await test("a real payment lands: the same requests as with none, then its place in the tree, none naming the note", async () => {
  const quiet = await pass();
  const real = await postPayment(7_000n, true);
  const paid = await pass();
  assert.equal(paid.landed, 1, "the payment lands");
  assert.deepEqual(sentWith(real.commitment), [], "its commitment is never sent");
  assert.deepEqual(sentWith(real.nullifier), [], "nor its nullifier");
  // a payment that lands is then placed in the vault's tree (a read of the vault's views and logs);
  // everything up to that, which a made-up message would also trigger, is the same as with none
  const extra = [...paid.shapes];
  for (const q of quiet.shapes) {
    const i = extra.indexOf(q);
    assert.ok(i >= 0, "every request of a pass with no message is made again");
    extra.splice(i, 1);
  }
  // what is left is the landed payment being placed in the vault's tree: reads of the vault, none naming a note
  for (const e of extra) assert.ok(!e.includes(real.commitment.slice(2)) && !e.includes(real.nullifier.slice(2)));
});

console.log(`\nselftest-vault-state: ${passed} passed`);
process.exit(0);
