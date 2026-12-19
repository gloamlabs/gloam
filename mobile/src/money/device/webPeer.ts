// Opt-in testnet browser peer. The existing recovery record is read-only.
// The phone cannot access the separate, passkey-encrypted browser checkpoint.
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import type { Hex } from 'viem';
import { bytes, digest, hex, publicPart } from '../../lib/phoneProtocol';
import { sealBackup, type BackupServer } from '../backupWrite';
import { keysFromSecret, openBackup, type BackupNote, type BackupPayload } from '../recovery';
import { randomBytes } from '../vault/random';
import type { BlobStore } from '../vault/notes';
import { eventId, followUpdates, type Event } from './activity';
import { portfolio, type Snapshot } from './balance';
import { channel, linkMessage, openRetainedNotes, type RecoveryReader, type SignedPair } from './channel';
import {
  checkSelection,
  checkVault,
  fundMirror,
  readMirror,
  inspectTestNotes,
  selection,
  type VaultReader,
} from './mirror';
import { validScope } from './scopes';
import { rememberVersions } from './versions';

type Link = Pick<BackupNote, 'id' | 'asset' | 'pool' | 'amountWei' | 'chainId' | 'createdAt'> & {
  kind: 'link' | 'address';
  usedAt?: number;
  takenBackAt?: number;
};
type Binding = { owner: string; address: string; device: string };
type Archive = BackupPayload & {
  grant: SignedPair;
  browserKey: string;
  retained?: RecoveryReader;
  revision: number;
  block: string;
  hash: string;
};
type Update = { events: Event[]; links: Link[]; snapshots: Snapshot[] };
type Ports = {
  current: () => Binding | null;
  passkey: () => Promise<Uint8Array>;
  checkpoint: BackupServer;
  mailbox: BackupServer;
  retention?: { start: (slot: string, expires: number) => Promise<void>; get: BackupServer['get'] };
  versions: BlobStore;
  reader: VaultReader;
};
type Enrollment = {
  selected: Pick<BackupNote, 'amountWei' | 'commitment'>[];
  expires: number;
  approve: (message: string) => Promise<Hex>;
  source: BackupServer['get'];
};

// Project only display fields. Never serialize a bearer code, payment memo,
// nullifier, address or receipt into the shared activity journal.
export function claimEvents(links: Link[]): Event[] {
  const out: Event[] = [];
  for (const link of links) {
    const scope = { chainId: link.chainId, pool: link.pool.toLowerCase(), asset: link.asset.toLowerCase() };
    if (link.kind !== 'link' || !validScope(scope, true)) continue;
    if (!link.id) throw Error('Missing link ID');
    out.push({
      ...scope,
      kind: 'link',
      id: eventId('link', link.id, scope),
      at: link.createdAt,
      units: link.amountWei,
      status: link.takenBackAt ? 'reclaimed' : link.usedAt ? 'used' : 'saved',
    });
  }
  return out;
}

function binding(p: Pick<Ports, 'current'>) {
  const start = p.current();
  if (
    !start ||
    !/^0x[a-f0-9]{40}$/.test(start.owner) ||
    !/^gloamr(?:2\.[\w-]{1666}|3\.[\w-]{28})$/.test(start.address) ||
    !/^[a-f0-9]{64}$/.test(start.device)
  )
    throw Error('Open the paired private wallet');
  const { owner, address, device } = start;
  const expected = { owner, wallet: digest(address), device };
  let invalidated = false;
  const active = () => {
    if (invalidated) return false;
    const now = p.current();
    invalidated = now?.owner !== owner || now.address !== address || now.device !== device;
    return !invalidated;
  };
  const check = () => {
    if (!active()) throw Error('Wallet changed or locked');
  };
  return { expected, active, check };
}

