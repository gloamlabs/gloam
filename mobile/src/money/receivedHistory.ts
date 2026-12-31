/**
 * Every payment made to this account's Gloam addresses, for History, from the
 * payment-board messages in gloam.trade's vault copies (./walletActivity): the
 * ones still unspent and the ones spent or secured since, which the backup no
 * longer carries (the web saves spendable notes only).
 *
 * Anyone who knows an address can post to its board, so a message counts only
 * once it checks out, the same way a new payment does (./receiveOpen): it opens
 * with one of this account's receive keys (./incoming), its secret, amount and
 * token open exactly the note it names (the money engine), and the vault holds
 * that note. Nothing here is kept as a note or counted in the balance; that stays
 * with ./incoming and ./receiveOpen.
 */
import type { Coin, Move } from '@/data/mock';

import { usdOf } from './balance';
import { blockClock } from './blockClock';
import { MONEY_NETWORKS, networkOfNote, oldVaultNetwork, type MoneyNetwork } from './config';
import { openerFor, readPackage, type OpenedPackage } from './incoming';
import { groupPaymentMoves } from './paymentHistory';
import type { BackupIdentity, BackupNote } from './recovery';
import { noteKey } from './vault/notes';
import { readVault, vaultClient, vaultHolds } from './vaultState';
import type { BoardMessage } from './walletActivity';

export type ReceivedChecks = {
  /** The money engine: the note a secret, amount and token make. */
  open: (secret: string, amountWei: bigint, asset: string) => Promise<{ commitment: string }>;
  /** Whether a vault held a note by the block its message landed in. */
  seen: (net: MoneyNetwork, commitment: string, block: bigint) => Promise<boolean>;
  /** A block's time (ms) on a network. */
  time: (chainId: number, block: bigint) => Promise<number>;
};

/**
 * The vaults and block times these messages will be checked against, read for
 * every network on the board before any message is opened: whoever runs a node
 * sees the same reads whether or not a message is for this account. Nothing is
 * asked about a message afterwards; what couldn't be read waits for the next scan.
 */
export async function boardChecks(messages: BoardMessage[], nets: MoneyNetwork[] = MONEY_NETWORKS): Promise<Pick<ReceivedChecks, 'seen' | 'time'>> {
  const read = new Set<string>();
  const clocks = new Map<number, (block: bigint) => number | null>();
  const keyOf = (v: MoneyNetwork) => `${v.chainId}:${v.pool.toLowerCase()}`;
  await Promise.all(
    nets.map(async (net) => {
      const last = messages.reduce((m, x) => (x.chainId === net.chainId && x.block > m ? x.block : m), 0n);
      if (last === 0n) return;
      const c = vaultClient(net);
      const old = oldVaultNetwork(net);
      await Promise.all([
        c
          .getBlockNumber()
          .then((head) => blockClock(net, head > last ? head : last))
          .then((at) => clocks.set(net.chainId, at), () => undefined),
        ...[net, ...(old ? [old] : [])].map((v) => readVault(c, v, last).then(() => read.add(keyOf(v)), () => undefined)),
      ]);
    }),
  );
  return {
    seen: async (net, commitment, block) => {
      if (!read.has(keyOf(net))) throw new Error('Could not read the vault');
      return vaultHolds(vaultClient(net), net, commitment, block);
    },
    time: async (chainId, block) => {
      const at = clocks.get(chainId)?.(block);
      if (at == null) throw new Error('No time for this block yet');
      return at;
    },
  };
}

const sameWord = (a: string, b: string) => {
  try {
    return BigInt(a) === BigInt(b);
  } catch {
    return false;
  }
};

type Found = { move: Move; note: BackupNote } | null;
type Verified = { net: MoneyNetwork; pack: OpenedPackage; amount: bigint } | null;
/** What each message came to, per receive key set: opening and checking runs once per message. */
const checked = new Map<string, Found>();
/** The slow half (opening the message, the engine's check), kept once done; the vault and price reads repeat until they answer. */
const verified = new Map<string, Verified>();
/** Moves on at sign out, so a pass still running keeps nothing. */
let epoch = 0;

/** Forget every opened message (sign out). */
export function resetReceived() {
  epoch++;
  checked.clear();
  verified.clear();
}

/**
 * History rows for payments to these receive keys that the phone doesn't list
 * already (`known`: what it shows from its notes, each by its noteKey). Newest first.
 */
