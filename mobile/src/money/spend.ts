/**
 * Spending the private balance, the way gloam.trade does it for a Gloam wallet:
 * a private send (components/app/MoveView onPrivateSend), a cash out (MoveView,
 * lib/cashOutSplit) and securing a received payment (lib/claimSweep). Every one
 * goes through the Gloam relay, so the wallet never shows next to the payment.
 *
 *  1. Pick the note to spend: one unspent note on that network and coin that
 *     covers the amount (the web spends one note at a time), the smallest such.
 *  2. Prove in the money engine (the hidden WebView): the transfer or unshield
 *     proof over the note's path in the vault's tree, the new notes, and the
 *     relay request exactly as the web posts it (@gloamtrade/sdk relayBodyFor).
 *  3. Dry-run the call against the vault as the relay would send it (eth_call),
 *     so the review says whether it goes through before anything is sent.
 *  4. Send, only with MONEY_SEND_LIVE on: the notes it makes are saved (sealed
 *     on the phone, then in the backup) before the relay gets anything, as on
 *     the web.
 *
 * Fees, as the web shows them: a private send has no Gloam fee (the relay pays
 * the gas; lib/relay/server "The only fee on mainnet is the pool's on a cash
 * out"); a cash out pays the vault's fee, read live (withdrawFeeBps, 0.5%).
 *
 * Private swaps are in ./swap and proofs (payment, funds) in ./proofs, both built
 * on what is here.
 *
 * Post-quantum vaults (./pq): each network's vault now checks post-quantum
 * proofs, which the money engine makes for a spend from the new vault (about
 * 150 KB; the relay sends it in parts on its side). Money left in the old vault
 * (Groth16) is moved once (./move) or cashed out from there, and an old-vault
 * claim link claimed or taken back: every spend works on the view of the vault
 * its note is in (config networkOfNote), and tells the relay which vault (`pool`).
 */
import { MULTI_NOTE_MAX_PARTS, type PaymentPart } from './prover/multiNote.generated';

import { encodeFunctionData, getAddress, isAddress, parseUnits, type Address, type Hex, type PublicClient } from 'viem';

import { ofCoin } from '@/data/amounts';
import { MONEY_SEND_LIVE } from '@/data/flags';

import { addNotesToBackup, type BackupServer } from './backupWrite';
import { spendable, spentOnChain } from './balance';
import {
  cashOutNet,
  crossChainAmountProblem,
  crossChainDestination,
  crossChainProblem,
  crossChainSource,
  requestCrossChainQuote,
  validCrossChainRecipient,
  type CrossChainQuote,
} from './crossChain';
import { GLOAM_ORIGIN, MONEY_NETWORKS, allVaults, gloamContractsOn, moneyNetwork, networkOfNote, provesOnPhone, type MoneyNetwork, type MoneyToken } from './config';
import { checkUsage, type Usage } from './linkUsage';
import { clientFor } from './deposit';
import type { EngineAnswer, MadeNote, PoolRef, RelayBody, SendKind, SpendNote } from './prover/types';
import { isPqTag, lookupName, nameFromPayInput, tagPoint, type NameRecord } from './names';
import { shortTag } from './tag';
import { MaybeSent, blockNow, findLanded, receiptOf, type SpendMark } from './landing';
import { OnTheWeb, PQ_COPY, SpendRefused } from './pq';
import type { RecoveryKeys } from './recovery';
import { RELAY_MS, timedFetch, type TimedReply } from './timedFetch';
import { markNote, noteKey, type NoteStore } from './vault/notes';
import type { PhoneNote } from './vault/seal';

// ---------------------------------------------------------------- the vault calls the relay sends

export const spendAbi = [
  {
    type: 'function',
    name: 'transfer',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'proof', type: 'bytes' },
      { name: 'root', type: 'bytes32' },
      { name: 'nullifier', type: 'bytes32' },
      { name: 'newCommitments', type: 'bytes32[2]' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'unshield',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'proof', type: 'bytes' },
      { name: 'root', type: 'bytes32' },
      { name: 'nullifier', type: 'bytes32' },
      { name: 'asset', type: 'address' },
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  { type: 'function', name: 'withdrawFeeBps', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint16' }] },
] as const;

/** The vault call a relay request becomes, encoded. */
export function relayCallData(body: RelayBody): Hex {
  if (body.action === 'transfer') {
    return encodeFunctionData({ abi: spendAbi, functionName: 'transfer', args: [body.proof, body.root, body.nullifier, body.commitments] });
  }
  return encodeFunctionData({ abi: spendAbi, functionName: 'unshield', args: [body.proof, body.root, body.nullifier, body.asset, body.to, BigInt(body.amount)] });
}

/** Whether a planned spend can go ahead, as far as it can be asked before its notes are saved. */
export type DryRun = { ok: boolean; detail: string | null };

const rootAbi = [{ type: 'function', name: 'isKnownRoot', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'bool' }] }] as const;

/**
 * Checks a planned spend before it is shown, and shows it to nobody: the vault is asked only
 * about the tree root its proof was made against, which everybody's spends share. The call
 * itself is never run on a public node. Its proof is all it takes to send it, so a node could,
 * while the change is only in memory, and the change would be gone with the app. The relay
 * runs it once the new notes are saved, and refuses it there if it would fail.
 */
export async function checkSpend(client: PublicClient, pool: Address, root: Hex): Promise<DryRun> {
  try {
    const known = await client.readContract({ address: pool, abi: rootAbi, functionName: 'isKnownRoot', args: [root] });
    return known ? { ok: true, detail: null } : { ok: false, detail: 'The vault moved on while this was made. Try again.' };
  } catch {
    return { ok: false, detail: "The network didn't answer. Try again in a moment." };
  }
}

// ---------------------------------------------------------------- fees (web lib/shield withdrawFeeOf)

/** The vault keeps bps / 10,000 of a cash out, rounded down; the address gets the rest. */
export function cashOutFeeOf(amount: bigint, bps: number): bigint {
  if (!Number.isInteger(bps) || bps <= 0) return 0n;
  return (amount * BigInt(bps)) / 10_000n;
}

