/** Several fixed single-input payments. Existing vault contracts are unchanged. */
import type { Address, Hex, PublicClient } from 'viem';
import { spendable } from './balance';
import { clientFor } from './deposit';
import { planMultiNotePayment } from './prover/multiNote.generated';
import { createPaymentRunStore, resumePaymentRun, type PaymentRun, type PaymentRunStore, type PaymentPartState, type PaymentObservation } from './paymentRuns';
import { asyncStorage, markNote } from './vault/notes';
import { keyStore } from './vault/keyStore';
import { randomBytes, type PhoneNote } from './vault/seal';
import { classifyRecipient, resolvePayee, needsSecuring, planSend, keepNote, postMemo, mustSend, relayServer, saveFirst, waitLanded, type SendPlan, type SpendDeps } from './spend';
import { MONEY_NETWORKS } from './config';

export const paymentStore = (account: string) => createPaymentRunStore(account, keyStore, asyncStorage());
export type MultiSendPlan = Omit<SendPlan, 'spends' | 'proof' | 'change'> & { runId: string; parts: SendPlan[] };
export type PrivateSendPlan = SendPlan | MultiSendPlan;
export const isMultiSend = (plan: PrivateSendPlan): plan is MultiSendPlan => 'runId' in plan;

export async function planPrivateSend(p: Parameters<typeof planSend>[0]): Promise<PrivateSendPlan> {
  const candidates = p.notes.filter(n => n.chainId === p.net.chainId && n.pool.toLowerCase() === p.net.pool.toLowerCase() && spendable(n) && !n.sweepPending && !needsSecuring(n));
  // The planner checks assets; each chosen note is checked again by planSend.
  const chosen = planMultiNotePayment(candidates, { asset: p.token.address, amount: p.amountWei });
  if (chosen.kind === 'single') return planSend({ ...p, notes: [chosen.parts[0].note] });
  if (chosen.kind === 'short') throw new Error(`Not enough private ${p.token.symbol} on ${p.net.name}.`);
  if (chosen.kind === 'too_many') throw new Error('This payment needs more than five balances. Choose a smaller amount.');
  const payee = await resolvePayee(classifyRecipient(p.to), p.read);
  const runId = Array.from(randomBytes(16), b => b.toString(16).padStart(2, '0')).join('');
  const parts: SendPlan[] = [];
  for (const [index, part] of chosen.parts.entries()) {
    parts.push(await planSend({ ...p, notes: [part.note], to: payee.tag, amountWei: part.amount,
      part: { id: runId.slice(0, 8), index: index + 1, count: chosen.parts.length } }));
  }
  return { net: p.net, token: p.token, amountWei: p.amountWei, payee, owner: p.owner, link: null, runId, parts,
    dryRun: parts.find(x => !x.dryRun.ok)?.dryRun ?? { ok: true, detail: null } };
}

export const observeAbi = [
  { type: 'function', name: 'spent', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'commitmentSeen', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'bool' }] },
] as const;
/** No conclusion from mismatched RPC heads or an unavailable RPC. */
export async function observePayment(client: PublicClient, run: PaymentRun, part: PaymentPartState): Promise<PaymentObservation> {
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const [spent, payment, change] = await Promise.all([
    client.readContract({ address: run.pool, abi: observeAbi, functionName: 'spent', args: [part.input.nullifier], blockNumber }),
    ...[part.payment, part.change].map(n => client.readContract({ address: run.pool, abi: observeAbi, functionName: 'commitmentSeen', args: [n.commitment], blockNumber })),
  ]);
  if (spent && payment && change) return 'landed';
  if (payment || change) return 'pending'; // Inconsistent observation, never permission to pay again.
  if (spent) return 'conflict';
  if (part.hash) {
    try {
      const receipt = await client.getTransactionReceipt({ hash: part.hash });
      if (receipt.blockNumber <= blockNumber && receipt.status === 'reverted') return 'reverted';
    } catch (e) {
      if (!(e instanceof Error) || e.name !== 'TransactionReceiptNotFoundError') throw e;
    }
    return 'pending';
  }
  return 'unspent';
}

export type PaymentRunView = {
  id: string; recipient: string; symbol: string; decimals: number; network: string;
  totalWei: string; paidWei: string; count: number; landed: number; memosPending: number;
  uncertain: boolean; conflict: boolean; cancellable: boolean;
};
export function paymentView(run: PaymentRun): PaymentRunView {
  const net = MONEY_NETWORKS.find(n => n.chainId === run.chainId && n.pool.toLowerCase() === run.pool.toLowerCase());
  const token = net && [...net.stables, ...net.priced].find(t => t.address.toLowerCase() === run.asset.toLowerCase());
  if (!net || !token) throw new Error('The saved payment’s network is not available in this build.');
  const landed = run.parts.filter(p => p.state === 'landed');
  return { id: run.id, recipient: run.recipient, symbol: token.symbol, decimals: token.decimals, network: net.name,
    totalWei: run.totalWei, paidWei: landed.reduce((s, p) => s + BigInt(p.amountWei), 0n).toString(), count: run.parts.length,
    landed: landed.length, memosPending: landed.filter(p => p.memoPending).length,
    uncertain: run.parts.some(p => p.state === 'uncertain'), conflict: run.parts.some(p => p.state === 'conflict'),
    cancellable: run.parts.every(p => !p.attempted && p.state === 'ready') };
}
export async function savePayment(plan: MultiSendPlan, store: PaymentRunStore, deps: SpendDeps): Promise<string> {
  mustSend();
  if (plan.owner.toLowerCase() !== store.account || !plan.dryRun.ok) throw new Error('Reopen and check this payment before sending.');
  const held = (await store.list()).find(r => r.id === plan.runId);
  if (held) return held.id; // Always resume the saved outputs, never regenerate them.
  await deps.store.add(plan.parts.map(p => p.spends)); // Initializes the existing device notes key, if needed.
  await store.create({ id: plan.runId, account: plan.owner, chainId: plan.net.chainId, pool: plan.net.pool,
    asset: plan.token.address, recipient: plan.payee.label, recipientTag: plan.payee.tag, totalWei: plan.amountWei.toString(), createdAt: Date.now(),
    parts: plan.parts.map(p => {
      if (p.proof.relay.action !== 'transfer' || !p.proof.memo) throw new Error('Missing private payment proof or memo.');
      return { input: { id: p.spends.id, commitment: p.spends.commitment as Hex, nullifier: p.proof.nullifier, amountWei: p.spends.amountWei },
        amountWei: p.amountWei.toString(), relay: p.proof.relay, payment: p.proof.payment, change: p.proof.change, memo: p.proof.memo };
    }),
  });
  return plan.runId;
}

