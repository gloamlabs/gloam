import assert from 'node:assert/strict';
import { testDevices } from './device-test-kit.mts';
import { activity, eventId, type Event } from '../src/money/device/activity';
import { testScopes } from '../src/money/device/scopes';
import { readBalance, publishBalance, portfolio } from '../src/money/device/balance';
import { channel, linkMessage } from '../src/money/device/channel';
import { approvalMessage, approvedRelay, chainId, pool, usdc, type Part } from '../src/money/device/approval';
import { requestPayment } from '../src/money/device/payment';
import { unlockTestNotes } from '../src/money/device/browserWallet';
import { keysFromSecret } from '../src/money/recovery';
import { sealBackup } from '../src/money/backupWrite';
import { newIdentity } from '../src/money/backupCreate';
import { randomBytes } from 'node:crypto';
import type { Hex } from 'viem';

globalThis.fetch = async () => {
  throw Error('No network in device tests');
};
const { web, phone, owner, identity, sign, lock, base, phoneKey, db, mobile } = await testDevices();
const { pair } = web;
const word = (a: string) => ('0x' + a.repeat(64)) as Hex;
// An old channel cannot opt itself in, even with the same EVM owner and wallet.
await assert.rejects(
  phone.withMirror(async () => undefined),
  /new grant/,
);
const native = { units: '1000000', commitments: 'e'.repeat(64) };
const nativePair = { ...pair, native };
assert.throws(() => linkMessage({ ...pair, native: { ...native, units: '-1' } }));
assert.throws(() => linkMessage({ ...pair, native: { ...native, commitments: 'x' } }));
await assert.rejects(
  channel({ ...base, role: 'device', secret: phoneKey, grant: { ...base.grant, pair: nativePair } }),
);
const signed = await sign(linkMessage(nativePair));
for (const changed of [
  pair,
  { ...pair, native: { ...native, units: '2000000' } },
  { ...pair, native: { ...native, commitments: '0'.repeat(64) } },
]) {
  await assert.rejects(
    channel({ ...base, role: 'device', secret: phoneKey, grant: { signature: signed, pair: changed } }),
  );
}
const dedicated = await channel({
  ...base,
  role: 'device',
  secret: phoneKey,
  grant: { signature: signed, pair: nativePair },
});
assert.notEqual(dedicated.id, phone.id);
assert.ok(Object.isFrozen(dedicated.pair.native));
await dedicated.withMirror(async (k, server) => {
  assert.equal(await server.get(k.id), null);
  await assert.rejects(server.get('another-wallet'));
  const record = { id: k.id, write: k.write, c: 'isolated', v: 2 as const, n: 1 };
  assert.equal((await server.put(record)).status, 200);
  assert.equal((await server.put(record)).status, 409);
});
assert.equal((await phone.read('native-v1/mirror')).value, null);
dedicated.close();
await assert.rejects(dedicated.withMirror(async () => undefined));
console.log('ok native scope, version conflicts, consent, isolation and closure');
const different = { ...pair, wallet: 'a'.repeat(64) };
await assert.rejects(channel({ ...base, role: 'device', secret: phoneKey, expected: different }));
await assert.rejects(channel({ ...base, role: 'device', secret: randomBytes(32) }));
await assert.rejects(
  channel({
    ...base,
    role: 'device',
    secret: phoneKey,
    grant: { ...base.grant, pair: different },
    expected: different,
  }),
);
const secret = randomBytes(32);
const keys = keysFromSecret(secret);
const seal = (current = identity) => ({
  c: sealBackup(keys, { v: 1, savedAt: 1, receive: { current }, notes: [] }),
});
const one = new Uint8Array(secret);
assert.deepEqual(
  await unlockTestNotes(
    web,
    async () => one,
    async () => seal(),
  ),
  [],
);
assert(one.every((b) => b === 0));
await assert.rejects(
  unlockTestNotes(
    web,
    async () => new Uint8Array(secret),
    async () => seal({ ...identity, ...newIdentity() }),
  ),
);
await assert.rejects(
  unlockTestNotes(
    phone,
    async () => new Uint8Array(secret),
    async () => seal(),
  ),
);
await assert.rejects(
  unlockTestNotes(
    web,
    async () => randomBytes(32),
    async () => seal(),
  ),
);

