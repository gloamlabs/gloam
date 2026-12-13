"use client";

/**
 * The lines under Home's big number when it adds up more than one network
 * (lib/unifiedBalance): how the total splits, largest first, each network a
 * tap away; and which networks this device hasn't checked yet, with the one
 * button that checks them.
 */
import { SealDots } from "@/components/ui/SealDots";
import { formatUsdCompact } from "@/lib/markets";
import { listNames, type NetworkLine } from "@/lib/unifiedBalance";
import type { GloamNetwork, NetworkKey } from "@/lib/networks";
import { TokenLogo } from "./TokenLogo";

/** "$500", "$500 + 12.00 HYPE", "12.00 HYPE", "2 assets" with dollars off. */
export function networkLineValue(line: Pick<NetworkLine, "usd" | "unpriced" | "assets">, showUsd: boolean): string {
  if (!showUsd) return line.assets.length === 1 ? line.assets[0]!.text : `${line.assets.length} assets`;
  if (line.usd <= 0) {
    const [first, ...rest] = line.unpriced;
    return rest.length ? `${first} + ${rest.length} more` : (first ?? formatUsdCompact(0));
  }
  if (!line.unpriced.length) return formatUsdCompact(line.usd);
  return line.unpriced.length === 1
    ? `${formatUsdCompact(line.usd)} + ${line.unpriced[0]}`
    : `${formatUsdCompact(line.usd)} + ${line.unpriced.length} more`;
}

export function NetworkSplit({
  lines,
  network,
  showUsd,
  hidden,
  onPick,
}: {
  lines: readonly NetworkLine[];
  /** The network shown: marked, and not a button. */
  network: Pick<GloamNetwork, "key">;
  showUsd: boolean;
  /** The eye is closed: names stay, amounts don't. */
  hidden: boolean;
  onPick: (key: NetworkKey) => void;
}) {
  return (
    <ul className="mt-5 flex flex-wrap items-center gap-1.5 max-sm:-ml-1.5" aria-label="Your private balance by network">
      {lines.map((l) => {
        const current = l.key === network.key;
        const value = hidden ? (
          <SealDots n={4} />
        ) : l.pending && showUsd ? (
          <span className="inline-block h-3 w-10 rounded bg-surface-2 align-middle motion-safe:animate-pulse" aria-label="Loading" />
        ) : (
          networkLineValue(l, showUsd)
        );
        const body = (
          <>
            <TokenLogo id={l.family} symbol={l.name} size={18} network />
            <span className="whitespace-nowrap">{l.name}</span>
            <span className={`tnum whitespace-nowrap ${current ? "text-foreground" : "text-mute"}`}>{value}</span>
          </>
        );
        const cell = "inline-flex min-h-9 items-center gap-2 rounded-full py-1 pl-1.5 pr-3 text-[13.5px]";
        return (
          <li key={l.key} className="min-w-0">
            {current ? (
              <span className={`${cell} bg-surface-2 text-foreground dark:bg-surface`} aria-current="true" title={`Shown now: ${l.name}`}>
                {body}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onPick(l.key)}
                title={`Switch to ${l.name}`}
                className={`${cell} text-soft transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/40`}
              >
                {body}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * "Not checked on this device yet: Tempo and BNB Chain. Check all networks",
 * or "Checking Tempo…" while one is. Nothing when every network is current.
 */
export function UncheckedNetworks({
  unchecked,
  checking,
  onCheck,
}: {
  unchecked: readonly Pick<GloamNetwork, "key" | "label">[];
  /** The network being checked now, if the check was asked for here. */
  checking: Pick<GloamNetwork, "label"> | null;
  onCheck: () => void;
}) {
  if (!unchecked.length && !checking) return null;
  return (
    <p className="mt-3 text-[13px] leading-relaxed text-mute" aria-live="polite">
      {checking ? (
        <>Checking {checking.label}…</>
      ) : (
        <>
          Not checked on this device yet: {listNames(unchecked.map((n) => n.label))}.{" "}
          <button
            type="button"
            onClick={onCheck}
            className="inline-flex min-h-9 items-center font-medium text-foreground underline decoration-line-strong underline-offset-4 hover:decoration-foreground"
          >
            Check all networks
          </button>
        </>
      )}
    </p>
  );
}
