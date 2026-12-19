import './web-test-polyfills.mjs';
// Browser-only integration fixture. All input is generated anew by the local
// fork test. The existing web library is bundled in memory, never deployed.
import { passkeySecret, keysFromSecret as webKeys, fixtureSeal, fixtureOpen } from 'site/recovery';
import { shortAddressOf, tagOfStored } from 'site/receiveTag';
import { openNotePoseidon } from 'site/notePoseidon';
import { createPublicClient, custom } from 'viem';
import { openWebPeer, recoverWebNotes } from '../src/money/device/webPeer';
import { receiveForms } from '../src/money/receiveAddress';
import { digest } from '../src/lib/phoneProtocol';

let peer, stop, binding;
const check = (ok) => {
  if (!ok) throw Error('Browser wallet assertion failed');
};
const versions = {
  get: async (k) => localStorage.getItem(k),
  set: async (k, v) => localStorage.setItem(k, v),
  remove: async (k) => localStorage.removeItem(k),
};
const server = (kind) => ({ get: (id) => window.dbRead(kind, id), put: (body) => window.dbSave(kind, body) });
const client = createPublicClient({
  transport: custom(
    { request: ({ method, params }) => window.vaultRead(method, params ?? []) },
    { retryCount: 0 },
  ),
  cacheTime: 0,
});
const passkey = () => passkeySecret('use');
const original = 'fixture.wallet';
const empty = { events: [], snapshots: [], links: [] };
export async function create({ identity, notes }) {
  const seed = await passkeySecret('create');
  const keys = await webKeys('passkey', seed);
  seed.fill(0);
  const payload = {
    v: 1,
    savedAt: Date.now(),
    notes,
    receive: { current: identity, previous: [] },
    links: [],
    payroll: [],
  };
  const c = await fixtureSeal(keys, payload);
  localStorage.setItem(original, c);
  const restored = await fixtureOpen(keys, c);
  const address = shortAddressOf(tagOfStored(restored.receive.current));
  check(address?.startsWith('gloamr3.') && address === receiveForms(identity).reference.short);
  return { address, mark: digest(c) };
}

export async function connect({ account, net, device, address, selected, expires }) {
  binding = { owner: account, address, device };
  let backupId;
  const ports = {
    current: () => binding,
    versions,
    mailbox: server('sync'),
    retention: { start: window.retainSlot, get: window.readRetained },
    checkpoint: server('archive'),
    reader: { net, client, openNote: openNotePoseidon },
    passkey: async () => {
      const secret = await passkey();
      const keys = await webKeys('passkey', secret);
      const data = await fixtureOpen(keys, localStorage.getItem(original));
      check(shortAddressOf(tagOfStored(data.receive.current)) === address);
      backupId = keys.id;
      return secret;
    },
  };
  peer = await openWebPeer(
    ports,
    selected
      ? {
          selected,
          expires,
          approve: window.testApprove,
          source: async (id) => {
            check(id === backupId);
            return { c: localStorage.getItem(original), n: 1, t: Date.now() };
          },
        }
      : undefined,
  );
  return { grant: peer.grant, available: peer.available };
}

export async function sync(update) {
  const next = await peer.refresh({ ...empty, ...update });
  return {
    mark: digest(localStorage.getItem(original)),
    units: next.available,
    events: next.events.length,
    payments: next.events.filter((e) => e.kind === 'send' && e.status === 'confirmed').length,
  };
}
export function watch(interval = 400) {
  let last;
  stop = peer.follow(
    async () => empty,
    (value) => {
      document.body.dataset.balance = value.available;
      document.body.dataset.payments = value.events.filter(
        (e) => e.kind === 'send' && e.status === 'confirmed',
      ).length;
      const count = Number(document.body.dataset.payments);
      if (last !== count && window.testObserved) {
        last = count;
        void window.testObserved(value.events.length, count);
      }
    },
    () => {
      document.body.dataset.failed = 'true';
    },
    interval,
  );
}
export async function lock() {
  stop?.();
  binding = null;
  let refused = false;
  try {
    await peer.refresh(empty);
  } catch {
    refused = true;
  }
  peer.close();
  check(refused);
}

export async function recover({ account, device, address, net }) {
  const restored = await recoverWebNotes({
    current: () => ({ owner: account, device, address }),
    retention: { get: window.readRetained },
    versions,
    checkpoint: server('archive'),
    reader: { net, client, openNote: openNotePoseidon },
    passkey,
  });
  return { units: restored.units, mark: digest(localStorage.getItem(original)) };
}
