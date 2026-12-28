/**
 * "Money arrived" for the Solana and Starknet accounts (src/money/chains/arrivals.ts):
 *
 *  - the first look at an account says nothing, however long its history
 *  - a payment is new once, also after it leaves the history and comes back
 *  - only payments received count: not adds, cash outs, payments sent, one
 *    waiting to be accepted or taken back, or another account's
 *  - what is kept opens only with its own account's key and id, and never holds
 *    a transaction as the chain spells it
 *
 * Run: npx tsx scripts/selftest-chain-arrivals.mts
 */
import assert from 'node:assert/strict';

import type { Move } from '../src/data/mock.ts';
import { arrivals, arrivalsKey, openSeen, paidIn, sealSeen } from '../src/money/chains/arrivals.ts';
import { isOwnersMovesKey, movesKey, movesStorageKey } from '../src/money/chains/moves.ts';

const A = 'solana:aaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'starknet:bbbbbbbbbbbbbbbbbbbbbbbb';
const row = (tx: string, id: string, over: Partial<Move> = {}, account: object = {}) =>
  ({ id: `acct-x-${tx}-0-${id}`, kind: 'in', who: '', at: 1, usd: 5, coin: 'USDC', account: { fee: null, got: null, explorer: null, sees: '', history: true, ...account }, ...over }) as Move;

const rows = [
  row('sigone', A),
  row('sigtwo', A),
  row('sigadd', A, { kind: 'add' }),
  row('sigout', A, { kind: 'out' }),
  row('sigcash', A, { kind: 'cashout' }),
  row('sigwait', A, { state: 'arriving' }),
  row('sigback', A, {}, { back: true }),
  row('sigmine', A, {}, { history: undefined }),
  row('other', B),
];
const now = paidIn(A, rows);
assert.equal(now.length, 2, 'two payments received by this account');
assert.equal(paidIn(B, rows).length, 1);

const first = arrivals(null, now);
assert.deepEqual([first.fresh, first.keep], [0, now], 'the first look only takes note');
assert.equal(arrivals(first.keep, now).fresh, 0, 'nothing new the second time');
const third = paidIn(A, [...rows, row('sigthree', A)]);
const next = arrivals(first.keep, third);
assert.equal(next.fresh, 1);
assert.equal(arrivals(next.keep, third).fresh, 0, 'said once');
// A shorter history (a page of it) doesn't make the rest new again.
const short = arrivals(next.keep, third.slice(2));
assert.equal(short.fresh, 0);
assert.equal(arrivals(short.keep, third).fresh, 0);
assert.equal(arrivals([], third).fresh, 3, 'an account looked at while empty: its first payments are new');
assert.equal(arrivals(first.keep, [third[2], third[2]]).fresh, 1, 'one payment listed twice is one');

const key = movesKey(new Uint8Array(32).fill(7), A);
const sealed = sealSeen(key, A, next.keep);
assert.deepEqual(openSeen(key, A, sealed), next.keep);
assert.equal(openSeen(key, B, sealed), null);
assert.equal(openSeen(movesKey(new Uint8Array(32).fill(8), A), A, sealed), null);
assert.equal(openSeen(key, A, sealed.slice(0, -6) + 'AAAA=='), null);
assert.equal(openSeen(key, A, null), null);
assert.ok(!next.keep.some((x) => x.includes('sig')) && !sealed.includes('sig'));

const owner = '0xAbC0000000000000000000000000000000000001';
assert.ok(isOwnersMovesKey(arrivalsKey(owner, A), owner), 'deleting the account takes it');
assert.notEqual(arrivalsKey(owner, A), movesStorageKey(owner, A));
console.log('chain arrivals: 19 checks ok');