function archiveKeys(secret: Uint8Array, expected: ReturnType<typeof binding>['expected']) {
  if (secret.length !== 32) throw Error('Missing passkey');
  const context = digest(JSON.stringify([expected.owner, expected.wallet, expected.device]));
  const seed = hkdf(
    sha256,
    secret,
    bytes(context),
    new TextEncoder().encode('Gloam/testnet/browser-checkpoint/v1'),
    32,
  );
  try {
    return keysFromSecret(seed);
  } finally {
    seed.fill(0);
  }
}

// V2 checkpoints also authorize reading only the retained change record.
// It never opens a device channel, issues a grant or writes wallet data.
// Recheck every commitment and spent flag, even after a session has ended.
export async function recoverWebNotes(
  p: Omit<Ports, 'mailbox' | 'retention'> & { retention?: Pick<NonNullable<Ports['retention']>, 'get'> },
) {
  const { check, expected } = binding(p);
  const secret = await p.passkey();
  try {
    check();
    const keys = archiveKeys(secret, expected);
    try {
      const archive = rememberVersions(p.checkpoint, p.versions, 'browser.' + keys.id);
      const record = await archive.get(keys.id);
      check();
      if (!record) throw Error('No browser checkpoint');
      const saved = openBackup(keys, record.c) as Archive;
      const pair = saved.grant.pair;
      if (
        pair.owner !== expected.owner ||
        pair.device !== expected.device ||
        pair.wallet !== expected.wallet ||
        !pair.native ||
        saved.receive ||
        !saved.notes.every((n) => n.id.startsWith('device-'))
      )
        throw Error('Wrong browser checkpoint');
      let notes: BackupNote[] = saved.notes;
      let asOf = saved.savedAt;
      let unchanged = async () => true;
      if (pair.retainChange) {
        const reader = saved.retained;
        if (!reader || !p.retention) throw Error('Change recovery unavailable');
        // Keep a high-water mark across recovery attempts. Reject replay of an
        // older (but still authentic) revision on later recovery attempts.
        const retention = p.retention;
        const records = rememberVersions(
          {
            get: async (slot) => {
              const copy = await retention.get(slot);
              if (
                !copy ||
                copy.n < saved.revision ||
                copy.retainedThrough !== pair.expires ||
                !Number.isSafeInteger(copy.t) ||
                copy.t >= pair.expires
              )
                throw Error('Missing or stale change recovery');
              check();
              const data = openRetainedNotes(reader, copy);
              checkSelection({ check, pair }, data);
              return copy;
            },
            put: async () => {
              throw Error('Recovery is read only');
            },
          },
          p.versions,
          'browser.change.' + keys.id,
        );
        const retained = await records.get(reader.slot);
        check();
        if (!retained) throw Error('Missing change recovery');
        const raw = openRetainedNotes(reader, retained);
        notes = raw.notes;
        asOf = Math.max(asOf, retained.t);
        unchanged = async () => {
          const latest = await retention.get(reader.slot);
          return latest?.n === retained.n && latest.c === retained.c;
        };
      }
      const verified = await inspectTestNotes({ check, pair }, p.reader, notes);
      if (
        verified.block < BigInt(saved.block) ||
        (verified.block === BigInt(saved.block) && verified.hash !== saved.hash) ||
        BigInt(verified.units) > BigInt(pair.native.units)
      )
        throw Error('Check the vault again');
      if (!(await unchanged()) || (await archive.get(keys.id))?.n !== record.n)
        throw Error('Checkpoint updated, retry recovery');
      check();
      return { notes: verified.notes, units: verified.units, asOf, block: verified.block };
    } finally {
      keys.key.fill(0);
    }
  } finally {
    secret.fill(0);
  }
}

