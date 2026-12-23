/**
 * What became of something sent. An answer can be lost on its way back (the
 * phone went to the background, the connection dropped, the relay ran out of
 * time) after the payment went out. That is never shown as a failure to try
 * again: the vault's own logs say whether it landed, and until they do it is
 * "not confirmed", with nothing to slide a second time.
 */
import type { Hex, PublicClient } from 'viem';

import type { MoneyNetwork } from './config';
import { spendIn, type VaultSpend } from './vaultState';

/** It went out, or may have, and nothing yet says how it ended. The words are for the person. */
export class MaybeSent extends Error {
  constructor(message = "The answer didn't come back, so this may still go through. Check your balance in a few minutes before you send again.") {
    super(message);
    this.name = 'MaybeSent';
  }
}

/** A failure that is no proof nothing went out: no second slide, only "not confirmed yet". */
export const notConfirmed = (e: unknown): boolean => e instanceof Error && (e.name === 'MaybeSent' || e.name === 'GasMaybeSent');

type Sleep = (ms: number) => Promise<unknown>;
const pause: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const RECEIPT_MS = 180_000;

/**
 * The receipt of a transaction that was sent. The wait runs out at once when the
 * app comes back from a while in the background, so the network is asked again
 * before it is called unconfirmed (MaybeSent, never a plain failure).
 */
export async function receiptOf(client: PublicClient, hash: Hex, opts: { sleep?: Sleep; timeout?: number } = {}) {
  const { sleep = pause, timeout = RECEIPT_MS } = opts;
  try {
    return await client.waitForTransactionReceipt({ hash, timeout });
  } catch {
    for (let i = 0; i < 4; i++) {
      if (i > 0) await sleep(2_000);
      const got = await (async () => client.getTransactionReceipt({ hash }))().catch(() => null);
      if (got) return got;
    }
    throw new MaybeSent("It was sent, but the network hasn't confirmed it yet. Check your balance in a few minutes before you send again.");
  }
}

/** How a payment is known in the vault's logs: the balance it spends, and what the same transaction must also show. */
export type SpendMark = { nullifier: string; /** one of the notes it makes */ notes?: readonly string[]; /** the address it pays */ to?: string };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isMine = (s: VaultSpend, m: SpendMark) => (m.notes ? m.notes.some((n) => s.notes.some((x) => same(x, n))) : true) && (m.to ? s.to !== null && same(s.to, m.to) : true);

/** The block a post is made at, asked beside it. Null when it can't be read: the search then starts from the head. */
export const blockNow = async (client: PublicClient): Promise<bigint | null> => {
  try {
    return await client.getBlockNumber({ cacheTime: 0 });
  } catch {
    return null;
  }
};

/** Looks this many times, this long apart, and never past this in all. */
const LOOKS = 10;
const LOOK_EVERY_MS = 2_500;
const LOOK_FOR_MS = 45_000;

/**
 * Whether a payment whose answer was lost landed, read from the vault's logs
 * since `from` and picked out on the phone, so no node learns which was ours:
 * its transaction, `elsewhere` when another payment took the same balance (this
 * one never can now), or null when nothing shows it yet.
 */
export async function findLanded(
  client: PublicClient,
  net: MoneyNetwork,
  mark: SpendMark,
  from: bigint | null,
  opts: { sleep?: Sleep; looks?: number; forMs?: number } = {},
): Promise<{ hash: Hex } | 'elsewhere' | null> {
  const { sleep = pause, looks = LOOKS, forMs = LOOK_FOR_MS } = opts;
  let over = false;
  const search = async () => {
    for (let i = 0; i < looks && !over; i++) {
      if (i > 0) await sleep(LOOK_EVERY_MS);
      const spend = await spendIn(client, net, mark.nullifier, from).catch(() => null);
      if (spend) return isMine(spend, mark) ? { hash: spend.hash } : ('elsewhere' as const);
    }
    return null;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), forMs)));
  try {
    return await Promise.race([search(), late]);
  } finally {
    over = true;
    clearTimeout(timer);
  }
}
