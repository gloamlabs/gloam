import assert from 'node:assert/strict';
import { keysFromSecret, openBackup, type BackupPayload } from '../src/money/recovery';
import { sealBackup, type BackupServer } from '../src/money/backupWrite';
import { createNoteStore, combineNotes } from '../src/money/vault/notes';
import { syncReceived } from '../src/money/receivedSync';
import { receivedNoteId } from '../src/money/receiveOpen';
import type { PhoneNote } from '../src/money/vault/seal';

globalThis.fetch = async () => {
  throw Error('No network');
};
const keys = keysFromSecret(crypto.getRandomValues(new Uint8Array(32)));
const owner = '0x' + '01'.repeat(20);
const data = new Map<string, string>();
const deviceKey = crypto.getRandomValues(new Uint8Array(32));
function restart() {
  return createNoteStore(
    owner,
    { get: async () => deviceKey.slice(), set: async () => {}, clear: async () => {} },
    {
      get: async (k) => data.get(k) ?? null,
      set: async (k, v) => {
        data.set(k, v);
      },
      remove: async (k) => {
        data.delete(k);
      },
    },
  );
}
function make(id: string): PhoneNote {
  const commitment = '0x' + id.repeat(64);
  return {
    from: owner,
    id: 'imp-rx-' + commitment,
    commitment,
    chainId: 84532,
    pool: '0x' + 'ab'.repeat(20),
    asset: '0x' + 'cd'.repeat(20),
    nullifier: '0x' + '11'.repeat(32),
    amountWei: '1000000',
    secret: '0x' + '14'.repeat(32),
    createdAt: 1000,
    status: 'open',
    pendingBackupId: keys.id,
  };
}
const { pendingBackupId: _, ...web } = make('b');
const start: BackupPayload & { links: unknown[] } = { v: 1, savedAt: 1, notes: [], links: [{ id: 'example' }] };
let remote = { c: sealBackup(keys, start), n: 1, t: 1 };
let writes = 0;
let active = true;
const server: BackupServer = {
  get: async () => remote,
  put: async (body) => {
    writes++;
    if (writes === 1) throw Error('offline');
    if (writes === 2) {
      remote = { c: sealBackup(keys, { ...start, notes: [web] }), n: 2, t: 2 };
      return { status: 409 };
    }
    assert.equal(body.n, 3);
    remote = { c: body.c, n: body.n, t: 3 };
    return { status: 200, data: { n: 3, t: 3 } };
  },
};
await restart().add([
  { ...make('a'), id: receivedNoteId(make('a'), make('a').commitment) },
  { ...make('a'), chainId: 12345, pendingBackupId: 'other' },
  { ...make('c'), pendingBackupId: 'other' },
  { ...make('d'), from: 'different' },
  { ...make('e'), status: 'recovered' },
  { ...make('f'), id: 'pay-123', link: 'test' },
  { ...make('1'), pendingBackupId: undefined },
]);
assert(!JSON.stringify([...data]).includes(keys.id));
async function run(service = server) {
  const store = restart();
  await syncReceived({
    owner,
    keys,
    remote: openBackup(keys, remote.c),
    local: await store.list(),
    store,
    active: () => active,
    server: service,
  });
}
await assert.rejects(run(), /offline/);
assert.equal((await restart().list())[0].pendingBackupId, keys.id);
await assert.rejects(
  run({
    ...server,
    get: async () => {
      active = false;
      return remote;
    },
  }),
  /Wallet changed/,
);
assert.equal(writes, 1);
active = true;
const beforeAcknowledgment = new Map(data);
await run();
const synced = openBackup(keys, remote.c);
assert.deepEqual(
  synced.notes.map((n) => n.id),
  [receivedNoteId(make('a'), make('a').commitment), web.id],
);
assert.equal(JSON.stringify(synced).includes('pendingBackupId'), false);
assert.deepEqual((synced as typeof start).links, start.links);
assert.equal((await restart().list())[0].pendingBackupId, undefined);
assert.equal(combineNotes(synced.notes, (await restart().list()).slice(0, 1)).length, 2);
assert.equal((await restart().list())[1].pendingBackupId, 'other');
// Simulate termination after the upload, before the device could acknowledge it.
for (const [k, v] of beforeAcknowledgment) data.set(k, v);
await run();
assert.equal(writes, 3);
assert.equal((await restart().list())[1].pendingBackupId, 'other');
assert.equal((await restart().list())[0].pendingBackupId, undefined);
// A payment saved by an earlier build, under its old name, still waiting for the backup: it goes too.
const old = make('9');
let put = 0;
await restart().add([old]);
await syncReceived({ owner, keys, remote: openBackup(keys, remote.c), local: await restart().list(), store: restart(), active: () => true,
  server: { get: async () => remote, put: async (body) => (put++, (remote = { c: body.c, n: body.n, t: 4 }), { status: 200, data: { n: body.n, t: 4 } }) } });
assert.equal(put, 1);
assert(openBackup(keys, remote.c).notes.some((n) => n.id === old.id));
console.log(
  'Encrypted sync passed offline retry, restart, wallet switch, concurrent web save, merge, replay and isolation.',
);