export async function receivedMoves(
  messages: BoardMessage[],
  keys: Pick<BackupIdentity, 'privateJwk' | 'mlkemSeed' | 'publicSpkiB64'>[],
  known: Set<string>,
  prices: Record<string, number>,
  coinOf: (symbol: string) => Coin | undefined,
  checks: ReceivedChecks,
  nets: MoneyNetwork[] = MONEY_NETWORKS,
  /** Filled with every payment to this account that checked out, by its noteKey, listed or not (so a caller can drop its own copy). */
  opened?: Set<string>,
): Promise<Move[]> {
  const usable = keys.filter((k) => k?.privateJwk);
  if (!usable.length) return [];
  const scope = usable.map((k) => `${k.publicSpkiB64}${k.mlkemSeed ? '+pq' : ''}`).join('|');
  const found: { move: Move; note: BackupNote }[] = [];
  const run = epoch;
  const open = openerFor(usable);
  let fresh = 0;
  for (const msg of messages) {
    const slot = `${scope}:${msg.chainId}:${msg.commitment}:${msg.text.length}:${msg.block}`;
    let result = checked.get(slot);
    if (result === undefined) {
      let v = verified.get(slot);
      if (v === undefined) {
        // Opening a message is slow, synchronous math, and the first read goes through every message on
        // every network: hand the thread back now and then so the screen keeps answering.
        if (++fresh % 2 === 0) await new Promise((r) => setTimeout(r, 0));
        v = await verify(msg, open, checks, nets).catch(() => undefined);
        if (run !== epoch) return [];
        if (v !== undefined) verified.set(slot, v);
      }
      // a failed read is tried again next time; a message that isn't this account's stays out for good
      if (v === null) checked.set(slot, null);
      if (v) {
        result = await finish(msg, v, prices, coinOf, checks).catch(() => undefined);
        if (run !== epoch) return [];
        if (result !== undefined) checked.set(slot, result);
      }
    }
    if (result) opened?.add(noteKey(result.note));
    if (result && !known.has(noteKey(result.note))) found.push(result);
  }
  const seen = new Set<string>();
  const unique = found.filter((f) => (seen.has(f.move.id) ? false : (seen.add(f.move.id), true)));
  return groupPaymentMoves(
    unique.map((f) => f.move),
    unique.map((f) => f.note),
  ).sort((a, b) => b.at - a.at);
}

/** Whether a message is a payment to these keys that opens exactly the note it names. Null: not ours, for good. */
async function verify(
  msg: BoardMessage,
  open: (sealed: string) => string | null,
  checks: ReceivedChecks,
  nets: MoneyNetwork[],
): Promise<Verified> {
  const opened = open(msg.text.trim());
  const pack = opened ? readPackage(opened) : null;
  if (!pack?.secret) return null;
  if (pack.chainId !== undefined && pack.chainId !== msg.chainId) return null;
  if (!sameWord(pack.commitment, msg.commitment)) return null;
  const net = networkOfNote({ chainId: msg.chainId, pool: pack.pool }, nets);
  if (!net) return null;
  const amount = BigInt(pack.amountWei);
  if (amount <= 0n) return null;
  const made = await checks.open(pack.secret, amount, pack.asset);
  if (!sameWord(made.commitment, msg.commitment)) return null;
  return { net, pack, amount };
}

/** The row for a verified payment, once the vault shows it and it has a price. */
async function finish(
  msg: BoardMessage,
  { net, pack, amount }: NonNullable<Verified>,
  prices: Record<string, number>,
  coinOf: (symbol: string) => Coin | undefined,
  checks: ReceivedChecks,
): Promise<Found> {
  // Ours, but not shown by the vault yet (a lagging node) or not priced yet: asked again next time, never kept as "not ours".
  if (!(await checks.seen(net, msg.commitment, msg.block))) throw new Error('The vault does not show this payment yet');
  const value = usdOf(net, pack.asset, amount, prices);
  if (!value) throw new Error('No price for this payment yet');
  const commitment = msg.commitment.toLowerCase();
  const at = await checks.time(msg.chainId, msg.block);
  const id = `rx-${msg.chainId}-${commitment}`;
  return {
    move: {
      id,
      kind: 'in',
      who: 'Private payment',
      at,
      usd: value.usd,
      coin: coinOf(value.symbol) ?? 'USDC',
      symbol: value.symbol,
      network: net.name,
      ...(pack.note ? { note: pack.note } : {}),
    },
    note: { id, chainId: msg.chainId, pool: net.pool, asset: pack.asset, amountWei: amount.toString(), commitment, secret: '0x', createdAt: at, ...(pack.part ? { part: pack.part } : {}) } as BackupNote,
  };
}
