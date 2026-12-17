/** Native cold-restart test. Isolated storage namespace, public fixture key,
 * simulated chain only. Never reads a wallet store, keychain key or RPC. */
import { Redirect } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { T } from '@/components/T';
import { createPaymentRunStore, resumePaymentRun, type NewPaymentRun } from '@/money/paymentRuns';
import { asyncStorage, type BlobStore } from '@/money/vault/notes';
import type { KeyStore } from '@/money/vault/keyStore';

const word = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as const;
const address = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as const;
const account = address(1), pool = address(2), asset = address(3);
const id = 'c'.repeat(32);
let running: Promise<string> | undefined;
async function checkRestart(): Promise<string> {
  const native = asyncStorage();
  const prefix = 'gloam.dev-payment-journal.restart.v2:';
  const blobs: BlobStore = {
    get: k => native.get(prefix + k), set: (k, v) => native.set(prefix + k, v), remove: k => native.remove(prefix + k),
  };
  const key: KeyStore = { get: async () => new Uint8Array(32).fill(71), set: async () => {}, clear: async () => {} };
  const store = createPaymentRunStore(account, key, blobs);
  const held = await store.list();
  const first = held.length === 0;
  if (first) {
    const input: NewPaymentRun = { id, account, chainId: 84532, pool, asset, recipient: 'TEST ONLY — no funds', totalWei: '6', createdAt: 1,
      parts: [4, 3].map((amount, i) => {
        const payment = { secret: word(20 + i), commitment: word(30 + i), nullifier: word(40 + i), asset, amountWei: String(i ? 2 : 4) };
        const change = { secret: word(50 + i), commitment: word(60 + i), nullifier: word(70 + i), asset, amountWei: String(i ? 1 : 0) };
        return { input: { id: `fixture-${i}`, commitment: word(80 + i), nullifier: word(90 + i), amountWei: String(amount) },
          amountWei: payment.amountWei, payment, change, memo: '0xaabb',
          relay: { action: 'transfer', chainId: 84532, pool, root: word(100), proof: `0x${'ab'.repeat(180_000)}`, nullifier: word(90 + i), commitments: [payment.commitment, change.commitment] } };
      }),
    };
    await blobs.set('simulated-chain', JSON.stringify({ submitted: [], finalized: [], delivered: [] }));
    await store.create(input);
  }
  type Simulated = { submitted: string[]; finalized: string[]; delivered: string[] };
  const simulated = JSON.parse((await blobs.get('simulated-chain'))!) as Simulated;
  const save = () => blobs.set('simulated-chain', JSON.stringify(simulated));
  try {
    await resumePaymentRun(store, id, {
      currentAccount: () => account,
      observe: async (_r, p) => simulated.submitted.includes(p.input.id) ? 'landed' : 'unspent',
      backUp: async () => {}, // No real notes; the encrypted fixture journal is the persistence under test.
      submit: async (_r, p) => {
        if (simulated.submitted.includes(p.input.id)) throw new Error('FAIL: duplicate simulated transfer');
        simulated.submitted.push(p.input.id); await save();
        if (first) throw new Error('SIMULATED_LOST_REPLY');
        return { hash: word(200 + simulated.submitted.length) };
      },
      finalize: async (_r, p) => { if (!simulated.finalized.includes(p.input.id)) simulated.finalized.push(p.input.id); await save(); },
      deliverMemo: async (_r, p) => { if (!simulated.delivered.includes(p.input.id)) simulated.delivered.push(p.input.id); await save(); },
    });
  } catch (e) {
    if (!(first && e instanceof Error && e.message === 'SIMULATED_LOST_REPLY')) throw e;
  }
  const run = (await store.list())[0];
  const manifest = JSON.parse((await blobs.get(`gloam.payment-runs.v1:${account}`))!) as { pages: number; count: number };
  if (manifest.pages !== 1 || manifest.count < 2) throw new Error('FAIL: large journal was not paged');
  if (first) {
    if (run.parts[0].state !== 'uncertain' || simulated.submitted.length !== 1) throw new Error('FAIL: uncertain state was not saved');
    return `STAGE 1 SAVED\n${manifest.count} encrypted pages in native storage.\nOne simulated transfer landed; its reply was lost.\nTerminate and relaunch the app, then reopen this route.`;
  }
  if (simulated.submitted.length !== 2 || simulated.finalized.length !== 2 || simulated.delivered.length !== 2 || !run.parts.every(p => p.state === 'landed' && p.finalized && !p.memoPending)) throw new Error('FAIL: incomplete recovery');
  return `PASS — COLD RESTART RECOVERY\n${manifest.count} encrypted pages reopened.\n2 of 2 simulated transfers confirmed.\n0 duplicate submissions.\nBoth finalizations and private messages completed.\nNo RPC, signing, wallet keys or real transactions.`;
}
export default function NativePaymentJournalTest() {
  const [result, setResult] = useState('Running isolated native storage test…');
  useEffect(() => {
    if (!__DEV__) return;
    let live = true;
    running ??= checkRestart();
    running.then(text => { if (live) setResult(text); }, error => { if (live) setResult(`FAIL: ${error instanceof Error ? error.message : String(error)}`); });
    return () => { live = false; };
  }, []);
  if (!__DEV__) return <Redirect href="/" />;
  return <View style={{ flex: 1, backgroundColor: '#F4F3EF', padding: 28, paddingTop: 100, gap: 24 }}>
    <T size={24} weight="medium">Payment recovery test</T>
    <T size={14}>Development fixture. No funds or wallet keys.</T>
    <T size={18} announce>{result}</T>
  </View>;
}
