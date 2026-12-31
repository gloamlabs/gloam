/**
 * No note leaves the phone when it checks a balance, a claim link or a payment
 * message (src/money/vaultState, web lib/vaultState). Offline, against a stand-in
 * Robinhood Chain with both of its vaults, answered at the fetch level, with the
 * real money engine (as the proving WebView runs it) hashing the tree:
 *
 *  1. the balance finds the spent notes in both vaults, the vault views give the
 *     chain's answers (at a named block too), and no request holds a note's
 *     nullifier or commitment
 *  2. a read that went around is refused before it is sent
 *  3. gloam.trade's copy is held against the chain: one that leaves a note out, or
 *     swaps one for another, is dropped and the vault read from the chain instead
 *  4. a read that fails, or a node that answers short, fails the balance: nothing is
 *     ever called unspent for want of an answer
 *  5. a new run reads on from what it kept; a block the chain takes back takes its
 *     spend with it; a receipt moves the next answer up to its block
 *  6. a payment message asks the same of every node whether it is for nobody here,
 *     made up, or a real payment, and the payment is dated without naming its block
 *  7. the engine's own question about a note comes to the app, not to a node
 *
 * Run: npx tsx scripts/selftest-vault-state.mts
 */
import './stub-images.mts';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { IncrementalMerkleTreePoseidon, encodeNotePackage, fieldToHex, generateReceiveKey, hexToField, openNotePoseidon, sealToReceiveTag } from '@gloamtrade/sdk';
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, encodeFunctionResult, parseAbi, toHex, type Address, type Hex } from 'viem';

import { spentOnChain } from '../src/money/balance';
import { gridOf, resetBlockClock } from '../src/money/blockClock';
import { MONEY_NETWORKS, oldVaultNetwork } from '../src/money/config';
import { clientFor } from '../src/money/deposit';
import { engine } from '../src/money/engine';
import { recheckIncoming, resetCompared, resetIncoming, scanIncoming } from '../src/money/incoming';
import { checkUsage } from '../src/money/linkUsage';
import { ENGINE_SOURCE } from '../src/money/prover/engine.generated';
import { answer as fromPage, attach } from '../src/money/prover/host';
import { BRIDGE, RUNNER } from '../src/money/prover/page';
import type { BackupIdentity, BackupNote } from '../src/money/recovery';
import { forgetCopies } from '../src/money/vaultCopy';
import { resetVaultState, vaultClient } from '../src/money/vaultState';

const net = MONEY_NETWORKS.find((n) => n.chainId === 4663)!;
const old = oldVaultNetwork(net)!;
const BOARD = net.memo!.address;
const USDG = net.stables[0].address;
const NONE = `0x${'0'.repeat(40)}` as Address;
const lc = (s: string) => s.toLowerCase();
const word = () => toHex(crypto.getRandomValues(new Uint8Array(31)), { size: 32 }) as Hex;

const EVENTS = parseAbi([
  'event Shielded(bytes32 indexed commitment, address indexed asset, uint256 amount, uint256 leafIndex, address indexed from)',
  'event Transferred(bytes32 indexed nullifier, bytes32[2] newCommitments)',
  'event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)',
  'event PaymentMemo(bytes32 indexed paymentCommitment, bytes memo)',
]);
const VIEWS = parseAbi(['function nextIndex() view returns (uint256)', 'function currentRoot() view returns (bytes32)', 'function isKnownRoot(bytes32) view returns (bool)', 'function isSpent(bytes32) view returns (bool)', 'function spent(bytes32) view returns (bool)', 'function commitmentSeen(bytes32) view returns (bool)']);

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

/* ------------------------------------------------------------ the stand-in chain */

let HEAD = net.deployBlock + 9_000_000n;
type Row = { pool: string; block: bigint; index: number; topics: Hex[]; data: Hex; tx: Hex; notes: Hex[]; copy?: Record<string, unknown> };
let rows: Row[] = [];
let count = 0;
function put(pool: string, block: bigint, topics: unknown, data: Hex, notes: Hex[], copy?: Record<string, unknown>) {
  rows.push({ pool: lc(pool), block, index: ++count, topics: topics as Hex[], data, tx: toHex(count, { size: 32 }), notes, copy });
}
const deposit = (pool: string, c: Hex, block: bigint) =>
  put(pool, block, encodeEventTopics({ abi: EVENTS, eventName: 'Shielded', args: { commitment: c, asset: USDG, from: NONE } }), encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [1n, 0n]), [c], { k: 's', c: [c] });
