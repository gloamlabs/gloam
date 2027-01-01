/**
 * Money said to be on its way that isn't (28 December 2026: 200 USDG "on its
 * way" for a day, with nothing to press).
 *
 *  - a deposit that was refused, cancelled in the wallet or reverted leaves the
 *    list at once, though the backup keeps its note; one whose answer got lost stays
 *  - after ten minutes unseen it stops being called on its way, after a day it
 *    leaves, and either way it counts if the vault shows it after all
 *  - a bridge order nobody has paid never says "on its way", can be let go of,
 *    and shows again if money reached its address after all
 *  - an order kept by an app from before still opens, and two orders don't
 *    overwrite each other
 *
 * Nothing is sent. Run: npx tsx scripts/selftest-stuck-money.mts (with the live flags on)
 */
import './stub-images.mts';
import assert from 'node:assert/strict';
import type { Hex, PublicClient } from 'viem';

process.env.EXPO_PUBLIC_MONEY_LIVE = '1';
process.env.EXPO_PUBLIC_MONEY_SEND_LIVE = '1';

const { MONEY_NETWORKS } = await import('../src/money/config');
const { executeDeposit, MaybeSent } = await import('../src/money/deposit').then(async (d) => ({ ...d, ...(await import('../src/money/landing')) }));
const { GasNotSent, GasMaybeSent } = await import('../src/money/gasStation');
const { createNoteStore, combineNotes, markNote } = await import('../src/money/vault/notes');
const { keysFromSecret, openBackup } = await import('../src/money/recovery');
const { sealBackup } = await import('../src/money/backupWrite');
const { moneyInMoves, NOT_IN } = await import('../src/money/history');
const { BRIDGE_ADDRESSES_SINCE, addressRetired, bridgeRow, bridgesIn, openFor, withBridge, OPEN_BRIDGE_TTL_MS } = await import('../src/money/bridgeIn');
type DepositPlan = import('../src/money/deposit').DepositPlan;
type OpenBridge = import('../src/money/bridgeIn').OpenBridge;

let done = 0;
const ok = (m: string) => {
  done++;
  console.log(`ok  ${m}`);
};

const wallet = '0x1111111111111111111111111111111111111111' as const;
const w = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex;
const MIN = 60_000;

