/**
 * The balance the app opens on until the real one is read (src/money/lastBalance.ts):
 *
 *  - only dollars per network are kept, per account; another account never sees them
 *  - shown while the vaults are read, and while a chain it counted still is; never a zero, never once read
 *  - another wallet in the same account, or none, never shows the earlier one's
 *  - a clear asked for after a write is not undone by it; what is malformed is not shown
 *
 * Run: npx tsx scripts/selftest-last-balance.mts
 */
import assert from 'node:assert/strict';

import { KEEP_AGAIN_MS, decodeLast, encodeLast, lastIn, lastOf, startHeld, stepHeld, whileReading, worthKeeping, type Held } from '../src/money/lastBalance';
import { whenSaid } from '../src/data/time';

const NOW = Date.UTC(2027, 0, 1, 15, 0);
const rows = [
  { network: 'Base', usd: 1568.4, symbol: 'USDC', commitment: '0xsecret' },
  { network: 'Base', usd: 842.104, symbol: 'ETH' },
  { network: 'Solana', usd: 214.5, symbol: 'USDC' },
  { network: 'Tempo', usd: 0.004, symbol: 'USDC' },
  { network: 'Elysium', usd: 0, symbol: 'USDC' },
];
const last = lastOf(rows, NOW);
assert.deepEqual(last, { at: NOW, nets: { Base: 241050, Solana: 21450 } });
assert.ok(!Buffer.from(encodeLast(last)).toString('utf8').includes('secret'), 'dollars per network and nothing else');

// What is shown, and when.
const all = { net: null, ready: false, reading: [] };
assert.deepEqual(whileReading(last, all), { usd: 2625, at: NOW });
assert.deepEqual(whileReading(last, { ...all, net: 'Base' }), { usd: 2410.5, at: NOW });
assert.equal(whileReading(last, { ...all, net: 'Ethereum' }), null, 'nothing there last time: never a zero');
assert.equal(whileReading(lastOf([], NOW), all), null);
assert.equal(whileReading(null, all), null);
assert.equal(whileReading(last, { net: null, ready: true, reading: [] }), null, 'read: what is there is shown');
assert.deepEqual(whileReading(last, { net: null, ready: true, reading: ['Solana', 'Starknet'] }), { usd: 2625, at: NOW });
assert.equal(whileReading(last, { net: null, ready: true, reading: ['Starknet'] }), null, 'a chain that held nothing holds nothing up');
assert.equal(whileReading(last, { net: 'Base', ready: true, reading: ['Solana'] }), null, 'nor one out of view');

// Written when it changed, or after a while.
assert.ok(worthKeeping(null, last));
assert.ok(!worthKeeping(last, { ...last, at: NOW + 60_000 }));
assert.ok(worthKeeping(last, { ...last, at: NOW + KEEP_AGAIN_MS }));
assert.ok(worthKeeping(last, lastOf([...rows, { network: 'Base', usd: 0.01 }], NOW + 1)));
assert.ok(worthKeeping(last, lastOf(rows.slice(0, 2), NOW + 1)) && worthKeeping(lastOf(rows.slice(0, 2), NOW), last));

// One run of the app.
const look = (s: Held, owner: string | null, status: string, whole = false) => {
  let x = s;
  for (let i = 0; i < 5; i++) {
    const n = stepHeld(x, { owner, status, whole });
    if (n === x) return x;
    x = n;
  }
  throw new Error('never settles');
};
const loaded = (owner = '0xa') => ({ ...startHeld(owner, 'opening'), last });
assert.equal(look(loaded(), '0xa', 'opening').last, last);
assert.equal(look(loaded(), '0xa', 'error').last, last, 'offline: the last one stays');
assert.equal(look(look(loaded(), '0xa', 'error'), '0xa', 'opening').last, last, 'and through the next try');
assert.equal(look(loaded(), '0xa', 'ready').last, last, 'the vaults are in, Solana is not');
const done = look(loaded(), '0xa', 'ready', true);
assert.deepEqual([done.last, done.done, done.drops], [null, true, 0]);
assert.equal(look(done, '0xa', 'ready', false).last, null, 'a later refresh never brings it back');
const joined = look(look(loaded(), '0xa', 'ready'), '0xa', 'opening');
assert.deepEqual([joined.last, joined.done, joined.drops], [null, true, 1], 'another wallet in the same account');
const none = look(loaded(), '0xa', 'nobackup');
assert.deepEqual([none.last, none.done, none.drops], [null, true, 1]);
assert.equal(look(none, '0xa', 'opening').last, null);
assert.deepEqual(look(loaded(), '0xb', 'opening'), startHeld('0xb', 'opening'), 'another account starts clean');
assert.deepEqual(look(loaded(), null, 'off'), startHeld(null, 'off'));

// Kept per account.
const disk = new Map<string, Uint8Array>();
let slow = 0;
const store = (owner: string) => ({
  get: async () => disk.get(owner) ?? null,
  set: async (v: Uint8Array) => {
    if (slow) await new Promise((r) => setTimeout(r, slow));
    disk.set(owner, v);
  },
  clear: async () => void disk.delete(owner),
});
const kept = lastIn(store);
await kept.put('0xa', last);
assert.deepEqual(await lastIn(store).get('0xa', NOW), last);
assert.equal(await kept.get('0xb', NOW), null);
slow = 20;
await Promise.all([kept.put('0xa', last), kept.clear('0xa')]);
assert.equal(await kept.get('0xa', NOW), null, 'cleared after the write it followed');

const text = (v: unknown) => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v));
const good = { v: 1, at: NOW, nets: { Base: 100 } };
assert.deepEqual(decodeLast(text(good), NOW), { at: NOW, nets: { Base: 100 } });
for (const bad of ['', 'null', '[]', { ...good, v: 2 }, { ...good, at: 'x' }, { ...good, at: NOW + 3_600_000 }, { ...good, nets: null }, { ...good, nets: [1] }, { ...good, nets: { Base: -1 } }, { ...good, nets: { Base: 1.5 } }, { ...good, nets: { Base: '100' } }, { ...good, nets: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`n${i}`, 1])) }])
  assert.equal(decodeLast(text(bad), NOW), null, JSON.stringify(bad));
assert.equal(decodeLast(new Uint8Array([1, 2, 3]), NOW), null);

const at = new Date(2027, 0, 1, 14, 14).getTime();
assert.deepEqual([whenSaid(at, at + 5_000), whenSaid(at, at + 3_600_000), whenSaid(at, at + 86_400_000), whenSaid(at, at + 3 * 86_400_000), whenSaid(at, at + 30 * 86_400_000)], ['just now', '2:14 PM', 'yesterday', 'Fri', 'Jan 1']);
console.log('selftest-last-balance: ok');
