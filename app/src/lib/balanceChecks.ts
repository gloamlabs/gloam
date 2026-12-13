/**
 * When this device last checked each network's private balance, for the
 * signed-in account: the network's own sync (hooks/useLocalShieldNotes) or a
 * check from Home (lib/balanceCheckRun). Home's total across networks
 * (lib/unifiedBalance) uses it to say which networks it hasn't checked yet,
 * and to refresh the ones checked long ago.
 *
 * Which networks someone uses is private too, so the record is sealed under
 * the notes' data key (lib/noteVault sealJson), one per account
 * (lib/accountSlot), and never leaves the browser. Nothing is read or written
 * before an account is bound, nor in the recording demo.
 */
import { onAccountBound, scopedKey } from "./accountSlot";
import { readDemo } from "./demoFlag";
import { openJson, sealJson } from "./noteVault";
import { receiveCursorKey } from "./receiveCursor";

export const BALANCE_CHECKS_BASE = "gloam.balance.checked.v1";

/** Network key -> when its check last finished, ms. */
export type CheckRecord = Record<string, number>;

/** The bound account's record in memory: `read` once what was on disk is in it. */
let mem: { key: string; at: CheckRecord; read: boolean } | null = null;
let reading: { key: string; p: Promise<CheckRecord> } | null = null;
let writes: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version++;
  for (const fn of listeners) fn();
}

function memFor(key: string): { key: string; at: CheckRecord; read: boolean } {
  if (mem?.key !== key) mem = { key, at: {}, read: false };
  return mem;
}

if (typeof window !== "undefined") {
  // another account bound to this page: drop the last one's record from memory
  onAccountBound(() => {
    mem = null;
    reading = null;
    emit();
  });
}

function clean(v: unknown): CheckRecord {
  const out: CheckRecord = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, at] of Object.entries(v as Record<string, unknown>)) {
    if (/^[a-z0-9-]{1,40}$/.test(k) && typeof at === "number" && Number.isFinite(at) && at > 0) out[k] = at;
  }
  return out;
}

/** Re-renders a hook whenever the record changes; the number changes with it. */
export function subscribeBalanceChecks(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function balanceChecksVersion(): number {
  return version;
}

/** The record as read so far, or null before what is on disk has been read (loadBalanceChecks). */
export function balanceChecksNow(): CheckRecord | null {
  const key = scopedKey(BALANCE_CHECKS_BASE);
  return key && mem?.key === key && mem.read ? mem.at : null;
}

/** Reads (once per account) and returns the record; {} while no account is bound or in the demo. */
export async function loadBalanceChecks(): Promise<CheckRecord> {
  if (typeof window === "undefined" || readDemo()) return {};
  const key = scopedKey(BALANCE_CHECKS_BASE);
  if (!key) return {};
  const m = memFor(key);
  if (m.read) return m.at;
  if (reading?.key === key) return reading.p;
  const p = (async () => {
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(key);
    } catch {
      /* storage off: nothing was kept */
    }
    const disk = clean(await openJson<unknown>(raw));
    const cur = mem?.key === key ? mem : null;
    // another account was bound meanwhile: this one's record is not shown
    if (!cur) return disk;
    // a check that finished while this was being read is kept: the later of the two
    const at: CheckRecord = { ...disk };
    for (const [k, t] of Object.entries(cur.at)) at[k] = Math.max(t, at[k] ?? 0);
    cur.at = at;
    cur.read = true;
    emit();
    return at;
  })();
  reading = { key, p };
  return p.finally(() => {
    if (reading?.p === p) reading = null;
  });
}

/**
 * Notes that `networkKey`'s check finished now (or at `at`). Kept in memory at
 * once, and on disk, sealed, once what was there has been read, so a write
 * never drops another network's time.
 */
export function markBalanceChecked(networkKey: string, at: number = Date.now()): Promise<void> {
  if (typeof window === "undefined" || readDemo()) return Promise.resolve();
  const key = scopedKey(BALANCE_CHECKS_BASE);
  if (!key) return Promise.resolve();
  const m = memFor(key);
  m.at = { ...m.at, [networkKey]: Math.max(at, m.at[networkKey] ?? 0) };
  emit();
  writes = writes
    .then(async () => {
      const all = await loadBalanceChecks();
      if (mem?.key !== key) return;
      const blob = await sealJson(all);
      if (mem?.key !== key) return;
      window.localStorage.setItem(key, blob);
    })
    .catch(() => undefined);
  return writes;
}

/**
 * Whether this account's payment board on `net` has been read on this device
 * (lib/autoReceive keeps where each read stopped), so whatever was sent to its
 * Gloam address there has landed; true where the network has no board.
 */
export function boardReadHere(net: { chainId: number; pool: string | null; payMemo: unknown }): boolean {
  if (!net.pool || !net.payMemo) return true;
  if (typeof window === "undefined") return false;
  const key = receiveCursorKey(net.chainId, net.pool);
  if (!key) return false;
  try {
    return window.localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

/** For the self-test: forget what was read, as a new page would. */
export function resetBalanceChecksForTest(): void {
  mem = null;
  reading = null;
  writes = Promise.resolve();
}