// The wallet check answers "allowed"; nothing else is asked for.
globalThis.fetch = (async (input: RequestInfo | URL) => {
  assert.ok(String(input).endsWith('/api/screen'), `nothing but the wallet check is asked for: ${input}`);
  return new Response(JSON.stringify({ allowed: true }), { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

function world(chainId: number, route: 'sponsored' | 'native') {
  const net = MONEY_NETWORKS.find((n) => n.chainId === chainId)!;
  const token = net.stables[0]!;
  const data = new Map<string, string>();
  const store = createNoteStore(wallet, { get: async () => new Uint8Array(32).fill(7), set: async () => {}, clear: async () => {} }, {
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => void data.set(k, v),
    remove: async (k) => void data.delete(k),
  });
  const keys = keysFromSecret(new Uint8Array(32).fill(8));
  let remote = { c: sealBackup(keys, { v: 1, savedAt: 1, notes: [] }), n: 1, t: 1 };
  const backup = {
    get: async () => remote,
    put: async (b: { c: string; n: number }) => {
      remote = { c: b.c, n: b.n, t: 1 };
      return { status: 200, data: { n: b.n, t: 1 } };
    },
  };
  const at = Date.now();
  const chain = { nonce: 4, receipt: 'success' as 'success' | 'reverted' };
  const client = {
    estimateFeesPerGas: async () => ({ maxFeePerGas: 2n, maxPriorityFeePerGas: 1n }),
    getTransactionCount: async () => chain.nonce,
    waitForTransactionReceipt: async () => ({ status: chain.receipt }),
    getTransactionReceipt: async () => ({ status: chain.receipt }),
  } as unknown as PublicClient;
  const plan = {
    net,
    token,
    wallet,
    amountWei: 200n * 10n ** BigInt(token.decimals),
    calls: [{ kind: 'deposit', to: net.pool, data: '0x3b3b57de', value: 0n, gas: 100_000n }],
    note: { id: `${at}-0xabc123`, chainId, pool: net.pool, asset: token.address, amountWei: (200n * 10n ** BigInt(token.decimals)).toString(), commitment: w(77), secret: w(5), createdAt: at, status: 'open', source: 'local', from: wallet },
    simulation: { ok: true, detail: null, gasUsed: [90_000n] },
    fee: { coin: 'ETH', route: { kind: route } },
  } as unknown as DepositPlan;
  const list = async (later = 0) => moneyInMoves(combineNotes(openBackup(keys, remote.c).notes as never, await store.list()), {}, at + later);
  return { net, plan, store, keys, backup, client, chain, list };
}

// ---------------------------------------------------------------- deposits
for (const [name, what] of [
  ['cancelled in the wallet', { sendTx: async () => Promise.reject(new Error('Cancelled')) }],
  ['reverted on the network', { sendTx: async () => w(9), receipt: 'reverted' }],
] as const) {
  const x = world(8453, 'native');
  if ('receipt' in what) x.chain.receipt = what.receipt;
  await assert.rejects(executeDeposit(x.plan, { store: x.store, keys: x.keys, backup: x.backup as never, client: x.client, sendTx: what.sendTx as never }));
  assert.deepEqual(await x.list(), [], 'gone from the list at once');
  const kept = (await x.store.list())[0]!;
  assert.ok(kept.sendFailed && kept.sweepPending, 'the note is kept, marked, and never counted');
  // It lands after all: the read that finds it in the vault clears the mark.
  await markNote(x.store, kept, { sweepPending: false, sendFailed: undefined });
  const [row] = await x.list();
  assert.ok(row && row.state === undefined && row.usd === 200, 'and it shows as added');
  ok(`a deposit ${name} isn't "on its way", and counts if it lands after all`);
}
{
  const x = world(8453, 'native');
  const sendTx = async () => {
    x.chain.nonce++;
    throw new Error('timed out');
  };
  await assert.rejects(executeDeposit(x.plan, { store: x.store, keys: x.keys, backup: x.backup as never, client: x.client, sendTx: sendTx as never }), MaybeSent);
  assert.equal((await x.list())[0]?.eta, 'Making it private');
  assert.equal((await x.list(11 * MIN))[0]?.eta, NOT_IN);
  assert.deepEqual(await x.list(25 * 60 * MIN), []);
  await markNote(x.store, (await x.store.list())[0]!, { sendFailed: true });
  assert.deepEqual(await x.list(11 * MIN), []);
  ok('one whose answer got lost stays, says it isn\'t in after ten minutes, and can be let go of');
}
{
  const x = world(4663, 'sponsored');
  // The call shape is checked before a paid-for deposit goes out; here only what happens to its note matters.
  const { encodeFunctionData } = await import('viem');
  const { vaultAbi } = await import('../src/money/deposit');
  x.plan.calls[0]!.data = encodeFunctionData({ abi: vaultAbi, functionName: 'shieldBound', args: [x.plan.token.address, x.plan.amountWei, w(77), '0xaabb'] } as never);
  const deps = { store: x.store, keys: x.keys, backup: x.backup as never, client: x.client, sendTx: (async () => w(1)) as never };
  await assert.rejects(executeDeposit(x.plan, { ...deps, sendSponsored: async () => Promise.reject(new GasNotSent('refused')) }), /refused/);
  assert.deepEqual(await x.list(), []);
  const y = world(4663, 'sponsored');
  y.plan.calls[0]!.data = x.plan.calls[0]!.data;
  await assert.rejects(executeDeposit(y.plan, { store: y.store, keys: y.keys, backup: y.backup as never, client: y.client, sendTx: (async () => w(1)) as never, sendSponsored: async () => Promise.reject(new GasMaybeSent('no answer')) }), /no answer/);
  assert.equal((await y.list()).length, 1);
  ok('Robinhood Chain, its fee paid by Gloam: refused leaves the list, no answer stays');
}

// ---------------------------------------------------------------- bridge orders
const now = Date.now();
const order = (id: string, over: Partial<OpenBridge> = {}): OpenBridge => ({ requestId: id, depositAddress: '0xd', from: 'Robinhood Chain', symbol: 'USDG', amount: '200', land: 'Base', landChainId: 8453, landToken: '0xt', receiveSymbol: 'USDC', at: now, wallet, ...over });
{
  const o = order('a');
  for (const s of [null, 'waiting'] as const) assert.ok(!/on its way/i.test(JSON.stringify(bridgeRow(o, s))), 'nothing has set off');
  assert.equal(bridgeRow(o, 'waiting')?.title, 'Waiting for 200 USDG');
  assert.equal(bridgeRow(o, 'moving')?.title, 'On its way from Robinhood Chain');
  assert.equal(bridgeRow(o, 'done')?.title, "It's here");
  const gone = order('a', { dropped: true });
  assert.equal(bridgeRow(gone, null), null);
  assert.equal(bridgeRow(gone, 'waiting'), null);
  assert.ok(bridgeRow(gone, 'moving') && bridgeRow(gone, 'done') && bridgeRow(gone, 'refunded'), 'late money brings it back');
  // The bridge was paused on 1 January 2027: an address from before is not offered, its order is still followed.
  assert.ok(addressRetired(order('a', { at: BRIDGE_ADDRESSES_SINCE - 1 })) && !addressRetired(order('a', { at: BRIDGE_ADDRESSES_SINCE })));
  assert.equal(bridgeRow(order('a', { at: BRIDGE_ADDRESSES_SINCE - 1 }), 'moving')?.title, 'On its way from Robinhood Chain');
  ok('an unpaid order never says "on its way"; one let go of comes back only if money does');
}
{
  assert.deepEqual(bridgesIn(null), []);
  assert.deepEqual(bridgesIn({ nonsense: 1 }), []);
  assert.deepEqual(bridgesIn(order('old')).map((o) => o.requestId), ['old']);
  const two = withBridge(bridgesIn(order('old')), order('new', { at: now + 1 }), now + 1);
  assert.deepEqual(two.map((o) => o.requestId), ['new', 'old']);
  assert.deepEqual(withBridge([order('stale', { at: now - OPEN_BRIDGE_TTL_MS - 1 })], order('x'), now).map((o) => o.requestId), ['x']);
  assert.ok(openFor(two[1], wallet, now) && !openFor(two[1], '0x2222222222222222222222222222222222222222', now));
  ok('an order kept by an older app opens, and a second one doesn\'t replace the first');
}

// ---------------------------------------------------------------- a cash out to another network
{
  const { cashOutRecord } = await import('../src/money/spend');
  const { sentMoves } = await import('../src/money/history');
  const { crossingPage, crossingSteps } = await import('../src/money/crossing');
  const net = MONEY_NETWORKS.find((n) => n.chainId === 4663)!;
  const to = '0x7a3f00000000000000000000000000000000c21e';
  const base = { net, token: net.stables[0]!, amountWei: 200_000_000n, to: '0x4c1D000000000000000000000000000000007e1a' as const };
  const quote = { requestId: w(3), depositAddress: base.to, recipient: to, destination: { id: 'base-usdc', chainId: 8453, chain: 'Base', symbol: 'USDC', logo: '', decimals: 6 }, receive: { amount: '198.9', minimum: '198', amountRaw: '198900000', minimumRaw: '198000000' } };
  const kept = cashOutRecord({ ...base, crossChain: quote as never }, w(9), now);
  const [row] = sentMoves([kept], {}, now);
  assert.equal(row!.to, to, 'the row names the address that was typed, never the one-time address');
  assert.ok(!row!.who.includes('4c1D') && row!.who.endsWith('on Base'));
  assert.deepEqual(row!.crossing, { chain: 'Base', order: w(3), address: base.to, symbol: 'USDC', got: '198900000', decimals: 6 });
  assert.equal(sentMoves([cashOutRecord(base, w(9), now)], {}, now)[0]!.crossing, undefined, 'a cash out on its own network has nothing to cross');
  const { cross: _c, ...older } = kept.sent!;
  void _c;
  assert.deepEqual(sentMoves([{ ...kept, sent: older }], {}, now)[0]!.crossing, { chain: 'Base' }, 'one from before orders were kept');
  assert.deepEqual(crossingSteps('Base', '0x7a3f…c21e', null), ['Left your private balance', 'Crossing to Base', 'At 0x7a3f…c21e']);
  assert.ok(/Back in your Gloam wallet/.test(crossingSteps('Base', 'x', 'refunded')[2]));
  assert.equal(crossingPage('Base', w(4)), `https://basescan.org/tx/${w(4)}`);
  assert.equal(crossingPage('Base', 'javascript:alert(1)'), null);
  ok('a cash out to another network keeps its order, so its card can say when it arrives');
}

console.log(`selftest-stuck-money: ${done} passed`);
process.exit(0);
