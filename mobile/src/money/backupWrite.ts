/**
 * Puts notes the phone made (a deposit, a payment it opened) into the same
 * private-balance backup gloam.trade keeps (app/src/lib/recovery.ts), so the web
 * sees them too and a lost phone loses nothing.
 *
 * Append only, and always on top of the newest copy: read the backup, open it,
 * add only notes it doesn't hold (by chain and commitment), keep every other
 * field exactly as it was (sent links, payroll runs, receive keys, anything a
 * newer web adds), seal it the web's way, and save it as version n + 1. The
 * server refuses any save that isn't newer than what it holds (409); then the
 * phone reads the newer copy and adds again. The web does the same on its side,
 * so neither device ever drops what the other saved.
 *
 * With no backup there, nothing is written and the caller says so: starting one
 * is the person's choice (./backupCreate).
 */
import { gcm } from '@noble/ciphers/aes.js';

import { MONEY_SEND_LIVE } from '@/data/flags';

import { GLOAM_ORIGIN } from './config';
import { fetchBackup, openBackup, type BackupNote, type BackupPayload, type RecoveryKeys } from './recovery';
import type { SentLinkRecord } from './sentLinks';
import { SAVE_MS, timedFetch } from './timedFetch';
import { randomBytes, toB64 } from './vault/seal';

const enc = new TextEncoder();

export class NoBackupError extends Error {
  constructor() {
    super('This account has no backup yet. Back up your balance in Settings first.');
    this.name = 'NoBackupError';
  }
}

/** The web's seal: base64 of IV(12) | AES-256-GCM(JSON), AAD = the backup id. */
export function sealBackup(keys: RecoveryKeys, payload: BackupPayload): string {
  const iv = randomBytes(12);
  const ct = gcm(keys.key, iv, enc.encode(keys.id)).encrypt(enc.encode(JSON.stringify(payload)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return toB64(out);
}

/** A backup its wallet left for another one (./absorbBackup): never written to again. */
export class MovedBackupError extends Error {
  constructor() {
    super('This backup moved to your wallet on gloam.trade. Add this phone to use it here.');
    this.name = 'MovedBackupError';
  }
}

export function isMoved(p: BackupPayload): boolean {
  const m = (p as BackupPayload & { moved?: { v?: unknown } }).moved;
  return Boolean(m && typeof m === 'object' && m.v === 1);
}

/** What a restore would take (web restorable): a real note with its secret, not an outgoing record. */
export function restorable(n: BackupNote): boolean {
  if (!n?.id || !n.secret || n.secret === '0x' || !n.commitment || !n.amountWei) return false;
  return !n.id.startsWith('pay-') && n.status !== 'recovered';
}

const keyOf = (n: Pick<BackupNote, 'chainId' | 'commitment'>) => `${n.chainId}:${n.commitment.toLowerCase()}`;

export type BackupServer = {
  get: (id: string) => Promise<{ c: string; n: number; t: number; retainedThrough?: number | null } | null>;
  put: (body: { id: string; write: string; c: string; n: number; v: 2 }) => Promise<{ status: number; data?: { n: number; t: number; retainedThrough?: number } }>;
};

/** gloam.trade's /api/recovery. Saving is a write, so it only happens with sending on. */
export const recoveryServer: BackupServer = {
  get: fetchBackup,
  put: async (body) => {
    if (!MONEY_SEND_LIVE) throw new Error('Saving the backup is switched off in this build');
    const res = await timedFetch(`${GLOAM_ORIGIN}/api/recovery`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, SAVE_MS);
    // Cut short after it was saved: which version is unknown, so it isn't called saved.
    if (res.ok && !res.json) throw new Error('Incomplete backup response');
    const json = res.ok ? (res.json as { data: { n: number; t: number } }) : null;
    return { status: res.status, data: json?.data };
  },
};

/**
 * One change to the backup, on top of its newest copy: read, open, change, seal,
 * save as n + 1, and again from the start when another device saved first (409).
 * `change` returns the next payload, with every field it doesn't touch as it was,
 * or null when there is nothing to save. Returns the version held afterwards.
 */
export async function changeBackup(
  keys: RecoveryKeys,
  change: (payload: BackupPayload) => BackupPayload | null,
  server: BackupServer = recoveryServer,
  now: () => number = Date.now,
): Promise<number> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const remote = await server.get(keys.id);
    if (!remote) throw new NoBackupError();
    const payload = openBackup(keys, remote.c);
    if (isMoved(payload)) throw new MovedBackupError();
    const next = change(payload);
    if (!next) return remote.n;
    const res = await server.put({ id: keys.id, write: keys.write, c: sealBackup(keys, { ...next, savedAt: now() }), n: remote.n + 1, v: 2 });
    if (res.status >= 200 && res.status < 300 && res.data) return res.data.n;
    // Another device saved first: read its copy and change that one.
    if (res.status === 409) continue;
    throw new Error(`The backup service answered ${res.status}`);
  }
  throw new Error('The backup kept changing while saving. Try again in a moment.');
}

