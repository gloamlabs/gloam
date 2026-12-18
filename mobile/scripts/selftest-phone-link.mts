import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { filterLinks } from '../src/lib/pairedDisplay';
import { pendingPair } from '../src/lib/pendingPair';
import { accept, relay } from '../src/lib/pairedView';
import {
  digest,
  decryptView,
  encryptView,
  message,
  proof,
  publicPart,
  shared,
  lifetime,
} from '../src/lib/phoneProtocol';

const key = randomBytes(32);
const browser = randomBytes(32);
const at = Date.now();
const owner = '0x' + '23'.repeat(20);
const request = at + '.' + publicPart(key);
const m = message(owner, request);
assert.ok(m.includes(owner) && m.includes(request));
assert.throws(() => message(owner, at - lifetime - 1 + '.' + publicPart(key)));
const { write, salt, code } = proof(request, '1', '2');
assert.match(code, /^\d{8}$/);
const pub = publicPart(browser);
const grant = { owner, write, pub, key: shared(browser, publicPart(key), salt) };
const view = {
  owner,
  at,
  lines: [{ network: 'Base', symbol: 'USDC', quantity: '2', usd: 2 }],
  history: [{ id: digest('a'), kind: 'Public · Received', symbol: 'USDC', network: 'Base', at, quantity: '2' }],
};
const packet = encryptView(grant, view, randomBytes(12));
const decoder = globalThis.TextDecoder;
try {
  Object.assign(globalThis, { TextDecoder: undefined });
  const got = accept(owner, write, salt, key, packet, at);
  assert.deepEqual(got.view, view);
  let last = at;
  for (const kind of ['Saved payment link', 'Link used', 'Link reclaimed']) {
    const history = [{ ...view.history[0], kind }];
    const next = encryptView(grant, { ...view, at: last + 1, history }, randomBytes(12));
    const fresh = decryptView(got.g, next, last);
    assert.equal(filterLinks(fresh.history, 'used').length, kind === 'Link used' ? 1 : 0);
    assert.equal(fresh.history[0].at, at);
    assert.equal(fresh.history[0].id, view.history[0].id);
    last = fresh.at;
    assert.throws(() => decryptView(got.g, next, last));
  }
  assert.throws(() => decryptView(got.g, packet, got.g.last));
} finally {
  Object.assign(globalThis, { TextDecoder: decoder });
}
assert.throws(() => accept(owner, write, salt, randomBytes(32), packet, at));
assert.throws(() => accept(owner, write, salt, key, { ...packet, at: at + 1 }, at));
assert.throws(() => accept('0x' + '41'.repeat(20), write, salt, key, packet, at));
let res = Response.json({ v: 1, packet });
globalThis.fetch = async (url, init) => {
  assert.equal(new URL(String(url)).pathname, '/api/phone-view');
  assert.equal(init?.credentials, 'omit');
  assert.deepEqual(JSON.parse(String(init?.body)), { op: 'read', id: digest(write), after: 0 });
  return res;
};
assert.deepEqual(await relay(write, 'read', 0), packet);
res = new Response('Not found', { status: 404 });
await assert.rejects(relay(write, 'read', 0));
res = Response.json({ v: 1 }, { status: 410 });
assert.equal(await relay(write, 'read', 0), 'gone');
console.log('Device pairing, offline decoder, account binding, stale updates, relay privacy and disconnect passed.');

// Simulate an iOS suspension/restart with a copy-on-write Keychain stand-in.
let stored: Uint8Array | null = null;
let locked = false;
const store = {
  async set(value: Uint8Array) {
    stored = Uint8Array.from(value);
  },
  async get() {
    if (locked) throw Error('locked');
    return stored?.slice() ?? null;
  },
  async clear() {
    stored = null;
  },
};
const start = () => pendingPair(owner, store).save({ secret: Uint8Array.from(key), request, at, write, salt, code });
await start();
locked = true;
await assert.rejects(pendingPair(owner, store).resume(at + 1));
locked = false;
const resumed = await pendingPair(owner, store).resume(at + 2);
assert.ok(resumed);
assert.equal(resumed.request, request);
assert.equal(resumed.code, code);
assert.deepEqual(accept(owner, resumed.write, resumed.salt, resumed.secret, packet, at).view, view);
await pendingPair(owner, store).clear();
assert.equal(await pendingPair(owner, store).resume(at + 3), undefined);
await start();
assert.equal(await pendingPair(owner, store).resume(at + lifetime), undefined);
assert.equal(await store.get(), null);
await start();
assert.equal(await pendingPair('0x' + '13'.repeat(20), store).resume(at + 1), undefined);
await store.set(Uint8Array.of(123, 125));
assert.equal(await pendingPair(owner, store).resume(at + 1), undefined);
assert.equal(await store.get(), null);
console.log('Pairing restart, unlock retry, cancellation, expiry, account isolation and corruption checks passed.');
