/**
 * The phone's own notes, per account: deposits it made and payments it opened,
 * sealed at rest (./seal) under a key in secure storage (./keyStore). Every
 * change is one write at a time, read fresh from storage, so two changes never
 * lose each other.
 */
import { keyStore as deviceKeys, type KeyStore } from './keyStore';
import { openNotes, randomBytes, sealNotes, WrongKey, type PhoneNote } from './seal';

export type BlobStore = { get: (k: string) => Promise<string | null>; set: (k: string, v: string) => Promise<void>; remove: (k: string) => Promise<void> };

type Async = { getItem: (k: string) => Promise<string | null>; setItem: (k: string, v: string) => Promise<void>; removeItem: (k: string) => Promise<void> };

/** The app's storage, loaded when first used (the selftests bring their own). */
export function asyncStorage(): BlobStore {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const a = (require('@react-native-async-storage/async-storage') as { default: Async }).default;
  return { get: (k) => a.getItem(k), set: (k, v) => a.setItem(k, v), remove: (k) => a.removeItem(k) };
}

export const noteKey = (n: Pick<PhoneNote, 'chainId' | 'commitment'>) => `${n.chainId}:${n.commitment.toLowerCase()}`;

export type NoteStore = {
  list: () => Promise<PhoneNote[]>;
  /** Adds notes not held yet (by chain and commitment); returns how many were new. */
  add: (notes: PhoneNote[]) => Promise<number>;
  /** Atomically record one confirmed payment in stores supporting grouped writes. */
  settlePayment?: (input: string, sent: PhoneNote, change: PhoneNote | null) => Promise<void>;
  update: (id: string, patch: Partial<PhoneNote>) => Promise<void>;
  remove: (id: string) => Promise<void>;
};

/** Sealed here under a key this phone no longer has: nobody can open it again. */
export class NotesGone extends Error {
  constructor() {
    super("This phone's saved notes can't be opened: their key is gone");
    this.name = 'NotesGone';
  }
}

/** Where what can't be opened is put aside, still sealed (./lostKey). It goes with the account. */
export const unopenedSlot = (account: string) => `gloam.unopened.v1:${account.toLowerCase()}`;

export type DeviceNoteStore = NoteStore & {
  /** Puts notes that can't be opened aside and starts an empty list. Does nothing to notes that open. Only once the backup is open: it holds them too. */
  startOver: () => Promise<boolean>;
  acknowledgeReceipts: (backupId: string, notes: PhoneNote[]) => Promise<void>;
};

