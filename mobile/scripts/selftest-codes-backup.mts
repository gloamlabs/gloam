/**
 * Codes of private accounts on their own chains in the recovery backup
 * (src/money/chains/codesBackup.ts), against a stand-in for /api/recovery with the
 * server's rule: a save must be newer than what is held, or 409.
 *
 *  - what the phone files, gloam.trade's own code takes in and saves back (lib/solanaRings/gloamCodes, lib/ownerCodes)
 *  - a new phone with only the backup opens the same account: the same id, from the same seed
 *  - a code there is never replaced; filing another answers with the one that opens
 *  - every other field of the backup stays as it was, Stellar's links beside its codes included
 *  - another device saving first loses nothing
 *  - a backup a wallet's signature opens never gets one
 *  - which codes on the phone are still owed: one per owner, none twice
 *
 * Run: npx tsx scripts/selftest-codes-backup.mts
 */
import './stub-images.mts';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

import type { BackupServer } from '../src/money/backupWrite';
import type { BackupNote, BackupPayload, RecoveryKeys } from '../src/money/recovery';

const { sealBackup, NoBackupError } = await import('../src/money/backupWrite');
const { keysFromSecret, openBackup } = await import('../src/money/recovery');
const { codesIn, codesRideIn, fileCode, heldWith, holdsCodes, owedCodes, withCode, withCodesOf } = await import('../src/money/chains/codesBackup');
const { noCodes } = await import('../src/money/chains/codes');
const { sourcesFrom } = await import('../src/money/chains/sources');
// The web's files name each other with "@/", which means this app's own folder here.
const WEB = fileURLToPath(new URL('../../app/src/', import.meta.url));
const resolver = Module as unknown as { _resolveFilename: (id: string, parent: { filename?: string } | undefined, ...rest: unknown[]) => string };
const resolve = resolver._resolveFilename;
resolver._resolveFilename = (id, parent, ...rest) => resolve(id.startsWith('@/') && parent?.filename?.startsWith(WEB) ? WEB + id.slice(2) : id, parent, ...rest);
const { mergeCodes } = await import('../../app/src/lib/solanaRings/gloamCodes');
const { parseOwnerCodes } = await import('../../app/src/lib/ownerCodes');

const hex = (n = 16) => randomBytes(n).toString('hex');
const SOL = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const SOL2 = '7kPxampLeGLoAm1111111111111111111111111111aB';
const ME = `0x${'a1'.repeat(20)}`;
const OTHER = `0x${'b2'.repeat(20)}`;
const newKeys = () => keysFromSecret(new Uint8Array(randomBytes(32)));
const note = { id: 'n1', chainId: 8453, pool: '0xpool', asset: '0xusdc', amountWei: '1000', commitment: '0xaa', secret: '0xbb', createdAt: 1 } as BackupNote;
type Loose = BackupPayload & { solana?: unknown; starknet?: unknown; stellar?: unknown; links?: unknown; addresses?: unknown };

function stand() {
  const held = new Map<string, { c: string; n: number; t: number }>();
  const s: BackupServer & { puts: number; before?: () => void; save: (k: RecoveryKeys, p: Loose, n?: number) => void; read: (k: RecoveryKeys) => Loose; n: (k: RecoveryKeys) => number } = {
    puts: 0,
    get: async (id) => held.get(id) ?? null,
    put: async (b) => {
      const once = s.before;
      s.before = undefined;
      once?.();
      const had = held.get(b.id);
      if (had && b.n <= had.n) return { status: 409 };
      s.puts++;
      held.set(b.id, { c: b.c, n: b.n, t: 1 });
      return { status: 200, data: { n: b.n, t: 1 } };
    },
    save: (k, p, n = 1) => void held.set(k.id, { c: sealBackup(k, p), n, t: 1 }),
    read: (k) => openBackup(k, held.get(k.id)!.c) as Loose,
    n: (k) => held.get(k.id)!.n,
  };
  return s;
}

