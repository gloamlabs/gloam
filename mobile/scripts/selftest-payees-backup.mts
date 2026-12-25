/**
 * Saved addresses in the recovery backup (src/money/payeesBackup.ts), against a
 * stand-in for /api/recovery with the server's rule: a save must be newer than
 * what is held, or 409.
 *
 *  - what the phone writes, gloam.trade reads as its own (lib/savedAddresses),
 *    and the other way round
 *  - a new phone takes in every address; one removed here doesn't come back
 *  - each change is written once: two devices with different lists settle, and
 *    never save over each other again
 *  - moving to another wallet's backup writes them there too
 *  - everything else in the backup, and entries this app can't read, stay as they are
 *  - the list never crowds out what holds money
 *
 * Run: npx tsx scripts/selftest-payees-backup.mts
 */
import './stub-images.mts';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

import type { BackupServer } from '../src/money/backupWrite';
import type { PayeeBook, PayeeKind, SavedPayee } from '../src/money/payees';
import type { BackupNote, BackupPayload, RecoveryKeys } from '../src/money/recovery';

const { sealBackup } = await import('../src/money/backupWrite');
const { keysFromSecret, openBackup } = await import('../src/money/recovery');
const { MAX_SAVED, savedPayeesIn } = await import('../src/money/payees');
const { filePayees, filed, markOf, owedTo, payeesIn, takeIn, withOwed } = await import('../src/money/payeesBackup');
// The web's files name each other with "@/", which means this app's own folder here.
const WEB = fileURLToPath(new URL('../../app/src/', import.meta.url));
const resolver = Module as unknown as { _resolveFilename: (id: string, parent: { filename?: string } | undefined, ...rest: unknown[]) => string };
const resolve = resolver._resolveFilename;
resolver._resolveFilename = (id, parent, ...rest) => resolve(id.startsWith('@/') && parent?.filename?.startsWith(WEB) ? WEB + id.slice(2) : id, parent, ...rest);
const { savedAddressStore, savedAddressText } = await import('../../app/src/lib/savedAddresses');

const evm = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const evm2 = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const sol = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const stark = `0x04${'c3'.repeat(31)}`;
const G = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

const newKeys = () => keysFromSecret(new Uint8Array(randomBytes(32)));
const note = { id: 'n1', chainId: 8453, pool: '0xpool', asset: '0xusdc', amountWei: '1000', commitment: '0xaa', secret: '0xbb', createdAt: 1 } as BackupNote;
type Loose = BackupPayload & { addresses?: unknown[]; links?: unknown[]; stellar?: unknown };
function stand() {
  const held = new Map<string, { c: string; n: number; t: number }>();
  let puts = 0;
  const s: BackupServer & { puts: () => number; save: (k: RecoveryKeys, p: Loose, n?: number) => void; read: (k: RecoveryKeys) => Loose; before?: () => void } = {
    get: async (id) => held.get(id) ?? null,
    put: async (b) => {
      const once = s.before;
      s.before = undefined;
      once?.();
      const had = held.get(b.id);
      if (had && b.n <= had.n) return { status: 409 };
      puts++;
      held.set(b.id, { c: b.c, n: b.n, t: 1 });
      return { status: 200, data: { n: b.n, t: 1 } };
    },
    puts: () => puts,
    save: (k, p, n = 1) => void held.set(k.id, { c: sealBackup(k, p), n, t: 1 }),
    read: (k) => openBackup(k, held.get(k.id)!.c) as Loose,
  };
  return s;
}
/** A phone: its Keychain, and what its People provider does after each read of the backup and after each change. */
function phone(server: ReturnType<typeof stand>) {
  const chain = new Map<string, Uint8Array>();
  const kept = savedPayeesIn((o) => ({ get: async () => chain.get(o) ?? null, set: async (v) => void chain.set(o, v), clear: async () => void chain.delete(o) }));
  const file = async (k: RecoveryKeys) => {
    const owed = owedTo(await kept.change('0xa', (b) => b), markOf(k));
    if (!owed) return;
    await filePayees(k, owed, server);
    await kept.change('0xa', (b) => filed(b, owed, markOf(k)));
  };
  return {
    list: async () => (await kept.get('0xa')).map((s) => `${s.name}:${s.to}`),
    read: async (k: RecoveryKeys) => {
      await kept.change('0xa', (b) => takeIn(b, payeesIn(server.read(k)), markOf(k)));
      await file(k);
    },
    save: async (k: RecoveryKeys, kind: PayeeKind, to: string, name: string, at: number) => {
      await kept.save('0xa', kind, to, name, at);
      await file(k);
    },
    remove: async (k: RecoveryKeys, kind: PayeeKind, to: string, at: number) => {
      await kept.remove('0xa', kind, to, at);
      await file(k);
    },
    kept,
  };
}
const row = (kind: PayeeKind, to: string, name: string, createdAt: number) => ({ id: `${kind}:${to}`, kind, to, name, createdAt });

