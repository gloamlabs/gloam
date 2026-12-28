/**
 * Folds an older backup of this account into the wallet the phone joined from
 * gloam.trade ("Add this phone"), then leaves a marker where it was.
 *
 * Before it was added, a phone with no passkey backup opened the backup made
 * with the wallet's signature, a second wallet with its own Gloam address. What
 * it holds must not be left behind: its notes, and its receive keys, so payments
 * sent to that older address still open in the joined wallet. The order is the
 * web's when it moves a backup (lib/recovery moveBackup):
 *
 *  1. read and open the older backup
 *  2. add what the joined wallet lacks, on top of its newest copy (n + 1, again on 409)
 *  3. check the joined wallet holds every note, receive key, claim link, payroll run
 *     and backup code: the copy just read, or the one the server took as the next version (read
 *     back only if unsure)
 *  4. only then replace the older backup with a marker: no notes, no keys,
 *     `moved`, so a device that opens it offers "Add this phone", never a new wallet
 *
 * Saved addresses go along where there is room, and never hold the move up. Where both
 * hold a backup code for the same account on Solana, Starknet or Stellar, the joined
 * wallet keeps its own and the older one goes beside it (./chains/codesBackup).
 *
 * A failure before 4 leaves the older backup as it was. Saving is a write, so
 * this only runs with sending on (backupWrite recoveryServer).
 */
import { isMoved, MovedBackupError, recoveryServer, restorable, sealBackup, type BackupServer } from './backupWrite';
import { holdsCodes, withCodesOf } from './chains/codesBackup';
import { payeesIn, withOwed } from './payeesBackup';
import { openBackup, type BackupIdentity, type BackupNote, type BackupPayload, type RecoveryKeys } from './recovery';

type Item = Record<string, unknown>;

export { isMoved, MovedBackupError };

const noteKey = (n: Pick<BackupNote, 'chainId' | 'commitment'>) => `${n.chainId}:${n.commitment.toLowerCase()}`;

/** `a` already opens what `b` does: the same P-256 key, and b's ML-KEM half if it has one (web receiveTag covers). */
const covers = (a: BackupIdentity, b: BackupIdentity) => a.publicSpkiB64 === b.publicSpkiB64 && (!b.mlkemSeed || a.mlkemSeed === b.mlkemSeed);

function valid(k: unknown): k is BackupIdentity {
  const x = k as BackupIdentity | null;
  return Boolean(x && typeof x.publicSpkiB64 === 'string' && x.privateJwk && typeof x.privateJwk === 'object');
}

function receiveOf(p: BackupPayload): BackupIdentity[] {
  return [p.receive?.current, ...(p.receive?.previous ?? [])].filter(valid);
}

/** The joined wallet's keys with the older ones added among its earlier keys. Its current key stays. */
function mergeReceive(into: BackupPayload, from: BackupPayload): BackupPayload['receive'] {
  const current = valid(into.receive?.current) ? into.receive!.current : null;
  const previous: BackupIdentity[] = [];
  const incoming = [...(into.receive?.previous ?? []), ...receiveOf(from)].filter(valid);
  // With no key of its own yet, the older address stays the one people were given.
  const head = current ?? incoming.shift() ?? null;
  for (const k of incoming) {
    if (head && covers(head, k)) continue;
    if (previous.some((x) => covers(x, k))) continue;
    for (let i = previous.length - 1; i >= 0; i--) if (covers(k, previous[i]!)) previous.splice(i, 1);
    previous.push(k);
  }
  return { current: head, previous };
}

/**
 * What else a backup holds that may be the only copy of money sent: claim links by
 * their code, payroll runs, and Stellar's claim links, each a list the web keeps.
 */
const LISTS: { of: (p: BackupPayload) => unknown; id: string; put: (p: BackupPayload, list: Item[]) => BackupPayload }[] = [
  { of: (p) => (p as Item).links, id: 'code', put: (p, links) => ({ ...p, links }) as BackupPayload },
  { of: (p) => (p as Item).payroll, id: 'id', put: (p, payroll) => ({ ...p, payroll }) as BackupPayload },
  { of: (p) => ((p as Item).stellar as Item | undefined)?.links, id: 'id', put: (p, links) => ({ ...p, stellar: { ...((p as Item).stellar as Item | undefined), links } }) as BackupPayload },
];
const items = (v: unknown): Item[] => (Array.isArray(v) ? v.filter((x): x is Item => Boolean(x) && typeof x === 'object') : []);