// 1. What the phone files, the web takes in and would save back; a new phone opens the same accounts.
{
  const s = stand();
  const k = newKeys();
  s.save(k, { v: 1, savedAt: 1, notes: [note], links: [{ code: 'L1' }], addresses: [{ id: 'x' }], stellar: { links: [{ id: 'S1' }] } });
  const a = { solana: hex(), starknet: hex(), stellar: hex() };
  assert.equal(await fileCode(k, 'passkey', 'solana', { owner: SOL, secret: a.solana }, s), a.solana);
  assert.equal(await fileCode(k, 'passkey', 'starknet', { owner: ME, secret: a.starknet }, s), a.starknet);
  assert.equal(await fileCode(k, 'passkey', 'stellar', { owner: ME, secret: a.stellar }, s), a.stellar);
  const got = s.read(k);
  assert.deepEqual([got.notes, got.links, got.addresses], [[note], [{ code: 'L1' }], [{ id: 'x' }]], 'every other field stays');
  assert.deepEqual(got.stellar, { links: [{ id: 'S1' }], codes: [{ owner: ME, secret: a.stellar }] }, "Stellar's links stay beside its codes");

  // The web's side, by its own code: nothing the phone wrote is left out of what it keeps.
  assert.deepEqual(mergeCodes({}, got.solana as never), { [SOL]: a.solana });
  for (const c of ['starknet', 'stellar'] as const) {
    const list = (got[c] as { codes: { owner: string; secret: string }[] }).codes;
    assert.deepEqual(parseOwnerCodes(Object.fromEntries(list.map((e) => [e.owner, e.secret]))), { [ME]: a[c] });
  }

  // This phone (codes in its Keychain) and a new one (only the backup) name the same accounts.
  const here = sourcesFrom(undefined, { codes: { solana: [a.solana], starknet: [a.starknet], stellar: [a.stellar] }, seeds: noCodes() });
  const there = sourcesFrom(codesIn(got), { codes: noCodes(), seeds: noCodes() });
  assert.deepEqual(there.map((x) => x.id), here.map((x) => x.id));
  assert.ok(there.every((x) => x.source === 'backup'));
}

// 2. Never replaced: filing another code answers with the one the backup holds, and saves nothing.
{
  const s = stand();
  const k = newKeys();
  const first = hex();
  s.save(k, { v: 1, savedAt: 1, notes: [], solana: [{ owner: SOL, secret: first }], starknet: { codes: [{ owner: ME, secret: first }] } });
  assert.equal(await fileCode(k, 'passkey', 'solana', { owner: SOL, secret: hex() }, s), first);
  assert.equal(await fileCode(k, 'passkey', 'starknet', { owner: ME, secret: hex() }, s), first);
  assert.equal(s.puts, 0);
  // Another owner's code goes beside it.
  const second = hex();
  assert.equal(await fileCode(k, 'passkey', 'solana', { owner: SOL2, secret: second }, s), second);
  assert.deepEqual(s.read(k).solana, [{ owner: SOL, secret: first }, { owner: SOL2, secret: second }]);
}

// 3. A browser saves its own code for the same account while the phone's is on its way: the browser's stands, and the phone is told.
{
  const s = stand();
  const k = newKeys();
  s.save(k, { v: 1, savedAt: 1, notes: [] });
  const theirs = hex();
  s.before = () => s.save(k, { v: 1, savedAt: 2, notes: [note], starknet: { codes: [{ owner: ME, secret: theirs }] } }, 2);
  assert.equal(await fileCode(k, 'passkey', 'starknet', { owner: ME, secret: hex() }, s), theirs);
  assert.deepEqual([s.n(k), s.read(k).notes], [2, [note]]);
  // And one that saved something else: both are there.
  const mine = hex();
  s.before = () => s.save(k, { ...s.read(k), links: [{ code: 'L2' }] }, 3);
  assert.equal(await fileCode(k, 'passkey', 'solana', { owner: SOL, secret: mine }, s), mine);
  const got = s.read(k);
  assert.deepEqual([got.links, got.solana], [[{ code: 'L2' }], [{ owner: SOL, secret: mine }]]);
}

// 4. Nothing saved, nothing opened: no backup, or a server that fails. An email sign-in's backup carries them too.
{
  const s = stand();
  const k = newKeys();
  await assert.rejects(fileCode(k, 'passkey', 'solana', { owner: SOL, secret: hex() }, s), NoBackupError);
  s.save(k, { v: 1, savedAt: 1, notes: [] });
  await assert.rejects(fileCode(k, 'passkey', 'solana', { owner: SOL, secret: hex() }, { ...s, put: async () => ({ status: 503 }) }), /503/);
  assert.deepEqual([s.puts, s.read(k).solana], [0, undefined]);
  const secret = hex();
  assert.equal(await fileCode(k, 'signature', 'solana', { owner: SOL, secret }, s), secret);
  assert.deepEqual(s.read(k).solana, [{ owner: SOL, secret }]);
  assert.deepEqual([codesRideIn('passkey'), codesRideIn('signature'), codesRideIn(null), codesRideIn(undefined)], [true, true, false, false]);
}