const { id, request } = await requestPayment(phone, 'gloamr3.' + 'A'.repeat(28), '500000');
assert.deepEqual(await web.receive(id), request);
const part: Part = {
  units: '500000',
  memo: '0xcd',
  call: {
    chainId,
    pool,
    action: 'transfer',
    proof: '0xab',
    root: word('1'),
    nullifier: word('2'),
    commitments: [word('3'), word('4')],
  },
};
const approval = { request, parts: [part], signature: await sign(approvalMessage(request, [part])) };
let sent = 0;
const options = {
  approval,
  expected: request,
  current: () => pair,
  confirm: async () => true,
  reserve: phone.reserve,
  relay: {
    post: async () => {
      sent++;
      return { hash: word('5') };
    },
  },
};
for (const patch of [
  { units: '500001' },
  { recipient: 'gloamr3.' + 'B'.repeat(28) },
  { owner: '0x' + 'ab'.repeat(20) },
  { device: 'c'.repeat(64) },
  { wallet: 'b'.repeat(64) },
  { expires: Date.now() - 1 },
  { nonce: 'd'.repeat(64) },
]) {
  await assert.rejects(approvedRelay({ ...options, expected: { ...request, ...patch } }));
}
await assert.rejects(approvedRelay({ ...options, confirm: async () => false }));
await assert.rejects(
  approvedRelay({ ...options, approval: { ...approval, parts: [{ ...part, memo: '0xdf' }] } }),
);
assert.throws(() => approvalMessage(request, [{ ...part, call: { ...part.call, chainId: 8453 } }]));
let session = true;
await assert.rejects(
  approvedRelay({
    ...options,
    current: () => (session ? pair : null),
    confirm: async () => {
      session = false;
      return true;
    },
  }),
);
const transport = await approvedRelay(options);
for (const change of [
  { action: 'unshield' },
  { chainId: 1 },
  { pool: '0x0000' },
  { proof: '0xabcdef' },
  { nullifier: word('f') },
  { commitments: [word('9'), word('a')] },
]) {
  await assert.rejects(transport.post({ ...part.call, ...change }));
}
assert.equal(sent, 0);
const attempts = await Promise.allSettled([transport.post(part.call), transport.post(part.call)]);
assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1);
const reopened = await mobile();
await assert.rejects((await approvedRelay({ ...options, reserve: reopened.reserve })).post(part.call));
assert.equal(sent, 1);
assert.equal(await readBalance(phone), null);
const snapshot = {
  chainId,
  pool,
  asset: usdc,
  units: '7123456',
  observed: Date.now() - 130000,
  block: 42,
  hash: word('c'),
};
await publishBalance(web, snapshot);
assert.equal((await readBalance(phone))?.stale, true);
await assert.rejects(publishBalance(phone, snapshot));
await assert.rejects(publishBalance(web, { ...snapshot, block: 41 }));
await assert.rejects(publishBalance(web, { ...snapshot, hash: word('b') }));
await assert.rejects(publishBalance(web, { ...snapshot, chainId: 1 }));
await publishBalance(web, { ...snapshot, block: 43, units: '0', observed: Date.now() });
assert.equal((await readBalance(phone))?.snapshot.units, '0');
const rows: Event[] = Array.from({ length: 5000 }, (_, i) => ({
  id: eventId('link', String(i)),
  chainId,
  pool,
  asset: usdc,
  units: '550000',
  kind: 'link',
  status: 'saved',
  at: 1 + i,
}));
{
  assert.throws(() => portfolio(phone));
  await assert.rejects(
    channel({
      ...base,
      role: 'device',
      secret: phoneKey,
      grant: { ...base.grant, pair: { ...pair, portfolio: true } },
    }),
  );
  const linked = await testDevices({ portfolio: true });
  const a = portfolio(linked.web),
    b = portfolio(linked.phone);
  const reports = testScopes.map((scope, index) => ({ ...snapshot, ...scope, units: String(index + 1) }));
  assert.equal(new Set(reports.map((r) => r.chainId)).size, 4);
  const entries = testScopes.map((scope) => ({ ...rows[1], ...scope, id: eventId('link', 'same-ref', scope) }));
  const empty = { snapshots: [], events: [] };
  await Promise.all([
    a.sync({ snapshots: reports.slice(0, 8), events: entries.slice(0, 8) }),
    b.sync({ snapshots: reports.slice(8), events: entries.slice(8) }),
  ]);
  const initial = await a.sync(empty);
  assert.equal(initial.balances.length, testScopes.length);
  assert.equal(initial.events.length, testScopes.length);
  assert.deepEqual(await b.sync(empty), initial);
  const fresh = { ...reports[1], block: 45, units: '7', observed: Date.now() };
  await b.sync({ snapshots: [fresh], events: [{ ...entries[1], status: 'used' }] });
  const updated = await a.sync({ snapshots: reports, events: entries });
  assert.equal(updated.events.filter((e) => e.status === 'used').length, 1);
  assert.equal(updated.balances.filter((e) => !e.stale).length, 1);
  assert.deepEqual(updated, await portfolio(await linked.mobile()).sync(empty));
  await assert.rejects(a.sync({ snapshots: [{ ...fresh, units: '8' }], events: [] }));
  await assert.rejects(a.sync({ snapshots: [{ ...fresh, chainId: 8453 }], events: [] }));
  await assert.rejects(a.sync({ snapshots: [{ ...fresh, asset: usdc }], events: [] }));
  await assert.rejects(b.sync({ snapshots: [], events: [{ ...entries[1], id: entries[0].id }] }));
  await assert.rejects(activity(phone).sync([entries[1]]));
  await assert.rejects(linked.phone.withMirror(async () => undefined));
  // Two independent clocks, one transient read failure and no manual sync.
  await new Promise<void>((resolve, reject) => {
    let failures = 0;
    let receivedOnWeb = false;
    let receivedOnPhone = false;
    const timeout = setTimeout(() => {
      finish();
      reject(Error('Portfolio did not converge'));
    }, 3000);
    function finish() {
      clearTimeout(timeout);
      stopWeb();
      stopPhone();
      if (receivedOnWeb && receivedOnPhone && failures === 1) resolve();
      else reject(Error('Unexpected sync result'));
    }
    const stopWeb = a.follow(
      async () => {
        if (!failures) throw Error('Offline');
        return { snapshots: [{ ...fresh, block: 46, units: '4' }], events: [] };
      },
      (result) => {
        receivedOnWeb = result.events.some((e) => e.id === entries[2].id && e.status === 'used');
        if (receivedOnWeb && receivedOnPhone) finish();
      },
      () => {
        failures++;
      },
      10,
    );
    const stopPhone = b.follow(
      async () => ({ snapshots: [], events: [{ ...entries[2], status: 'used' as const }] }),
      (result) => {
        receivedOnPhone = result.balances.some((e) => e.snapshot.block === 46 && e.snapshot.units === '4');
        if (receivedOnWeb && receivedOnPhone) finish();
      },
      () => {
        failures++;
      },
      10,
    );
  });
  linked.lock();
  await assert.rejects(a.sync(empty));
  console.log(
    'ok four testnets, unique asset/vault history, simultaneous updates, stale and conflicting readings',
  );
}
const browser = activity(web),
  device = activity(phone);