// 1. The web's own store takes every entry the phone writes, and the phone reads the web's.
{
  const s = stand();
  const k = newKeys();
  s.save(k, { v: 1, savedAt: 1, notes: [note], links: [{ code: 'L1' }], stellar: { codes: [{ owner: 'o', secret: 's' }] } });
  const a = phone(s);
  await a.save(k, 'evm', evm.toLowerCase(), ' Cold  wallet ', 10);
  await a.save(k, 'solana', sol, 'Phantom', 11);
  await a.save(k, 'starknet', stark, 'Ready', 12);
  await a.save(k, 'stellar', G, 'Lobstr', 13);
  await a.save(k, 'solana-private', sol, 'Ada', 14);
  const got = s.read(k);
  assert.deepEqual(got.addresses, [row('solana-private', sol, 'Ada', 14), row('stellar', G, 'Lobstr', 13), row('starknet', stark, 'Ready', 12), row('solana', sol, 'Phantom', 11), row('evm', evm, 'Cold wallet', 10)]);
  assert.deepEqual([got.notes, got.links, got.stellar], [[note], [{ code: 'L1' }], { codes: [{ owner: 'o', secret: 's' }] }], 'every other field stays');
  for (const e of got.addresses as ReturnType<typeof row>[]) assert.equal(savedAddressText(e.kind as never, e.to), e.to, `the web writes ${e.kind} the same way`);

  const disk = new Map<string, string>();
  const web = savedAddressStore('k', { seal: async (v: unknown) => JSON.stringify(v), open: async (v: string) => JSON.parse(v) } as never, { getItem: (x: string) => disk.get(x) ?? null, setItem: (x: string, v: string) => void disk.set(x, v), removeItem: (x: string) => void disk.delete(x) } as never);
  for (const e of got.addresses as ReturnType<typeof row>[]) await web.save(e.kind as never, e.to, e.name, e.createdAt);
  const there = await web.load();
  const byId = (l: unknown[]) => [...(l as { id: string }[])].sort((x, y) => (x.id < y.id ? -1 : 1));
  assert.deepEqual(byId(there), byId(got.addresses!), 'the very same entries');

  // A new phone, from what the web saves.
  s.save(k, { ...got, addresses: there }, 50);
  const b = phone(s);
  const puts = s.puts();
  await b.read(k);
  assert.deepEqual((await b.list()).sort(), (await a.list()).sort(), 'all of them, on the new phone');
  await b.read(k);
  await a.read(k);
  assert.equal(s.puts(), puts, 'nothing to write back');
}

// 2. Removed, renamed, and two devices that keep different lists.
{
  const s = stand();
  const k = newKeys();
  s.save(k, { v: 1, savedAt: 1, notes: [], addresses: [row('evm', evm, 'Ledger', 5), row('solana', sol, 'Phantom', 4)] });
  const a = phone(s);
  await a.read(k);
  await a.remove(k, 'evm', evm, 20);
  assert.deepEqual(payeesIn(s.read(k)).map((p) => p.name), ['Phantom']);
  // A browser that still has it saves its own list again, with an older name for the other.
  s.save(k, { ...s.read(k), addresses: [row('evm', evm, 'Ledger', 5), row('solana', sol, 'Old name', 3)] }, 30);
  const puts = s.puts();
  await a.read(k);
  await a.read(k);
  assert.deepEqual(await a.list(), [`Phantom:${sol}`], 'the removed one stays gone, the later name stays');
  assert.equal(s.puts(), puts, 'and the phone does not fight the browser over it');
  // Saved again there, later than the removal: it is back. A later name is taken.
  s.save(k, { ...s.read(k), addresses: [row('evm', evm, 'Ledger', 21), row('solana', sol, 'Main', 22)] }, 31);
  await a.read(k);
  assert.deepEqual(await a.list(), [`Main:${sol}`, `Ledger:${evm}`]);
  // Gone from the backup (another device removed it): kept here, not put back.
  s.save(k, { ...s.read(k), addresses: [] }, 32);
  await a.read(k);
  assert.equal((await a.list()).length, 2);
  assert.deepEqual(s.read(k).addresses, []);
  assert.equal(s.puts(), puts);
  // The same name on another address there: told apart here.
  s.save(k, { ...s.read(k), addresses: [row('evm', evm2, 'Ledger', 40)] }, 33);
  await a.read(k);
  assert.deepEqual(await a.list(), [`Ledger 2:${evm2}`, `Main:${sol}`, `Ledger:${evm}`]);
}