/** "0.5%" for 50 bps, "0.25%" for 25, "1%" for 100 (web formatFeePercent). */
export function feePercent(bps: number): string {
  return `${(bps / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
}

export async function readFeeBps(client: PublicClient, pool: Address): Promise<number> {
  const raw = await client.readContract({ address: pool, abi: spendAbi, functionName: 'withdrawFeeBps' });
  const bps = Number(raw);
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) throw new Error(`The vault answered a fee of ${String(raw)}, which is not a fee.`);
  return bps;
}

// ---------------------------------------------------------------- who a payment goes to (web lib/payRecipient)

export type Recipient =
  | { kind: 'empty' }
  /** A Gloam address: paid privately. */
  | { kind: 'gloam'; tag: string }
  /** An @name: paid privately to the address it points at, read again right before sealing. */
  | { kind: 'name'; name: string }
  /** A wallet address: that is a cash out, not a private payment (web isWalletRecipient). */
  | { kind: 'address'; address: Address }
  | { kind: 'bad'; why: string };

const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function classifyRecipient(input: string): Recipient {
  const text = input.trim();
  if (!text) return { kind: 'empty' };
  if (/^gloamr[123]/.test(text)) {
    const whole = text.startsWith('gloamr1') ? tagPoint(text) !== null : isPqTag(text);
    return whole ? { kind: 'gloam', tag: text } : { kind: 'bad', why: 'That Gloam address is incomplete or mistyped. Copy it again from their Receive page.' };
  }
  const name = nameFromPayInput(text);
  if (name) return { kind: 'name', name };
  if (text.startsWith('@')) return { kind: 'bad', why: 'A Gloam name is 3 to 20 letters, digits or underscores.' };
  if (isAddress(text)) return { kind: 'address', address: getAddress(text) };
  if (HEX_ADDRESS.test(text)) return { kind: 'bad', why: "That address doesn't check out. Copy it again." };
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.eth$/i.test(text)) return { kind: 'bad', why: 'Paste the wallet address the ENS name points to.' };
  return { kind: 'bad', why: 'Paste their Gloam address (it starts with gloamr) or their @name.' };
}

/** The Gloam address a private payment seals to, or why it can't be paid (web onPrivateSend's checks). */
export async function resolvePayee(r: Recipient, read: (name: string) => Promise<NameRecord | null | 'failed'> = lookupName): Promise<{ tag: string; label: string }> {
  if (r.kind === 'gloam') return { tag: r.tag, label: shortTag(r.tag) };
  if (r.kind === 'name') {
    const rec = await read(r.name);
    if (rec === 'failed') throw new SpendRefused(`Could not check @${r.name} just now. Try again in a moment.`);
    if (!rec) throw new SpendRefused(`No one has @${r.name} yet. Check the spelling, or paste their Gloam address.`);
    return { tag: rec.tag, label: `@${r.name}` };
  }
  if (r.kind === 'address') throw new SpendRefused('That is a wallet address. Sending there is a cash out, which is public.');
  if (r.kind === 'bad') throw new SpendRefused(r.why);
  throw new SpendRefused('Who is this payment for?');
}

// ---------------------------------------------------------------- which note pays

export { SpendRefused };

/** A received payment whose payer still knows its secret: secured first (moved to a note only this account knows). */
export const needsSecuring = (n: PhoneNote) => n.id.startsWith('imp-') && !n.secured && n.status !== 'recovered';

/**
 * The note that pays `amount` of `token` on `net`: unspent on the vault, the
 * smallest that covers it. One note per spend, as on the web.
 */
export async function pickNote(
  notes: PhoneNote[],
  net: MoneyNetwork,
  token: MoneyToken,
  amount: bigint,
  spent: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>> = spentOnChain,
): Promise<PhoneNote> {
  if (amount <= 0n) throw new SpendRefused('Enter an amount above zero.');
  const mine = notes.filter(
    (n) =>
      n.chainId === net.chainId &&
      n.pool.toLowerCase() === net.pool.toLowerCase() &&
      n.asset.toLowerCase() === token.address.toLowerCase() &&
      spendable(n) &&
      !n.sweepPending &&
      !needsSecuring(n),
  );
  const gone = await spent(net, mine);
  const live = mine.filter((n) => !gone.has(n.id));
  const covers = live.filter((n) => BigInt(n.amountWei) >= amount).sort((a, b) => (BigInt(a.amountWei) < BigInt(b.amountWei) ? -1 : 1));
  if (covers[0]) return covers[0];
  const total = live.reduce((s, n) => s + BigInt(n.amountWei), 0n);
  if (total >= amount) {
    const most = live.reduce((m, n) => (BigInt(n.amountWei) > m ? BigInt(n.amountWei) : m), 0n);
    throw new SpendRefused(`Your ${token.symbol} on ${net.name} is in more than one piece. Send up to ${show(most, token)} at a time.`);
  }
  throw new SpendRefused(`Not enough private ${token.symbol} on ${net.name}.`);
}

/** What one network and coin holds privately: the total, the most one spend can take, and payments still to secure. */
export type Pot = { net: MoneyNetwork; token: MoneyToken; stable: boolean; totalWei: bigint; largestWei: bigint; multiWei?: bigint; waitingWei: bigint };

/**
 * Every coin there is private money in, stablecoins first, biggest first. Spent
 * notes are read from each vault. Money in a network's old vault is a pot of its
 * own, on the old vault's view (`net.vault` is 'old').
 */
export async function potsOf(
  notes: PhoneNote[],
  spent: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>> = spentOnChain,
  nets: MoneyNetwork[] = MONEY_NETWORKS,
): Promise<Pot[]> {
  const perNet = await Promise.all(
    allVaults(nets).map(async (net) => {
      const here = notes.filter((n) => n.chainId === net.chainId && n.pool.toLowerCase() === net.pool.toLowerCase() && spendable(n) && !n.sweepPending);
      if (!here.length) return [];
      const gone = await spent(net, here);
      const live = here.filter((n) => !gone.has(n.id));
      const pots: Pot[] = [];
      for (const [token, stable] of [...net.stables.map((t) => [t, true] as const), ...net.priced.map((t) => [t, false] as const)]) {
        const mine = live.filter((n) => n.asset.toLowerCase() === token.address.toLowerCase());
        if (!mine.length) continue;
        const ready = mine.filter((n) => !needsSecuring(n)).map((n) => BigInt(n.amountWei));
        const waiting = mine.filter(needsSecuring).reduce((s, n) => s + BigInt(n.amountWei), 0n);
        const total = ready.reduce((s, v) => s + v, 0n);
        if (total === 0n && waiting === 0n) continue;
        pots.push({ net, token, stable, totalWei: total, largestWei: ready.reduce((m, v) => (v > m ? v : m), 0n), multiWei: [...ready].sort((a, b) => a > b ? -1 : a < b ? 1 : 0).slice(0, MULTI_NOTE_MAX_PARTS).reduce((sum, v) => sum + v, 0n), waitingWei: waiting });
      }
      return pots;
    }),
  );
  const units = (p: Pot) => Number(p.totalWei) / 10 ** p.token.decimals;
  return perNet.flat().sort((a, b) => (a.stable !== b.stable ? (a.stable ? -1 : 1) : units(b) - units(a)));
}

export const show = (v: bigint, t: MoneyToken) => {
  return `${ofCoin(v, t.decimals, t.symbol)} ${t.symbol}`;
};

/** What the engine needs to find a vault and read its tree: where it starts, and which of gloam.trade's leaf lists seeds it. */
export const poolOf = (net: MoneyNetwork): PoolRef => ({
  chainId: net.chainId,
  pool: net.pool,
  rpc: net.rpc,
  fromBlock: net.deployBlock.toString(),
  leaves: { key: net.key, vault: net.vault },
  proofSystem: net.proofSystem,
});

/** Refuses a spend from a vault whose proofs the phone doesn't make (none today: Groth16 and post-quantum both are). */
export function mustProveOnPhone(net: MoneyNetwork) {
  if (!provesOnPhone(net)) throw new OnTheWeb('This step is not in the app yet. Do it on gloam.trade.');
}
export const spendNoteOf = (n: Pick<PhoneNote, 'secret' | 'commitment' | 'amountWei' | 'asset'>): SpendNote => ({ secret: n.secret, commitment: n.commitment, amountWei: n.amountWei, asset: n.asset });

/** The engine calls a spend needs (src/money/engine.ts). */
export type SpendEngine = {
  proveSend: (pool: PoolRef, kind: SendKind, note: SpendNote, opts?: { amountPayWei?: bigint; tag?: string; payNote?: string; asLink?: boolean; part?: PaymentPart }) => Promise<EngineAnswer['proveSend']>;
  proveCashOut: (pool: PoolRef, note: SpendNote, to: string, extra?: { tokens?: string[]; payMemo?: string | null }) => Promise<EngineAnswer['proveCashOut']>;
  cashOutCheck: (pool: PoolRef, to: string, extra?: { tokens?: string[]; payMemo?: string | null }) => Promise<EngineAnswer['cashOutCheck']>;
  leafOf: (pool: PoolRef, commitment: string) => Promise<EngineAnswer['leafOf']>;
  readClaim?: (text: string) => Promise<EngineAnswer['readClaim']>;
  requestLink?: (r: { to: string; chainId: number; asset: string; decimals: number; amount?: string; note?: string }) => Promise<EngineAnswer['requestLink']>;
  readRequest?: (text: string, tokens: { chainId: number; asset: string; decimals: number }[]) => Promise<EngineAnswer['readRequest']>;
  proveFunds?: (pool: PoolRef, notes: SpendNote[], asset: string, thresholdWei: bigint, p: { verifier: string; expiresAt: number }) => Promise<EngineAnswer['proveFunds']>;
  swapAssets?: (chainId: number) => Promise<EngineAnswer['swapAssets']>;
  swapQuote?: (pool: PoolRef, assetIn: string, assetOut: string, amountIn: bigint) => Promise<EngineAnswer['swapQuote']>;
  proveSwap?: (pool: PoolRef, note: SpendNote, assetOut: string, quoteId?: string) => Promise<EngineAnswer['proveSwap']>;
  swapOutcome?: (recovery: unknown, rpc: string[]) => Promise<EngineAnswer['swapOutcome']>;
  proveSwapRefund?: (pool: PoolRef, recovery: unknown) => Promise<EngineAnswer['proveSwapRefund']>;
  proveSwapExit?: (pool: PoolRef, recovery: unknown, to: string) => Promise<EngineAnswer['proveSwapExit']>;
};

/** A note a spend made, kept the way the web keeps it (LocalNote). */
export function keepNote(made: MadeNote, net: MoneyNetwork, id: string, owner: Address, now: number, extra: Partial<PhoneNote> = {}): PhoneNote {
  return {
    id,
    chainId: net.chainId,
    pool: net.pool,
    asset: made.asset,
    amountWei: made.amountWei,
    commitment: made.commitment,
    secret: made.secret,
    nullifier: made.nullifier,
    bound: true,
    scheme: 'poseidon',
    from: owner,
    createdAt: now,
    status: 'open',
    source: 'local',
    ...extra,
  };
}

/** The phone's own record of a payment or cash out that landed: history only, no secret, never counted. */
export function sentRecord(
  kind: 'pay' | 'out',
  net: MoneyNetwork,
  token: MoneyToken,
  amountWei: bigint,
  to: string,
  /** Null while it hasn't gone: the record is kept ahead of the send. */
  hash: Hex | null,
  commitment: string,
  now = Date.now(),
  /** A payment's own note: kept (sealed) so this phone can prove the payment later, as either side can on the web. */
  payment?: MadeNote,
): PhoneNote {
  return {
    id: `${kind}-${now}`,
    chainId: net.chainId,
    pool: net.pool,
    asset: token.address,
    amountWei: amountWei.toString(),
    commitment,
    secret: payment?.secret ?? '0x',
    ...(payment ? { nullifier: payment.nullifier } : {}),
    createdAt: now,
    status: 'recovered',
    source: 'local',
    ...(hash ? { txHash: hash } : {}),
    sent: { kind: kind === 'pay' ? 'out' : 'cashout', to },
  };
}

/** A cash out written down when it landed: the address that was entered, never Relay's deposit address, which takes one order and no more. */
export function cashOutRecord(plan: Pick<CashOutPlan, 'net' | 'token' | 'amountWei' | 'to' | 'crossChain' | 'trip'>, hash: Hex, now = Date.now()): PhoneNote {
  const { trip } = plan;
  if (trip) {
    // Their own money on its way to their own wallet: never an address to offer again.
    const note = sentRecord('out', plan.net, plan.token, plan.amountWei, trip.wallet, hash, hash, now);
    return { ...note, sent: { ...note.sent!, land: trip.land, cross: { order: trip.order ?? trip.id, address: trip.address, symbol: trip.symbol, got: trip.got, decimals: trip.decimals }, trip: trip.id } };
  }
  const order = plan.crossChain;
  const note = sentRecord('out', plan.net, plan.token, plan.amountWei, order?.recipient ?? plan.to, hash, hash, now);
  // The money has gone by now: an order missing any of this is only not followed, it never stops the record.
  const got = order?.receive?.amountRaw;
  const cross = order?.requestId && got && /^\d+$/.test(got) ? { order: order.requestId, address: order.depositAddress, symbol: order.destination.symbol, got, decimals: order.destination.decimals } : null;
  return { ...note, sent: { ...note.sent!, entered: true, ...(order ? { land: order.destination.chain, ...(cross ? { cross } : {}) } : {}) } };
}

// ---------------------------------------------------------------- private send

export type SendPlan = {
  net: MoneyNetwork;
  token: MoneyToken;
  amountWei: bigint;
  payee: { tag: string; label: string };
  /** The note it spends. */
  spends: PhoneNote;
  proof: EngineAnswer['proveSend'];
  /** What comes back to this account, saved before sending; null when the note is spent exactly. */
  change: PhoneNote | null;
  /** A claim link instead of a payee: the short link anyone can open to claim it. */
  link: { body: string; url: string } | null;
  /** The Gloam wallet the notes belong to. */
  owner: Address;
  dryRun: DryRun;
};

type PreparedSend = Omit<SendPlan, 'dryRun'>;
type SendInput = {
  /** Only for an already reviewed native payment. Called once with every part. */
  confirmPrepared?: (parts: readonly PreparedSend[]) => Promise<void>;
  notes: PhoneNote[];
  net: MoneyNetwork;
  token: MoneyToken;
  amountWei: bigint;
  to: string;
  payNote?: string;
  part?: PaymentPart;
  owner: Address;
  engine: SpendEngine;
  client?: PublicClient;
  read?: (name: string) => Promise<NameRecord | null | 'failed'>;
  spent?: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>>;
  now?: number;
};

async function prepareSend(p: SendInput) {
  privateSendHere(p.net);
  const recipient = classifyRecipient(p.to);
  const choose = () => pickNote(p.notes, p.net, p.token, p.amountWei, p.spent);
  // Only a name requires a remote lookup. Reject malformed recipients
  // locally before requesting any wallet reads.
  const [payee, spends] = recipient.kind === 'name'
    ? await Promise.all([resolvePayee(recipient, p.read), choose()])
    : [await resolvePayee(recipient, p.read), await choose()] as const;
  const proof = await p.engine.proveSend(poolOf(p.net), 'pay', spendNoteOf(spends), { amountPayWei: p.amountWei, tag: payee.tag, payNote: p.payNote, part: p.part });
  const client = p.client ?? clientFor(p.net);
  const now = p.now ?? Date.now();
  const change = BigInt(proof.change.amountWei) > 0n ? keepNote(proof.change, p.net, `chg-${now}`, p.owner, now) : null;
  const plan = { net: p.net, token: p.token, amountWei: p.amountWei, payee, spends, proof, change, link: null, owner: p.owner };
  return { plan, check: checkSpend(client, p.net.pool, proof.relay.root) };
}

// The last read-only check is already running. Join it with the
// user's local confirmation, never with a write, backup or broadcast.
// A cancelled prompt must not leave an outstanding check on retry.
async function finishCheck(check: Promise<DryRun>, parts: PreparedSend[], confirm?: SendInput['confirmPrepared']) {
  if (!confirm) return check;
  const [simulation, approval] = await Promise.allSettled([check, confirm(parts)]);
  if (approval.status === 'rejected') throw approval.reason;
  if (simulation.status === 'rejected') throw simulation.reason;
  return simulation.value;
}

export async function planSend(p: SendInput): Promise<SendPlan> {
  const { plan, check } = await prepareSend(p);
  return { ...plan, dryRun: await finishCheck(check, [plan], p.confirmPrepared) };
}

/** One proof at a time on the phone. While the network checks it, prepare
 * the next part. Preserve order and wait for every result before review. */
export async function planSendParts(inputs: SendInput[]): Promise<SendPlan[]> {
  const parts: SendPlan[] = [];
  let previous: Awaited<ReturnType<typeof prepareSend>> | undefined;
  for (const input of inputs) {
    const current = await prepareSend(input);
    if (previous) parts.push({ ...previous.plan, dryRun: await previous.check });
    previous = current;
  }
  if (previous) {
    const confirm = parts.every(part => part.dryRun.ok) ? inputs[0].confirmPrepared : undefined;
    const dryRun = await finishCheck(previous.check, [...parts, previous.plan], confirm);
    parts.push({ ...previous.plan, dryRun });
  }
  return parts;
}

/**
 * Private sends and claim links go from the new vault (a post-quantum proof).
 * Money in the old vault is moved first, as on the web: a payee's gloam.trade
 * only picks up payments made in the new vault.
 */
function privateSendHere(net: MoneyNetwork) {
  if (net.vault === 'old') throw new SpendRefused(PQ_COPY.sendOld);
  mustProveOnPhone(net);
}

/** The short claim link for a body, the same as gloam.trade makes (web lib/claimLink, SDK shortClaimLink). */
export const claimUrl = (body: string) => `${GLOAM_ORIGIN.replace(/\/+$/, '')}/c#${body}`;

/**
 * A payment as a claim link: anyone who opens it claims the money into their
 * own balance. Nobody is named; the link is the payment, so it is shown only
 * once it has landed.
 */
export async function planLink(p: {
  notes: PhoneNote[];
  net: MoneyNetwork;
  token: MoneyToken;
  amountWei: bigint;
  payNote?: string;
  part?: PaymentPart;
  owner: Address;
  engine: SpendEngine;
  client?: PublicClient;
  spent?: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>>;
  now?: number;
}): Promise<SendPlan> {
  privateSendHere(p.net);
  const spends = await pickNote(p.notes, p.net, p.token, p.amountWei, p.spent);
  const proof = await p.engine.proveSend(poolOf(p.net), 'pay', spendNoteOf(spends), { amountPayWei: p.amountWei, payNote: p.payNote, asLink: true });
  if (!proof.claimBody) throw new SpendRefused('This payment cannot be put in a link.');
  const client = p.client ?? clientFor(p.net);
  const now = p.now ?? Date.now();
  const change = BigInt(proof.change.amountWei) > 0n ? keepNote(proof.change, p.net, `chg-${now}`, p.owner, now) : null;
  return {
    net: p.net,
    token: p.token,
    amountWei: p.amountWei,
    payee: { tag: '', label: 'Claim link' },
    spends,
    proof,
    change,
    link: { body: proof.claimBody, url: claimUrl(proof.claimBody) },
    owner: p.owner,
    dryRun: await checkSpend(client, p.net.pool, proof.relay.root),
  };
}

/**
 * The phone's record of a claim link it sent: the payment's own note (so it can
 * be taken back while nobody has claimed it), out of the balance by its pay- id,
 * shown in history as a claim link. Sealed on the phone like every note.
 */
export function linkRecord(plan: SendPlan, now = Date.now()): PhoneNote {
  return {
    ...keepNote(plan.proof.payment, plan.net, `pay-${now}`, plan.owner, now),
    sent: { kind: 'out', to: 'Claim link' },
    link: plan.link!.url,
  };
}

// ---------------------------------------------------------------- the relay

const seenAbi = [{ type: 'function', name: 'commitmentSeen', stateMutability: 'view', inputs: [{ name: 'commitment', type: 'bytes32' }], outputs: [{ type: 'bool' }] }] as const;

export type RelayReply = { hash: Hex; memoTicket?: string | null };

/** gloam.trade's relay. Posting moves money, so it only happens with sending on. */
export type RelayServer = { post: (body: Record<string, unknown>) => Promise<RelayReply> };

export class RelayError extends Error {
  constructor(
    message: string,
    public code: string,
  ) {
    super(message);
    this.name = 'RelayError';
  }
}

export const relayServer: RelayServer = {
  post: async (body) => {
    if (!MONEY_SEND_LIVE) throw new RelayError('Sending is switched off in this build', 'off');
    let res: TimedReply;
    try {
      res = await timedFetch(
        `${GLOAM_ORIGIN}/api/relay`,
        {
          method: 'POST',
          // says it is the phone app, so the relay's monthly totals count it with people, not agents
          headers: { 'Content-Type': 'application/json', 'x-gloam-client': 'phone' },
          body: JSON.stringify(body),
        },
        RELAY_MS,
      );
    } catch {
      throw new RelayError('Could not reach the relay. Check your connection.', 'network');
    }
    const json = (res.json ?? {}) as { ok?: boolean; hash?: Hex; memoTicket?: string | null; error?: string; code?: string };
    if (!res.ok || !json.ok || !json.hash) {
      // Turned away before the relay saw it (its own answers always carry a code): nothing went out.
      const turnedAway = !json.code && res.status >= 400 && res.status < 500;
      throw new RelayError(json.error ?? 'The relay could not submit this payment.', json.code ?? (turnedAway ? 'refused' : 'error'));
    }
    return { hash: json.hash, memoTicket: json.memoTicket };
  },
};

/** The relay's memo-board post for a payment that landed, tried again while the board can't see the payment yet (web relayMemo). */
export async function postMemo(relay: RelayServer, body: { chainId: number; paymentCommitment: Hex; memo: Hex; ticket?: string }, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await relay.post({ action: 'memo', ...body });
    } catch (e) {
      if (!(e instanceof RelayError && e.code === 'not_seen') || attempt >= 5) throw e;
      // Retry only explicit not_seen responses. Keep the 12 s horizon.
      await sleep([250, 1_250, 3_500, 7_000][attempt - 1]);
    }
  }
}

