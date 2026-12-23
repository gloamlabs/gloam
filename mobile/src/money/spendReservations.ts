/** All phone spend entry points share this account lock and durable reservations. */
import type { PhoneNote } from './vault/seal';
import { holdsInput, type PaymentRunStore } from './paymentRuns';
import { RelayError, type RelayServer } from './spend';

const active = new Set<string>();
export async function withSpendLock<T>(account: string, job: () => Promise<T>): Promise<T> {
  const key = account.toLowerCase();
  if (active.has(key)) throw new Error('Another payment action is running. Wait for it to finish.');
  active.add(key);
  try { return await job(); } finally { active.delete(key); }
}
/** Whether a payment is being made right now, so work beside it can wait its turn. */
export const spendRunning = (account: string) => active.has(account.toLowerCase());
export async function availableNotes(store: PaymentRunStore, notes: PhoneNote[]): Promise<PhoneNote[]> {
  const runs = await store.list();
  const held = new Set(runs.flatMap(r => r.parts.filter(p => holdsInput(r, p)).map(p => `${r.chainId}:${r.pool.toLowerCase()}:${p.input.nullifier.toLowerCase()}`)));
  const commitments = new Set(runs.flatMap(r => r.parts.filter(p => holdsInput(r, p)).map(p => `${r.chainId}:${r.pool.toLowerCase()}:${p.input.commitment.toLowerCase()}`)));
  return notes.filter(n => !commitments.has(`${n.chainId}:${n.pool.toLowerCase()}:${n.commitment.toLowerCase()}`)
    && (!n.nullifier || !held.has(`${n.chainId}:${n.pool.toLowerCase()}:${n.nullifier.toLowerCase()}`)));
}
/** Also checks plans made before a reservation, and nested router/split payloads. */
export function reservedRelay(store: PaymentRunStore, relay: RelayServer, current: () => string | null, ownRun?: string): RelayServer {
  return { async post(body) {
    // Both of these stop it before it goes: a refusal, never "maybe sent".
    const check = () => { if (current()?.toLowerCase() !== store.account.toLowerCase()) throw new RelayError('The active account changed. Reopen this payment.', 'account_changed'); };
    check();
    const nullifiers = new Set<string>();
    const collect = (v: unknown): void => {
      if (!v || typeof v !== 'object') return;
      for (const [k, x] of Object.entries(v)) {
        if (k === 'nullifier' && typeof x === 'string') nullifiers.add(x.toLowerCase());
        else collect(x);
      }
    };
    collect(body);
    for (const r of await store.list()) {
      if (r.id === ownRun || r.chainId !== body.chainId) continue;
      if (r.parts.some(p => holdsInput(r, p) && nullifiers.has(p.input.nullifier.toLowerCase()))) throw new RelayError('This balance is reserved for a saved payment. Open Send to resume it.', 'reserved');
    }
    check();
    return relay.post(body);
  } };
}

/** Captured-account storage: an old render can never write through the new account. */
export function scopedPaymentStore(store: PaymentRunStore, current: () => string | null): PaymentRunStore {
  const check = () => { if (current()?.toLowerCase() !== store.account.toLowerCase()) throw new Error('The active account changed. Reopen this payment.'); };
  return { account: store.account,
    list: async () => { check(); const rows = await store.list(); check(); return rows; },
    create: async run => { check(); return store.create(run); },
    change: async (id, revision, event) => { check(); return store.change(id, revision, event); },
    proofOf: async (run, part) => { check(); return store.proofOf(run, part); },
  };
}