/**
 * Adds `notes` to the backup. Returns the version saved and how many notes were
 * new (0 and no save when the backup already held them all).
 */
export async function addNotesToBackup(
  keys: RecoveryKeys,
  notes: BackupNote[],
  server: BackupServer = recoveryServer,
  now: () => number = Date.now,
): Promise<{ n: number; added: number }> {
  let added = 0;
  const n = await changeBackup(
    keys,
    (payload) => {
      const held = new Set(payload.notes.map(keyOf));
      const fresh = notes.filter((x) => restorable(x) && !held.has(keyOf(x)));
      added = fresh.length;
      return added ? { ...payload, notes: [...fresh, ...payload.notes] } : null;
    },
    server,
    now,
  );
  return { n, added };
}

/**
 * Adds claim links this phone sent to the backup's `links` (the web's list), by
 * code, so the web and a new phone can see and take back a link nobody claimed.
 * The web takes them in before its next save (it opens the newer copy on 409).
 * Returns the version saved and how many were new; nothing new, nothing saved.
 */
export async function addLinksToBackup(
  keys: RecoveryKeys,
  links: SentLinkRecord[],
  server: BackupServer = recoveryServer,
  now: () => number = Date.now,
): Promise<{ n: number | null; added: number }> {
  if (!links.length) return { n: null, added: 0 };
  let added = 0;
  const n = await changeBackup(
    keys,
    (payload) => {
      const list = (payload as BackupPayload & { links?: unknown }).links;
      const held = Array.isArray(list) ? list : [];
      const codes = new Set(held.map((l) => (l && typeof l === 'object' && typeof (l as { code?: unknown }).code === 'string' ? (l as { code: string }).code : '')));
      const fresh = links.filter((l, i) => !codes.has(l.code) && links.findIndex((o) => o.code === l.code) === i);
      added = fresh.length;
      return added ? ({ ...payload, links: [...fresh, ...held] } as BackupPayload) : null;
    },
    server,
    now,
  );
  return { n, added };
}

/**
 * What this phone learned about a note the backup already holds. Only marks that
 * never undo another device's work: it landed (the vault shows it), and when it
 * last backed a proof of funds (the later time wins).
 */
export type BackupMark = { chainId: number; commitment: string; landed?: { txHash?: string }; fundsProofAt?: number };

/**
 * Puts `marks` on the notes the backup holds, on top of the newest copy, the way
 * adding does (read, open, change, seal, save as n + 1, again on 409). Notes it
 * doesn't hold, and every other field, stay as they are; with nothing to change,
 * nothing is saved.
 */
export async function markBackupNotes(
  keys: RecoveryKeys,
  marks: BackupMark[],
  server: BackupServer = recoveryServer,
  now: () => number = Date.now,
): Promise<{ n: number | null; marked: number }> {
  if (!marks.length) return { n: null, marked: 0 };
  const want = new Map<string, BackupMark>();
  for (const m of marks) {
    const had = want.get(keyOf(m));
    want.set(keyOf(m), {
      ...m,
      landed: had?.landed || m.landed ? { txHash: m.landed?.txHash ?? had?.landed?.txHash } : undefined,
      fundsProofAt: Math.max(had?.fundsProofAt ?? 0, m.fundsProofAt ?? 0) || undefined,
    });
  }
  let marked = 0;
  const n = await changeBackup(
    keys,
    (payload) => {
      marked = 0;
      const notes = payload.notes.map((x) => {
        const m = want.get(keyOf(x));
        if (!m) return x;
        const patch: Partial<BackupNote> = {};
        if (m.landed && x.sweepPending) {
          patch.sweepPending = false;
          if (m.landed.txHash && !x.txHash) patch.txHash = m.landed.txHash;
        }
        if (m.fundsProofAt && m.fundsProofAt > (x.fundsProofAt ?? 0)) patch.fundsProofAt = m.fundsProofAt;
        if (!Object.keys(patch).length) return x;
        marked++;
        return { ...x, ...patch };
      });
      return marked ? { ...payload, notes } : null;
    },
    server,
    now,
  );
  return { n, marked };
}