export type SpendDeps = {
  store: NoteStore;
  keys: RecoveryKeys;
  relay?: RelayServer;
  backup?: BackupServer;
  client?: PublicClient;
  engine?: SpendEngine;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * Relay answers that don't prove nothing went out: the answer was lost, the
 * network call failed after sending, or the relay broke midway. The notes saved
 * for the payment stay, since it may still land (the web keeps the same set).
 */
const MAYBE_SENT = new Set(['maybe_sent', 'rpc', 'network', 'error', 'internal', 'in_flight']);

/** True when a failed post may still have sent the payment. */
export function maybeSent(e: unknown): boolean {
  return !(e instanceof RelayError) || MAYBE_SENT.has(e.code);
}

/** The relay's words for a balance already taken, or a note already made: by an earlier try of this same payment, or by another one. */
const TAKEN = new Set(['AlreadySpent', 'DuplicateCommitment']);

/** What the vault's logs show once this very spend lands. */
export const markOf = (body: RelayBody): SpendMark =>
  body.action === 'transfer' ? { nullifier: body.nullifier, notes: body.commitments } : { nullifier: body.nullifier, to: body.to };

/**
 * Posts a spend, and finds out what became of it when the answer is lost: the
 * vault's logs are watched for a while, and a spend that landed carries on as if
 * the relay had answered. MaybeSent when nothing shows it yet; a plain refusal
 * only when nothing went out.
 */
export async function postAndFind(relay: RelayServer, body: Record<string, unknown>, p: { client: PublicClient; net: MoneyNetwork; mark: SpendMark; sleep?: SpendDeps['sleep'] }): Promise<RelayReply> {
  // Asked beside the post, never before it: where to look if the answer doesn't come.
  const tip = blockNow(p.client);
  try {
    return await relay.post(body);
  } catch (e) {
    const taken = e instanceof RelayError && TAKEN.has(e.code);
    if (!taken && !maybeSent(e)) throw e;
    const got = await findLanded(p.client, p.net, p.mark, await tip, { sleep: p.sleep, ...(taken ? { looks: 2 } : {}) });
    if (got === 'elsewhere') throw new RelayError('This balance was already spent, so nothing was sent.', 'AlreadySpent');
    if (got) return { hash: got.hash };
    throw taken ? e : new MaybeSent();
  }
}

/**
 * Posts a spend of the vault (postAndFind). When the relay refuses outright,
 * nothing was sent, so the notes this try saved leave the phone again; when it
 * may have sent, they stay. Pass only what this try added (saveFirst and
 * addFresh return it), so a retry never takes away a note an earlier try that
 * landed is counting on.
 */
export async function postOrUndo(relay: RelayServer, body: RelayBody, deps: SpendDeps, saved: PhoneNote[], at: { client: PublicClient; net: MoneyNetwork }): Promise<RelayReply> {
  try {
    return await postAndFind(relay, body, { ...at, mark: markOf(body), sleep: deps.sleep });
  } catch (e) {
    if (!maybeSent(e)) for (const n of saved) await deps.store.remove(n.id).catch(() => undefined);
    throw e;
  }
}

/** Adds the notes the phone doesn't hold yet and returns just those. */
export async function addFresh(store: NoteStore, notes: PhoneNote[]): Promise<PhoneNote[]> {
  if (!notes.length) return [];
  const held = new Set((await store.list()).map(noteKey));
  const fresh = notes.filter((n) => !held.has(noteKey(n)));
  if (fresh.length) await store.add(fresh);
  return fresh;
}

/**
 * Saves notes a spend makes before anything is sent: sealed on the phone, then
 * in the backup. If the backup refuses, nothing is sent. Returns the notes this
 * call added, the only ones a refusal may take away again.
 */
export async function saveFirst(deps: SpendDeps, notes: PhoneNote[]): Promise<PhoneNote[]> {
  const fresh = await addFresh(deps.store, notes);
  if (!notes.length) return fresh;
  try {
    await addNotesToBackup(deps.keys, notes, deps.backup);
  } catch (e) {
    for (const n of fresh) await deps.store.remove(n.id);
    throw e;
  }
  return fresh;
}

export async function waitLanded(client: PublicClient, hash: Hex, what: string, sleep?: SpendDeps['sleep']) {
  const receipt = await receiptOf(client, hash, { sleep });
  if (receipt.status !== 'success') throw new SpendRefused(`The ${what} reverted on the network. Nothing moved.`);
}

export function mustSend() {
  if (!MONEY_SEND_LIVE) throw new SpendRefused('Sending is switched off in this build. Everything up to the send was checked.');
}

/**
 * Sends a planned payment: save the change and the payment's own record first,
 * the relay sends the transfer, then the sealed message goes on the memo board
 * so the payee finds it with their Gloam address.
 *
 * That message is the payee's only way to the money. It is kept with the record
 * before anything is sent and leaves it only once the board took it, so a lost
 * answer, or the app closing between the two, never strands a payment that
 * landed: finishSends posts it later.
 */
export async function executeSend(plan: SendPlan, deps: SpendDeps): Promise<{ hash: Hex }> {
  mustSend();
  if (!plan.dryRun.ok) throw new SpendRefused(plan.dryRun.detail ?? 'The payment would fail.');
  const relay = deps.relay ?? relayServer;
  const client = deps.client ?? clientFor(plan.net);
  const memo = plan.proof.memo;
  const pending = plan.change ? [{ ...plan.change, sweepPending: true }] : [];
  const added = await saveFirst(deps, pending);
  // The payment is kept on the phone before anything is sent, so neither a link nor the payee's message is ever lost.
  const record: PhoneNote = plan.link
    ? linkRecord(plan)
    : {
        ...sentRecord('pay', plan.net, plan.token, plan.amountWei, plan.payee.label.startsWith('@') ? plan.payee.label : plan.payee.tag, null, plan.proof.paymentCommitment, Date.now(), plan.proof.payment),
        sweepPending: true,
        ...(memo ? { memoOwed: { memo } } : {}),
      };
  try {
    added.push(...(await addFresh(deps.store, [record])));
  } catch (e) {
    for (const n of added) await deps.store.remove(n.id).catch(() => undefined);
    throw e;
  }
  const reply = await postOrUndo(relay, plan.proof.relay, deps, added, { client, net: plan.net });
  const owed = memo ? { memoOwed: { memo, ...(reply.memoTicket ? { ticket: reply.memoTicket } : {}) } } : {};
  // From here it is sent: a mark this phone can't write is written by the next refresh, and never makes the payment look failed.
  const mark = (n: PhoneNote, patch: Partial<PhoneNote>) => markNote(deps.store, n, patch).catch(() => undefined);
  await mark(record, { txHash: reply.hash, ...(plan.link ? {} : owed) });
  try {
    await waitLanded(client, reply.hash, 'payment', deps.sleep);
  } catch (e) {
    if (e instanceof SpendRefused && !plan.link) await mark(record, { sendFailed: true });
    throw e;
  }
  if (plan.change) await mark(plan.change, { sweepPending: false, txHash: reply.hash });
  await mark(plan.spends, { status: 'recovered' });
  if (!plan.link) await mark(record, { sweepPending: false, sendFailed: undefined });
  if (memo) {
    // The payment already landed. A message that doesn't get through stays with the record, and finishSends tries again.
    const told = await postMemo(relay, { chainId: plan.net.chainId, paymentCommitment: plan.proof.paymentCommitment, memo, ...(reply.memoTicket ? { ticket: reply.memoTicket } : {}) }, deps.sleep).then(
      () => true,
      (e) => memoThere(e),
    );
    if (told) await mark(record, { memoOwed: undefined });
  }
  return { hash: reply.hash };
}

/** The relay says the board already has this payment's message. */
const memoThere = (e: unknown) => e instanceof RelayError && e.code === 'memo_sent';

/** How long a payment that never showed in the vault is still looked for. Its proof doesn't expire, but no one is sending it any more. */
const OWED_FOR_MS = 14 * 24 * 60 * 60_000;
/** A message is tried again after 1, 2, 4… minutes, never more than hours apart. */
const owedAgainMs = (tries: number) => Math.min(6 * 60, 2 ** Math.max(0, tries - 1)) * 60_000;

/**
 * Finishes payments this phone sent whose answer was lost, or whose message to
 * the payee didn't get through: one the vault shows is marked sent and its
 * message posted; one it never showed in two weeks is let go. It never sends
 * money: the payment's own proof is not kept. Returns how many it finished.
 */
export async function finishSends(deps: Pick<SpendDeps, 'store' | 'relay' | 'client' | 'sleep'> & { networks?: MoneyNetwork[]; now?: () => number }): Promise<number> {
  if (!MONEY_SEND_LIVE) return 0;
  const relay = deps.relay ?? relayServer;
  const now = deps.now ?? Date.now;
  let done = 0;
  for (const n of (await deps.store.list()).filter((x) => x.sent && !x.link && (x.memoOwed || x.sweepPending))) {
    const net = networkOfNote(n, deps.networks);
    if (!net) continue;
    try {
      if (n.sweepPending) {
        const client = deps.client ?? clientFor(net);
        const seen = await client.readContract({ address: net.pool, abi: seenAbi, functionName: 'commitmentSeen', args: [n.commitment as Hex] });
        if (!seen) {
          if (now() - n.createdAt > OWED_FOR_MS) await deps.store.remove(n.id);
          continue;
        }
        await deps.store.update(n.id, { sweepPending: false, sendFailed: undefined });
        if (!n.memoOwed) done++;
      }
      const owed = n.memoOwed;
      if (!owed) continue;
      const tries = owed.tries ?? 0;
      if (tries > 0 && now() - (owed.at ?? 0) < owedAgainMs(tries)) continue;
      // Counted before it goes: if this answer is lost too, the next try still waits its turn.
      await deps.store.update(n.id, { memoOwed: { ...owed, tries: tries + 1, at: now() } });
      const told = await postMemo(relay, { chainId: n.chainId, paymentCommitment: n.commitment as Hex, memo: owed.memo, ...(owed.ticket ? { ticket: owed.ticket } : {}) }, deps.sleep).then(
        () => true,
        (e) => memoThere(e),
      );
      if (!told) continue;
      await deps.store.update(n.id, { memoOwed: undefined });
      done++;
    } catch {
      // Left for the next pass.
    }
  }
  return done;
}

// ---------------------------------------------------------------- cash out

export type CashOutPlan = {
  net: MoneyNetwork;
  token: MoneyToken;
  amountWei: bigint;
  to: Address;
  spends: PhoneNote;
  fee: { bps: number; fee: bigint; receives: bigint };
  /**
   * "whole": the note is exactly the amount, so the unshield is proved now.
   * "split": the amount is set aside first as its own note (a private send to
   * this account), and the unshield of that piece is proved once it lands.
   */
  mode: 'whole' | 'split';
  unshield: EngineAnswer['proveCashOut'] | null;
  split: { proof: EngineAnswer['proveSend']; piece: PhoneNote; change: PhoneNote | null } | null;
  dryRun: DryRun;
  /** To another chain: Relay's order, whose deposit address is `to` (./crossChain). */
  crossChain?: CrossChainQuote;
  /** The start of a buy on another network: the bridge's order, whose one-time address is `to` (./farBuyPlan). */
  trip?: { id: string; /** The bridge's number, where it isn't the trip's own. */ order?: string; address: string; land: string; symbol: string; got: string; decimals: number; wallet: string };
};

/** The tokens a cash out must never be sent to on this network (the coins Gloam lists there). */
export const tokensOn = (net: MoneyNetwork) => [...net.stables, ...net.priced].map((t) => t.address).filter((a) => a !== '0x0000000000000000000000000000000000000000');

/** The SDK's words (constants.ts on main, cashOutTargetProblem). */
export const CASH_OUT_TO_VAULT = 'That address is the vault itself. Cash out to a wallet you control.';
export const CASH_OUT_TO_ROUTER = "That address is Gloam's swap router, not a wallet. Money sent there goes to the treasury. Cash out to a wallet you control.";
export const CASH_OUT_TO_STAGE =
  'That address is GloamProofStage, which passes on any call for anyone: money sent there can be taken by whoever calls next. Cash out to a wallet you control.';

/**
 * A cash-out address that is one of Gloam's own contracts on this network, which
 * the engine's SDK (from before the move) doesn't know: either vault, the move
 * router, the newer swap routers and GloamProofStage. The engine checks the rest.
 */
export function gloamContractProblem(net: MoneyNetwork, to: string): string | null {
  const t = to.trim().toLowerCase();
  const { vaults, routers, stage } = gloamContractsOn(net);
  if (vaults.some((a) => a.toLowerCase() === t)) return CASH_OUT_TO_VAULT;
  if (stage.toLowerCase() === t) return CASH_OUT_TO_STAGE;
  if (routers.some((a) => a.toLowerCase() === t)) return CASH_OUT_TO_ROUTER;
  return null;
}

export async function planCashOut(p: {
  notes: PhoneNote[];
  net: MoneyNetwork;
  token: MoneyToken;
  amountWei: bigint;
  to: string;
  owner: Address;
  engine: SpendEngine;
  client?: PublicClient;
  spent?: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>>;
  now?: number;
}): Promise<CashOutPlan> {
  mustProveOnPhone(p.net);
  const extra = { tokens: tokensOn(p.net), payMemo: p.net.memo?.address ?? null };
  const target = p.to.trim();
  if (!isAddress(target)) throw new SpendRefused(HEX_ADDRESS.test(target) ? "That address doesn't check out. Copy it again." : 'Paste the wallet address to cash out to. It starts with 0x.');
  const ours = gloamContractProblem(p.net, target);
  if (ours) throw new SpendRefused(ours);
  const problem = (await p.engine.cashOutCheck(poolOf(p.net), target, extra)).problem;
  if (problem) throw new SpendRefused(problem);
  const to = getAddress(target);
  const spends = await pickNote(p.notes, p.net, p.token, p.amountWei, p.spent);
  const client = p.client ?? clientFor(p.net);
  const now = p.now ?? Date.now();
  if (BigInt(spends.amountWei) === p.amountWei && !spends.fundsProofAt) {
    const unshield = await p.engine.proveCashOut(poolOf(p.net), spendNoteOf(spends), to, extra);
    const fee = { bps: unshield.fee.bps, fee: BigInt(unshield.fee.fee), receives: BigInt(unshield.fee.receives) };
    return { net: p.net, token: p.token, amountWei: p.amountWei, to, spends, fee, mode: 'whole', unshield, split: null, dryRun: await checkSpend(client, p.net.pool, unshield.relay.root) };
  }
  const [bps, proof] = await Promise.all([
    readFeeBps(client, p.net.pool),
    p.engine.proveSend(poolOf(p.net), 'self', spendNoteOf(spends), { amountPayWei: p.amountWei }),
  ]);
  const fee = cashOutFeeOf(p.amountWei, bps);
  const piece = keepNote(proof.payment, p.net, `cut-${now}`, p.owner, now);
  const change = BigInt(proof.change.amountWei) > 0n ? keepNote(proof.change, p.net, `chg-${now}`, p.owner, now) : null;
  return {
    net: p.net,
    token: p.token,
    amountWei: p.amountWei,
    to,
    spends,
    fee: { bps, fee, receives: p.amountWei - fee },
    mode: 'split',
    unshield: null,
    split: { proof, piece, change },
    dryRun: await checkSpend(client, p.net.pool, proof.relay.root),
  };
}

/**
 * A cash out that lands on another chain (./crossChain): the vault's fee is
 * read first, gloam.trade prices exactly what the vault will pay Relay, and the
 * cash out is planned to Relay's one-time deposit address. The quote is checked
 * against the ask before the proof, and against the plan after it.
 */
export async function planCrossChainCashOut(p: {
  notes: PhoneNote[];
  net: MoneyNetwork;
  token: MoneyToken;
  amountWei: bigint;
  destination: string;
  recipient: string;
  owner: Address;
  engine: SpendEngine;
  client?: PublicClient;
}): Promise<CashOutPlan> {
  mustProveOnPhone(p.net);
  const dest = crossChainDestination(p.destination);
  const source = crossChainSource(p.net.chainId, p.token.address);
  if (!dest || !source || dest.chainId === p.net.chainId) throw new SpendRefused(`${p.token.symbol} on ${p.net.name} can't go to another chain.`);
  const recipient = p.recipient.trim();
  if (!validCrossChainRecipient(dest, recipient)) {
    throw new SpendRefused(dest.kind === 'svm' ? "That isn't a Solana address. Check it and paste it again." : `Paste a 0x address to receive it on ${dest.chain}.`);
  }
  const client = p.client ?? clientFor(p.net);
  const bps = await readFeeBps(client, p.net.pool);
  const amount = cashOutNet(p.amountWei, bps);
  const tooMuch = crossChainAmountProblem(amount, source.decimals);
  if (tooMuch) throw new SpendRefused(tooMuch);
  const quote = await requestCrossChainQuote({ networkKey: source.networkKey, asset: source.address, amount, destination: dest.id, recipient, refundTo: p.owner });
  const ask = { chainId: p.net.chainId, asset: source.address, gross: p.amountWei, destinationId: dest.id, recipient, refundTo: p.owner };
  const before = crossChainProblem(quote, { ...ask, feeBps: bps, to: quote.depositAddress });
  if (before) throw new SpendRefused(before);
  const plan = await planCashOut({ notes: p.notes, net: p.net, token: p.token, amountWei: p.amountWei, to: quote.depositAddress, owner: p.owner, engine: p.engine, client });
  // The plan's own fee and address: the proof pays exactly Relay's order, or nothing goes.
  const after = crossChainProblem(quote, { ...ask, feeBps: plan.fee.bps, to: plan.to });
  if (after) throw new SpendRefused(after);
  return { ...plan, crossChain: quote };
}

/** gloam.trade's screening for a cash out (lib/screeningClient): the address it goes to, and the wallet. */
async function screenCashOut(plan: CashOutPlan, owner: Address) {
  const res = await timedFetch(`${GLOAM_ORIGIN}/api/screen`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ addresses: [plan.to, owner], chainId: plan.net.chainId, asset: plan.token.address, flow: 'cashout' }),
  }).catch(() => {
    throw new SpendRefused("Couldn't check the address, so nothing was sent. Check your connection and try again.");
  });
  const verdict = res.json as { allowed?: boolean; message?: string } | null;
  if (verdict?.allowed === false) throw new SpendRefused(verdict.message ?? "This cash out can't go to that address.");
}

