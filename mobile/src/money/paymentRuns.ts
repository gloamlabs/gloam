/** Durable execution core for multi-part payments. Used by Send and account recovery.
 * Every part carries its original input and prepared outputs. A missing reply
 * never licenses another payment. All adapters must be account-scoped, and the
 * observation adapter must read both commitments and the nullifier at one block.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { Buffer } from 'buffer';
import type { MadeNote, RelayBody } from './prover/types';
import type { BlobStore } from './vault/notes';
import { fromB64, randomBytes, toB64 } from './vault/seal';
import type { KeyStore } from './vault/keyStore';

type Hex = `0x${string}`;
export type PreparedPaymentPart = {
  input: { id: string; commitment: Hex; nullifier: Hex; amountWei: string };
  amountWei: string;
  relay: Extract<RelayBody, { action: 'transfer' }>;
  payment: MadeNote;
  change: MadeNote;
  memo: Hex;
};
export type PaymentPartState = PreparedPaymentPart & {
  state: 'ready' | 'uncertain' | 'landed' | 'conflict';
  attempted: boolean;
  hash?: Hex;
  memoTicket?: string;
  memoHash?: Hex;
  memoFromBlock?: string;
  memoScan?: { block: string; hash: Hex };
  finalized: boolean;
  memoPending: boolean;
};
export type PaymentRun = {
  v: 1; id: string; account: string; chainId: number; pool: Hex; asset: Hex;
  recipient: string; recipientTag?: string; totalWei: string; createdAt: number; revision: number;
  cancelled: boolean; parts: PaymentPartState[];
};
export type NewPaymentRun = Omit<PaymentRun, 'v' | 'revision' | 'cancelled' | 'parts'> & { parts: PreparedPaymentPart[] };
export type MemoChange = { kind: 'memo-start'; block: string } | { kind: 'memo-hash'; hash: Hex } | { kind: 'memo-reverted' }
  | { kind: 'memo-scan'; block: string; hash: Hex } | { kind: 'memo-scan-reset' };
type Change = (MemoChange & { part: number })
  | { kind: 'submit' | 'landed' | 'conflict' | 'reverted' | 'finalized' | 'memo'; part: number }
  | { kind: 'hash'; part: number; hash: Hex; memoTicket?: string }
  | { kind: 'cancel' };
export type PaymentRunStore = {
  account: string;
  list(): Promise<PaymentRun[]>;
  create(run: NewPaymentRun): Promise<PaymentRun>;
  change(id: string, revision: number, event: Change): Promise<PaymentRun>;
};
const word = /^0x[0-9a-fA-F]{64}$/;
const address = /^0x[0-9a-fA-F]{40}$/;
const hexBytes = /^0x(?:[0-9a-fA-F]{2})+$/;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const requireThat = (ok: unknown, message: string): void => { if (!ok) throw new Error(message); };
function positive(s: string): bigint {
  requireThat(/^[1-9][0-9]*$/.test(s), 'Invalid payment amount');
  return BigInt(s);
}
function validate(r: NewPaymentRun, single: boolean) {
  requireThat(/^[0-9a-f]{32}$/.test(r.id) && address.test(r.account), 'Invalid payment identity');
  requireThat(Number.isSafeInteger(r.chainId) && r.chainId > 0 && address.test(r.pool) && address.test(r.asset), 'Invalid payment network');
  requireThat(r.recipient.length > 0 && Number.isSafeInteger(r.createdAt) && r.createdAt > 0, 'Invalid recipient or creation time');
  requireThat(r.recipientTag === undefined || (typeof r.recipientTag === 'string' && /^gloamr[123]\./.test(r.recipientTag)), 'Invalid saved recipient');
  if (single) requireThat(r.chainId === 84532 && same(r.pool, '0xe5449fdd96072c44fca678bcc5cc3733ba4a8e7c') &&
    same(r.asset, '0x036cbd53842c5426634e7929541ec2318f3dcf7e'), 'Wrong device test vault');
  requireThat((single && r.parts.length === 1) || (r.parts.length >= 2 && r.parts.length <= 5), 'A split payment needs two to five parts');
  const seen = new Set<string>();
  const commitments = new Set<string>();
  let sum = 0n;
  for (const p of r.parts) {
    requireThat(p.input.id && word.test(p.input.commitment) && word.test(p.input.nullifier), 'Invalid payment input');
    requireThat(!commitments.has(p.input.commitment.toLowerCase()), 'Duplicate input commitment');
    commitments.add(p.input.commitment.toLowerCase());
    const key = p.input.nullifier.toLowerCase();
    requireThat(!seen.has(key), 'Duplicate payment input'); seen.add(key);
    requireThat(p.relay.action === 'transfer' && p.relay.chainId === r.chainId && same(p.relay.pool ?? '', r.pool), 'Wrong payment vault');
    requireThat(same(p.relay.nullifier, p.input.nullifier) && word.test(p.relay.root) && hexBytes.test(p.relay.proof), 'Wrong payment proof');
    requireThat(hexBytes.test(p.memo), 'A private payment needs an encrypted memo');
    const amount = positive(p.amountWei); sum += amount;
    requireThat(amount === positive(p.payment.amountWei), 'Wrong payment amount');
    requireThat(/^(0|[1-9][0-9]*)$/.test(p.change.amountWei), 'Invalid change');
    requireThat(amount + BigInt(p.change.amountWei) === positive(p.input.amountWei), 'Payment does not conserve the input');
    for (const [i, n] of [p.payment, p.change].entries()) {
      requireThat(same(n.asset, r.asset) && word.test(n.commitment) && word.test(n.secret) && word.test(n.nullifier), 'Invalid output note');
      requireThat(same(n.commitment, p.relay.commitments[i]), 'Wrong output commitment');
      requireThat(!commitments.has(n.commitment.toLowerCase()), 'Repeated output commitment');
      commitments.add(n.commitment.toLowerCase());
    }
    requireThat(!same(p.payment.commitment, p.change.commitment), 'Duplicate output');
  }
  requireThat(sum === positive(r.totalWei), 'Parts do not add up to the payment');
}
const queues = new Map<string, Promise<unknown>>();
function serial<T>(slot: string, job: () => Promise<T>): Promise<T> {
  const result = (queues.get(slot) ?? Promise.resolve()).then(job, job);
  const tail = result.catch(() => undefined);
  queues.set(slot, tail);
  void tail.finally(() => { if (queues.get(slot) === tail) queues.delete(slot); });
  return result;
}
const reservation = (r: Pick<PaymentRun, 'chainId' | 'pool'>, p: PreparedPaymentPart) => `${r.chainId}:${r.pool.toLowerCase()}:${p.input.nullifier.toLowerCase()}`;

/** Use the existing notes key, which must already exist. Never replace a lost key.
 * AAD includes the account, so copying another account's ciphertext cannot open it.
 * Serialization is shared across store instances, not just one mounted screen.
 */
