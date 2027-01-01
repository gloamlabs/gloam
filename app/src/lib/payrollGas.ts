/**
 * What a payroll run's gas costs, and how the company pays it (Duke, 1 January 2027:
 * companies pay the gas on their payroll).
 *
 * A run sent by Gloam's relay pays its own gas first: one cash out from the private
 * balance to Gloam's treasury, in the money the run pays in, shown before the run
 * starts. It is public, like any cash out: its amount and the treasury's address, and
 * nothing about who paid it. The relay checks that it landed and then sends the run
 * against what it paid, not against the hourly limit everyone shares
 * (lib/relay/payrollGas). A run sent from the company's own wallet pays its gas there.
 *
 * Shared by the relay and the app: no server-only imports here.
 */
import { TX_ENVELOPE_BYTES, txMaxBytes } from "@gloamtrade/sdk";
import type { Address } from "viem";
import { TREASURY_ADDRESS } from "./buybacks";

/** Where a run's gas is cashed out to. */
export const PAYROLL_GAS_TO: Address = TREASURY_ADDRESS;

/**
 * The relay's own sends before the first person is paid: setting the exact amount
 * aside, and cashing it out.
 */
export const PAYROLL_GAS_MOVES = 2;

/** Room for the network's price to move while a run goes, in percent of the cost. */
export const PAYROLL_GAS_ROOM_PCT = 20n;

/** A post-quantum payment's calldata: a proof of about 152 KB and the call around it. */
const PQ_CALL_BYTES = 152_700;
/** Forwarding a post-quantum payment, its calldata included (DEPLOY-PQ.md: 10.19M to 10.26M; Tempo 11.85M). */
const PQ_SEND_GAS = 10_300_000n;
const PQ_SEND_GAS_TEMPO = 11_900_000n;
/**
 * Writing the part of the proof that doesn't fit one transaction, a byte. Robinhood Chain,
 * read from the relay's own payment 0xf8c27964… on 1 January 2027: 22.6M in all, 12.6M of it
 * to write about 58,000 bytes. Tempo prices new code five times higher (sdk proofStage).
 */
const PQ_WRITE_GAS_PER_BYTE = 222n;
const PQ_WRITE_GAS_PER_BYTE_TEMPO = 1_040n;
/** A payment in a vault with the older proofs. */
const OLD_SEND_GAS = 1_900_000n;

const isTempo = (chainId: number) => chainId === 4217 || chainId === 42431;

/** Gas one of a run's payments uses, about. */
export function payrollSendGas(chainId: number, pq: boolean): bigint {
  if (!pq) return OLD_SEND_GAS;
  const over = Math.max(0, PQ_CALL_BYTES + TX_ENVELOPE_BYTES - txMaxBytes(chainId));
  return isTempo(chainId)
    ? PQ_SEND_GAS_TEMPO + BigInt(over) * PQ_WRITE_GAS_PER_BYTE_TEMPO
    : PQ_SEND_GAS + BigInt(over) * PQ_WRITE_GAS_PER_BYTE;
}

/** What `people` payments cost at `gasPriceWei`, in the gas coin's smallest unit, with the two moves and the room. */
export function payrollGasWei(p: { chainId: number; pq: boolean; people: number; gasPriceWei: bigint }): bigint {
  const sends = BigInt(p.people + PAYROLL_GAS_MOVES);
  return (sends * payrollSendGas(p.chainId, p.pq) * p.gasPriceWei * (100n + PAYROLL_GAS_ROOM_PCT)) / 100n;
}

/** How many people a relay account holding `balanceWei` can pay at this price: nobody is charged for a run it can't finish. */
export function payrollGasMost(p: { chainId: number; pq: boolean; balanceWei: bigint; gasPriceWei: bigint }): number {
  const one = (payrollSendGas(p.chainId, p.pq) * p.gasPriceWei * (100n + PAYROLL_GAS_ROOM_PCT)) / 100n;
  if (one <= 0n) return Number.MAX_SAFE_INTEGER;
  return Math.max(0, Number(p.balanceWei / one) - PAYROLL_GAS_MOVES);
}

/** An amount of the gas coin (18 places) in the run's asset, both priced in millionths of a dollar, rounded up to a cent or to six places. */
export function gasInAsset(p: { wei: bigint; coinMicros: bigint; assetMicros: bigint; decimals: number; stable: boolean }): bigint {
  const places = Math.min(p.decimals, p.stable ? 2 : 6);
  const step = 10n ** BigInt(p.decimals - places);
  // wei * coin / 1e18 is the cost in micro-dollars; over the asset's price, in its base units
  const num = p.wei * p.coinMicros * 10n ** BigInt(p.decimals);
  const den = 10n ** 18n * p.assetMicros * step;
  const steps = (num + den - 1n) / den;
  return (steps > 0n ? steps : 1n) * step;
}

/** The other way: what `amount` of the run's asset buys in the gas coin, rounded down. */
export function assetInGas(p: { amount: bigint; coinMicros: bigint; assetMicros: bigint; decimals: number }): bigint {
  return (p.amount * p.assetMicros * 10n ** 18n) / (p.coinMicros * 10n ** BigInt(p.decimals));
}

/** A run's gas quote, as the relay answers it. */
export type PayrollGasQuote = {
  /** Base units of the run's asset; null when this run pays none (a testnet, or an asset the relay can't price). */
  amount: string | null;
  /** How many people the relay can pay on this network right now; null when it couldn't be read. */
  most: number | null;
};

/** The relay's receipt for gas paid: sent with each of the run's payments. */
export type GasPass = { tx: `0x${string}`; token: string };

/** A run's gas, kept with the run (lib/payroll): each step is saved before the next one goes out. */
export type RunGas = {
  /** Base units of the run's asset, cashed out to PAYROLL_GAS_TO. */
  amount: string;
  status: "due" | "paid";
  /** The balance entry it is cashed out from: exactly `amount`. */
  noteId?: string;
  /** That entry's key. Spent once the cash out lands, when it only shows the relay who paid. */
  secret?: `0x${string}`;
  nullifier?: `0x${string}`;
  /** When the cash out was handed to the relay. */
  sentAt?: number;
  txHash?: `0x${string}`;
  pass?: GasPass;
};

/**
 * Whether what was `shown` still pays for the run at the `fresh` price: both carry the same
 * room, so a rise inside it is covered. Past that the new price is shown before anyone is charged.
 */
export function gasPriceStillFine(shown: bigint, fresh: bigint): boolean {
  return fresh * 100n <= shown * (100n + PAYROLL_GAS_ROOM_PCT);
}
