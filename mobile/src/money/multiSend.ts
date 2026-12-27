/** Several fixed single-input payments. Existing vault contracts are unchanged. */
import type { Address, Hex, PublicClient } from 'viem';
import { spendable, spentOnChain } from './balance';
import { clientFor } from './deposit';
import { planMultiNotePayment } from './prover/multiNote.generated';
import { createPaymentRunStore, resumePaymentRun, unfinished, type PaymentRun, type PaymentRunStore, type PaymentPartState, type PaymentObservation } from './paymentRuns';
import { asyncStorage, markNote } from './vault/notes';
import { keyStore } from './vault/keyStore';
import { randomBytes, type PhoneNote } from './vault/seal';
import { addFresh, classifyRecipient, resolvePayee, needsSecuring, planSend, planSendParts, keepNote, maybeSent, postMemo, mustSend, relayServer, saveFirst, show, waitLanded, type SendPlan, type SpendDeps } from './spend';
import { MONEY_NETWORKS } from './config';
import { MEMO_HISTORY_RANGES, scanMemoHistory } from './memoHistory';

export const paymentStore = (account: string) => createPaymentRunStore(account, keyStore, asyncStorage());
export type MultiSendPlan = Omit<SendPlan, 'spends' | 'proof' | 'change'> & { runId: string; parts: SendPlan[] };
export type PrivateSendPlan = SendPlan | MultiSendPlan;
export const isMultiSend = (plan: PrivateSendPlan): plan is MultiSendPlan => 'runId' in plan;

export const newRunId = () => Array.from(randomBytes(16), b => b.toString(16).padStart(2, '0')).join('');

/** `runId`: the id a payment in parts is to carry, when whoever asks has already written one down (./payroll). */
export async function planPrivateSend(p: Parameters<typeof planSend>[0] & { runId?: string }): Promise<PrivateSendPlan> {
  if (p.amountWei <= 0n) throw new Error('Enter an amount above zero.');
  const candidates = p.notes.filter(n => n.chainId === p.net.chainId && n.pool.toLowerCase() === p.net.pool.toLowerCase()
    && n.asset.toLowerCase() === p.token.address.toLowerCase() && spendable(n) && !n.sweepPending && !needsSecuring(n));
  // Money spent on another device can still be listed here: the vault says which, before any is picked.
  const recipient = classifyRecipient(p.to);
  // Resolve a name once while the vault checks the notes. Every part
  // uses that same resolved address, including a single covering note.
  const [gone, resolved] = await Promise.all([
    (p.spent ?? spentOnChain)(p.net, candidates),
    recipient.kind === 'name' ? resolvePayee(recipient, p.read) : null,
  ]);
  const spent = async (_net: unknown, notes: PhoneNote[]) => new Set(notes.filter(n => gone.has(n.id)).map(n => n.id));
  const chosen = planMultiNotePayment(candidates.filter(n => !gone.has(n.id)), { asset: p.token.address, amount: p.amountWei });
  if (chosen.kind === 'single') {
    const plan = await planSend({ ...p, to: resolved?.tag ?? p.to, notes: [chosen.parts[0].note], spent });
    return resolved ? { ...plan, payee: resolved } : plan;
  }
  if (chosen.kind === 'short') throw new Error(`Not enough private ${p.token.symbol} on ${p.net.name}.`);
  if (chosen.kind === 'too_many') throw new Error(`One send can take up to ${show(chosen.most, p.token)} from this balance. Send the rest after.`);
  const payee = resolved ?? await resolvePayee(recipient, p.read);
  const runId = p.runId ?? newRunId();
  const parts = await planSendParts(chosen.parts.map((part, index) => ({
    ...p, notes: [part.note], spent, to: payee.tag, amountWei: part.amount,
    part: { id: runId.slice(0, 8), index: index + 1, count: chosen.parts.length },
  })));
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
      return 'missing';
    }
    return 'pending';
  }
  return 'unspent';
}

