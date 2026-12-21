/**
 * A Starknet account's history as Activity rows (src/money/chains/history.ts
 * starknetHistoryMoves), and the block clock that times them
 * (src/money/chains/starknetClock.ts):
 *
 *  - the clock: real Starknet block times (starknet_getBlockWithTxHashes,
 *    read 21 December 2026) come out within five minutes; a phone reading that
 *    doesn't fit the build's points isn't kept, one that does is
 *  - a payment from another account is one row, with who paid; the rest of
 *    its transaction (their fee, their change) is theirs and makes none
 *  - an add shows what reached the private balance (its fee comes out of it)
 *  - a payment and a cash out show who or where, and the relay's fee when the
 *    transaction carries it; the fee is never a row of its own
 *  - notes merged inside the account, a swap, the account's opening and a
 *    token Gloam doesn't list are not rows
 *  - a move this phone wrote down keeps its own row, however its hash is padded
 *  - rows link to the transaction and take their time from the clock given
 *  - malformed entries are skipped, never shown
 *
 * Run: npx tsx scripts/selftest-starknet-history.mts
 */
import assert from 'node:assert/strict';

import { FROM_A_WALLET, starknetHex, starknetHistoryMoves } from '../src/money/chains/history.ts';
import { STARKNET_BUILT_POINTS, starknetClock } from '../src/money/chains/starknetClock.ts';
import type { StarknetHistoryAction, StarknetHistoryTx } from '../src/money/chains/types.ts';

let n = 0;
const ok = (name: string, f: () => void) => {
  f();
  n++;
  console.log(`ok  ${name}`);
};

const ME = '0x04a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d';
const THEM = '0x7f6e5d4c3b2a1908f7e6d5c4b3a29180f7e6d5c4b3a29180f7e6d5c4b3a2918';
const WALLET = '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const RELAY = '0x05555555555555555555555555555555555555555555555555555555555555';
const TX = '0x3e8a51c0ffee';
const act = (over: Partial<StarknetHistoryAction>): StarknetHistoryAction => ({ type: 'transferReceived', asset: 'usdc', amount: '25000000', other: THEM, ...over });
const tx = (actions: StarknetHistoryAction[], over: Partial<StarknetHistoryTx> = {}): StarknetHistoryTx => ({ tx: TX, block: 19800000, actions, ...over });
const when = (block: number) => block * 1000;
const none = new Set<string>();
const rows = (txs: StarknetHistoryTx[], kept: Set<string> = none) => starknetHistoryMoves('starknet:abc', ME, txs, kept, when);

ok('the clock gives real Starknet block times within five minutes', () => {
  const real: [number, number][] = [
    [18000000, 1794739029],
    [18700000, 1795914895],
    [19500000, 1797265029],
  ];
  for (const [block, s] of real) {
    const off = Math.abs(starknetClock.time(block) - s * 1000);
    assert.ok(off < 5 * 60_000, `block ${block} is ${Math.round(off / 1000)} s off`);
  }
  // A built point is its own time.
  const [b, t] = STARKNET_BUILT_POINTS[5]!;
  assert.equal(starknetClock.time(b), t);
});

ok("a phone reading that doesn't fit the build's points isn't kept; one that does is", () => {
  const [lastBlock, lastMs] = STARKNET_BUILT_POINTS[STARKNET_BUILT_POINTS.length - 1]!;
  // 100,000 blocks later, an hour on: 0.036 s a block, so the phone's clock is wrong.
  assert.deepEqual(starknetClock.withPoint([], [lastBlock + 100_000, lastMs + 3_600_000], lastMs + 3_600_000), []);
  // 100,000 blocks later, 46.8 hours on: 1.68 s a block.
  const later = lastMs + 168_000_000;
  const kept = starknetClock.withPoint([], [lastBlock + 100_000, later], later);
  assert.deepEqual(kept, [[lastBlock + 100_000, later]]);
  // Past the build's last point, the phone's point times the blocks around it.
  assert.ok(Math.abs(starknetClock.time(lastBlock + 100_000, kept) - later) < 1000);
});

ok('a payment from another account is one row, with who paid; the rest of its transaction is theirs', () => {
  const out = rows([tx([act({}), act({ type: 'fee', other: RELAY, amount: '20000' }), act({ type: 'transferSent', other: ME, amount: '1000' })])]);
  assert.equal(out.length, 1);
  const r = out[0]!;
  assert.equal(r.kind, 'in');
  assert.equal(r.usd, 25);
  assert.equal(r.symbol, 'USDC');
  assert.equal(r.network, 'Starknet');
  assert.equal(r.who, `${starknetHex(THEM).slice(0, 6)}…${THEM.slice(-4)}`);
  assert.equal(r.account?.fee, 'Free');
  assert.equal(r.account?.got, null);
  assert.equal(r.account?.history, true);
  // A payment from itself (its own change) is not one.
  assert.deepEqual(rows([tx([act({ other: ME })])]), []);
});

