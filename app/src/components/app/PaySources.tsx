"use client";

/**
 * Where a payment or a cash out can come from, when it isn't this network.
 *
 * Pay and Cash out spend from the network the wallet is on, one balance (or,
 * for Pay, several of one asset) at a time. When nothing here covers what was
 * asked, or nothing here holds anything, this lists what this device holds on
 * the other networks of the same kind, each with a button that opens the same
 * form there. That button is the person's own choice of network; nothing here
 * bridges, splits across networks or switches on its own.
 *
 * It reads this browser's own records only (hooks/useUnifiedBalance with no
 * background check): no network is asked, nothing is signed.
 */
import { useAppAccount } from "@/lib/demo";
import { useUnifiedBalance } from "@/hooks/useUnifiedBalance";
import { displayAmount } from "@/lib/amountShort";
import { networkName, type NetworkKey } from "@/lib/networks";
import { useNetwork } from "./NetworkProvider";
import { TokenLogo } from "./TokenLogo";

export type SourceRow = { key: NetworkKey; name: string; family: string; amount: bigint; decimals: number; symbol: string; logoId: string };

/** What the other networks hold, of `symbol` (any asset when null), largest first by units of each. */
export function useSourcesElsewhere(symbol: string | null): SourceRow[] {
  const { address, isConnected } = useAppAccount();
  const { network } = useNetwork();
  const unified = useUnifiedBalance(address, isConnected, { background: false });
  const out: SourceRow[] = [];
  for (const net of unified.group ?? []) {
    if (net.key === network.key) continue;
    for (const h of unified.holdings.get(net.key) ?? []) {
      if (h.amount <= 0n) continue;
      if (symbol && h.symbol.toLowerCase() !== symbol.toLowerCase()) continue;
      out.push({ key: net.key, name: networkName(net), family: net.family, amount: h.amount, decimals: h.decimals, symbol: h.symbol, logoId: h.logoId });
    }
  }
  return out;
}

/**
 * The other networks' balances, each with "Pay from Base" (or "Cash out
 * from"). Renders nothing when there are none.
 */
export function SourcesElsewhere({
  rows,
  verb,
  title,
}: {
  rows: SourceRow[];
  verb: "Pay" | "Cash out";
  title: string;
}) {
  const { setNetworkKey } = useNetwork();
  if (rows.length === 0) return null;
  return (
    <div className="mt-3 rounded-[14px] border border-line">
      <p className="px-4 pb-1 pt-3 text-[12.5px] text-mute">{title}</p>
      <ul className="divide-y divide-line">
        {rows.map((r) => (
          <li key={`${r.key}-${r.symbol}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
            <TokenLogo id={r.logoId} symbol={r.symbol} size={22} />
            <span className="min-w-0 flex-1 text-[13.5px] text-foreground">
              <span className="tnum">{displayAmount(r.amount, r.decimals)}</span> <span className="text-mute">{r.symbol}</span>
              <span className="block text-[12px] text-mute">{r.name}</span>
            </span>
            <button
              type="button"
              onClick={() => setNetworkKey(r.key)}
              className="btn btn-quiet btn-sm h-10 shrink-0 cursor-pointer bg-surface focus-visible:ring-2 focus-visible:ring-foreground/50"
            >
              {verb} from {r.name}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
