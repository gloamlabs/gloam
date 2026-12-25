/**
 * Saved addresses (./payees) in the recovery backup, in the web's own list
 * (app/src/lib/savedAddresses, the backup's `addresses`): { id, kind, to, name,
 * createdAt }, sealed with the notes. A new phone, or a browser, then has them
 * after signing in.
 *
 * Two devices may rightly hold different lists, and must never save over each
 * other for ever. So each change made here is written to a backup once
 * (`filed`), and what the backup says later is only taken in. A phone that moves
 * to another wallet's backup writes its own there, once, too.
 *
 *  - an address this phone lacks is added, never one it removed since
 *  - a later name for one it has is taken, an earlier one is not
 *  - one missing from the backup stays here, and is not put back
 *
 * Entries this app can't read stay in the backup as they are. Like the web's,
 * the list is a convenience: it is left as it was when it would crowd out what
 * holds money. Checked by scripts/selftest-payees-backup.mts.
 */
import { changeBackup, recoveryServer, type BackupServer } from './backupWrite';
import { MAX_NAME, MAX_SAVED, nameProblem, readPayee, type PayeeBook, type RemovedPayee, type SavedPayee } from './payees';
import type { BackupPayload, RecoveryKeys } from './recovery';

/** A backup's name in `filed`: enough of its public id to tell it from another. */
export const markOf = (keys: Pick<RecoveryKeys, 'id'>) => keys.id.slice(0, 16);

/** The most a backup may weigh, as text before sealing, and still take saved addresses along (web ROOM_FOR_ADDRESSES). */
const ROOM = 300_000;

type Entry = { id: string; kind: string; to: string; name: string; createdAt: number };
type Address = Pick<SavedPayee, 'kind' | 'to'>;
const idOf = (p: Address) => `${p.kind}:${p.to}`;
const rawIn = (payload: BackupPayload): Partial<Entry>[] => {
  const list = (payload as BackupPayload & { addresses?: unknown }).addresses;
  return Array.isArray(list) ? list : [];
};

/** The saved addresses a backup carries, malformed entries left out, one per address. */
export function payeesIn(payload: BackupPayload): SavedPayee[] {
  const out = new Map<string, SavedPayee>();
  for (const e of rawIn(payload)) {
    const p = readPayee(e && { ...e, at: e.createdAt, filed: undefined });
    if (p && e.id === idOf(p) && !out.has(e.id)) out.set(e.id, p);
  }
  return [...out.values()];
}

/** The book with what backup `mark` carries taken in: the same book when that changes nothing. */
export function takeIn(book: PayeeBook, carried: readonly SavedPayee[], mark: string): PayeeBook {
  let { list, removed } = book;
  // Oldest first, so when there isn't room for all of them the same ones are kept each time.
  for (const e of [...carried].sort((a, b) => a.at - b.at)) {
    const id = idOf(e);
    const here = list.find((s) => idOf(s) === id);
    if (here) {
      if (e.at < here.at || (e.at === here.at && here.filed === mark)) continue;
      const name = nameProblem(e.name, list, e.kind, e.to) ? here.name : e.name;
      list = list.map((s) => (s === here ? { ...s, name, at: e.at, filed: mark } : s));
      continue;
    }
    if (list.length >= MAX_SAVED || removed.some((r) => idOf(r) === id && r.at >= e.at)) continue;
    // The same name on another address here: this one gets a number, so the two can't be mixed up.
    let name = e.name;
    for (let i = 2; nameProblem(name, list, e.kind, e.to) && i < 99; i++) name = `${e.name.slice(0, MAX_NAME - 3)} ${i}`;
    list = [...list, { ...e, name, filed: mark }];
    removed = removed.filter((r) => idOf(r) !== id);
  }
  return list === book.list ? book : { list: [...list].sort((a, b) => b.at - a.at), removed };
}

/** Changes made here that backup `mark` hasn't had yet. */
export type Owed = { put: SavedPayee[]; drop: RemovedPayee[] };
export function owedTo(book: PayeeBook, mark: string): Owed | null {
  const put = book.list.filter((s) => s.filed !== mark);
  const drop = book.removed.filter((r) => r.filed !== mark);
  return put.length || drop.length ? { put, drop } : null;
}

/** The book once `owed` is in backup `mark`. One changed again meanwhile is still owed. */
export function filed(book: PayeeBook, owed: Owed, mark: string): PayeeBook {
  const stamp = <T extends Address & { at: number; filed?: string }>(all: T[], done: readonly (Address & { at: number })[]) =>
    all.map((x) => (done.some((d) => idOf(d) === idOf(x) && d.at === x.at) ? { ...x, filed: mark } : x));
  return { list: stamp(book.list, owed.put), removed: stamp(book.removed, owed.drop) };
}

/** The backup with `owed` in its list, every other field as it was; null when that changes nothing or there is no room. */
export function withOwed(payload: BackupPayload, owed: Owed): BackupPayload | null {
  const had = rawIn(payload);
  let list = had.filter((e) => !owed.drop.some((r) => e?.id === idOf(r) && !((e.createdAt ?? 0) > r.at)));
  for (const p of [...owed.put].sort((a, b) => a.at - b.at)) {
    const id = idOf(p);
    const there = list.find((e) => e?.id === id);
    if (there ? (there.createdAt ?? 0) >= p.at : list.length >= MAX_SAVED) continue;
    list = [{ id, kind: p.kind, to: p.to, name: p.name, createdAt: p.at }, ...list.filter((e) => e !== there)];
  }
  if (list.length === had.length && list.every((e, i) => e === had[i])) return null;
  const next = { ...payload, addresses: list } as BackupPayload;
  if (!owed.put.length || JSON.stringify(next).length <= ROOM) return next;
  // No room to add: taking one out still happens.
  return owed.drop.length ? withOwed(payload, { put: [], drop: owed.drop }) : null;
}

/** Writes `owed` on top of the newest copy of the backup. */
export async function filePayees(keys: RecoveryKeys, owed: Owed, server: BackupServer = recoveryServer, now: () => number = Date.now): Promise<void> {
  await changeBackup(keys, (payload) => withOwed(payload, owed), server, now);
}
