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

import { landedUnseen } from '../src/money/chains/moves.ts';
import { FROM_A_WALLET, PRIVATE_PAYMENT, TAKEN_BACK, TO_ACCEPT, TO_A_WALLET, historyMoves, stellarHistoryMoves } from '../src/money/chains/history.ts';
import { seenBy } from '../src/money/chains/moves.ts';
import type { SolanaHistoryRow, StellarHistoryRow } from '../src/money/chains/types.ts';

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

ok('the 0.5% that follows a cash out is part of it, not a cash out of its own', () => {
  const SOLM = 'So11111111111111111111111111111111111111112';
  const out = (c: string, slot: string, amount: string, over: Partial<SolanaHistoryRow> = {}) => row({ signature: SIG(c), slot, kind: 'publicWithdrawal', direction: 'outbound', asset: 'sol', mint: SOLM, amount, ...over });
  // 0.25 SOL: 0.24875 to the address, then 0.00125 to Gloam.
  const pair = [out('K', '484000100', '1250000'), out('J', '484000000', '248750000')];
  const m = historyMoves('solana:abc', pair, none, when, { solana: 100 });
  assert.equal(m.length, 1);
  assert.equal(m[0]!.usd, 25);
  assert.equal(m[0]!.units, 0.25);
  assert.match(m[0]!.account!.fee!, /0\.00125 SOL \(0\.5%\)/);
  assert.match(m[0]!.account!.got!, /0\.24875 SOL/);
  // This phone wrote the cash out down: its fee still gets no row.
  assert.deepEqual(historyMoves('solana:abc', pair, new Set([SIG('J')]), when, { solana: 100 }), []);
  // Another amount, another coin, too late, or something else in between: a cash out like any other.
  for (const other of [
    out('K', '484000100', '1250001'),
    out('K', '484000100', '1250000', { asset: 'usdc', mint: USDC }),
    out('K', '484003001', '1250000'),
  ])
    assert.equal(historyMoves('solana:abc', [other, pair[1]!], none, when, {}).length, 2);
  assert.equal(historyMoves('solana:abc', [...pair, out('L', '484000050', '7000000', { kind: 'privateTransfer' })], none, when, {}).length, 3);
  // Two alike in a row each have their own.
  const twice = [...pair, out('M', '484000200', '248750000'), out('N', '484000300', '1250000')];
  assert.equal(historyMoves('solana:abc', twice, none, when, {}).length, 2);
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

/* Stellar */
const TX = (c: string) => c.repeat(64);
const G = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const xlm = (over: Partial<StellarHistoryRow>): StellarHistoryRow => ({ key: 'k1', label: 'Received', ledger: 5, amount: '125000000', status: 'final', payment: null, party: null, people: null, at: 1_766_000_000_000, exact: true, tx: TX('a'), ...over });
const on = (rows: StellarHistoryRow[], kept: { tx: string; kind: string; got: string; to?: string }[] = []) => stellarHistoryMoves('stellar:abc', rows, kept);

ok('stellar: every kind of row, with who only where the network shows it', () => {
  const [inn, out, pay, team, cash, away] = on([
    xlm({}),
    xlm({ key: 'k2', label: 'Shielded', status: null, party: G }),
    xlm({ key: 'k3', label: 'Sent', status: null }),
    xlm({ key: 'k4', label: 'Sent', status: null, people: 5 }),
    xlm({ key: 'k5', label: 'Cashed out', status: null, party: G }),
    xlm({ key: 'k6', label: 'Cashed out', status: null, party: `C${G.slice(1)}` }),
  ]);
  assert.deepEqual([inn, out, pay, team, cash, away].map((m) => m!.kind), ['in', 'add', 'out', 'out', 'cashout', 'cashout']);
  assert.equal(inn!.who, PRIVATE_PAYMENT);
  assert.equal(inn!.usd, 12.5);
  assert.equal(inn!.network, 'Stellar');
  assert.equal(inn!.state, undefined);
  assert.equal(out!.who, 'From GBBD47…FLA5');
  assert.equal(pay!.who, PRIVATE_PAYMENT);
  assert.equal(team!.who, 'Payroll, up to 5 people');
  assert.equal(cash!.who, 'To GBBD47…FLA5');
  assert.equal(away!.who, 'To another network');
  assert.equal(cash!.account!.explorer, `https://stellar.expert/explorer/public/tx/${TX('a')}`);
});

ok('stellar: a payment to accept waits, and one taken back never counted', () => {
  const [wait, back] = on([xlm({ status: 'open', payment: '77' }), xlm({ key: 'k2', status: 'taken back' })]);
  assert.equal(wait!.state, 'arriving');
  assert.equal(wait!.eta, TO_ACCEPT);
  assert.deepEqual(wait!.account!.accept, { account: 'stellar:abc', payment: '77' });
  assert.match(wait!.account!.sees, /take it back until you accept/);
  assert.equal(back!.who, TAKEN_BACK);
  assert.equal(back!.account!.back, true);
  assert.equal(back!.account!.accept, undefined);
  assert.equal(back!.state, undefined);
});

ok('stellar: a move this phone wrote down keeps its own row', () => {
  const rows = [xlm({ label: 'Sent', status: null }), xlm({ key: 'k2', label: 'Cashed out', status: null, tx: null, exact: false, amount: '99500000' }), xlm({ key: 'k3', label: 'Cashed out', status: null, tx: null, exact: false, amount: '99500000' })];
  const kept = [{ tx: TX('a'), kind: 'out', got: '125000000' }, { tx: TX('b'), kind: 'cashout', got: '99500000' }];
  const left = on(rows, kept);
  assert.equal(left.length, 1, 'one of the two old cash outs is the kept one, never both');
  assert.equal(left[0]!.kind, 'cashout');
  // the same transaction can also have paid this account: that stays
  assert.equal(on([xlm({})], [{ tx: TX('a'), kind: 'out', got: '125000000' }]).length, 1);
});

ok('stellar: a link made here and one claimed here show once each', () => {
  const paid = xlm({ label: 'Sent', status: null });
  const claimed = xlm({ key: 'k2', tx: TX('b') });
  const link = { tx: TX('a'), kind: 'link', got: '125000000', to: 'xlm-link-1' };
  const claim = { tx: TX('b'), kind: 'claim', got: '125000000', to: 'link' };
  assert.deepEqual(on([paid, claimed], [link, claim]), []);
  // paid, but which transaction it was isn't known: it stands for one payment of its amount, whatever its transaction
  assert.equal(on([paid, xlm({ key: 'k3', label: 'Sent', status: null, tx: TX('c') })], [{ ...link, tx: landedUnseen('xlm-link-1') }]).length, 1);
  // not paid yet: it stands for nothing
  assert.equal(on([paid, xlm({ key: 'k3', label: 'Sent', status: null, tx: null, exact: false })], [{ ...link, tx: 'xlm-link-1' }]).length, 2);
});

ok('stellar: a row with no time or no amount is left out', () => {
  assert.deepEqual(on([xlm({ at: null }), xlm({ amount: '0' }), xlm({ amount: '-1' }), xlm({ key: '' }), xlm({ label: 'Else' as 'Sent' })]), []);
});

console.log(`selftest-chain-history: ${n} checks passed`);