export async function executeCashOut(plan: CashOutPlan, owner: Address, deps: SpendDeps): Promise<{ hash: Hex; id: string }> {
  mustSend();
  if (!plan.dryRun.ok) throw new SpendRefused(plan.dryRun.detail ?? 'The cash out would fail.');
  const order = plan.crossChain;
  const orderProblem = () =>
    order
      ? crossChainProblem(order, { chainId: plan.net.chainId, asset: order.asset, gross: plan.amountWei, feeBps: plan.fee.bps, to: plan.to, destinationId: order.destination.id, recipient: order.recipient, refundTo: owner })
      : null;
  const stale = orderProblem();
  if (stale) throw new SpendRefused(stale);
  await screenCashOut(plan, owner);
  const relay = deps.relay ?? relayServer;
  const client = deps.client ?? clientFor(plan.net);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let unshield = plan.unshield;
  let spent: PhoneNote = plan.spends;
  if (plan.split) {
    const { proof, piece, change } = plan.split;
    // Both new notes are this account's: saved before the relay gets the split.
    const pending = [{ ...piece, sweepPending: true }, ...(change ? [{ ...change, sweepPending: true }] : [])];
    const added = await saveFirst(deps, pending);
    const reply = await postOrUndo(relay, proof.relay, deps, added, { client, net: plan.net });
    await waitLanded(client, reply.hash, 'split', sleep);
    await markNote(deps.store, plan.spends, { status: 'recovered' });
    if (change) await deps.store.update(change.id, { sweepPending: false, txHash: reply.hash });
    await deps.store.update(piece.id, { sweepPending: false, txHash: reply.hash });
    const engine = deps.engine;
    if (!engine) throw new SpendRefused('The amount is set aside privately. Finish the cash out from your balance.');
    // The piece is a leaf once the tree shows it; the unshield proves over its path.
    for (let i = 0; i < 8 && !(await engine.leafOf(poolOf(plan.net), piece.commitment)).found; i++) await sleep(2_000);
    unshield = await engine.proveCashOut(poolOf(plan.net), spendNoteOf(piece), plan.to, { tokens: tokensOn(plan.net), payMemo: plan.net.memo?.address ?? null });
    spent = piece;
    // The split can take a while: Relay's order must still have hours left before the unshield goes.
    if (orderProblem()) throw new SpendRefused("The amount is set aside privately, but the price for the other chain ran out. Cash it out again from your balance.");
  }
  if (!unshield) throw new SpendRefused('The cash out has no proof.');
  const reply = await postAndFind(relay, unshield.relay, { client, net: plan.net, mark: markOf(unshield.relay), sleep });
  await waitLanded(client, reply.hash, 'cash out', sleep);
  await markNote(deps.store, spent, { status: 'recovered' }).catch(() => undefined);
  const record = cashOutRecord(plan, reply.hash);
  await deps.store.add([record]).catch(() => 0);
  return { hash: reply.hash, id: record.id };
}

