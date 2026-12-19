import './stub-images.mts';
import { mailbox } from './device-mailbox.mts';
import { channel, linkMessage } from '../src/money/device/channel';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openNotePoseidon } from '@gloamtrade/sdk';
import { toHex, type Address, type Hex, type PublicClient } from 'viem';
import { localMailbox, testDevices } from './device-test-kit.mts';
import { keysFromSecret } from '../src/money/recovery';
import { receiveForms } from '../src/money/receiveAddress';
import { sealBackup } from '../src/money/backupWrite';
import { claimEvents, openWebPeer, recoverWebNotes } from '../src/money/device/webPeer';
import { baseScope } from '../src/money/device/scopes';
import { chainId, pool, usdc } from '../src/money/device/approval';
import type { MoneyNetwork } from '../src/money/config';

const devices = await testDevices();
const seed = randomBytes(32);
const keys = keysFromSecret(seed);
const scope = {
  owner: devices.owner,
  address: receiveForms(devices.identity).reference!.short,
  device: devices.web.pair.device,
};
const stamp = Date.now();
const secret = toHex(12345678n, { size: 32 });
const note = {
  ...baseScope,
  id: 'local-fixed',
  secret,
  amountWei: '210000',
  status: 'open' as const,
  createdAt: stamp,
  ...(await openNotePoseidon(secret, 210000n, usdc)),
};
const c = sealBackup(keys, { v: 1, savedAt: stamp, receive: { current: devices.identity }, notes: [note] });
const archive = localMailbox();
const local = new Map<string, string>();
let current: typeof scope | null = scope;
let spent = false,
  signatures = 0;
const net: MoneyNetwork = {
  name: 'Test',
  key: 'base',
  chainId,
  pool,
  deployBlock: 1n,
  proofSystem: 'pq',
  vault: 'new',
  legacy: null,
  moveRouter: null,
  routers: [],
  rpc: [],
  stables: [{ address: usdc, symbol: 'USDC', decimals: 6 }],
  priced: [],
  memo: { address: '0x01b3172d9900cb26d57e986429b9b23854c74598', deployBlock: 1n },
  logSpan: 10n,
  lookbackSec: 1,
};
const client = {
  getChainId: async () => chainId,
  getBlock: async () => ({ number: spent ? 2n : 1n, hash: toHex(spent ? 2n : 1n, { size: 32 }) }),
  readContract: async ({ functionName }: { functionName: string }) => functionName === 'commitmentSeen' || spent,
} as unknown as PublicClient;
const ports = {
  current: () => current,
  passkey: async () => Uint8Array.from(seed),
  mailbox: devices.server,
  checkpoint: archive.server,
  versions: {
    get: async (k: string) => local.get(k) ?? null,
    set: async (k: string, v: string) => {
      local.set(k, v);
    },
    remove: async (k: string) => {
      local.delete(k);
    },
  },
  reader: {
    net,
    client,
    openNote: (s: string, n: bigint, a: string) => openNotePoseidon(s as Hex, n, a as Address),
  },
};
const enrollment = {
  selected: [note],
  expires: stamp + 3600000,
  approve: async (message: string) => {
    signatures++;
    return devices.sign(message);
  },
  source: async (id: string) => (keys.id === id ? { n: 1, t: stamp, c } : null),
};
const empty = { links: [], events: [], snapshots: [] };
await assert.rejects(openWebPeer(ports), /No browser checkpoint/);
await assert.rejects(
  openWebPeer({ ...ports, reader: { ...ports.reader, net: { ...net, chainId: 8453 } } }, enrollment),
  /Wrong native test vault/,
);
assert.equal(signatures, 0);
await assert.rejects(
  openWebPeer(
    {
      ...ports,
      passkey: async () => {
        current = null;
        return Uint8Array.from(seed);
      },
    },
    enrollment,
  ),
  /locked/,
);
assert.equal(signatures, 0);
current = scope;
const peer = await openWebPeer(ports, enrollment);
assert.equal(peer.available, note.amountWei);
await assert.rejects(openWebPeer(ports, enrollment), /already paired/);
assert.equal(signatures, 1);
const item = { ...note, kind: 'link' as const, code: 'private', usedAt: stamp, takenBackAt: stamp };
const events = claimEvents([item, { ...item, chainId: 8453 }, { ...item, kind: 'address' }]);
assert.equal(events.length, 1);
assert.equal(events[0].status, 'reclaimed');
for (const field of ['code', 'nullifier', 'secret', 'commitment']) assert.ok(!(field in events[0]));
assert.ok(!JSON.stringify([...archive.db.values()]).includes(note.secret));
const other = await testDevices();
current = { ...scope, address: receiveForms(other.identity).reference!.short };
await assert.rejects(peer.refresh(empty), /ended/);
await assert.rejects(recoverWebNotes(ports), /No browser checkpoint/);
current = scope;
await assert.rejects(peer.refresh(empty), /ended/);
peer.close();
await assert.rejects(
  recoverWebNotes({ ...ports, passkey: async () => randomBytes(32) }),
  /No browser checkpoint/,
);
const clock = Date.now;
try {
  Date.now = () => enrollment.expires + 1000;
  await assert.rejects(openWebPeer(ports), /Invalid device session/);
  devices.db.clear();
  assert.equal((await recoverWebNotes(ports)).units, note.amountWei);
  spent = true;
  assert.equal((await recoverWebNotes(ports)).notes.length, 0);
  assert.equal(signatures, 1);
} finally {
  Date.now = clock;
}
console.log(
  'PASS web checkpoint identity, signature guard, wrong passkey, claim minimization, lock, expired recovery and spent filtering',
);

