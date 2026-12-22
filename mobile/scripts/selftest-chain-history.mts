/**
 * A Solana account's private history as Activity rows
 * (src/money/chains/history.ts):
 *
 *  - payments in and out, money added and cash outs are rows; split, merge,
 *    ring entry, a transfer to itself and a token Gloam doesn't list are not
 *  - a move this phone wrote down keeps its own row (no second one)
 *  - rows say only what the history knows: no recipient, no fee (null), the
 *    dollar value only where a price gives one, the time from the clock given
 *  - the same transaction in two of the phone's accounts makes two rows
 *  - malformed entries are skipped, never shown
 *
 * Run: npx tsx scripts/selftest-chain-history.mts
 */
import assert from 'node:assert/strict';

import { FROM_A_WALLET, PRIVATE_PAYMENT, TO_A_WALLET, historyMoves } from '../src/money/chains/history.ts';
import { seenBy } from '../src/money/chains/moves.ts';
import type { SolanaHistoryRow } from '../src/money/chains/types.ts';

let n = 0;
const ok = (name: string, f: () => void) => {
  f();
  n++;
  console.log(`ok  ${name}`);
};

const SIG = (c: string) => c.repeat(88).slice(0, 88);
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const row = (over: Partial<SolanaHistoryRow>): SolanaHistoryRow => ({
  signature: SIG('A'),
  slot: '484000000',
  index: 0,
  kind: 'privateTransfer',
  direction: 'inbound',
  asset: 'usdc',
  mint: USDC,
  amount: '12500000',
  ...over,
});
const when = (slot: number) => slot * 1000;
const none = new Set<string>();

ok('payments in and out, adds and cash outs are rows', () => {
  const rows = [
    row({ signature: SIG('B'), direction: 'inbound' }),
    row({ signature: SIG('C'), direction: 'outbound' }),
    row({ signature: SIG('D'), kind: 'deposit', direction: 'inbound' }),
    row({ signature: SIG('E'), kind: 'publicWithdrawal', direction: 'outbound' }),
  ];
  const m = historyMoves('solana:abc', rows, none, when, {});
  assert.deepEqual(
    m.map((x) => [x.kind, x.who]),
    [
      ['in', PRIVATE_PAYMENT],
      ['out', PRIVATE_PAYMENT],
      ['add', FROM_A_WALLET],
      ['cashout', TO_A_WALLET],
    ],
  );
  for (const x of m) {
    assert.equal(x.network, 'Solana');
    assert.equal(x.symbol, 'USDC');
    assert.equal(x.usd, 12.5);
    assert.equal(x.hiddenAmount, undefined);
    assert.equal(x.at, 484000000 * 1000);
    assert.equal(x.account?.history, true);
    assert.match(x.account!.explorer!, /^https:\/\/solscan\.io\/tx\//);
  }
});

ok('internal parts, transfers to itself and unlisted tokens are not rows', () => {
  const rows = [
    row({ kind: 'split' }),
    row({ kind: 'merge' }),
    row({ kind: 'ringEntry' }),
    row({ direction: 'selfTransfer' }),
    row({ kind: 'deposit', direction: 'outbound' }),
    row({ kind: 'publicWithdrawal', direction: 'inbound' }),
    row({ asset: null, mint: 'So11111111111111111111111111111111111111112' }),
    row({ amount: '0' }),
  ];
  assert.deepEqual(historyMoves('solana:abc', rows, none, when, {}), []);
});

ok('a move this phone wrote down keeps its own row', () => {
  const rows = [row({ signature: SIG('F'), direction: 'outbound' }), row({ signature: SIG('G') })];
  const m = historyMoves('solana:abc', rows, new Set([SIG('F')]), when, {});
  assert.deepEqual(
    m.map((x) => x.kind),
    ['in'],
  );
});

ok('rows say only what the history knows', () => {
  const [inRow, outRow, cash] = historyMoves(
    'solana:abc',
    [row({}), row({ signature: SIG('H'), direction: 'outbound' }), row({ signature: SIG('J'), kind: 'publicWithdrawal', direction: 'outbound' })],
    none,
    when,
    {},
  );
  assert.equal(inRow!.account?.fee, 'Free');
  assert.equal(outRow!.account?.fee, null);
  assert.equal(cash!.account?.fee, null);
  for (const x of [inRow!, outRow!, cash!]) assert.equal(x.account?.got, null);
  assert.match(cash!.account!.sees, /^Your private account, the address and the amount are public\.$/);
  assert.equal(inRow!.to, undefined);
});

ok('a token that is not a dollar shows its dollar value only with a price', () => {
  const sol = row({ asset: 'sol', mint: 'So11111111111111111111111111111111111111112', amount: '2000000000' });
  const priced = historyMoves('solana:abc', [sol], none, when, { solana: 150 });
  assert.equal(priced[0]!.usd, 300);
  assert.equal(priced[0]!.symbol, 'SOL');
  const unpriced = historyMoves('solana:abc', [sol], none, when, {});
  assert.equal(unpriced[0]!.hiddenAmount, true);
  assert.equal(unpriced[0]!.usd, 0);
});

ok('the same transaction in two accounts makes two rows', () => {
  const a = historyMoves('solana:one', [row({ direction: 'outbound' })], none, when, {});
  const b = historyMoves('solana:two', [row({ direction: 'inbound' })], none, when, {});
  assert.notEqual(a[0]!.id, b[0]!.id);
});

// Solana shows the private account a cash out leaves (SDK solanaInfo); Starknet does not.
ok('a Solana cash out never says the account is hidden', () => {
  const [m] = historyMoves('solana:abc', [row({ kind: 'publicWithdrawal', direction: 'outbound' })], none, when, {});
  assert.equal(m!.kind, 'cashout');
  assert.equal(seenBy({ chain: 'solana', kind: 'cashout' }), m!.account!.sees);
  assert.match(seenBy({ chain: 'starknet', kind: 'cashout' }), /Which private account it came from is not\.$/);
});

ok('malformed entries are skipped', () => {
  const rows = [row({ signature: 'not a signature' }), row({ amount: '-5' }), row({ amount: '1.5' }), row({ slot: 'x' })];
  assert.deepEqual(historyMoves('solana:abc', rows, none, when, {}), []);
});

console.log(`selftest-chain-history: ${n} checks passed`);