// ---------------------------------------------------------------- securing a received payment

export type SecurePlan = { net: MoneyNetwork; received: PhoneNote; proof: EngineAnswer['proveSend']; fresh: PhoneNote; dryRun: DryRun };

/**
 * Moves a received payment into a fresh note only this account knows (web
 * secureClaim, SDK sweepReceivedNote): all of it, zero change. Until it lands
 * the payer could still spend it back.
 */
export async function planSecure(p: { received: PhoneNote; net: MoneyNetwork; owner: Address; engine: SpendEngine; client?: PublicClient; now?: number }): Promise<SecurePlan> {
  mustProveOnPhone(p.net);
  const proof = await p.engine.proveSend(poolOf(p.net), 'sweep', spendNoteOf(p.received));
  const now = p.now ?? Date.now();
  const fresh = keepNote(proof.payment, p.net, `swp-${now}`, p.owner, now, p.received.note ? { note: p.received.note } : {});
  const client = p.client ?? clientFor(p.net);
  return { net: p.net, received: p.received, proof, fresh, dryRun: await checkSpend(client, p.net.pool, proof.relay.root) };
}

export async function executeSecure(plan: SecurePlan, deps: SpendDeps): Promise<{ hash: Hex }> {
  mustSend();
  if (!plan.dryRun.ok) throw new SpendRefused(plan.dryRun.detail ?? 'Securing it would fail.');
  const relay = deps.relay ?? relayServer;
  const client = deps.client ?? clientFor(plan.net);
  const pending = [{ ...plan.fresh, sweepPending: true }];
  const added = await saveFirst(deps, pending);
  const reply = await postOrUndo(relay, plan.proof.relay, deps, added, { client, net: plan.net });
  await waitLanded(client, reply.hash, 'move', deps.sleep);
  await deps.store.update(plan.fresh.id, { sweepPending: false, txHash: reply.hash });
  await markNote(deps.store, plan.received, { status: 'recovered', secured: true });
  return { hash: reply.hash };
}