// 5. An owner or code the web would leave out is never written: its next save would drop it.
{
  const p = { v: 1, savedAt: 1, notes: [] } as BackupPayload;
  for (const [chain, owner, secret] of [
    ['solana', ME, hex()],
    ['starknet', SOL, hex()],
    ['starknet', ME.toUpperCase(), hex()],
    ['solana', SOL, hex(15)],
    ['solana', SOL, hex().toUpperCase().replace(/^./, 'G')],
  ] as const)
    assert.throws(() => withCode(p, chain, { owner, secret }));
  // Something unreadable already there is kept, not repaired.
  const odd = withCode({ ...p, solana: [{ owner: 5 }], starknet: 'x' } as never, 'solana', { owner: SOL, secret: 'ab'.repeat(16) }).next as Loose;
  assert.deepEqual([odd.solana, odd.starknet], [[{ owner: 5 }, { owner: SOL, secret: 'ab'.repeat(16) }], 'x']);
}

// 6. What the phone still owes: the oldest code per chain, one per owner, none the backup has under any owner.
{
  const [a, b, c] = [hex(), hex(), hex()];
  const kept = { ...noCodes(), solana: [a, b], starknet: [c] };
  const owners = { solana: SOL, starknet: ME, stellar: ME };
  assert.deepEqual(owedCodes(kept, undefined, owners), [
    { chain: 'solana', owner: SOL, secret: a },
    { chain: 'starknet', owner: ME, secret: c },
  ]);
  assert.deepEqual(owedCodes(kept, undefined, { starknet: ME }), [{ chain: 'starknet', owner: ME, secret: c }], 'no Solana address yet, so nothing is owed there');
  assert.deepEqual(owedCodes(kept, { solana: [{ owner: SOL, secret: b }], starknet: [{ owner: OTHER, secret: c }] }, owners), []);
  assert.deepEqual(owedCodes(kept, { solana: [{ owner: SOL2, secret: a }] }, owners)[0], { chain: 'solana', owner: SOL, secret: b });
  // Once filed, it isn't owed again.
  let held = heldWith(undefined, 'solana', { owner: SOL, secret: a });
  held = heldWith(held, 'starknet', { owner: ME, secret: c });
  assert.deepEqual(owedCodes(kept, held, owners), []);
  assert.deepEqual(heldWith(held, 'solana', { owner: SOL, secret: b }).solana, [{ owner: SOL, secret: a }]);
}

// 7. Two codes for one account, as the web keeps them: both accounts open, the owner's own is the one filed under, and nothing is dropped.
{
  const [own, second, other] = [hex(), hex(), hex()];
  const p = { v: 1, savedAt: 1, notes: [], solana: [{ owner: SOL, secret: own }], spareCodes: [{ chain: 'solana', owner: SOL, secret: second }, { chain: 'solana', owner: SOL, secret: own }, { chain: 'moon', owner: SOL, secret: other }, { chain: 'starknet', owner: SOL, secret: other }, null, 5] } as unknown as BackupPayload;
  assert.deepEqual(codesIn(p).solana, [{ owner: SOL, secret: own }, { owner: SOL, secret: second }]);
  assert.deepEqual(codesIn(p).starknet, []);
  assert.equal(sourcesFrom(codesIn(p), { codes: noCodes(), seeds: noCodes() }).length, 2);
  assert.deepEqual(withCode(p, 'solana', { owner: SOL, secret: other }), { next: null, holds: own });
  assert.deepEqual((withCode(p, 'starknet', { owner: ME, secret: other }).next as Loose).spareCodes, (p as unknown as Loose).spareCodes);

  // Folding one backup into another: a free owner takes the code, a taken one keeps its own with this beside it.
  const from = { v: 1, savedAt: 1, notes: [], solana: [{ owner: SOL, secret: other }], stellar: { links: [{ id: 'S' }], codes: [{ owner: ME, secret: other }] } } as unknown as BackupPayload;
  assert.equal(holdsCodes(p, from), false);
  const both = withCodesOf(p, from);
  assert.ok(holdsCodes(both, from) && holdsCodes(both, p));
  assert.deepEqual([(both as Loose).solana, (both as Loose).stellar], [[{ owner: SOL, secret: own }], { codes: [{ owner: ME, secret: other }] }]);
  assert.equal(withCodesOf(both, from), both, 'nothing twice');
}

console.log('selftest-codes-backup: ok');
