/**
 * Whether a cash out can be tied back to the person (src/money/cashOutLink.ts).
 * Pure: no storage, no network. Run: npx tsx scripts/selftest-cash-out-link.mts
 */
import assert from 'node:assert/strict';

import { cashOutLink } from '../src/money/cashOutLink';

const NOW = Date.UTC(2026, 11, 22, 12);
const DAY = 86_400_000;
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const OWNER = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const OLD_WALLET = '0xAbCdEf0000000000000000000000000000000001';
const usd = (n: number) => BigInt(Math.round(n * 1e6));
type Note = Parameters<typeof cashOutLink>[0]['notes'][number];

const added = (n: number, at: number, more: Partial<Note> = {}): Note => ({ id: `${at}-0xabcdef12`, chainId: 8453, asset: USDC, amountWei: usd(n).toString(), createdAt: at, from: OWNER, source: 'local', ...more });
const paid = (n: number, at: number, more: Partial<Note> = {}): Note => added(n, at, { id: `imp-rx-0x${at.toString(16)}`, ...more });
const ask = (amount: number, notes: Note[], more: Partial<Parameters<typeof cashOutLink>[0]> = {}) =>
  cashOutLink({ notes, chainId: 8453, asset: USDC, decimals: 6, stable: true, amountWei: usd(amount), to: OTHER, owner: OWNER, now: NOW, ...more });

let passed = 0;
const test = (name: string, fn: () => void) => {
  fn();
  passed++;
  console.log(`ok ${name}`);
};

test('nothing to match says nothing', () => {
  assert.equal(ask(40, []), null);
  assert.equal(ask(40, [added(100, NOW - 5 * DAY)]), null);
});

test('your own Gloam wallet, in any case', () => {
  assert.equal(ask(40, [], { to: OWNER.toUpperCase().replace('0X', '0x') })?.kind, 'wallet');
});

test('a wallet you added from, however long ago and on any network', () => {
  const l = ask(40, [added(9, NOW - 300 * DAY, { from: OLD_WALLET, chainId: 1 })], { to: OLD_WALLET.toLowerCase() });
  assert.equal(l?.kind, 'wallet');
  assert.match(l!.text, /added money from this wallet/);
});

test("a payment's `from` is not a wallet you added from", () => {
  assert.equal(ask(40, [paid(9, NOW - 5 * DAY, { from: OTHER })]), null);
});

test('the same amount offers a rounder one that matches nothing', () => {
  const l = ask(100, [added(100, NOW - 5 * DAY)]);
  assert.equal(l?.kind, 'same');
  assert.equal(l?.insteadWei, usd(75));
  assert.equal(ask(100, [added(100, NOW - 5 * DAY), paid(75, NOW - 6 * DAY)])?.insteadWei, usd(60));
});

test('within 1% counts as close, further away does not', () => {
  assert.equal(ask(99.5, [added(100, NOW - 5 * DAY)])?.kind, 'close');
  assert.equal(ask(98.9, [added(100, NOW - 5 * DAY)]), null);
});

test('an exact deposit is said before an exact payment, and exact before close', () => {
  assert.match(ask(50, [paid(50, NOW - DAY), added(50, NOW - 9 * DAY)])!.text, /you added/);
  assert.match(ask(50, [added(50.2, NOW - 2 * DAY), paid(50, NOW - 9 * DAY)])!.text, /you were paid/);
});

test('money added in the last three hours lines up by time', () => {
  assert.match(ask(12, [added(500, NOW - 40 * 60_000)])!.text, /40 minutes ago/);
  assert.equal(ask(12, [added(500, NOW - 4 * 3_600_000)]), null);
  assert.equal(ask(12, [paid(500, NOW - 60_000)]), null);
});

test('30 days is as far back as an amount counts', () => {
  assert.equal(ask(100, [added(100, NOW - 31 * DAY)]), null);
});

test("another coin, another network, change, and money that never landed don't count", () => {
  const at = NOW - 5 * DAY;
  assert.equal(ask(100, [added(100, at, { asset: OTHER })]), null);
  assert.equal(ask(100, [added(100, at, { chainId: 1 })]), null);
  assert.equal(ask(100, [added(100, at, { id: 'chg-1' }), added(100, at, { id: 'cut-1' }), added(100, at, { source: 'chain' })]), null);
  assert.equal(ask(100, [added(100, at, { sweepPending: true })]), null);
  assert.equal(ask(100, [added(100, at, { unfunded: true })]), null);
});

test('no suggestion below half, for a coin that is not a stablecoin, or under one unit', () => {
  assert.equal(ask(1, [added(1, NOW - 5 * DAY)])?.insteadWei, null);
  assert.equal(ask(100, [added(100, NOW - 5 * DAY)], { stable: false })?.insteadWei, null);
  for (const n of [1.5, 3, 7.77, 23.4, 101.37, 999, 12_345.67]) {
    const got = ask(n, [added(n, NOW - 5 * DAY)])?.insteadWei;
    assert.ok(got === null || got === undefined || (got < usd(n) && got * 2n >= usd(n) && got % 1_000_000n === 0n), `${n} gave ${got}`);
    assert.ok(got, `${n} has a suggestion`);
  }
});

test('a Solana recipient is only checked by amount and time', () => {
  const sol = '7kPsampLeGLoAm1111111111111111111111111111aB';
  assert.equal(ask(40, [], { to: sol }), null);
  assert.equal(ask(40, [added(40, NOW - 5 * DAY)], { to: sol })?.kind, 'same');
});

test('odd saved data never throws', () => {
  assert.equal(ask(40, [added(40, NaN), added(40, NOW + DAY), { ...added(40, NOW - DAY * 5), amountWei: 'x' }]), null);
  assert.equal(ask(0, [added(40, NOW - 5 * DAY)]), null);
});

console.log(`cash-out link: ${passed} passed`);