/** Entries of one list `from` has and `into` lacks. */
function lacking(into: BackupPayload, from: BackupPayload, l: (typeof LISTS)[number]): Item[] {
  const held = new Set(items(l.of(into)).map((x) => String(x[l.id])));
  return items(l.of(from)).filter((x) => !held.has(String(x[l.id])));
}

/** `into` with the older backup's saved addresses added, or null when there are none to add. */
const withPayees = (into: BackupPayload, from: BackupPayload) => withOwed(into, { put: payeesIn(from), drop: [] });

function merged(into: BackupPayload, from: BackupPayload, now: number): BackupPayload {
  const held = new Set(into.notes.map(noteKey));
  const fresh = from.notes.filter((n) => restorable(n) && !held.has(noteKey(n)));
  let out: BackupPayload = { ...into, savedAt: now, notes: [...fresh, ...into.notes], receive: mergeReceive(into, from) };
  for (const l of LISTS) {
    const more = lacking(into, from, l);
    if (more.length) out = l.put(out, [...items(l.of(into)), ...more]);
  }
  out = withCodesOf(out, from);
  return withPayees(out, from) ?? out;
}

/** Everything `from` holds that a restore would use is in `into`. Saved addresses don't count: there may be no room for them. */
export function holdsAll(into: BackupPayload, from: BackupPayload): boolean {
  const notes = new Set(into.notes.map(noteKey));
  const keys = receiveOf(into);
  return (
    from.notes.every((n) => !restorable(n) || notes.has(noteKey(n))) &&
    receiveOf(from).every((k) => keys.some((x) => covers(x, k))) &&
    LISTS.every((l) => !lacking(into, from, l).length) &&
    holdsCodes(into, from)
  );
}

export function marker(now: number): BackupPayload {
  return { v: 1, savedAt: now, notes: [], receive: { current: null, previous: [] }, moved: { v: 1, at: now } } as BackupPayload;
}

const ok = (s: number) => s >= 200 && s < 300;

/**
 * Steps 1 to 4. "none": no older backup (or already a marker); "moved": folded
 * in and marked. Throws when the joined wallet couldn't be checked; the older
 * backup is then unchanged.
 */
export async function absorbOlderBackup(
  from: RecoveryKeys,
  into: RecoveryKeys,
  server: BackupServer = recoveryServer,
  now: () => number = Date.now,
): Promise<'none' | 'moved'> {
  if (from.id === into.id) return 'none';
  for (let attempt = 0; attempt < 3; attempt++) {
    const oldRemote = await server.get(from.id);
    if (!oldRemote) return 'none';
    const old = openBackup(from, oldRemote.c);
    if (isMoved(old)) return 'none';

    let checked = false;
    for (let tries = 0; tries < 3 && !checked; tries++) {
      const remote = await server.get(into.id);
      if (!remote) throw new Error("Your wallet's backup wasn't found. Nothing was moved.");
      const current = openBackup(into, remote.c);
      if (isMoved(current)) throw new MovedBackupError();
      // Just read: it holds everything already, nothing to save or read back.
      if (holdsAll(current, old) && !withPayees(current, old)) {
        checked = true;
        break;
      }
      const next = merged(current, old, now());
      const res = await server.put({ id: into.id, write: into.write, c: sealBackup(into, next), n: remote.n + 1, v: 2 });
      if (res.status === 409) continue;
      if (!ok(res.status)) throw new Error(`The backup service answered ${res.status}`);
      // The server keeps a copy only as the next version, so the one it took is the one sealed here,
      // which holds everything by construction. Reading the joined wallet back (often the largest
      // backup there is) only when the answer doesn't say which version it kept.
      if (res.data?.n === remote.n + 1) checked = holdsAll(next, old);
      else {
        const back = await server.get(into.id);
        checked = Boolean(back && holdsAll(openBackup(into, back.c), old));
      }
    }
    if (!checked) throw new Error("Your wallet's backup didn't check out. Nothing was moved.");

    // Only over the copy just read: a save that landed meanwhile goes round again first.
    const res = await server.put({ id: from.id, write: from.write, c: sealBackup(from, marker(now())), n: oldRemote.n + 1, v: 2 });
    if (ok(res.status)) return 'moved';
    if (res.status !== 409) throw new Error(`The backup service answered ${res.status}`);
  }
  throw new Error('The older backup kept changing. Try again in a moment.');
}