const send = (pool: string, n: Hex, block: bigint, out: [Hex, Hex] = [word(), word()]) =>
  put(pool, block, encodeEventTopics({ abi: EVENTS, eventName: 'Transferred', args: { nullifier: n } }), encodeAbiParameters([{ type: 'bytes32[2]' }], [out]), out, { k: 't', c: out, n });
const cashOut = (pool: string, n: Hex, block: bigint) =>
  put(pool, block, encodeEventTopics({ abi: EVENTS, eventName: 'Unshielded', args: { nullifier: n, asset: USDG, to: NONE } }), encodeAbiParameters([{ type: 'uint256' }], [1n]), [], { k: 'u', c: [], n });

const ordered = (pool: string, to: bigint) => rows.filter((r) => r.pool === lc(pool) && r.block <= to).sort((a, b) => (a.block === b.block ? a.index - b.index : a.block < b.block ? -1 : 1));
async function rootAt(pool: string, block: bigint): Promise<Hex> {
  const t = new IncrementalMerkleTreePoseidon();
  await t.init();
  for (const c of ordered(pool, block).flatMap((r) => r.notes)) await t.insert(hexToField(c));
  return fieldToHex(t.currentRoot) as Hex;
}
const timeOf = (b: bigint) => 1_790_000_000 - Number(HEAD0 - b) / 10;
const HEAD0 = HEAD;

/** What went to a node, as sent. */
let sent: { method: string; body: string; from?: bigint; address?: string }[] = [];
let copyAsked = 0;
/** What the node and gloam.trade do wrong, when they do. */
let broken: { logs?: boolean; shortBy?: bigint; memos?: boolean; copy?: (events: Record<string, unknown>[]) => Record<string, unknown>[] | null; receipt?: bigint } = {};
let copyTo = HEAD - 1_000n;

async function node(method: string, params: unknown[]): Promise<unknown> {
  if (method === 'eth_blockNumber') return toHex(HEAD);
  if (method === 'eth_chainId') return toHex(net.chainId);
  if (method === 'eth_getBlockByNumber') {
    const b = BigInt(params[0] as Hex);
    return { number: toHex(b), timestamp: toHex(Math.floor(timeOf(b))), hash: toHex(b, { size: 32 }), transactions: [] };
  }
  if (method === 'eth_getTransactionReceipt') return broken.receipt ? { transactionHash: params[0], blockNumber: toHex(broken.receipt), blockHash: toHex(1, { size: 32 }), status: '0x1', logs: [], transactionIndex: '0x0', gasUsed: '0x1', cumulativeGasUsed: '0x1', effectiveGasPrice: '0x1', type: '0x2', from: NONE, to: NONE, logsBloom: '0x', contractAddress: null } : null;
  if (method === 'eth_getLogs') {
    if (broken.logs) throw new Error('upstream is down');
    const f = params[0] as { address: string; fromBlock: Hex; toBlock: Hex };
    const to = BigInt(f.toBlock) - (broken.shortBy ?? 0n);
    return ordered(f.address, to)
      .filter((r) => r.block >= BigInt(f.fromBlock))
      .map((r) => ({ address: r.pool, topics: r.topics, data: r.data, blockNumber: toHex(r.block), blockHash: toHex(r.block, { size: 32 }), transactionHash: r.tx, transactionIndex: '0x0', logIndex: toHex(r.index), removed: false }));
  }
  if (method === 'eth_call') {
    const call = params[0] as { to: string; data: Hex };
    const at = typeof params[1] === 'string' && params[1].startsWith('0x') ? BigInt(params[1]) : HEAD;
    const { functionName } = decodeFunctionData({ abi: VIEWS, data: call.data });
    if (functionName === 'nextIndex') return encodeFunctionResult({ abi: VIEWS, functionName, result: BigInt(ordered(call.to, at).flatMap((r) => r.notes).length) });
    if (functionName === 'currentRoot') return encodeFunctionResult({ abi: VIEWS, functionName, result: await rootAt(call.to, at) });
    if (functionName === 'isKnownRoot') return encodeFunctionResult({ abi: VIEWS, functionName, result: true });
    throw new Error(`the node was asked ${functionName}`);
  }
  throw new Error(`method not found: ${method}`);
}

globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.pathname === '/api/vault-history') {
    copyAsked++;
    const v = url.searchParams.get('vault') === 'old' ? old : net;
    if (url.searchParams.get('network') !== net.key) return new Response('{}', { status: 404 });
    const events = ordered(v.pool, copyTo).map((r) => ({ ...r.copy!, tx: r.tx, bn: r.block.toString(), li: r.index }));
    const given = broken.copy ? broken.copy(events) : events;
    if (!given) return new Response('{}', { status: 503 });
    return new Response(JSON.stringify({ v: 1, chainId: net.chainId, pool: v.pool, toBlock: copyTo.toString(), events: given, memos: broken.memos ? [] : ordered(BOARD, copyTo).map((r) => ({ ...r.copy!, tx: r.tx, bn: r.block.toString(), li: r.index })) }));
  }
  if (url.origin !== new URL(net.rpc[0]).origin) return new Response('{}', { status: 404 });
  type Ask = { id: number; method: string; params: unknown[] };
  const asked = JSON.parse(init?.body ?? (await (input as Request).text())) as Ask | Ask[];
  const one = async (a: Ask) => {
    const f = (a.params?.[0] ?? {}) as { fromBlock?: Hex; address?: string };
    sent.push({ method: a.method, body: lc(JSON.stringify([a.method, a.params])), ...(a.method === 'eth_getLogs' ? { from: BigInt(f.fromBlock!), address: lc(f.address!) } : {}) });
    try {
      return { jsonrpc: '2.0', id: a.id, result: await node(a.method, a.params) };
    } catch (e) {
      return { jsonrpc: '2.0', id: a.id, error: { code: -32000, message: (e as Error).message } };
    }
  };
  return new Response(JSON.stringify(Array.isArray(asked) ? await Promise.all(asked.map(one)) : await one(asked)), { headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

const names = (...words: string[]) => sent.filter((r) => words.some((w) => r.body.includes(lc(w).slice(2))));

/* ------------------------------------------------------------ the phone: its store, and the engine as the WebView runs it */

const kept = new Map<string, string>();
const store = { get: async (k: string) => kept.get(k) ?? null, set: async (k: string, v: string) => void kept.set(k, v), remove: async (k: string) => void kept.delete(k) };
const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.self = globalThis;
g.Worker = class {
  constructor() {
    throw new Error('No workers here');
  }
};
g.ReactNativeWebView = {
  postMessage: (raw: string) => {
    if (fromPage(raw) === 'ready') attach((js) => void vm.runInThisContext(js));
  },
};
for (const src of [RUNNER, ENGINE_SOURCE, BRIDGE]) vm.runInThisContext(src);

/** A phone just installed (or, with `keep`, the app opened again). */
function start(keep = false) {
  if (!keep) kept.clear();
  resetVaultState({ store });
  if (!keep) resetBlockClock(store);
  resetIncoming();
  resetCompared(store);
  forgetCopies();
  broken = {};
  sent = [];
  copyAsked = 0;
}

const note = (pool: string, i: number, commitment = word(), nullifier = word()): BackupNote => ({ id: `n${i}`, chainId: net.chainId, pool, asset: USDG, amountWei: '5000000', commitment, nullifier, secret: word(), createdAt: 1 });
const mine = [note(net.pool, 1), note(net.pool, 2), note(net.pool, 3), note(old.pool, 4), note(old.pool, 5)];
const inNew = mine.filter((n) => n.pool === net.pool);
const inOld = mine.filter((n) => n.pool === old.pool);
for (const n of mine) deposit(n.pool, n.commitment as Hex, HEAD - 6_000_000n);
send(net.pool, mine[1].nullifier as Hex, HEAD - 40n);
cashOut(old.pool, mine[4].nullifier as Hex, HEAD - 3_000_000n);
// Other people's, in the same logs.
for (let i = 0n; i < 12n; i++) {
  deposit(i % 2n ? net.pool : old.pool, word(), HEAD - 5_000_000n + i);
  send(i % 2n ? net.pool : old.pool, word(), HEAD - 2_000_000n + i);
}
const secrets = mine.flatMap((n) => [n.commitment, n.nullifier!]);
const isSpent = (pool: string, n: string, blockNumber?: bigint) => clientFor(net).readContract({ address: pool as Address, abi: VIEWS, functionName: 'isSpent', args: [n as Hex], ...(blockNumber !== undefined ? { blockNumber } : {}) });
const holds = (pool: string, c: string, blockNumber?: bigint) => clientFor(net).readContract({ address: pool as Address, abi: VIEWS, functionName: 'commitmentSeen', args: [c as Hex], ...(blockNumber !== undefined ? { blockNumber } : {}) });

await test('the balance finds what was spent in both vaults, and no request names a note', async () => {
  start();
  assert.deepEqual([...(await spentOnChain(net, inNew))], ['n2']);
  assert.deepEqual([...(await spentOnChain(old, inOld))], ['n5']);
  assert.equal(copyAsked, 2, 'one copy of each vault');
  assert.equal(await holds(net.pool, mine[0].commitment), true);
  assert.equal(await holds(old.pool, mine[0].commitment), false, 'the other vault does not hold it');
  assert.equal(await isSpent(net.pool, mine[1].nullifier!, HEAD - 41n), false, 'not spent yet, a block before');
  assert.equal(await isSpent(net.pool, mine[1].nullifier!, HEAD - 40n), true);
  assert.equal(await checkUsage(mine[0], net.pool, clientFor(net)), 'open');
  assert.equal(await checkUsage(mine[1], net.pool, clientFor(net)), 'claimed');
  assert.equal(await checkUsage(note(net.pool, 9), net.pool, clientFor(net)), 'pending');
  assert.deepEqual(names(...secrets), [], 'nothing sent holds a note');
  assert.ok(!sent.some((r) => /isspent|commitmentseen/.test(r.body)));
});

await test('many notes at once are one read', async () => {
  start();
  await Promise.all([spentOnChain(net, inNew), spentOnChain(net, inNew), spentOnChain(net, inNew)]);
  assert.equal(sent.filter((r) => r.method === 'eth_getLogs').length, 1);
  assert.equal(copyAsked, 1);
});

await test('a read that went around is refused before it is sent', async () => {
  const c = vaultClient(net);
  sent = [];
  for (const [fn, w] of [['isSpent', mine[0].nullifier], ['spent', mine[0].nullifier], ['commitmentSeen', mine[0].commitment]] as const) {
    const data = encodeFunctionData({ abi: VIEWS, functionName: fn, args: [w as Hex] });
    await assert.rejects(c.call({ to: net.pool, data }), `${fn} on the new vault`);
    await assert.rejects(c.call({ to: old.pool, data }), `${fn} on the old vault`);
    const batch = encodeFunctionData({ abi: parseAbi(['function aggregate3((address target, bool allowFailure, bytes callData)[] calls) returns ((bool, bytes)[])']), args: [[{ target: net.pool, allowFailure: true, callData: data }]] });
    await assert.rejects(c.call({ to: '0xcA11bde05977b3631167028862bE2a173976CA11', data: batch }), `${fn} in a batch`);
  }
  assert.deepEqual(sent, []);
});

await test('a copy that leaves a note out is dropped, and the vault read from the chain', async () => {
  start();
  broken.copy = (events) => events.filter((e) => !(e.c as string[]).includes(mine[0].commitment));
  assert.deepEqual([...(await spentOnChain(net, inNew))], ['n2']);
  assert.ok(sent.some((r) => r.method === 'eth_getLogs' && r.from === net.deployBlock), 'read from its first block');
  assert.equal(await holds(net.pool, mine[0].commitment), true);
});

await test('a copy that swaps one note for another never says the vault holds it', async () => {
  start();
  const fake = word();
  broken.copy = (events) => events.map((e) => ({ ...e, c: (e.c as string[]).map((c) => (c === mine[0].commitment ? fake : c)) }));
  assert.equal(await holds(net.pool, fake), false, 'made up by the copy');
  assert.equal(await holds(net.pool, mine[0].commitment), true, 'the chain has it');
  assert.ok(sent.some((r) => r.method === 'eth_getLogs' && r.from === net.deployBlock));
  assert.deepEqual(names(fake, mine[0].commitment), []);
});

await test('with no copy at all the chain answers; a malformed one is not used', async () => {
  for (const bad of [() => null, (e: Record<string, unknown>[]) => e.map((x) => ({ ...x, n: 'what' })), (e: Record<string, unknown>[]) => [...e].reverse()]) {
    start();
    broken.copy = bad;
    assert.deepEqual([...(await spentOnChain(net, inNew))], ['n2']);
    assert.ok(sent.some((r) => r.method === 'eth_getLogs' && r.from === net.deployBlock));
  }
});

await test('a read that fails, or a node that answers short, fails the balance', async () => {
  start();
  broken.logs = true;
  await assert.rejects(spentOnChain(net, inNew), /Vault check unavailable/);
  assert.equal(await checkUsage(mine[0], net.pool, clientFor(net)), 'unknown', 'a claim link says it can not tell');
  broken = { shortBy: 100n, copy: () => null };
  // The node leaves out its last blocks: the vault's own count says so.
  await assert.rejects(spentOnChain(net, inNew), /Vault check unavailable/);
  assert.deepEqual(names(...secrets), [], 'and still no node was asked about a note');
  broken = {};
  assert.deepEqual([...(await spentOnChain(net, inNew))], ['n2'], 'right again once the node is');
});

await test('a new run reads on from what it kept', async () => {
  start();
  assert.equal(await holds(net.pool, mine[0].commitment), true);
  await new Promise((r) => setTimeout(r, 20));
  start(true);
  HEAD += 5n;
  send(net.pool, mine[2].nullifier as Hex, HEAD - 1n);
  assert.deepEqual([...(await spentOnChain(net, inNew))].sort(), ['n2', 'n3'], 'and sees what was spent since');
  assert.equal(await holds(net.pool, mine[0].commitment), true);
  assert.equal(copyAsked, 0);
  const reads = sent.filter((r) => r.method === 'eth_getLogs');
  assert.equal(reads.length, 1);
  assert.ok(reads[0].from! > HEAD - 3_000n, 'the last blocks only');
  assert.ok(!sent.some((r) => r.body.includes('0x' + encodeFunctionData({ abi: VIEWS, functionName: 'currentRoot' }).slice(2))), 'its notes were checked before');
});

await test('what is kept is the vault’s public sets, and a damaged copy of them is read afresh', async () => {
  const [slot] = [...kept.keys()].filter((k) => k.startsWith('gloam.vault-state'));
  assert.ok(slot);
  assert.ok(!kept.get(slot)!.includes(mine[0].secret.slice(2)));
  start(true);
  for (const bad of ['{', '{"v":1}', JSON.stringify({ v: 1, t: '9', r: true, s: [['0x1', 1]], c: [] })]) {
    kept.set(slot, bad);
    resetVaultState({ store });
    assert.deepEqual([...(await spentOnChain(net, inNew))].sort(), ['n2', 'n3']);
  }
  // Well formed, but a note short: the vault's own count says so.
  await new Promise((r) => setTimeout(r, 20));
  const j = JSON.parse(kept.get(slot)!) as { c: unknown[]; s: unknown[] };
  kept.set(slot, JSON.stringify({ ...j, c: j.c.slice(1), s: [] }));
  resetVaultState({ store });
  assert.deepEqual([...(await spentOnChain(net, inNew))].sort(), ['n2', 'n3']);
});

await test('a block the chain takes back takes its spend with it', async () => {
  start();
  assert.equal(await isSpent(net.pool, mine[2].nullifier!), true);
  rows = rows.filter((r) => !(r.pool === lc(net.pool) && r.block === HEAD - 1n));
  HEAD += 3n;
  await new Promise((r) => setTimeout(r, 1_600));
  assert.equal(await isSpent(net.pool, mine[2].nullifier!), false);
});

await test('a fast-chain payment notices the next block without waiting four seconds', async () => {
  start();
  const c = clientFor(net);
  const next = HEAD + 1n;
  const timer = setTimeout(() => { HEAD = next; broken.receipt = next; }, 150);
  try {
    const receipt = await c.waitForTransactionReceipt({ hash: word(), timeout: 2500, checkReplacement: false });
    assert.equal(receipt.blockNumber, next);
    assert.equal(receipt.status, 'success');
  } finally {
    clearTimeout(timer);
  }
});

await test('a receipt moves the next answer up to its block, however recent the last read', async () => {
  start();
  const c = clientFor(net);
  assert.equal(await isSpent(net.pool, mine[2].nullifier!), false);
  HEAD += 2n;
  send(net.pool, mine[2].nullifier as Hex, HEAD);
  assert.equal(await isSpent(net.pool, mine[2].nullifier!), false, 'read a moment ago: the same answer');
  broken.receipt = HEAD;
  await c.waitForTransactionReceipt({ hash: word(), timeout: 5_000 });
  assert.equal(await isSpent(net.pool, mine[2].nullifier!), true, 'after the receipt: the vault as of its block');
});

/* ------------------------------------------------------------ a payment message */

const key = await generateReceiveKey();
const me: BackupIdentity = { v: 1, createdAt: 1, publicSpkiB64: key.tag, privateJwk: key.privateJwk as JsonWebKey, ...(key.mlkemSeed ? { mlkemSeed: key.mlkemSeed } : {}) };
const them = await generateReceiveKey();
async function post(tag: string, inVault: boolean, block: bigint) {
  const secret = fieldToHex(hexToField(word())) as Hex;
  const { commitment } = await openNotePoseidon(secret, 1_250_000n, USDG);
  const plain = encodeNotePackage({ pool: net.pool, asset: USDG, amountWei: '1250000', secret, commitment: commitment as Hex, chainId: net.chainId });
  if (inVault) deposit(net.pool, commitment as Hex, block);
  const sealed = await sealToReceiveTag(plain, tag);
  const text = toHex(new TextEncoder().encode(sealed));
  put(BOARD, block, encodeEventTopics({ abi: EVENTS, eventName: 'PaymentMemo', args: { paymentCommitment: commitment as Hex } }), encodeAbiParameters([{ type: 'bytes' }], [text]), [], { c: commitment, m: sealed });
  return commitment as Hex;
}

await test('a payment message asks the same of a node whoever it is for, and names no note or block', async () => {
  const before = rows;
  const grid = gridOf(net, HEAD);
  assert.ok(grid.length <= 34, 'a few dozen blocks');
  // Between two of the grid's blocks, neither of them its own.
  const at = grid[grid.length - 2] + 777_777n;
  const pass = async (tag: string, inVault: boolean) => {
    rows = [...before];
    // One more note in the vault each time, so only the message differs.
    if (!inVault) deposit(net.pool, word(), at);
    const commitment = await post(tag, inVault, at);
    start();
    let error: unknown = null;
    const got = await scanIncoming([me], new Set(), [net], (_n, _b, e) => (error = e));
    assert.equal(error, null);
    assert.equal(await recheckIncoming([me], [net]), 0, 'the chain has nothing the copy left out');
    assert.deepEqual(names(commitment), [], 'no request holds the note');
    assert.ok(!sent.some((r) => r.method === 'eth_getblockbynumber' && BigInt(JSON.parse(r.body)[1][0]) === at), 'nor its block');
    return { got, commitment, asked: sent.map((r) => r.body).sort() };
  };
  const nobody = await pass(them.tag, true);
  const madeUp = await pass(key.tag, false);
  const real = await pass(key.tag, true);
  assert.equal(nobody.got.length, 0);
  assert.equal(madeUp.got.length, 0, 'a message for a note nobody paid in counts for nothing');
  assert.equal(real.got.length, 1);
  assert.equal(lc(real.got[0].commitment), lc(real.commitment));
  assert.deepEqual(madeUp.asked, nobody.asked);
  assert.deepEqual(real.asked, nobody.asked);
  assert.ok(Math.abs(real.got[0].at - timeOf(at) * 1000) < 2_000, `dated from its neighbours (${real.got[0].at} for ${timeOf(at) * 1000})`);
  rows = before;
});

await test('a payment from long ago is found at the first look, and one the copy leaves out is found from the chain after it', async () => {
  const before = rows;
  const week = 7n * 24n * 3600n * 10n;
  const boards = () => sent.filter((r) => r.method === 'eth_getlogs' && r.address === lc(BOARD));
  const scan = () => scanIncoming([me], new Set(), [net]);
  rows = [...before];
  assert.ok(HEAD - week > net.deployBlock + 200_000n, 'the vault is older than the window the chain is read for');
  const longAgo = await post(key.tag, true, net.deployBlock + 100_000n);
  start();
  assert.deepEqual((await scan()).map((p) => lc(p.commitment)), [lc(longAgo)], 'landed weeks before the window, still found');
  assert.ok(boards().every((r) => r.from! >= copyTo - 64n), 'only the blocks after the copy came from the chain');
  const without = (held: string) => scanIncoming([me], new Set([held]), [net]);
  assert.equal((await without(`${net.chainId}:${longAgo}`)).length, 0, 'one the notes hold is left out');
  assert.equal((await without(`${net.chainId + 1}:${longAgo}`)).length, 1, 'the same code held on another network is not this payment');
  // The same, with a later one the copy says nothing about.
  const leftOut = await post(key.tag, true, HEAD - 50_000n);
  start();
  broken = { memos: true };
  assert.equal((await scan()).length, 0);
  assert.equal(await recheckIncoming([me], [net]), 1);
  assert.deepEqual((await scan()).map((p) => lc(p.commitment)), [lc(leftOut)], 'found from the chain, and listed by the next scan');
  // The copy disagreed, so nothing counts as compared: the next start reads the window again.
  start(true);
  broken = { memos: true };
  await scan();
  assert.equal(await recheckIncoming([me], [net]), 1, 'compared again');
  // Once they agree, a new start has nothing left to compare.
  broken = {};
  start(true);
  await scan();
  await recheckIncoming([me], [net]);
  start(true);
  assert.equal((await scan()).length, 2);
  sent = [];
  assert.equal(await recheckIncoming([me], [net]), 0);
  assert.equal(boards().length, 0, 'already compared');
  // Signed out half way: what was being compared adds nothing.
  start();
  broken = { memos: true };
  await scan();
  const going = recheckIncoming([me], [net]);
  resetIncoming();
  assert.equal(await going, 0);
  assert.equal(await recheckIncoming([me], [net]), 0);
  broken = {};
  rows = before;
});

/* ------------------------------------------------------------ the engine */

await test('the engine asks the app about a note, never a node', async () => {
  start();
  const secret = fieldToHex(hexToField(word())) as Hex;
  const open = await openNotePoseidon(secret, 2_000_000n, USDG);
  deposit(old.pool, open.commitment as Hex, HEAD - 500n);
  send(old.pool, open.nullifier as Hex, HEAD - 400n);
  const ref = { chainId: old.chainId, pool: old.pool, rpc: old.rpc, fromBlock: old.deployBlock.toString() };
  const spend = { secret, commitment: open.commitment, amountWei: '2000000', asset: USDG };
  await assert.rejects(engine.proveFunds(ref, [spend], USDG, 1_000_000n, { verifier: 'Acme', expiresAt: Math.floor(Date.now() / 1000) + 3600 }), /already spent/);
  assert.deepEqual(names(open.nullifier), [], 'no node saw the nullifier');
  broken.logs = true;
  resetVaultState({ store });
  kept.clear();
  await assert.rejects(engine.proveFunds(ref, [spend], USDG, 1_000_000n, { verifier: 'Acme', expiresAt: Math.floor(Date.now() / 1000) + 3600 }), (e: Error) => !/already spent/.test(e.message));
  assert.deepEqual(names(open.nullifier), []);
});

console.log(`selftest-vault-state: ok (${passed} tests)`);
process.exit(0);
