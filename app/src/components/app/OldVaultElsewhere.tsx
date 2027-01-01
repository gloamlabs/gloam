"use client";

/**
 * Home, when money is left in the old vault of a network the app isn't on. The
 * move itself is MoveToNewVault's, which only shows on its own network, so
 * without this that money sat in the total and nobody was told. One button goes
 * there; nothing moves until it is pressed on that card.
 */
import { useSwitchChain } from "wagmi";
import { useAppAccount } from "@/lib/demo";
import { useHideAmounts } from "@/lib/hideAmounts";
import { getNetwork } from "@/lib/networks";
import type { OldVaultMoney } from "@/lib/unifiedBalance";
import { askWalletToSwitch, walletCanBeAsked } from "./AutoSwitchNetwork";
import { useNetwork } from "./NetworkProvider";

/** "4.82 USDT and 7.64 USDC". */
export function listed(parts: readonly string[]): string {
  return parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

export function OldVaultElsewhere({ money }: { money: OldVaultMoney }) {
  const { setNetworkKey } = useNetwork();
  const { connector, chainId } = useAppAccount();
  const { switchChainAsync } = useSwitchChain();
  const [hidden] = useHideAmounts();
  return (
    <section aria-label={`Money in the old vault on ${money.name}`} className="gl-card p-5 sm:flex sm:items-center sm:justify-between sm:gap-6 sm:px-6">
      <div className="min-w-0">
        <h2 className="text-[15px] leading-snug text-foreground">Some of your balance is in the old vault on {money.name}</h2>
        <p className="tnum mt-0.5 text-[13px] leading-relaxed text-mute">
          {hidden ? "" : `${listed(money.amounts)}. `}Move it once to keep using it.
        </p>
      </div>
      <button
        type="button"
        className="btn btn-ghost mt-4 w-full shrink-0 cursor-pointer sm:mt-0 sm:w-auto"
        onClick={() => {
          setNetworkKey(money.key);
          if (chainId !== money.chainId && walletCanBeAsked(connector)) void askWalletToSwitch(getNetwork(money.key), switchChainAsync);
        }}
      >
        Go to {money.name}
      </button>
    </section>
  );
}