export function createNoteStore(account: string, keys: KeyStore = deviceKeys, blobStore?: BlobStore): DeviceNoteStore {
  const blobs = blobStore ?? asyncStorage();
  const slot = `gloam.phone-notes.v1:${account.toLowerCase()}`;
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };

  async function key(create: boolean): Promise<Uint8Array | null> {
    const k = await keys.get();
    if (k || !create) return k;
    const fresh = randomBytes(32);
    await keys.set(fresh);
    return fresh;
  }

  async function read(): Promise<PhoneNote[]> {
    const blob = await blobs.get(slot);
    if (!blob) return [];
    const k = await key(false);
    // Sealed text and no key (the phone was restored, or the key was cleared): the notes can't be opened here.
    if (!k) throw new NotesGone();
    try {
      return openNotes(k, blob);
    } catch (e) {
      // There is a new key since, made for another account here.
      throw e instanceof WrongKey ? new NotesGone() : e;
    }
  }

  async function write(notes: PhoneNote[]): Promise<void> {
    const k = await key(true);
    await blobs.set(slot, sealNotes(k!, notes));
  }

  return {
    list: () => serial(read),
    startOver: () =>
      serial(async () => {
        const lost = await read().then(() => false, (e) => {
          if (e instanceof NotesGone) return true;
          throw e;
        });
        const blob = lost ? await blobs.get(slot) : null;
        if (!blob) return false;
        await blobs.set(`${unopenedSlot(account)}:notes:${Date.now()}`, blob);
        await blobs.remove(slot);
        return true;
      }),
    add: (notes) =>
      serial(async () => {
        const held = await read();
        const have = new Set(held.map(noteKey));
        const fresh = notes.filter((n) => !have.has(noteKey(n)));
        if (fresh.length) await write([...fresh, ...held]);
        return fresh.length;
      }),
    // A large import only re-seals the store once. IDs alone can collide across chains.
    acknowledgeReceipts: (backupId, notes) =>
      serial(async () => {
        const expected = new Map(notes.map((n) => [noteKey(n), n.id]));
        const held = await read();
        let changed = false;
        for (const n of held) {
          if (n.pendingBackupId !== backupId || n.from?.toLowerCase() !== account.toLowerCase()) continue;
          if (expected.get(noteKey(n)) !== n.id) continue;
          delete n.pendingBackupId;
          changed = true;
        }
        if (changed) await write(held);
      }),
    settlePayment: (input, sent, change) =>
      serial(async () => {
        const held = await read();
        const find = (commitment: string) => held.find(n =>
          n.chainId === sent.chainId && n.pool.toLowerCase() === sent.pool.toLowerCase()
          && n.commitment.toLowerCase() === commitment.toLowerCase());
        const original = find(input);
        if (!original) throw Error('The payment input is missing from this phone.');
        original.status = 'recovered';
        if (change) {
          const own = find(change.commitment);
          if (own) {
            own.sweepPending = false;
            if (sent.txHash) own.txHash = sent.txHash;
          } else held.unshift(change);
        }
        if (!find(sent.commitment)) held.unshift(sent);
        await write(held);
      }),
    update: (id, patch) =>
      serial(async () => {
        const held = await read();
        if (!held.some((n) => n.id === id)) return;
        await write(held.map((n) => (n.id === id ? { ...n, ...patch } : n)));
      }),
    remove: (id) =>
      serial(async () => {
        const held = await read();
        await write(held.filter((n) => n.id !== id));
      }),
  };
}

/**
 * Every note the account has: the backup's copy, with what this phone learned
 * about it on top, then the phone's own notes the backup doesn't hold yet.
 *
 * The backup is append only, so its copy of a note this phone saved keeps the
 * marks it had when saved (waiting to land, unspent). Each mark here only ever
 * moves one way, whichever device saw it first: a note is waiting only while
 * both copies say so, spent once either does, secured once either does, and
 * last proven at the later time. The phone's id wins, so a later change to the
 * note lands on its copy.
 */
export function combineNotes(backup: PhoneNote[], phone: PhoneNote[]): PhoneNote[] {
  const mine = new Map(phone.map((n) => [noteKey(n), n]));
  const held = new Set<string>();
  const out = backup.map((b) => {
    const k = noteKey(b);
    held.add(k);
    const p = mine.get(k);
    if (!p) return b;
    const recovered = b.status === 'recovered' || p.status === 'recovered';
    const waiting = Boolean(b.sweepPending) && Boolean(p.sweepPending) && !recovered;
    const proved = Math.max(b.fundsProofAt ?? 0, p.fundsProofAt ?? 0);
    const n: PhoneNote = {
      ...b,
      ...p,
      status: recovered ? 'recovered' : (p.status ?? b.status),
      sweepPending: waiting,
      txHash: p.txHash ?? b.txHash,
      leafIndex: p.leafIndex ?? b.leafIndex,
      swapRecovery: p.swapRecovery ?? b.swapRecovery,
    };
    if (b.secured || p.secured) n.secured = true;
    if (proved) n.fundsProofAt = proved;
    else delete n.fundsProofAt;
    // A refund that landed, or a note spent, is no longer held anywhere.
    if (waiting) n.refundHeld = p.refundHeld ?? b.refundHeld;
    else delete n.refundHeld;
    return n;
  });
  return [...out, ...phone.filter((n) => !held.has(noteKey(n)))];
}

/**
 * Marks a note on this phone. A note only the backup holds gets a phone copy
 * carrying the mark (the backup is never rewritten for it): combineNotes puts
 * the two together, so the mark shows everywhere this phone reads.
 */
export async function markNote(store: NoteStore, note: PhoneNote, patch: Partial<PhoneNote>): Promise<void> {
  const held = await store.list();
  const own = held.find((n) => n.id === note.id) ?? held.find((n) => noteKey(n) === noteKey(note));
  if (own) await store.update(own.id, patch);
  else await store.add([{ ...note, ...patch }]);
}