/**
 * Secures every received payment still waiting (web auto-receive): one at a
 * time, skipping any the vault already shows spent (secured elsewhere, or taken
 * back by the payer). Only with sending on. Returns how many moved.
 *
 * Each is secured inside the vault it landed in: a post-quantum move in a new
 * vault, a Groth16 one in an old vault.
 */
export async function secureReceived(notes: PhoneNote[], owner: Address, deps: SpendDeps & { engine: SpendEngine; networks?: MoneyNetwork[] }): Promise<number> {
  if (!MONEY_SEND_LIVE) return 0;
  let moved = 0;
  for (const received of notes.filter((n) => needsSecuring(n) && !n.sweepPending)) {
    const net = networkOfNote(received, deps.networks);
    if (!net || !provesOnPhone(net)) continue;
    try {
      if ((await spentOnChain(net, [received])).has(received.id)) continue;
      const plan = await planSecure({ received, net, owner, engine: deps.engine, client: deps.client });
      if (!plan.dryRun.ok) continue;
      await executeSecure(plan, deps);
      moved++;
    } catch {
      // Left for the next pass.
    }
  }
  return moved;
}

/**
 * Moves a note whose proofs went public (a swap or name claim that reverted, or
 * showed nothing for an hour) to a fresh note only this account knows (web
 * claimSweep moveRevertedNotes), which ends those proofs. True only when this
 * move landed: a note already spent may have been spent by the swap or claim
 * itself, landing late.
 */