// 3. Offline: still owed, and written at the next read. Saved during another device's save: on top of it.
{
  const s = stand();
  const k = newKeys();
  const a = phone(s);
  await assert.rejects(a.save(k, 'evm', evm, 'Ledger', 1), /no backup/);
  s.save(k, { v: 1, savedAt: 1, notes: [] });
  s.before = () => s.save(k, { v: 1, savedAt: 2, notes: [note], addresses: [row('solana', sol, 'Phantom', 2)] }, 9);
  await a.read(k);
  assert.deepEqual(payeesIn(s.read(k)).map((p) => p.name), ['Ledger', 'Phantom']);
  assert.equal(s.read(k).notes.length, 1, "the other device's note stays");
  // Another wallet's backup (Add this phone): its own go there as well, once.
  const joined = newKeys();
  s.save(joined, { v: 1, savedAt: 1, notes: [note], addresses: [row('stellar', G, 'Lobstr', 3)] });
  await a.read(joined);
  assert.deepEqual(payeesIn(s.read(joined)).map((p) => p.name).sort(), ['Ledger', 'Lobstr']);
  const puts = s.puts();
  await a.read(joined);
  assert.equal(s.puts(), puts);
}

// 4. A change made while one is being written is still owed.
{
  const p = (name: string, at: number): SavedPayee => ({ kind: 'evm', to: evm, name, at });
  const book: PayeeBook = { list: [p('One', 1)], removed: [] };
  const owed = owedTo(book, 'm')!;
  const after = filed({ list: [p('Two', 2)], removed: [] }, owed, 'm');
  assert.equal(owedTo(after, 'm')!.put[0]!.name, 'Two');
  assert.equal(owedTo(filed(book, owed, 'm'), 'm'), null);
  assert.equal(takeIn(book, [], 'm'), book, 'nothing carried, nothing written');
}

// 5. What the app can't read stays; malformed entries are never offered; limits.
{
  const odd = [{ id: 'aptos:0x1', kind: 'aptos', to: '0x1', name: 'Later', createdAt: 1 }, null, { ...row('starknet', evm, 'Wrong place', 1) }, { ...row('evm', evm, 'Renamed id', 1), id: 'evm:0x' }, row('evm', evm2, 'Fine', 2)];
  const payload = { v: 1, savedAt: 1, notes: [], addresses: odd } as unknown as BackupPayload;
  assert.deepEqual(payeesIn(payload).map((p) => p.name), ['Fine']);
  const next = withOwed(payload, { put: [{ kind: 'solana', to: sol, name: 'Phantom', at: 3 }], drop: [] }) as Loose;
  assert.deepEqual(next.addresses!.slice(1), odd);
  assert.deepEqual(payeesIn({ v: 1, savedAt: 1, notes: [], addresses: 'x' } as unknown as BackupPayload), []);

  const many = Array.from({ length: MAX_SAVED + 5 }, (_, i): SavedPayee => ({ kind: 'evm', to: savedAddressText('evm', `0x${(i + 1).toString(16).padStart(40, '0')}`)!, name: `n${i}`, at: i }));
  assert.equal(takeIn({ list: [], removed: [] }, many, 'm').list.length, MAX_SAVED);
  assert.equal((withOwed({ v: 1, savedAt: 1, notes: [] }, { put: many, drop: [] }) as Loose).addresses!.length, MAX_SAVED);

  const heavy = { v: 1, savedAt: 1, notes: [{ ...note, memo: 'x'.repeat(300_000) }], addresses: [row('evm', evm, 'Ledger', 1)] } as unknown as BackupPayload;
  assert.equal(withOwed(heavy, { put: [{ kind: 'solana', to: sol, name: 'Phantom', at: 3 }], drop: [] }), null, 'no room');
  assert.deepEqual((withOwed(heavy, { put: [{ kind: 'solana', to: sol, name: 'Phantom', at: 3 }], drop: [{ kind: 'evm', to: evm, at: 2 }] }) as Loose).addresses, [], 'one removed still goes');
}

console.log('selftest-payees-backup: ok');