ok('an add shows what reached the private balance', () => {
  const out = rows([tx([act({ type: 'deposit', other: WALLET, amount: '10000000' }), act({ type: 'fee', other: RELAY, amount: '50000' })])]);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.kind, 'add');
  assert.equal(out[0]!.usd, 9.95);
  assert.equal(out[0]!.who, `From ${WALLET.slice(0, 6)}…${WALLET.slice(-4)}`);
  assert.equal(out[0]!.account?.fee, null);
  // With no address given, it says only that it came from a wallet.
  assert.equal(rows([tx([act({ type: 'deposit', other: null, amount: '10000000' })])])[0]!.who, FROM_A_WALLET);
});

ok("a payment and a cash out show who or where, and the relay's fee; the fee is never a row", () => {
  const paid = rows([tx([act({ type: 'transferSent', other: THEM, amount: '5000000' }), act({ type: 'fee', other: RELAY, amount: '20000' })])]);
  assert.equal(paid.length, 1);
  assert.equal(paid[0]!.kind, 'out');
  assert.equal(paid[0]!.usd, 5);
  assert.equal(paid[0]!.who, `${starknetHex(THEM).slice(0, 6)}…${THEM.slice(-4)}`);
  assert.equal(paid[0]!.account?.fee, '0.02 USDC');
  const out = rows([tx([act({ type: 'withdrawal', other: WALLET, amount: '7000000' }), act({ type: 'fee', other: RELAY, amount: '20000' })])]);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.kind, 'cashout');
  assert.equal(out[0]!.who, `To ${WALLET.slice(0, 6)}…${WALLET.slice(-4)}`);
  assert.equal(out[0]!.account?.fee, '0.02 USDC');
  // Without a fee in the transaction, none is shown.
  assert.equal(rows([tx([act({ type: 'withdrawal', other: WALLET, amount: '7000000' })])])[0]!.account?.fee, null);
});

ok('merged notes, a swap, the opening and an unlisted token are not rows', () => {
  const out = rows([
    tx([act({ type: 'transferSelf', other: null, amount: '3000000' })]),
    tx([act({ type: 'swap', asset: null, amount: null, other: THEM })], { tx: '0x2' }),
    tx([act({ type: 'register', asset: null, amount: null, other: null })], { tx: '0x3' }),
    tx([act({ type: 'transferSent', asset: null, amount: '3000000' })], { tx: '0x4' }),
    tx([act({ type: 'transferReceived', asset: null })], { tx: '0x5' }),
  ]);
  assert.deepEqual(out, []);
});

ok('a move this phone wrote down keeps its own row, however its hash is padded', () => {
  const kept = new Set([starknetHex(`0x${'0'.repeat(52)}3e8a51c0ffee`)]);
  assert.deepEqual(rows([tx([act({})])], kept), []);
  assert.equal(rows([tx([act({})], { tx: '0x3e8a51c0fff0' })], kept).length, 1);
});

ok('rows link to the transaction and take their time from the clock given', () => {
  const r = rows([tx([act({})])])[0]!;
  assert.equal(r.account?.explorer, `https://voyager.online/tx/0x${'0'.repeat(52)}3e8a51c0ffee`);
  assert.equal(r.at, 19800000 * 1000);
  // Two accounts on this phone in one transaction make two rows.
  const other = starknetHistoryMoves('starknet:def', THEM, [tx([act({ type: 'transferSent', other: ME })])], none, when);
  assert.notEqual(r.id, other[0]!.id);
});

ok('malformed entries are skipped', () => {
  const bad = [
    tx([act({})], { tx: 'not a hash' }),
    tx([act({})], { block: -1 }),
    tx([act({ amount: '-5' })], { tx: '0x6' }),
    tx([act({ amount: '1.5' })], { tx: '0x7' }),
    tx([act({ amount: '0' })], { tx: '0x8' }),
    tx([act({ other: 'nobody' })], { tx: '0x9' }),
    { tx: '0xa', block: 19800000 } as unknown as StarknetHistoryTx,
  ];
  assert.deepEqual(rows(bad), []);
  assert.deepEqual(starknetHistoryMoves('starknet:abc', 'not an address', [tx([act({})])], none, when), []);
});

console.log(`selftest-starknet-history: ${n} checks passed`);
