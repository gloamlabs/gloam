import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { mailbox } from './device-mailbox.mts';
import { rememberVersions } from '../src/money/device/versions';
import { testDevices } from './device-test-kit.mts';
import { activity, eventId, type Event } from '../src/money/device/activity';
import { channel } from '../src/money/device/channel';
import { chainId, pool, usdc } from '../src/money/device/approval';
import { labTransport, pack, unpack, type Packet } from '../src/money/device/labTransport';

const dir = mkdtempSync(join(tmpdir(), 'wallet-db-'));
const db = join(dir, 'records');
const saved = new Map<string, string>();
const local = {
  get: async (k: string) => saved.get(k) ?? null,
  set: async (k: string, v: string) => {
    saved.set(k, v);
  },
  remove: async (k: string) => {
    saved.delete(k);
  },
};
const devices = await testDevices();
const key = randomBytes(32).toString('hex');
const data = pack(key, 'request', { step: 'wallet' });
assert.deepEqual(unpack(key, 'request', data), { step: 'wallet' });
assert.throws(() => unpack(key, 'response', data));
assert.throws(() => unpack(key, 'request', { ...data, iv: 'z' }));
let box = mailbox(db);
try {
  const open = () =>
    channel({
      ...devices.base,
      server: rememberVersions(box.server, local, devices.phone.id),
      role: 'device',
      secret: devices.phoneKey,
    });
  const row: Event = {
    id: eventId('link', 'checkpoint'),
    chainId,
    pool,
    asset: usdc,
    units: '50000',
    kind: 'link',
    status: 'saved',
    at: Date.now(),
  };
  const first = await open();
  await activity(first).sync([row]);
  first.close();
  box.close();
  box = mailbox(db);
  const reopened = await open();
  assert.deepEqual(await activity(reopened).sync([]), [row]);
  await activity(reopened).sync([{ ...row, status: 'used' }]);
  reopened.close();
  box.close();
  box = mailbox(db);
  const last = await open();
  assert.equal((await activity(last).sync([row]))[0].status, 'used');
  last.close();
  // Protected writes are atomic. A stale version, invalid writer or expiry
  // cannot replace the retained copy, even after pruning the session row.
  const id = randomBytes(32).toString('hex');
  const write = randomBytes(32).toString('hex');
  const expiry = Date.now() + 60000;
  await box.retention.start(id, expiry);
  await assert.rejects(box.retention.start(id, expiry + 1));
  const firstWrite = { id, write, c: 'sealed-test-v1', n: 1, v: 2 as const };
  const ack = await box.server.put(firstWrite);
  assert.equal(ack.data?.retainedThrough, expiry);
  assert.equal((await box.server.get(id))?.retainedThrough, expiry);
  assert.equal((await box.server.put({ ...firstWrite, write: key, n: 2 })).status, 409);
  const secondWrite = { ...firstWrite, n: 2, c: 'sealed-test-v2' };
  assert.equal((await box.server.put(secondWrite)).status, 200);
  assert.equal((await box.server.put(firstWrite)).status, 409);
  assert.equal((await box.retention.get(id))?.c, secondWrite.c);
  const clock = Date.now;
  try {
    Date.now = () => expiry;
    await assert.rejects(box.server.put({ ...firstWrite, n: 3 }), /Recovery unavailable/);
    assert.equal((await box.server.get(id))?.n, 2);
    assert.equal(box.purgeExpired().changes, 1);
    await assert.rejects(box.server.put(firstWrite), /Recovery unavailable/);
    assert.equal(await box.server.get(id), null);
    box.close();
    box = mailbox(db);
    assert.equal((await box.retention.get(id))?.c, secondWrite.c);
  } finally {
    Date.now = clock;
  }
  console.log('PASS retained revisions, write expiry, atomic rollback, session deletion and cold recovery');
  const stale = rememberVersions({ ...box.server, get: async () => null }, local, devices.phone.id);
  const older = await channel({ ...devices.base, server: stale, role: 'device', secret: devices.phoneKey });
  await assert.rejects(activity(older).sync([]), /Older device record/);
  older.close();
  console.log(
    'PASS encrypted records across 2 mailbox reopens, claim updates, stale restore and message isolation',
  );
} finally {
  box.close();
  rmSync(dir, { recursive: true, force: true });
}


// The inactive Face ID interval may prepare bytes in memory. It must not
// contact the host, change the approved body, reuse an IV, or outlive a lock.
{
  const key = randomBytes(32).toString('hex');
  const clock = Date.now;
  let now = clock(), unlocked = true;
  const savedFetch = globalThis.fetch;
  const received: { arg: unknown; at: number; iv: string }[] = [];
  const lab = labTransport({
    host: 'http://127.0.0.1:3333', key, owner: '', address: '', recipient: '', expires: now + 90_000,
  }, () => unlocked);
  try {
    Date.now = () => now;
    globalThis.fetch = async (_, init) => {
      const pkt = JSON.parse(String(init?.body)) as Packet;
      const value = unpack<{ arg: unknown; at: number }>(key, 'wallet-lab/request', pkt);
      received.push({ ...value, iv: pkt.iv });
      return Response.json(pack(key, 'wallet-lab/reply/' + pkt.iv, { ok: true, value: null }));
    };
    const body = { action: 'transfer', proof: '0x' + 'ab'.repeat(150_000) };
    lab.sealTransfer(body);
    assert.equal(received.length, 0);
    now += 2200;
    await lab.call('relay', { ...body });
    assert.equal(received[0].at, now - 2200);
    await lab.call('relay', body);
    assert.equal(received[1].at, now);
    assert.notEqual(received[0].iv, received[1].iv);
    lab.sealTransfer(body);
    now++;
    await lab.call('relay', { ...body, proof: '0x12' });
    assert.deepEqual(received[2].arg, { action: 'transfer', proof: '0x12' });
    lab.sealTransfer(body);
    now += 11_000;
    await lab.call('relay', body);
    assert.equal(received[3].at, now);
    lab.sealTransfer(body);
    unlocked = false;
    await assert.rejects(lab.call('relay', body), /locked/);
    assert.equal(received.length, 4);
    lab.clearPrepared();
  } finally {
    globalThis.fetch = savedFetch;
    Date.now = clock;
  }
  console.log('QA envelope checks passed: no early send, exact match, single use, expiry and lock.');
}
