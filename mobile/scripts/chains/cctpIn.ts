/**
 * The chains engine's part of moving dollars into Starknet
 * (src/money/chains/bringIn.ts says the whole way), as gloam.trade does it
 * (app/src/lib/starknetPrivacy/cctpClient receiveIntoAccount): the account signs
 * two things and nothing else, Gloam's fee to the relay and leave for the pool to
 * take the rest, and Gloam's relay sends them in one transaction with Circle's
 * message, which mints the money first.
 *
 * Sending it twice is harmless: Circle's message is used once. So an answer that
 * got lost is asked again, and the relay then says it already arrived.
 */
import type { Call } from 'starknet';

import { readBurn } from '../../src/money/chains/bringIn';
import { STARKNET_USDC } from '../../src/money/chains/cashOutTo';

export type InDeps = {
  fetcher: typeof fetch;
  origin: string;
  account: string;
  pool: string;
  /** The relay that sends it, checked now, and the most one add may move. */
  relay: () => Promise<{ relayer: string; maxAdd: bigint }>;
  /** The account's signature over these calls, good only for that relay and ten minutes. */
  sign: (calls: Call[]) => Promise<Call>;
  /** The transaction landed. Throws when it reverted or can't be told in time. */
  confirm: (txHash: string) => Promise<unknown>;
};

export type InAsk = { message: string; attestation: string; /** Gloam's fee as the review said it. */ maxFee: bigint };
export type InDone =
  | { state: 'landed'; txHash: string; /** What the pool may take now. */ amount: bigint }
  | { state: 'already'; /** What it put on the account, before any fee. */ minted: bigint }
  | { state: 'expired' }
  | { state: 'fee'; fee: bigint };

const same = (a: unknown, b: string) => {
  try {
    return typeof a === 'string' && BigInt(a) === BigInt(b);
  } catch {
    return false;
  }
};
const u256 = (v: bigint) => [`0x${(v & ((1n << 128n) - 1n)).toString(16)}`, `0x${(v >> 128n).toString(16)}`];

/** What the account signs: Gloam's fee, then leave for the pool to take the rest. */
export const receiveCalls = (p: { relayer: string; pool: string; fee: bigint; rest: bigint }): Call[] => [
  { contractAddress: STARKNET_USDC, entrypoint: 'transfer', calldata: [p.relayer, ...u256(p.fee)] },
  { contractAddress: STARKNET_USDC, entrypoint: 'approve', calldata: [p.pool, ...u256(p.rest)] },
];

export async function bringIn(d: InDeps, ask: InAsk): Promise<InDone> {
  const burn = readBurn(ask.message);
  if (!burn || !same(burn.account, d.account)) throw new Error("That transfer isn't for this account.");
  if (!/^0x([0-9a-fA-F]{2})+$/.test(ask.attestation)) throw new Error("That transfer isn't signed yet.");

  const [info, relay] = await Promise.all([
    d
      .fetcher(`${d.origin}/api/starknet/cctp`, { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<{ on?: unknown; network?: unknown; relayer?: unknown; fee?: unknown }>) : null))
      .catch(() => null),
    d.relay(),
  ]);
  if (!info || info.on !== true || info.network !== 'mainnet' || typeof info.fee !== 'string' || !/^\d{1,9}$/.test(info.fee)) throw new Error('Starknet is paused for a moment. It carries on by itself.');
  if (!same(info.relayer, relay.relayer)) throw new Error("Gloam's relay just changed. It carries on by itself.");
  const fee = BigInt(info.fee);
  if (fee > ask.maxFee) return { state: 'fee', fee };
  const left = burn.minted - fee;
  if (left <= 0n) throw new Error("What arrived is less than Gloam's fee to bring it in.");
  // Never leave for more than one add may move: anything past it stays on the account, to add after.
  const rest = relay.maxAdd > 0n && left > relay.maxAdd ? relay.maxAdd : left;

  const outside = await d.sign(receiveCalls({ relayer: relay.relayer, pool: d.pool, fee, rest }));
  const res = await d.fetcher(`${d.origin}/api/starknet/cctp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      message: ask.message,
      attestation: ask.attestation,
      outside: { contractAddress: outside.contractAddress, entrypoint: outside.entrypoint, calldata: (outside.calldata as (string | bigint)[]).map((x) => `0x${BigInt(x).toString(16)}`) },
    }),
  });
  const out = (await res.json().catch(() => null)) as { ok?: boolean; txHash?: string; error?: { code?: string; message?: string } } | null;
  if (res.ok && out?.ok && typeof out.txHash === 'string') {
    await d.confirm(out.txHash);
    return { state: 'landed', txHash: out.txHash, amount: rest };
  }
  const code = out?.error?.code;
  if (code === 'already_received') return { state: 'already', minted: burn.minted };
  if (code === 'cctp_expired') return { state: 'expired' };
  throw new Error(out?.error?.message ?? "Gloam's relay didn't answer. It carries on by itself.");
}
