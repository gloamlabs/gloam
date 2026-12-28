/**
 * Money in the open at a Solana address: what its token accounts say, read from
 * their bytes. Used by the chains engine (scripts/chains/entry.mjs) for money
 * sent to a private account's own address (from a wallet, an exchange or a
 * bridge that gave it back), and for a bridge's one-time address. The same rules as gloam.trade's lib/solanaRings/bridgeIn
 * (readTokenAccount, arrivalsFrom). Plain TypeScript, no SDK. Checked by
 * scripts/selftest-solana-public.mts.
 */
import { base58 } from '@scure/base';

/** The least of a listed token Gloam's relay will make private (relayPolicy RELAYED_DEPOSIT_MIN): 0.10 of a dollar. */
export const LEAST_PUT_BACK = 100_000n;
/** The same for SOL (relayPolicy RELAYED_DEPOSIT_MIN): 0.001. */
export const LEAST_SOL_PUT_BACK = 1_000_000n;

export type TokenAccount = { mint: string; owner: string; amount: bigint; frozen: boolean };

/** An SPL token account's mint, owner, amount and state, from its bytes. Null when it isn't one. */
export function readTokenAccount(data: Uint8Array): TokenAccount | null {
  if (data.length < 165) return null;
  const state = data[108];
  if (state !== 1 && state !== 2) return null;
  const amount = new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true);
  return { mint: base58.encode(data.slice(0, 32)), owner: base58.encode(data.slice(32, 64)), amount, frozen: state === 2 };
}

/** The accounts among them that hold one token for one owner, most first: never a frozen one, never dust the relay won't move. */
export function tokensAt(list: readonly { account: string; data: TokenAccount | null }[], want: { owner: string; mint: string }): { account: string; amount: bigint }[] {
  return list
    .flatMap(({ account, data }) => (data && data.owner === want.owner && data.mint === want.mint && !data.frozen && data.amount >= LEAST_PUT_BACK ? [{ account, amount: data.amount }] : []))
    .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));
}

/**
 * What waits at a private account's own address to be made private, by listed
 * asset: as much as one go moves, so a second token account of the same coin
 * waits for the next one. Nothing under what the relay pays to move.
 */
export function waitingAt(owner: string, lamports: bigint, list: readonly { account: string; data: TokenAccount | null }[], assets: readonly { id: string; mint: string | null }[]): Record<string, bigint> {
  return Object.fromEntries(assets.map((a) => [a.id, a.mint ? (tokensAt(list, { owner, mint: a.mint })[0]?.amount ?? 0n) : lamports >= LEAST_SOL_PUT_BACK ? lamports : 0n]));
}
