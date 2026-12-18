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
import { pack, unpack } from '../src/money/device/labTransport';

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
