/**
 * The network fee the agent's own wallet pays for one spend attempt, read from
 * the receipts of the transactions it sent: gasUsed x effectiveGasPrice each, in
 * the chain's gas token (18 decimals). A revert pays its fee like a success, so
 * every receipt counts, whatever its status. The spending log keeps the total on
 * the attempt's entry, and the owner's maxGasPerDay is checked against it
 * (policy.checkUsage).
 *
 * Only what the wallet paid is added: a receipt whose fee another account paid
 * (the relay's own send, a Tempo fee sponsor) adds nothing, and each
 * transaction is added once however many times its receipt is read.
 */
import type { Address, Hex } from "viem";

/** The receipt fields the meter reads (viem's TransactionReceipt has them all; Tempo's adds feePayer). */
export type FeeReceipt = {
  transactionHash?: Hex;
  gasUsed?: bigint;
  effectiveGasPrice?: bigint | null;
  from?: Address;
  feePayer?: Address | null;
};

/** gasUsed x effectiveGasPrice, or 0 when the receipt has neither. */
export function feePaid(r: FeeReceipt): bigint {
  const used = typeof r.gasUsed === "bigint" ? r.gasUsed : 0n;
  const price = typeof r.effectiveGasPrice === "bigint" ? r.effectiveGasPrice : 0n;
  return used * price;
}

type ReceiptWaiter<R> = { waitForTransactionReceipt(args: { hash: Hex }): Promise<R> };

export class GasMeter {
  #wei = 0n;
  readonly #seen = new Set<string>();

  /** What the wallet paid so far for this attempt, raw. */
  get wei(): bigint {
    return this.#wei;
  }

  /** Add the fee `payer` paid for this receipt's transaction, once per transaction. */
  add(receipt: FeeReceipt | null | undefined, payer: Address): void {
    if (!receipt) return;
    const paidBy = (receipt.feePayer ?? receipt.from)?.toLowerCase();
    if (paidBy && paidBy !== payer.toLowerCase()) return;
    const tx = receipt.transactionHash?.toLowerCase();
    if (tx) {
      if (this.#seen.has(tx)) return;
      this.#seen.add(tx);
    }
    this.#wei += feePaid(receipt);
  }

  /**
   * `client` with its receipt waits metered: every receipt it returns is added for `payer`.
   * For helpers that send and wait on their own (the SDK's writeStagedParts).
   */
  reading<C extends ReceiptWaiter<FeeReceipt>>(client: C, payer: Address): C {
    return new Proxy(client, {
      get: (target, prop, recv) => {
        const v = Reflect.get(target, prop, recv);
        if (prop !== "waitForTransactionReceipt" || typeof v !== "function") return typeof v === "function" ? v.bind(target) : v;
        return async (args: { hash: Hex }) => {
          const r = await (v as ReceiptWaiter<FeeReceipt>["waitForTransactionReceipt"]).call(target, args);
          this.add(r, payer);
          return r;
        };
      },
    });
  }
}