export function createPaymentRunStore(account: string, keys: KeyStore, blobs: BlobStore, mode?: 'device-testnet'): PaymentRunStore {
  account = account.toLowerCase();
  requireThat(address.test(account), 'Invalid payment account');
  const single = mode === 'device-testnet';
  const slot = single ? `gloam.device-runs.testnet.v1:${account}` : `gloam.payment-runs.v1:${account}`;
  const aad = new TextEncoder().encode(slot);
  async function key() {
    const k = await keys.get();
    if (!k || k.length !== 32) throw new Error('Open this account’s saved notes before using payment recovery');
    return k;
  }
  // PQ proofs are large. Android AsyncStorage has a per-row read limit, so
  // ciphertext is paged and the manifest is switched only after every page is durable.
  const PAGE = 256 * 1024;
  type Pages = { pages: 1; generation: string; count: number };
  function manifest(value: string): Pages | null {
    if (!value.startsWith('{')) return null;
    const m = JSON.parse(value) as Pages;
    requireThat(m.pages === 1 && /^[0-9a-f]{24}$/.test(m.generation) && Number.isSafeInteger(m.count) && m.count > 0 && m.count <= 10_000, 'Invalid payment recovery pages');
    return m;
  }
  const pageKey = (m: Pages, i: number) => `${slot}:${m.generation}:${i}`;
  async function read(): Promise<PaymentRun[]> {
    const stored = await blobs.get(slot);
    if (!stored) return [];
    const pages = manifest(stored);
    let encoded = stored;
    if (pages) {
      const parts: string[] = [];
      for (let i = 0; i < pages.count; i++) {
        const value = await blobs.get(pageKey(pages, i));
        requireThat(value && value.length <= PAGE, 'A payment recovery page is missing');
        parts.push(value!);
      }
      encoded = parts.join('');
    }
    const raw = fromB64(encoded);
    const plain = gcm(await key(), raw.slice(0, 12), aad).decrypt(raw.slice(12));
    const text = Buffer.from(plain).toString('utf8');
    const data = JSON.parse(text) as { v: number; runs: PaymentRun[] };
    requireThat(data.v === 1 && Array.isArray(data.runs), 'Invalid payment recovery format');
    for (const r of data.runs) {
      validate(r, single); requireThat(r.v === 1 && r.account === account, 'Wrong payment account');
      for (const p of r.parts) if (p.memoScan !== undefined) {
        requireThat(p.state === 'landed' && /^(0|[1-9][0-9]*)$/.test(p.memoFromBlock ?? '')
          && /^(0|[1-9][0-9]*)$/.test(p.memoScan.block) && word.test(p.memoScan.hash)
          && BigInt(p.memoScan.block) >= BigInt(p.memoFromBlock!), 'Invalid memo history checkpoint');
      }
    }
    return data.runs;
  }
  async function write(runs: PaymentRun[]) {
    const iv = randomBytes(12);
    const ct = gcm(await key(), iv, aad).encrypt(new TextEncoder().encode(JSON.stringify({ v: 1, runs })));
    const bytes = new Uint8Array(iv.length + ct.length); bytes.set(iv); bytes.set(ct, iv.length);
    const encoded = toB64(bytes);
    const old = await blobs.get(slot);
    const previous = old ? manifest(old) : null;
    if (encoded.length <= PAGE) await blobs.set(slot, encoded);
    else {
      const pages: Pages = { pages: 1, generation: Array.from(randomBytes(12), b => b.toString(16).padStart(2, '0')).join(''), count: Math.ceil(encoded.length / PAGE) };
      const saved: string[] = [];
      try {
        for (let i = 0; i < pages.count; i++) {
          const k = pageKey(pages, i);
          await blobs.set(k, encoded.slice(i * PAGE, (i + 1) * PAGE)); saved.push(k);
        }
        await blobs.set(slot, JSON.stringify(pages));
      } catch (e) {
        // A storage failure can occur after a write actually persisted. Never
        // remove this generation unless the manifest definitely stayed old.
        const head = await blobs.get(slot).catch(() => null);
        if (head === old) for (const k of saved) await blobs.remove(k).catch(() => undefined);
        throw e;
      }
    }
    // Cleanup is optional: the committed manifest already points at the new pages.
    if (previous) for (let i = 0; i < previous.count; i++) await blobs.remove(pageKey(previous, i)).catch(() => undefined);
  }
  return {
    account,
    list: () => serial(slot, read),
    create: input => {
      // Snapshot before queueing, so the caller cannot alter a pending save.
      const r = JSON.parse(JSON.stringify(input)) as NewPaymentRun;
      return serial(slot, async () => {
      validate(r, single); requireThat(same(r.account, account), 'Wrong payment account');
      const held = await read();
      requireThat(!held.some(x => x.id === r.id), 'Payment already exists; resume its saved run');
      const reserved = new Set(held.filter(x => !x.cancelled).flatMap(x => x.parts.map(p => reservation(x, p))));
      requireThat(r.parts.every(p => !reserved.has(reservation(r, p))), 'An input is already reserved by another payment');
      const run: PaymentRun = { ...r, account, v: 1, revision: 0, cancelled: false,
        parts: r.parts.map(p => ({ ...p, state: 'ready', attempted: false, finalized: false, memoPending: true })) };
      await write([...held, run]); return run;
      });
    },
    change: (id, revision, event) => serial(slot, async () => {
      const held = await read(); const run = held.find(x => x.id === id);
      if (!run || run.revision !== revision) throw new Error('Payment changed; reload its saved state');
      requireThat(!run.cancelled, 'Payment was cancelled');
      if (event.kind === 'cancel') {
        requireThat(run.parts.every(p => !p.attempted && p.state === 'ready'), 'A submitted payment must be reconciled, not cancelled');
        run.cancelled = true;
      } else {
        const p = run.parts[event.part]; requireThat(p, 'Unknown payment part');
        switch (event.kind) {
          case 'submit': requireThat(p.state === 'ready', 'Part is not ready'); p.state = 'uncertain'; p.attempted = true; break;
          case 'hash': requireThat(p.state === 'uncertain' && word.test(event.hash), 'Unexpected transaction hash'); p.hash = event.hash; p.memoTicket = event.memoTicket; break;
          case 'landed': requireThat(p.state === 'ready' || p.state === 'uncertain', 'Part cannot be confirmed'); p.state = 'landed'; break;
          case 'conflict': requireThat(p.state === 'ready' || p.state === 'uncertain', 'Part cannot conflict'); p.state = 'conflict'; break;
          case 'reverted': requireThat(p.state === 'uncertain' && p.hash, 'A receipt is required before retry'); p.state = 'ready'; delete p.hash; delete p.memoTicket; break;
          case 'finalized': requireThat(p.state === 'landed', 'Part has not landed'); p.finalized = true; break;
          case 'memo-reverted': requireThat(p.state === 'landed' && p.memoHash, 'No memo receipt'); delete p.memoHash; break;
          case 'memo-start': requireThat(p.state === 'landed' && /^(0|[1-9][0-9]*)$/.test(event.block), 'Invalid memo start'); p.memoFromBlock ??= event.block; break;
          case 'memo-scan':
            requireThat(p.state === 'landed' && p.memoPending && p.memoFromBlock !== undefined
              && /^(0|[1-9][0-9]*)$/.test(event.block) && word.test(event.hash)
              && BigInt(event.block) >= BigInt(p.memoScan?.block ?? p.memoFromBlock), 'Invalid memo history checkpoint');
            p.memoScan = { block: event.block, hash: event.hash }; break;
          case 'memo-scan-reset': requireThat(p.state === 'landed' && p.memoPending, 'No pending memo history'); delete p.memoScan; break;
          case 'memo-hash': requireThat(p.state === 'landed' && word.test(event.hash), 'Invalid memo hash'); p.memoHash = event.hash; break;
          case 'memo': requireThat(p.state === 'landed' && p.finalized, 'Part has not been saved'); p.memoPending = false; break;
        }
      }
      run.revision++; await write(held); return run;
    }),
  };
}
export type PaymentObservation = 'landed' | 'unspent' | 'conflict' | 'reverted' | 'pending';
export type PaymentRunDeps = {
  currentAccount(): string | null;
  /** All reads at one block; landed means both exact outputs exist and the input is spent.
   * reverted requires this saved hash's confirmed failed receipt and no output.
   */
  observe(run: PaymentRun, part: PaymentPartState): Promise<PaymentObservation>;
  /** Idempotently save change and payment recovery material before any submission. */
  backUp(run: PaymentRun, part: PaymentPartState): Promise<void>;
  submit(run: PaymentRun, part: PaymentPartState): Promise<{ hash: Hex; memoTicket?: string }>;
  /** Idempotently mark the original input spent, save change and sent history. */
  finalize(run: PaymentRun, part: PaymentPartState): Promise<void>;
  /** Resolves after the memo was delivered; a failure remains durable retry work. */
  deliverMemo(run: PaymentRun, part: PaymentPartState, save: (event: MemoChange) => Promise<void>): Promise<void>;
};
const active = new Set<string>();
export async function resumePaymentRun(store: PaymentRunStore, id: string, deps: PaymentRunDeps): Promise<PaymentRun> {
  const lock = `${store.account}:${id}`;
  requireThat(!active.has(lock), 'This payment is already running'); active.add(lock);
  const accountCheck = () => requireThat(same(deps.currentAccount() ?? '', store.account), 'The active account changed; reopen payment recovery');
  try {
    accountCheck();
    let run = (await store.list()).find(r => r.id === id);
    if (!run || run.cancelled) throw new Error('Payment is unavailable');
    const change = (revision: number, event: Change) => { accountCheck(); return store.change(id, revision, event); };
    for (let i = 0; i < run.parts.length; i++) {
      accountCheck();
      let part = run.parts[i];
      if (part.state === 'conflict') throw new Error('This input was spent elsewhere; review the partial payment');
      if (part.state !== 'landed') {
        const observed = await deps.observe(run, part); accountCheck();
        if (observed === 'landed') run = await change(run.revision, { kind: 'landed', part: i });
        else if (observed === 'conflict') {
          await change(run.revision, { kind: 'conflict', part: i });
          throw new Error('This input was spent elsewhere; review the partial payment');
        } else if (observed === 'reverted') {
          await change(run.revision, { kind: 'reverted', part: i });
          throw new Error('This part reverted. Its original input remains reserved for retry');
        } else if (part.state === 'uncertain' || observed === 'pending') {
          throw new Error('This part is awaiting confirmation. No replacement payment was sent');
        } else {
          await deps.backUp(run, part); accountCheck();
          run = await change(run.revision, { kind: 'submit', part: i });
          // A crash or lost response from this point leaves durable uncertainty.
          accountCheck();
          const reply = await deps.submit(run, run.parts[i]);
          run = await change(run.revision, { kind: 'hash', part: i, ...reply });
          accountCheck();
          const after = await deps.observe(run, run.parts[i]);
          if (after !== 'landed') throw new Error('This part is awaiting confirmation. Resume to check it');
          run = await change(run.revision, { kind: 'landed', part: i });
        }
      }
      part = run.parts[i]; accountCheck();
      if (!part.finalized) {
        await deps.finalize(run, part);
        run = await change(run.revision, { kind: 'finalized', part: i });
      }
      accountCheck();
      if (run.parts[i].memoPending) {
        try {
          await deps.deliverMemo(run, run.parts[i], async event => { run = await change(run!.revision, { ...event, part: i }); });
        } catch { continue; } // Payment landed; retry notification on the next resume.
        run = await change(run.revision, { kind: 'memo', part: i });
      }
    }
    return run;
  } finally { active.delete(lock); }
}