export async function retireNote(note: PhoneNote, net: MoneyNetwork, owner: Address, deps: SpendDeps): Promise<boolean> {
  if (!deps.engine || !provesOnPhone(net)) return false;
  if ((await spentOnChain(net, [note])).has(note.id)) return false;
  const secure = await planSecure({ received: note, net, owner, engine: deps.engine, client: deps.client });
  if (!secure.dryRun.ok) return false;
  await executeSecure(secure, deps);
  return true;
}

// ---------------------------------------------------------------- claiming a link someone sent

/** ready: landed and unclaimed. claimed: someone (maybe the sender) already moved it. empty: not in the vault yet. unknown: the vault couldn't be read. */
export type ClaimState = 'ready' | 'claimed' | 'empty' | 'unknown';

/** What a claim link says by itself, before the vault is asked about it. */
export type OpenedLink = {
  net: MoneyNetwork;
  /** The coin, when the app lists it on that network. */
  token: MoneyToken | null;
  amountWei: bigint;
  note?: string;
  /** The link's payment as a note this phone could secure. */
  received: PhoneNote;
  /** False when the phone can't make the claim's proof (no vault today): it is claimed on gloam.trade. */
  onPhone: boolean;
};

export type ClaimInfo = OpenedLink & { state: ClaimState };

/** Reads a claim link on the phone alone: which network and coin, how much, and its note. Asks no network anything. */
export async function openClaimLink(text: string, engine: Pick<SpendEngine, 'readClaim'>, now = Date.now()): Promise<OpenedLink> {
  if (!engine.readClaim) throw new SpendRefused('Claiming links is not available in this build.');
  let f: EngineAnswer['readClaim'];
  try {
    f = await engine.readClaim(text);
  } catch (e) {
    throw new SpendRefused(e instanceof Error ? e.message : String(e));
  }
  // The vault the link's payment is in: the new one, or the old one for a link made before the move.
  const net = networkOfNote(f);
  if (!net) throw new SpendRefused("This link is for a network the app doesn't have yet. Open it on gloam.trade.");
  const token = [...net.stables, ...net.priced].find((t) => t.address.toLowerCase() === f.asset.toLowerCase()) ?? null;
  const received: PhoneNote = {
    id: `imp-lnk-${f.commitment.toLowerCase()}`,
    chainId: net.chainId,
    pool: net.pool,
    asset: f.asset,
    amountWei: f.amountWei,
    commitment: f.commitment,
    secret: f.secret,
    nullifier: f.nullifier,
    bound: true,
    scheme: 'poseidon',
    createdAt: now,
    status: 'open',
    source: 'local',
    ...(f.note ? { note: f.note } : {}),
  };
  return { net, token, amountWei: BigInt(f.amountWei), ...(f.note ? { note: f.note } : {}), received, onPhone: provesOnPhone(net) };
}

