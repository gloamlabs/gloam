/**
 * Folding the older signature backup into the joined wallet (src/money/absorbBackup.ts),
 * against a stand-in for /api/recovery with the server's rule: a save must be newer than
 * what is held, or 409.
 *
 *  - notes, receive keys, links and payroll the joined wallet lacks land in it; its own
 *    Gloam address stays, the older one joins its earlier keys
 *  - the older backup becomes a marker; adding to it is refused; a second run does nothing
 *  - a save to the older backup during the move goes round again, so nothing is dropped
 *  - with the joined backup missing, nothing moves and the older backup is untouched
 *  - with no key of its own, the joined wallet keeps the older address
 *
 * Run: npx tsx scripts/selftest-absorb-backup.mts
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { absorbOlderBackup, holdsAll } from '../src/money/absorbBackup';
import { addNotesToBackup, isMoved, MovedBackupError, sealBackup, type BackupServer } from '../src/money/backupWrite';
import { keysFromSecret, openBackup, type BackupIdentity, type BackupNote, type BackupPayload, type RecoveryKeys } from '../src/money/recovery';

const keys = () => keysFromSecret(new Uint8Array(randomBytes(32)));
const id = (name: string, mlkem?: string): BackupIdentity => ({ v: 1, createdAt: 1, publicSpkiB64: `spki-${name}`, privateJwk: { kty: 'EC', d: name }, ...(mlkem ? { mlkemSeed: mlkem } : {}) });
let seq = 0;
const note = (over: Partial<BackupNote> = {}): BackupNote => {
  seq++;
  return { id: `n${seq}`, chainId: 8453, pool: '0xpool', asset: '0xusdc', amountWei: '1000', commitment: '0x' + seq.toString(16).padStart(64, '0'), secret: '0xs' + seq, createdAt: seq, ...over };
};

type Held = { c: string; n: number; t: number };
function stand(): BackupServer & { held: Map<string, Held>; onPut?: (id: string) => void } {
  const held = new Map<string, Held>();
  const s: BackupServer & { held: Map<string, Held>; onPut?: (id: string) => void } = {
    held,
    get: async (i) => held.get(i) ?? null,
    put: async (b) => {
      s.onPut?.(b.id);
      const had = held.get(b.id);
      if (had && b.n <= had.n) return { status: 409 };
      held.set(b.id, { c: b.c, n: b.n, t: Date.now() });
      return { status: 200, data: { n: b.n, t: Date.now() } };
    },
  };
  return s;
}
const save = (s: ReturnType<typeof stand>, k: RecoveryKeys, p: BackupPayload, n = 1) => s.held.set(k.id, { c: sealBackup(k, p), n, t: 1 });
const read = (s: ReturnType<typeof stand>, k: RecoveryKeys) => openBackup(k, s.held.get(k.id)!.c) as BackupPayload & Record<string, unknown>;

// 1. a full move
{
  const s = stand();
  const old = keys();
  const into = keys();
  const shared = note();
  const a = note();
  const b = note();
  const outgoing = note({ id: 'pay-1' });
  save(s, old, { v: 1, savedAt: 1, notes: [a, b, shared, outgoing], receive: { current: id('old', 'seedO'), previous: [id('older')] }, links: [{ code: 'L1' }, { code: 'L2' }], payroll: [{ id: 'P1' }] } as BackupPayload, 4);
  save(s, into, { v: 1, savedAt: 1, notes: [shared], receive: { current: id('web', 'seedW'), previous: [id('web')] }, links: [{ code: 'L2' }], solana: [{ owner: 'o', secret: 's' }] } as BackupPayload, 7);

  assert.equal(await absorbOlderBackup(old, into, s), 'moved');
  const got = read(s, into);
  const ids = got.notes.map((n) => n.id).sort();
  assert.deepEqual(ids, [a.id, b.id, shared.id].sort(), 'every real note, once; no outgoing record');
  assert.equal(got.receive?.current?.publicSpkiB64, 'spki-web', 'the joined wallet keeps its own address');
  const prev = (got.receive?.previous ?? []).map((k) => k.publicSpkiB64).sort();
  assert.deepEqual(prev, ['spki-old', 'spki-older'], "the older addresses still open; the web key's own P-256 form folded away");
  assert.deepEqual((got.links as { code: string }[]).map((l) => l.code).sort(), ['L1', 'L2']);
  assert.deepEqual((got.payroll as { id: string }[]).map((x) => x.id), ['P1']);
  assert.deepEqual(got.solana, [{ owner: 'o', secret: 's' }], 'fields only the joined wallet has stay');
  assert.equal(s.held.get(into.id)!.n, 8);

  const marker = read(s, old);
  assert.ok(isMoved(marker));
  assert.equal(marker.notes.length, 0);
  assert.equal(marker.receive?.current, null, 'nothing a signature could open is left there');
  assert.equal(s.held.get(old.id)!.n, 5);
  await assert.rejects(addNotesToBackup(old, [note()], s), MovedBackupError, 'a marker is never added to');
  assert.equal(await absorbOlderBackup(old, into, s), 'none', 'a second run finds the marker');
  assert.equal(s.held.get(into.id)!.n, 8, 'and saves nothing');
}

// 2. another device saves to the older backup during the move: its note is not dropped
{
  const s = stand();
  const old = keys();
  const into = keys();
  const first = note();
  const late = note();
  save(s, old, { v: 1, savedAt: 1, notes: [first], receive: { current: id('o2'), previous: [] } });
  save(s, into, { v: 1, savedAt: 1, notes: [], receive: { current: id('w2'), previous: [] } });
  let once = true;
  s.onPut = (i) => {
    if (i === old.id && once) {
      once = false;
      const held = read(s, old);
      save(s, old, { ...held, notes: [late, ...held.notes] }, s.held.get(old.id)!.n + 1);
    }
  };
  assert.equal(await absorbOlderBackup(old, into, s), 'moved');
  assert.deepEqual(read(s, into).notes.map((n) => n.id).sort(), [first.id, late.id].sort());
  assert.ok(isMoved(read(s, old)));
}

// 3. no joined backup: nothing moves
{
  const s = stand();
  const old = keys();
  const into = keys();
  save(s, old, { v: 1, savedAt: 1, notes: [note()], receive: { current: id('o3'), previous: [] } });
  const before = s.held.get(old.id)!.c;
  await assert.rejects(absorbOlderBackup(old, into, s), /wasn't found/);
  assert.equal(s.held.get(old.id)!.c, before, 'the older backup is untouched');
}

// 4. a joined wallet with no key yet keeps the address people were given
{
  const s = stand();
  const old = keys();
  const into = keys();
  save(s, old, { v: 1, savedAt: 1, notes: [], receive: { current: id('given'), previous: [id('before')] } });
  save(s, into, { v: 1, savedAt: 1, notes: [] });
  assert.equal(await absorbOlderBackup(old, into, s), 'moved');
  const got = read(s, into);
  assert.equal(got.receive?.current?.publicSpkiB64, 'spki-given');
  assert.deepEqual((got.receive?.previous ?? []).map((k) => k.publicSpkiB64), ['spki-before']);
  assert.ok(holdsAll(got, { v: 1, savedAt: 1, notes: [], receive: { current: id('given'), previous: [id('before')] } }));
}

// 5. no older backup, or the same one: nothing happens
{
  const s = stand();
  const a = keys();
  const b = keys();
  assert.equal(await absorbOlderBackup(a, b, s), 'none');
  save(s, a, { v: 1, savedAt: 1, notes: [note()] });
  assert.equal(await absorbOlderBackup(a, a, s), 'none');
  assert.equal(isMoved(read(s, a)), false);
}

// 6. a claim link, a payroll run or a Stellar link only the older backup holds is never left behind the marker
for (const only of [{ links: [{ code: 'L9' }] }, { payroll: [{ id: 'P9' }] }, { stellar: { links: [{ id: 'S9' }] } }]) {
  const s = stand();
  const old = keys();
  const into = keys();
  const same = { v: 1, savedAt: 1, notes: [note()], receive: { current: id('one'), previous: [] } } as BackupPayload;
  const codes = { codes: [{ owner: 'o', secret: 's' }] };
  save(s, old, { ...same, ...only } as BackupPayload);
  save(s, into, { ...same, stellar: codes } as BackupPayload);
  assert.equal(holdsAll(read(s, into), read(s, old)), false);
  assert.equal(await absorbOlderBackup(old, into, s), 'moved');
  const got = read(s, into);
  assert.ok(holdsAll(got, { ...same, ...only } as BackupPayload));
  assert.deepEqual((got.stellar as typeof codes).codes, codes.codes, "the joined wallet's own codes stay");
  assert.ok(isMoved(read(s, old)));
}

// 7. backup codes only the older backup holds are never left behind the marker, one for the same account included
{
  const SOL = 'BHbhLC7QgBfvUCTywjJi72dhBsHkuyfVSzvxh8nWJASP';
  const ME = '0x' + 'ab'.repeat(20);
  const [a, b, c] = ['0a', '0b', '0c'].map((x) => x.repeat(16));
  const s = stand();
  const old = keys();
  const into = keys();
  const same = { v: 1, savedAt: 1, notes: [note()], receive: { current: id('two'), previous: [] } } as BackupPayload;
  save(s, old, { ...same, solana: [{ owner: SOL, secret: a }], starknet: { codes: [{ owner: ME, secret: c }] } } as BackupPayload);
  save(s, into, { ...same, solana: [{ owner: SOL, secret: b }] } as BackupPayload);
  assert.equal(holdsAll(read(s, into), read(s, old)), false);
  assert.equal(await absorbOlderBackup(old, into, s), 'moved');
  const got = read(s, into);
  assert.deepEqual([got.solana, got.starknet, got.spareCodes], [[{ owner: SOL, secret: b }], { codes: [{ owner: ME, secret: c }] }, [{ chain: 'solana', owner: SOL, secret: a }]]);
  assert.ok(isMoved(read(s, old)));
}

// 8. saved addresses go along, even when nothing else has to; with no room for them the move still ends
{
  const evm = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
  const address = { id: `evm:${evm}`, kind: 'evm', to: evm, name: 'Ledger', createdAt: 5 };
  for (const room of [true, false]) {
    const s = stand();
    const old = keys();
    const into = keys();
    const same = { v: 1, savedAt: 1, notes: [note(room ? {} : ({ memo: 'x'.repeat(300_000) } as Partial<BackupNote>))], receive: { current: id('two'), previous: [] } } as BackupPayload;
    save(s, old, { ...same, addresses: [address] } as BackupPayload);
    save(s, into, same);
    assert.equal(await absorbOlderBackup(old, into, s), 'moved');
    assert.deepEqual(read(s, into).addresses, room ? [address] : undefined);
    assert.ok(isMoved(read(s, old)));
  }
}

console.log('absorb-backup self-test: ok');
