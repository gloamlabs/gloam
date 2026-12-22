/** Development-only fixtures. The caller supplies storage; no wallet or network access. */
import { createPaymentRunStore, resumePaymentRun, type NewPaymentRun, type PaymentRunDeps } from '../money/paymentRuns';
import type { BlobStore } from '../money/vault/notes';
import type { KeyStore } from '../money/vault/keyStore';
import { randomBytes } from '../money/vault/seal';

const word = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as const;
const address = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as const;
const account = address(1), pool = address(2), asset = address(3);
const id = 'd'.repeat(32);
const publicKey: KeyStore = { get: async () => new Uint8Array(32).fill(72), set: async () => {}, clear: async () => {} };
const requireThat = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };
async function rejects(fn: () => Promise<unknown>, message: RegExp) {
  try { await fn(); } catch (error) {
    if (error instanceof Error && message.test(error.message)) return;
    throw error;
  }
  throw new Error(`Expected refusal: ${message}`);
}
export function paymentFixture(): NewPaymentRun {
  return { id, account, chainId: 84532, pool, asset, recipient: 'TEST ONLY — no funds', totalWei: '6', createdAt: 1,
    parts: [4, 3].map((amount, i) => {
      const payment = { secret: word(20 + i), commitment: word(30 + i), nullifier: word(40 + i), asset, amountWei: String(i ? 2 : 4) };
      const change = { secret: word(50 + i), commitment: word(60 + i), nullifier: word(70 + i), asset, amountWei: String(i ? 1 : 0) };
      return { input: { id: `fixture-${i}`, commitment: word(80 + i), nullifier: word(90 + i), amountWei: String(amount) },
        amountWei: payment.amountWei, payment, change, memo: '0xaabb',
        relay: { action: 'transfer', chainId: 84532, pool, root: word(100), proof: '0xaabb', nullifier: word(90 + i), commitments: [payment.commitment, change.commitment] } };
    }),
  };
}

export async function checkPaymentFailures(storage: BlobStore): Promise<string[]> {
  // Unique, explicitly test-only prefix. Cleanup touches only keys written here.
  const token = Array.from(randomBytes(12), b => b.toString(16).padStart(2, '0')).join('');
  const prefix = `gloam.dev-payment-failures.v1:${token}:`;
  const touched = new Set<string>();
  const passed: string[] = [];
  try {
    for (const scenario of ['cancel', 'account', 'backup', 'write', 'unknown', 'memo', 'key', 'pages']) {
      let failWrite = false;
      const blobs: BlobStore = {
        get: k => storage.get(prefix + scenario + ':' + k),
        set: (k, v) => {
          if (failWrite) throw new Error('FIXTURE_WRITE_FAILURE');
          const full = prefix + scenario + ':' + k; touched.add(full);
          return storage.set(full, v);
        },
        remove: k => storage.remove(prefix + scenario + ':' + k),
      };
      const store = createPaymentRunStore(account, publicKey, blobs);
      const fixture = paymentFixture();
      if (scenario === 'pages') fixture.parts.forEach(p => { p.memo = `0x${'ab'.repeat(180_000)}`; });
      const run = await store.create(fixture);
      const reopened = () => createPaymentRunStore(account, publicKey, blobs);
      const sent: string[] = [], landed = new Set<string>();
      let current = account;
      const deps: PaymentRunDeps = {
        currentAccount: () => current,
        observe: async (_r, p) => landed.has(p.input.id) ? 'landed' : sent.includes(p.input.id) ? 'pending' : 'unspent',
        backUp: async () => {},
        submit: async (_r, p) => {
          requireThat(!sent.includes(p.input.id), 'Duplicate simulated transfer');
          sent.push(p.input.id); landed.add(p.input.id);
          return { hash: word(200 + sent.length) };
        },
        finalize: async () => {}, deliverMemo: async () => {},
      };
      const resume = () => resumePaymentRun(reopened(), id, deps);
      if (scenario === 'cancel') {
        await store.change(id, run.revision, { kind: 'cancel' });
        requireThat((await reopened().list())[0].cancelled, 'Cancellation was not durable');
        await rejects(resume, /unavailable/);
        passed.push('Unsubmitted cancellation persists');
      } else if (scenario === 'account' || scenario === 'backup' || scenario === 'write') {
        if (scenario === 'account') deps.backUp = async () => { current = address(9); };
        if (scenario === 'backup') deps.backUp = async () => { throw new Error('FIXTURE_BACKUP_FAILURE'); };
        if (scenario === 'write') failWrite = true;
        await rejects(resume, /account changed|FIXTURE_BACKUP_FAILURE|FIXTURE_WRITE_FAILURE/);
        failWrite = false;
        requireThat((await reopened().list())[0].parts.every(p => p.state === 'ready' && !p.attempted), 'Failure changed prepared inputs');
        passed.push(`${scenario === 'account' ? 'Account switch' : scenario === 'backup' ? 'Backup failure' : 'Storage failure'} prevents dispatch`);
      } else if (scenario === 'unknown') {
        deps.submit = async (_r, p) => { sent.push(p.input.id); throw new Error('FIXTURE_LOST_REPLY'); };
        await rejects(resume, /FIXTURE_LOST_REPLY/);
        await rejects(resume, /awaiting confirmation/);
        const saved = (await reopened().list())[0];
        await rejects(() => store.change(id, saved.revision, { kind: 'cancel' }), /reconciled/);
        requireThat(sent.length === 1 && saved.parts[0].state === 'uncertain' && !saved.parts[0].hash, 'Unknown result was replaced');
        passed.push('Unknown result stays reserved; no resend');
      } else if (scenario === 'memo') {
        deps.deliverMemo = async () => { throw new Error('FIXTURE_MEMO_FAILURE'); };
        await resume();
        requireThat((await reopened().list())[0].parts.every(p => p.state === 'landed' && p.memoPending), 'Lost memo was marked delivered');
        deps.deliverMemo = async () => {};
        await resume();
        requireThat(sent.length === 2 && (await reopened().list())[0].parts.every(p => !p.memoPending), 'Memo retry repaid or did not finish');
        passed.push('Message retry does not pay again');
      } else if (scenario === 'key') {
        await rejects(() => createPaymentRunStore(account, { ...publicKey, get: async () => null }, blobs).list(), /saved notes/);
        requireThat((await reopened().list())[0].id === id, 'Missing key damaged saved payment');
        passed.push('Missing key refuses without replacing data');
      } else {
        const slot = `gloam.payment-runs.v1:${account}`;
        const manifest = JSON.parse((await blobs.get(slot))!) as { generation: string; count: number };
        requireThat(manifest.count > 1, 'Expected paged fixture');
        await blobs.remove(`${slot}:${manifest.generation}:0`);
        await rejects(() => reopened().list(), /page is missing/);
        passed.push('Missing encrypted page fails closed');
      }
      if (scenario !== 'unknown' && scenario !== 'memo') requireThat(sent.length === 0, 'Unexpected simulated dispatch');
    }
  } finally {
    for (const key of touched) await storage.remove(key);
  }
  return passed;
}