// Only unlock on explicit browser interaction. On resume, a missing record
// never generates a replacement key or reauthorizes the device.
export async function openWebPeer(p: Ports, enrollment?: Enrollment) {
  const { active, expected, check } = binding(p);
  const selected = enrollment?.selected.map((n) => ({ commitment: n.commitment, amountWei: n.amountWei }));
  const secret = await p.passkey();
  let dispose = () => {};
  try {
    check();
    const keys = archiveKeys(secret, expected);
    dispose = () => keys.key.fill(0);
    const archive = rememberVersions(p.checkpoint, p.versions, 'browser.' + keys.id);
    const old = await archive.get(keys.id);
    check();
    if (enrollment && old) throw Error('Device already paired');
    if (!enrollment && !old) throw Error('No browser checkpoint');
    const saved = old ? (openBackup(keys, old.c) as Archive) : null;
    const key = saved ? bytes(saved.browserKey) : randomBytes(32);
    try {
      const pair = saved
        ? saved.grant.pair
        : {
            ...expected,
            browser: publicPart(key),
            portfolio: true as const,
            ...(p.retention ? { retainChange: true as const } : {}),
            native: selection(selected!),
            expires: enrollment!.expires,
          };
      const message = linkMessage(pair);
      await checkVault({ check, pair }, p.reader);
      const grant = saved ? saved.grant : { pair, signature: await enrollment!.approve(message) };
      check();
      const c = await channel({
        grant,
        secret: key,
        role: 'browser',
        expected,
        active,
        server: rememberVersions(p.mailbox, p.versions, 'web.' + digest(message)),
      });
      let previous = saved;
      const close = () => {
        previous = null;
        key.fill(0);
        c.close();
        keys.key.fill(0);
      };
      dispose = close;
      if (!c.pair.native || !c.pair.portfolio) throw Error('Approve native test sync');
      const retained = c.pair.retainChange ? await c.recoveryReader() : undefined;
      if (retained) {
        if (!p.retention) throw Error('Recovery store unavailable');
        if (enrollment) await p.retention.start(retained.slot, c.pair.expires);
        c.check();
      }
      const feed = portfolio(c);
      let version = old?.n ?? 0;
      async function reconcile() {
        const view = await readMirror(c, p.reader);
        c.check();
        if (previous) {
          if (
            view.revision < previous.revision ||
            view.block < BigInt(previous.block) ||
            (view.block === BigInt(previous.block) && view.hash !== previous.hash)
          )
            throw Error('Check the vault again');
          if (
            view.revision === previous.revision &&
            view.notes.length === previous.notes.length &&
            view.notes.every((n) => previous!.notes.some((m) => m.commitment === n.commitment))
          )
            return view;
        }
        const next: Archive = {
          v: 1,
          savedAt: Date.now(),
          notes: view.notes,
          grant,
          browserKey: hex(key),
          retained,
          revision: view.revision,
          block: view.block.toString(),
          hash: view.hash,
        };
        const res = await archive.put({
          id: keys.id,
          write: keys.write,
          n: version + 1,
          v: 2,
          c: sealBackup(keys, next),
        });
        c.check();
        if (res.status !== 200 || res.data?.n !== version + 1) throw Error('Reopen the paired browser');
        version++;
        previous = next;
        return view;
      }
      if (enrollment) {
        await fundMirror(
          c,
          p.reader,
          selected!.map((n) => n.commitment),
          async () => secret.slice(),
          enrollment.source,
        );
      }
      const initial = await reconcile();
      let tail = Promise.resolve();
      async function refresh(input: Update) {
        const task = tail.then(async () => {
          c.check();
          const view = await reconcile();
          const result = await feed.sync({
            events: [...input.events, ...claimEvents(input.links)],
            snapshots: input.snapshots,
          });
          c.check();
          return { ...result, available: view.units, block: view.block };
        });
        tail = task.then(
          () => {},
          () => {},
        );
        return task;
      }
      function follow(
        read: () => Promise<Update>,
        apply: (value: Awaited<ReturnType<typeof refresh>>) => void,
        failed: () => void,
        interval = 30000,
      ) {
        return followUpdates(c, read, refresh, apply, failed, interval);
      }
      return {
        grant: Object.freeze({ pair: c.pair, signature: grant.signature }),
        available: initial.units,
        refresh,
        follow,
        close,
      };
    } catch (e) {
      key.fill(0);
      throw e;
    }
  } catch (e) {
    dispose();
    throw e;
  } finally {
    secret.fill(0);
  }
}
