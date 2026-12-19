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
import { MONEY_NETWORKS, networkOfNote, type MoneyNetwork } from './config';
import { openWithKeys, readPackage } from './incoming';
import { groupPaymentMoves } from './paymentHistory';
import type { BackupIdentity, BackupNote } from './recovery';
import type { BoardMessage } from './walletActivity';

export type ReceivedChecks = {
  /** The money engine: the note a secret, amount and token make. */
  open: (secret: string, amountWei: bigint, asset: string) => Promise<{ commitment: string }>;
  /** Whether a vault holds a note. */
  seen: (net: MoneyNetwork, commitment: string) => Promise<boolean>;
  /** A block's time (ms) on a network. */
  time: (chainId: number, block: bigint) => Promise<number>;
};

const sameWord = (a: string, b: string) => {
  try {
    return BigInt(a) === BigInt(b);
  } catch {
    return false;
  }
};

type Found = { move: Move; note: BackupNote } | null;
/** What each message came to, per receive key set: opening and checking runs once per message. */
const checked = new Map<string, Found>();

/**
 * History rows for payments to these receive keys that the phone doesn't list
 * already (`known`: commitments it shows from its notes). Newest first.
 */
export async function receivedMoves(
  messages: BoardMessage[],
  keys: Pick<BackupIdentity, 'privateJwk' | 'mlkemSeed' | 'publicSpkiB64'>[],
  known: Set<string>,
  prices: Record<string, number>,
  coinOf: (symbol: string) => Coin | undefined,
  checks: ReceivedChecks,
  nets: MoneyNetwork[] = MONEY_NETWORKS,
): Promise<Move[]> {
  const usable = keys.filter((k) => k?.privateJwk);
  if (!usable.length) return [];
  const scope = usable.map((k) => `${k.publicSpkiB64}${k.mlkemSeed ? '+pq' : ''}`).join('|');
  const found: { move: Move; note: BackupNote }[] = [];
  for (const msg of messages) {
    const slot = `${scope}:${msg.chainId}:${msg.commitment}:${msg.text.length}:${msg.block}`;
    let result = checked.get(slot);
    if (result === undefined) {
      result = await check(msg, usable, prices, coinOf, checks, nets).catch(() => undefined);
      // a failed read is tried again next time; a message that isn't this account's stays out for good
      if (result !== undefined) checked.set(slot, result);
    }
    if (result && !known.has(result.note.commitment.toLowerCase())) found.push(result);
  }
  const seen = new Set<string>();
  const unique = found.filter((f) => (seen.has(f.move.id) ? false : (seen.add(f.move.id), true)));
  return groupPaymentMoves(
    unique.map((f) => f.move),
    unique.map((f) => f.note),
  ).sort((a, b) => b.at - a.at);
}

async function check(
  msg: BoardMessage,
  keys: Pick<BackupIdentity, 'privateJwk' | 'mlkemSeed'>[],
  prices: Record<string, number>,
  coinOf: (symbol: string) => Coin | undefined,
  checks: ReceivedChecks,
  nets: MoneyNetwork[],
): Promise<Found> {
  const opened = openWithKeys(msg.text.trim(), keys);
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
  if (!(await checks.seen(net, msg.commitment))) return null;
  const value = usdOf(net, pack.asset, amount, prices);
  if (!value) return null;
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