await Promise.all([browser.sync(rows.slice(0, 2500)), device.sync(rows.slice(2500))]);
const initial = await browser.sync([]);
assert.equal(initial.length, 5000);
assert.deepEqual(initial, await device.sync([]));
await device.sync([{ ...rows[0], status: 'used' }]);
assert.equal((await browser.sync(rows)).at(-1)?.status, 'used');
await browser.sync([{ ...rows[0], status: 'reclaimed' }]);
assert.equal((await activity(reopened).sync(rows)).at(-1)?.status, 'reclaimed');
assert(!JSON.stringify([...db]).includes(owner));
assert(!JSON.stringify([...db]).includes(rows[1].id));
await assert.rejects(browser.sync([{ ...rows[0], units: '123' }]));
await assert.rejects(browser.sync([{ ...rows[1], chainId: 8453 }]));
const [last] = Array.from(db.values()).slice(-1);
const original = last.c;
last.c = 'xxxx' + last.c.slice(4);
await assert.rejects(activity(await mobile()).sync([]));
last.c = original;
let arrived = false;
const stop = device.follow(
  async () => [],
  (list) => {
    arrived = list.length === 5001;
  },
  () => assert.fail('poll failed'),
  20,
);
await browser.sync([{ ...rows[0], id: eventId('link', 'offline') }]);
for (let i = 0; i < 50 && !arrived; i++) await new Promise((r) => setTimeout(r, 20));
stop();
assert(arrived);
lock();
await assert.rejects(device.sync([]));
await assert.rejects(phone.receive(id));
assert.equal(sent, 1);
console.log(
  'Device checks passed: wallet binding, tamper, expiry, simultaneous submissions, restart, 5,000 events, bidirectional auto refresh, claim statuses and lock.',
);