export type PaymentRunView = {
  id: string; recipient: string; symbol: string; decimals: number; network: string;
  totalWei: string; paidWei: string; count: number; landed: number; memosPending: number;
  uncertain: boolean; conflict: boolean; cancellable: boolean;
  /** Some of it went out, nothing is in doubt, and the rest can be let go. */
  stoppable: boolean;
  stopped: boolean;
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
    cancellable: run.parts.every(p => !p.attempted && p.state === 'ready'),
    stoppable: !run.stopped && run.parts.every(p => p.state !== 'uncertain') && run.parts.some(p => p.state !== 'landed') && run.parts.some(p => p.attempted || p.state !== 'ready'),
    stopped: Boolean(run.stopped) };
}
/** Payments with something left to do, newest first. A payday's own are on its page, never here as well. */
export const openPayments = (runs: PaymentRun[]): PaymentRunView[] => runs.filter(r => unfinished(r) && !r.payroll).sort((a, b) => b.createdAt - a.createdAt).map(paymentView);
/** A planned payment as the journal keeps it. */
function preparedPart(p: SendPlan) {
  if (p.proof.relay.action !== 'transfer' || (!p.link && !p.proof.memo)) throw new Error('Missing private payment proof or memo.');
  return { input: { id: p.spends.id, commitment: p.spends.commitment as Hex, nullifier: p.proof.nullifier, amountWei: p.spends.amountWei },
    amountWei: p.amountWei.toString(), relay: p.proof.relay, payment: p.proof.payment, change: p.proof.change, memo: p.link ? '0x' as Hex : p.proof.memo! };
}
/** Saves one person's payment of a payday under the id the payday already holds for it. Nothing is sent here. */
export async function savePayrollPayment(plan: PrivateSendPlan, at: { runId: string; payroll: { id: string; row: string } }, store: PaymentRunStore, deps: SpendDeps): Promise<void> {
  mustSend();
  const parts = isMultiSend(plan) ? plan.parts : [plan];
  if (plan.owner.toLowerCase() !== store.account) throw new Error('The active account changed.');
  if (!plan.dryRun.ok) throw new Error(plan.dryRun.detail ?? 'The payment would fail.');
  await deps.store.add(parts.map(p => p.spends));
  await store.create({ id: at.runId, account: plan.owner, chainId: plan.net.chainId, pool: plan.net.pool, asset: plan.token.address,
    recipient: plan.payee.label, ...(plan.link ? { link: plan.link.url } : { recipientTag: plan.payee.tag }),
    totalWei: plan.amountWei.toString(), createdAt: Date.now(), payroll: at.payroll, parts: parts.map(preparedPart) });
}
export async function savePayment(plan: MultiSendPlan, store: PaymentRunStore, deps: SpendDeps): Promise<string> {
  mustSend();
  if (plan.owner.toLowerCase() !== store.account || !plan.dryRun.ok) throw new Error('Reopen and check this payment before sending.');
  const held = (await store.list()).find(r => r.id === plan.runId);
  if (held) return held.id; // Always resume the saved outputs, never regenerate them.
  await deps.store.add(plan.parts.map(p => p.spends)); // Initializes the existing device notes key, if needed.
  await store.create({ id: plan.runId, account: plan.owner, chainId: plan.net.chainId, pool: plan.net.pool,
    asset: plan.token.address, recipient: plan.payee.label, recipientTag: plan.payee.tag, totalWei: plan.amountWei.toString(), createdAt: Date.now(),
    parts: plan.parts.map(preparedPart),
  });
  return plan.runId;
}

const changeId = (r: PaymentRun, p: PaymentPartState) => `chg-${r.id}-${p.input.nullifier}`;
export const sentId = (runId: string, index: number) => `pay-${runId}-${index}`;

/**
 * Cancels a payment nothing of which was sent, or stops one partway. The change
 * saved ahead for a part that never went leaves the phone again, as after a
 * refused single send. The journal refuses both while a part may still land.
 */
export async function endSavedPayment(store: PaymentRunStore, id: string, kind: 'cancel' | 'stop', notes: SpendDeps['store']): Promise<void> {
  const run = (await store.list()).find(r => r.id === id);
  if (!run) throw new Error('Saved payment not found.');
  const ended = await store.change(id, run.revision, { kind });
  for (const [i, p] of ended.parts.entries()) if (p.state !== 'landed') {
    await notes.remove(changeId(ended, p)).catch(() => undefined);
    if (ended.link) await notes.remove(sentId(ended.id, i)).catch(() => undefined);
  }
}

/** A node can be a block or two behind the one that had the receipt: how often to look again, and how long between. */
// Same 10.5 second window for a lagging node, but catch a one-block delay early.
const SETTLE_WAITS = [250, 500, 1_000, 1_500, 2_000, 2_250, 3_000];