export async function resumeSavedPayment(store: PaymentRunStore, id: string, deps: SpendDeps, currentAccount: () => string | null): Promise<PaymentRunView> {
  mustSend();
  const netFor = (r: PaymentRun) => {
    const n = MONEY_NETWORKS.find(n => n.chainId === r.chainId && n.pool.toLowerCase() === r.pool.toLowerCase());
    if (!n) throw new Error('The saved vault is unavailable.');
    return n;
  };
  const client = (r: PaymentRun) => deps.client ?? clientFor(netFor(r));
  const relay = deps.relay ?? relayServer;
  const assertAccount = () => { if (currentAccount()?.toLowerCase() !== store.account) throw new Error('The active account changed.'); };
  const changeNote = (r: PaymentRun, p: PaymentPartState) => keepNote(p.change, netFor(r), `chg-${r.id}-${p.input.nullifier}`, r.account as Address, r.createdAt, { sweepPending: true });
  const run = await resumePaymentRun(store, id, {
    currentAccount,
    observe: async (r, p) => {
      if (p.hash && p.state === 'uncertain') await client(r).waitForTransactionReceipt({ hash: p.hash, timeout: 60_000 }).catch(() => undefined);
      return observePayment(client(r), r, p);
    },
    backUp: async (r, p) => { assertAccount(); await saveFirst(deps, [changeNote(r, p)]); },
    submit: async (r, p) => {
      assertAccount();
      const result = await relay.post(p.relay);
      // Save the hash in the journal before waiting; observe does the waiting below.
      return { hash: result.hash, ...(result.memoTicket ? { memoTicket: result.memoTicket } : {}) };
    },
    finalize: async (r, p) => {
      assertAccount();
      const notes = await deps.store.list();
      const input = notes.find(n => n.chainId === r.chainId && n.commitment.toLowerCase() === p.input.commitment.toLowerCase());
      if (!input) throw new Error('The payment input is missing from this phone.');
      await markNote(deps.store, input, { status: 'recovered' }); assertAccount();
      await markNote(deps.store, changeNote(r, p), { sweepPending: false, ...(p.hash ? { txHash: p.hash } : {}) }); assertAccount();
      const index = r.parts.findIndex(x => x.input.nullifier === p.input.nullifier);
      const sent: PhoneNote = keepNote(p.payment, netFor(r), `pay-${r.id}-${index}`, r.account as Address, r.createdAt,
        { status: 'recovered', sent: { kind: 'out', to: r.recipient.startsWith('@') ? r.recipient : (r.recipientTag ?? r.recipient) }, ...(p.hash ? { txHash: p.hash } : {}),
          part: { id: r.id.slice(0, 8), index: index + 1, count: r.parts.length } });
      await deps.store.add([sent]);
    },
    deliverMemo: async (r, p, save) => {
      assertAccount();
      const c = client(r);
      if (p.memoHash) {
        const receipt = await c.waitForTransactionReceipt({ hash: p.memoHash, timeout: 60_000 });
        assertAccount();
        if (receipt.status === 'success') return;
        await save({ kind: 'memo-reverted' });
      }
      const tip = await c.getBlockNumber({ cacheTime: 0 });
      const from = p.memoFromBlock === undefined ? tip : BigInt(p.memoFromBlock);
      // A stale RPC head is not evidence that the earlier memo was never posted.
      // Keep it pending until this provider can cover the saved recovery range.
      if (tip < from) throw new Error('Payment notification history has not caught up. Try again later.');
      if (p.memoFromBlock === undefined) await save({ kind: 'memo-start', block: from.toString() });
      // Recover a lost relay reply from the exact encrypted memo, not just its payment id.
      const net = netFor(r);
      if (!net.memo) throw new Error('Payment notifications are unavailable on this network.');
      for (let at = from; at <= tip; at += 1000n) {
        const logs = await c.getLogs({ address: net.memo.address, event: {
          type: 'event', name: 'PaymentMemo', inputs: [
            { name: 'paymentCommitment', type: 'bytes32', indexed: true },
            { name: 'memo', type: 'bytes', indexed: false },
          ],
        }, args: { paymentCommitment: p.payment.commitment }, fromBlock: at, toBlock: at + 999n < tip ? at + 999n : tip });
        assertAccount();
        if (logs.some(log => log.args.memo?.toLowerCase() === p.memo.toLowerCase())) return;
      }
      const reply = await postMemo(relay, { chainId: r.chainId, paymentCommitment: p.payment.commitment, memo: p.memo, ...(p.memoTicket ? { ticket: p.memoTicket } : {}) }, deps.sleep);
      await save({ kind: 'memo-hash', hash: reply.hash });
      await waitLanded(c, reply.hash, 'payment notification');
      assertAccount();
    },
  });
  return paymentView(run);
}
