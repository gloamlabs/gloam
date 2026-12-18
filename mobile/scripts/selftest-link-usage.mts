import assert from 'node:assert/strict';
import type { Hex, PublicClient } from 'viem';
import { checkUsage } from '../src/money/linkUsage';
import { filterLinks, linkStatus } from '../src/lib/pairedDisplay';
import type { Entry } from '../src/lib/phoneProtocol';

globalThis.fetch = async () => {
  throw Error('No network');
};
const pool = ('0x' + 'ad'.repeat(20)) as Hex;
const note = { commitment: '0x' + 'ab'.repeat(32), nullifier: '0x' + 'cd'.repeat(32) };
let reads = 0;
function fixture(spent: boolean | null, seen: boolean | null) {
  return {
    async readContract({
      address,
      functionName,
      args,
    }: {
      address: string;
      functionName: string;
      args: string[];
    }) {
      reads++;
      assert.equal(address, pool);
      const spentRead = functionName === 'isSpent';
      assert.equal(args[0], spentRead ? note.nullifier : note.commitment);
      const answer = spentRead ? spent : seen;
      if (answer === null) throw Error('offline');
      return answer;
    },
  } as unknown as PublicClient;
}
assert.equal(await checkUsage({ ...note, secured: true }, pool, fixture(false, true)), 'taken');
assert.equal(await checkUsage({ ...note, nullifier: undefined }, pool, fixture(false, true)), 'unknown');
const zero = '0x' + '0'.repeat(64);
assert.equal(await checkUsage({ ...note, nullifier: zero }, pool, fixture(false, true)), 'unknown');
assert.equal(await checkUsage({ ...note, commitment: zero }, pool, fixture(false, true)), 'unknown');
assert.equal(reads, 0);
assert.equal(await checkUsage(note, pool, fixture(false, true)), 'open');
assert.equal(await checkUsage(note, pool, fixture(false, false)), 'pending');
assert.equal(await checkUsage(note, pool, fixture(false, null)), 'unknown');
assert.equal(await checkUsage(note, pool, fixture(null, true)), 'unknown');
assert.equal(await checkUsage(note, pool, fixture(true, null)), 'claimed');
const rows = ['Deposit', 'Saved payment link', 'Link used', 'Link reclaimed', 'Link used'].map(
  (kind, i): Entry => ({ kind, at: 123, quantity: '100', network: 'Base', symbol: 'USDC', id: String(i) }),
);
assert.deepEqual(
  filterLinks(rows, 'used').map((r) => r.id),
  ['2', '4'],
);
assert.equal(filterLinks(rows, 'links').length, 4);
assert.equal(filterLinks(rows, 'all').length, 5);
assert.equal(linkStatus('Saved payment link'), 'Saved');
assert.equal(linkStatus('Unknown'), null);
console.log('Native link status and paired history filters passed.');