/** Where an opened link stands in its vault. A read that fails says unknown, never that a link is good or dead. */
export async function claimStateOf(link: OpenedLink, client?: PublicClient): Promise<ClaimState> {
  const c = client ?? clientFor(link.net);
  const usage = await checkUsage(link.received, link.net.pool, c);
  return usage === 'claimed' ? 'claimed' : usage === 'open' ? 'ready' : usage === 'pending' ? 'empty' : 'unknown';
}

/** Claims a link: all of it to a fresh note only this account knows (the same move as securing a received payment). */
export async function planClaim(info: ClaimInfo, owner: Address, engine: SpendEngine, client?: PublicClient, now?: number): Promise<SecurePlan> {
  if (info.state === 'claimed') throw new SpendRefused('This link was already claimed.');
  if (info.state === 'empty') throw new SpendRefused("This payment hasn't landed yet. Try again in a minute.");
  mustProveOnPhone(info.net);
  return planSecure({ received: { ...info.received, from: owner }, net: info.net, owner, engine, client, now });
}

// ---------------------------------------------------------------- a link this phone sent: claimed yet, and taking it back

export type SentLinkState = Usage;

export type SentLink = { note: PhoneNote; net: MoneyNetwork; url: string; state: SentLinkState };

/**
 * Where a claim link this phone sent stands: open (landed, nobody claimed it),
 * claimed (someone moved it), taken (this phone took it back), or pending (not
 * landed yet). Read from the vault, read only.
 */
export async function sentLinkState(note: PhoneNote, client?: PublicClient): Promise<SentLink | null> {
  if (!note.link || !note.id.startsWith('pay-')) return null;
  const net = networkOfNote(note);
  if (!net) return null;
  const state = await checkUsage(note, net.pool, client ?? clientFor(net));
  return { note, net, url: note.link, state };
}

/**
 * A claim link another device sent (the backup's links), opened as this phone's
 * own record of it: the payment's note under a pay- id with its link, so it can
 * be checked and taken back like one this phone sent. Taking it back keeps that
 * record here, marked taken. Null for a locked link (it needs its phrase), a
 * payment to a Gloam address, or a code that doesn't open to the record.
 */
export async function linkNoteFromCode(
  r: { code: string; chainId: number; amountWei: string; createdAt: number },
  owner: Address,
  engine: SpendEngine,
): Promise<PhoneNote | null> {
  if (!r.code.startsWith('gloam1.') || !engine.readClaim) return null;
  const f = await engine.readClaim(r.code).catch(() => null);
  if (!f || f.chainId !== r.chainId || f.amountWei !== r.amountWei) return null;
  const net = networkOfNote(f);
  if (!net) return null;
  return {
    id: `pay-${r.createdAt}`,
    chainId: net.chainId,
    pool: net.pool,
    asset: f.asset,
    amountWei: f.amountWei,
    commitment: f.commitment,
    secret: f.secret,
    nullifier: f.nullifier,
    bound: true,
    scheme: 'poseidon',
    from: owner,
    createdAt: r.createdAt,
    status: 'open',
    source: 'local',
    sent: { kind: 'out', to: 'Claim link' },
    link: claimUrl(r.code),
    ...(f.note ? { note: f.note } : {}),
  };
}

/** Takes back a link nobody claimed: all of it to a fresh note only this account knows (the same move as claiming it). */
export async function planTakeBack(link: SentLink, owner: Address, engine: SpendEngine, client?: PublicClient, now?: number): Promise<SecurePlan> {
  if (link.state === 'claimed') throw new SpendRefused('Someone already claimed this link.');
  if (link.state === 'taken') throw new SpendRefused('You already took this link back.');
  if (link.state === 'pending') throw new SpendRefused("This link's payment hasn't landed yet. Try again in a minute.");
  if (link.state !== 'open') throw new SpendRefused('Check the link status before taking it back.');
  mustProveOnPhone(link.net);
  return planSecure({ received: link.note, net: link.net, owner, engine, client, now });
}

// ---------------------------------------------------------------- payment requests (web lib/paymentRequest)

/** The short request link for a body: gloam.trade/r#<body>. */
export const requestUrl = (body: string) => `${GLOAM_ORIGIN.replace(/\/+$/, '')}/r#${body}`;

/** Every coin the app lists, with its decimals, so a request's amount reads back exactly. */
export const knownTokens = () => MONEY_NETWORKS.flatMap((n) => [...n.stables, ...n.priced].map((t) => ({ chainId: n.chainId, asset: t.address, decimals: t.decimals })));

/** A request link for this account's Gloam address: the coin on a network, and an amount when one is set. */
export async function makeRequestLink(p: { to: string; net: MoneyNetwork; token: MoneyToken; amount?: string; note?: string }, engine: SpendEngine): Promise<string> {
  if (!engine.requestLink) throw new SpendRefused('Requests are not available in this build.');
  if (!tagPoint(p.to) && !isPqTag(p.to)) throw new SpendRefused('Your private address is still opening.');
  const amount = p.amount && Number(p.amount) > 0 ? p.amount : undefined;
  // The SDK's compact request format carries a P-256 key, not an ML-KEM key.
  // Use the web's existing fragment format without downgrading the recipient.
  if (isPqTag(p.to)) {
    const fragment = new URLSearchParams({ to: p.to, chain: p.net.key, asset: p.token.address });
    if (amount) fragment.set('amount', amount);
    if (p.note) fragment.set('note', p.note.slice(0, 280));
    return `${GLOAM_ORIGIN}/app/vault?tab=move&mode=pay#${fragment}`;
  }
  const { body } = await engine.requestLink({ to: p.to, chainId: p.net.chainId, asset: p.token.address, decimals: p.token.decimals, ...(amount ? { amount } : {}), ...(p.note ? { note: p.note } : {}) });
  return requestUrl(body);
}

export type PaymentRequestInfo = {
  /** The Gloam address to pay. */
  to: string;
  net: MoneyNetwork;
  token: MoneyToken;
  /** The amount asked for, when the request names one. */
  amountWei: bigint | null;
  amount?: string;
  note?: string;
};

/** A pasted request link read back for Send: who, which coin on which network, and how much. */
export async function readRequestLink(text: string, engine: SpendEngine): Promise<PaymentRequestInfo> {
  if (!engine.readRequest) throw new SpendRefused('Requests are not available in this build.');
  let r: EngineAnswer['readRequest'];
  try {
    const long = text.match(/https:\/\/(?:www\.)?gloam\.trade\/app\/vault\?[^\s]+/i)?.[0];
    if (long) {
      const url = new URL(long);
      const fragment = new URLSearchParams(url.hash.slice(1));
      const net = MONEY_NETWORKS.find((n) => n.key === fragment.get('chain'));
      if (!net || !fragment.get('to') || !fragment.get('asset')) throw new Error('This request link is cut off or damaged.');
      r = { to: fragment.get('to')!, chainId: net.chainId, asset: fragment.get('asset')! as Hex,
        ...(fragment.has('amount') ? { amount: fragment.get('amount')! } : {}),
        ...(fragment.has('note') ? { note: fragment.get('note')!.slice(0, 280) } : {}) };
    } else {
      r = await engine.readRequest(text, knownTokens());
    }
  } catch (e) {
    throw new SpendRefused(e instanceof Error ? e.message : String(e));
  }
  if (!tagPoint(r.to) && !isPqTag(r.to)) throw new SpendRefused('This request asks to be paid to a wallet address. Use Cash out for that.');
  const net = moneyNetwork(r.chainId);
  if (!net) throw new SpendRefused("This request is for a network the app doesn't have yet. Pay it on gloam.trade.");
  const token = [...net.stables, ...net.priced].find((t) => t.address.toLowerCase() === r.asset.toLowerCase());
  if (!token) throw new SpendRefused("This request asks for a coin the app doesn't list. Pay it on gloam.trade.");
  let amountWei: bigint | null = null;
  if (r.amount) {
    try {
      amountWei = parseUnits(r.amount, token.decimals);
    } catch {
      amountWei = null;
    }
  }
  return { to: r.to, net, token, amountWei, ...(r.amount ? { amount: r.amount } : {}), ...(r.note ? { note: r.note } : {}) };
}
