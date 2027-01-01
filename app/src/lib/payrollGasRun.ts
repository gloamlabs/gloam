"use client";

/**
 * A payroll run's gas in the app (lib/payrollGas): the price from the relay, the two sends
 * that pay it, and the relay's receipt. The steps themselves, and what happens when one is
 * cut short, are the engine's (lib/payroll payRunGas).
 */
import type { Address, Hex } from "viem";
import { proveCashOut } from "./cashOutProof";
import { splitNote } from "./cashOutSplit";
import { readDemo } from "./demoFlag";
import type { GloamNetwork } from "./networks";
import type { PayrollGasDeps } from "./payroll";
import { PAYROLL_GAS_TO, type GasPass, type PayrollGasQuote } from "./payrollGas";
import { RelaySubmitError, relayUnshield } from "./relay/client";
import { sentOrLanded } from "./relay/landed";
import { publicClientFor } from "./rhClient";
import { assetDecimals } from "./shield";

async function ask<T>(body: Record<string, unknown>): Promise<T> {
  let res: Response;
  let json: ({ ok?: boolean; error?: string; code?: string } & T) | null;
  try {
    res = await fetch("/api/relay/payroll-gas", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    json = await res.json();
  } catch {
    throw new RelaySubmitError("Couldn't reach Gloam's relay. Check your connection.", "network");
  }
  if (!res.ok || !json?.ok) throw new RelaySubmitError(json?.error ?? "Couldn't read the network cost right now.", json?.code ?? "error");
  return json;
}

/** What a run of `people` pays for its gas on this network now. */
export async function fetchPayrollGas(p: { chainId: number; asset: Address; people: number }): Promise<PayrollGasQuote> {
  // Recording demo: a made-up price, as everything there is.
  if (readDemo()) return { amount: ((BigInt(p.people + 2) * 10n ** BigInt(assetDecimals(p.asset))) / 4n).toString(), most: null };
  const { amount, most } = await ask<PayrollGasQuote>({ action: "quote", ...p });
  return { amount, most };
}

/** The engine's gas steps for a run `owner` pays on `net` through the relay. */
export function payrollGasDeps(net: GloamNetwork, asset: Address, owner: Address): PayrollGasDeps {
  return {
    quote: (people) => fetchPayrollGas({ chainId: net.chainId, asset, people }),
    setAside: async (note, amount, path) =>
      (
        await splitNote({
          note,
          amount,
          path,
          owner,
          relayOn: true,
          // a hidden run never falls back to the wallet
          sendWithWallet: () => Promise.reject(new Error("This run is sent by Gloam's relay.")),
          onStatus: () => {},
          allowWhole: amount === BigInt(note.amountWei),
        })
      ).part,
    cashOut: async (note, path) => {
      const call = await proveCashOut(note, PAYROLL_GAS_TO, path, net.chainId);
      return sentOrLanded(() => relayUnshield(call), {
        client: publicClientFor(net),
        pool: net.pool as Address,
        mark: { nullifier: call.nullifier, to: call.to },
      });
    },
    claim: async (paid: { tx?: Hex; secret: Hex; asset: Address; amount: string }) => {
      const { tx, token } = await ask<GasPass>({ action: "claim", chainId: net.chainId, ...paid });
      return { tx, token };
    },
  };
}