spent = false;
const protectedBox = mailbox(':memory:');
try {
  const live = {
    ...ports,
    versions: { ...ports.versions, get: async () => null },
    checkpoint: localMailbox().server,
    mailbox: protectedBox.server,
    retention: protectedBox.retention,
  };
  const enrolled = await openWebPeer(live, enrollment);
  assert.equal(enrolled.grant.pair.retainChange, true);
  const pair = enrolled.grant.pair;
  assert.notEqual(linkMessage(pair), linkMessage({ ...pair, retainChange: undefined }));
  const input = {
    ...devices.base,
    grant: enrolled.grant,
    role: 'device' as const,
    secret: devices.phoneKey,
    server: live.mailbox,
  };
  const mobile = await channel(input);
  await assert.rejects(mobile.recoveryReader(), /No change/);
  await assert.rejects(
    channel({ ...input, grant: { ...enrolled.grant, pair: { ...pair, retainChange: undefined } } }),
  );
  const missingAck = await channel({
    ...input,
    server: { ...live.mailbox, put: async (body) => ({ status: 200, data: { n: body.n, t: Date.now() } }) },
  });
  await assert.rejects(
    missingAck.withMirror(async (k, store) => {
      const record = await store.get(k.id);
      return store.put({ id: k.id, write: k.write, v: 2, c: record!.c, n: record!.n + 1 });
    }),
    /acknowledgement/,
  );
  missingAck.close();
  enrolled.close();
  Date.now = () => enrollment.expires + 1;
  assert.throws(mobile.check, /ended/);
  mobile.close();
  assert.equal(protectedBox.purgeExpired().changes, 1);
  assert.equal((await recoverWebNotes(live)).units, note.amountWei);
  await assert.rejects(recoverWebNotes({ ...live, retention: { get: async () => null } }), /stale/);
  await assert.rejects(
    recoverWebNotes({
      ...live,
      retention: {
        get: async (slot) => {
          const row = await protectedBox.retention.get(slot);
          return { ...row!, c: 'tampered' };
        },
      },
    }),
  );
  spent = true;
  assert.equal((await recoverWebNotes(live)).units, '0');
  console.log(
    'PASS consent binding, failed durability acknowledgement, expired device, corrupted copy and spent change',
  );
} finally {
  Date.now = clock;
  protectedBox.close();
}