export async function resumeSavedPayment(store: PaymentRunStore, id: string, deps: SpendDeps, currentAccount: () => string | null, progress?: (landed: number, count: number) => void): Promise<PaymentRunView> {
  mustSend();
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const netFor = (r: PaymentRun) => {
    const n = MONEY_NETWORKS.find(n => n.chainId === r.chainId && n.pool.toLowerCase() === r.pool.toLowerCase());
    if (!n) throw new Error('The saved vault is unavailable.');
    return n;
  };
  const client = (r: PaymentRun) => deps.client ?? clientFor(netFor(r));
  const relay = deps.relay ?? relayServer;
  const assertAccount = () => { if (currentAccount()?.toLowerCase() !== store.account) throw new Error('The active account changed.'); };
  const changeNote = (r: PaymentRun, p: PaymentPartState) => keepNote(p.change, netFor(r), changeId(r, p), r.account as Address, r.createdAt, { sweepPending: true });
  /** A claim link's own record, kept before it is sent: it holds the money until someone opens it. */
  const linkNote = (r: PaymentRun, p: PaymentPartState): PhoneNote =>
    ({ ...keepNote(p.payment, netFor(r), sentId(r.id, 0), r.account as Address, r.createdAt), sent: { kind: 'out', to: 'Claim link' }, link: r.link! });
  const memoBudget = { remaining: MEMO_HISTORY_RANGES }; // Shared across all parts in this explicit resume.
  // The relay hash starts a read, never a second submission. Reuse that
  // read only in this resume and only after the journal has saved the hash.
  const wait = (r: PaymentRun, hash: Hex) =>
    client(r).waitForTransactionReceipt({ hash, timeout: 60_000 }).catch(() => null);
  let inflight: { hash: Hex; receipt: ReturnType<typeof wait> } | undefined;
  const run = await resumePaymentRun(store, id, {
    currentAccount,
    observe: async (r, p) => {
      if (!p.hash || p.state !== 'uncertain') return observePayment(client(r), r, p);
      const receipt = await (inflight?.hash === p.hash ? inflight.receipt : wait(r, p.hash));
      inflight = undefined;
      assertAccount();
      for (let tries = 1; ; tries++) {
        const seen = await observePayment(client(r), r, p);
        // Confirmed, but this read came from a node that hasn't caught up: look again before calling it unsettled.
        if (!receipt || (seen !== 'pending' && seen !== 'missing') || tries > SETTLE_WAITS.length) return seen;
        await sleep(SETTLE_WAITS[tries - 1]); assertAccount();
      }
    },
    // A balance paid out whole leaves no change to keep.
    backUp: async (r, p) => {
      assertAccount();
      if (r.link) await addFresh(deps.store, [linkNote(r, p)]);
      if (BigInt(p.change.amountWei) > 0n) await saveFirst(deps, [changeNote(r, p)]);
    },
    submit: async (r, p) => {
      assertAccount();
      const result = await relay.post(p.relay);
      // A failed read cannot hide the hash from the journal.
      if (/^0x[0-9a-f]{64}$/i.test(result.hash)) {
        inflight = { hash: result.hash, receipt: Promise.resolve().then(() => {
          assertAccount();
          return wait(r, result.hash);
        }).catch(() => null) };
      }
      return { hash: result.hash, ...(result.memoTicket ? { memoTicket: result.memoTicket } : {}) };
    },
    refused: e => !maybeSent(e),
    progress,
    finalize: async (r, p) => {
      assertAccount();
      const index = r.parts.findIndex(x => x.input.nullifier === p.input.nullifier);
      const sent: PhoneNote = r.link ? { ...linkNote(r, p), ...(p.hash ? { txHash: p.hash } : {}) } : keepNote(p.payment, netFor(r), sentId(r.id, index), r.account as Address, r.createdAt,
        { status: 'recovered', sent: { kind: 'out', to: r.recipient.startsWith('@') ? r.recipient : (r.recipientTag ?? r.recipient) }, ...(p.hash ? { txHash: p.hash } : {}),
          ...(r.parts.length > 1 ? { part: { id: r.id.slice(0, 8), index: index + 1, count: r.parts.length } } : {}) });
      if (deps.store.settlePayment) {
        const change = BigInt(p.change.amountWei) > 0n
          ? { ...changeNote(r, p), sweepPending: false, ...(p.hash ? { txHash: p.hash } : {}) }
          : null;
        await deps.store.settlePayment(p.input.commitment, sent, change);
        // The link's record was there already, so it is not written again: only what it lacked.
        if (r.link && p.hash) await deps.store.update(sent.id, { txHash: p.hash });
        return;
      }
      const notes = await deps.store.list();
      const input = notes.find(n => n.chainId === r.chainId && n.commitment.toLowerCase() === p.input.commitment.toLowerCase());
      if (!input) throw new Error('The payment input is missing from this phone.');
      await markNote(deps.store, input, { status: 'recovered' }); assertAccount();
      if (BigInt(p.change.amountWei) > 0n) { await markNote(deps.store, changeNote(r, p), { sweepPending: false, ...(p.hash ? { txHash: p.hash } : {}) }); assertAccount(); }
      await deps.store.add([sent]);
      if (r.link && p.hash) await deps.store.update(sent.id, { txHash: p.hash });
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
      // memo-start is persisted before the first post. Only a resumed part
      // could have lost a reply, so only it needs a historical log scan.
      if (p.memoFromBlock !== undefined && await scanMemoHistory(c, { board: net.memo.address, commitment: p.payment.commitment,
        memo: p.memo, from, tip, checkpoint: p.memoScan }, memoBudget, assertAccount, save)) return;
      assertAccount();
      const reply = await postMemo(relay, { chainId: r.chainId, paymentCommitment: p.payment.commitment, memo: p.memo, ...(p.memoTicket ? { ticket: p.memoTicket } : {}) }, deps.sleep);
      await save({ kind: 'memo-hash', hash: reply.hash });
      await waitLanded(c, reply.hash, 'payment notification');
      assertAccount();
    },
  });
  return paymentView(run);
}
