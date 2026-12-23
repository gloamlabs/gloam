"use client";

/**
 * The Overview's fees waiting to collect: what each mainnet vault holds for
 * collectFees(asset), by network, vault and asset, priced. Read on its own
 * (api/admin/fees-owed, lib/feesOwed) after the page paints, so the rest of
 * the Overview never waits for it, and again every minute while it is open.
 */
import type { ReactNode } from "react";
import type { FeesOwed, OwedVault } from "@/lib/feesOwed";
import { getNetwork, isNetworkKey } from "@/lib/networks";
import { ArrowUpRight } from "@/components/ui/ArrowUpRight";
import { adminName, useAdminResource } from "./data";
import { agoMs, fmtAmount, fmtUsd, fmtUsdBig, n } from "./format";
import { DataTable, LoadError, Note, Notice, Panel } from "./ui";

const KIND: Record<OwedVault["kind"], string> = { pq: "Post-quantum", old: "Old" };

/** A network's name as the admin writes it, from the key the server sent. */
function nameOf(key: string): string {
  return isNetworkKey(key) ? adminName(getNetwork(key)) : key;
}

/**
 * The table's rows: per network, each vault's assets with fees waiting (the
 * network named on its first row), a vault that could not be read as
 * Unavailable, a network with nothing waiting as one row, then the total.
 * Exported for scripts/selftest-admin-fees-owed.
 */
export function owedRows(data: FeesOwed, vaultCell: (v: OwedVault) => ReactNode = (v) => KIND[v.kind]): ReactNode[][] {
  const order = [...new Set(data.vaults.map((v) => v.network))];
  const rows: ReactNode[][] = [];
  for (const key of order) {
    const vaults = data.vaults.filter((v) => v.network === key);
    const own: ReactNode[][] = [];
    for (const v of vaults) {
      if (v.error) {
        own.push([vaultCell(v), "", "Unavailable", ""]);
        continue;
      }
      for (const a of v.assets) own.push([vaultCell(v), a.symbol, a.amount == null ? "Unavailable" : fmtAmount(a.amount), a.amount == null ? "" : fmtUsd(a.usd)]);
    }
    if (!own.length) own.push([vaults.length > 1 ? "Both" : KIND[vaults[0]!.kind], "Nothing waiting", "", fmtUsd(0)]);
    own.forEach((r, i) => rows.push([i === 0 ? nameOf(key) : "", ...r]));
  }
  rows.push(["Total", "", "", "", fmtUsd(data.totalUsd)]);
  return rows;
}

/** "Base (old)": the vaults the total leaves out, named. */
function unreadNames(data: FeesOwed): string {
  const vaults = data.vaults.filter((v) => v.error).map((v) => `${nameOf(v.network)} (${KIND[v.kind].toLowerCase()})`);
  const assets = data.vaults.flatMap((v) => (v.error ? [] : v.assets.filter((a) => a.amount == null).map((a) => `${a.symbol} on ${nameOf(v.network)}`)));
  return [...vaults, ...assets].join(", ");
}

export function FeesWaiting() {
  const res = useAdminResource<FeesOwed>("/api/admin/fees-owed", "Fees waiting");
  const d = res.data;
  const unread = d ? d.unavailableVaults + d.unavailableAssets : 0;
  const networks = d ? new Set(d.vaults.map((v) => v.network)).size : 0;
  const vaultLink = (v: OwedVault) => {
    const net = isNetworkKey(v.network) ? getNetwork(v.network) : null;
    return net ? (
      <a href={net.explorerAddress(v.pool)} target="_blank" rel="noreferrer" title={v.pool} className="text-soft transition-colors hover:text-foreground">
        {KIND[v.kind]} <ArrowUpRight />
      </a>
    ) : (
      KIND[v.kind]
    );
  };

  return (
    <Panel
      title="Fees waiting to collect"
      sub="Cash-out fees held in the vaults until someone calls collectFees, read live from each chain"
      action={d ? <span className="tnum text-[12.5px] text-faint">Read {agoMs(Date.parse(d.asOf))}</span> : undefined}
    >
      {!d ? (
        res.err ? (
          <LoadError message={res.err} onRetry={res.reload} />
        ) : (
          <div role="status" aria-label="Reading the vaults" className="gl-skeleton h-[220px] rounded-[14px]" />
        )
      ) : (
        <>
          <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
            <div className="min-w-0">
              <p className="text-[13px] leading-snug text-mute">Waiting now</p>
              <p title={fmtUsd(d.totalUsd)} className="tnum mt-3 text-[38px] font-light leading-none tracking-[-0.035em] text-foreground sm:text-[44px]">
                {fmtUsdBig(d.totalUsd)}
              </p>
            </div>
            <p className="tnum text-[13px] leading-snug text-mute">
              {n(d.vaults.length - d.unavailableVaults)} of {n(d.vaults.length)} vaults read on {n(networks)} networks
            </p>
          </div>
          {unread > 0 && (
            <div className="mb-4">
              <Notice tone="warn">Could not be read, so not in the total: {unreadNames(d)}.</Notice>
            </div>
          )}
          {res.err && <p className="mb-4 text-[13px] text-mute">The last read failed; these are the figures from {agoMs(Date.parse(d.asOf))}.</p>}
          <DataTable headers={["Network", "Vault", "Asset", "Waiting", "USD"]} rows={owedRows(d, vaultLink)} total minWidth={520} label="Fees waiting by network, vault and asset" dense />
          <Note>
            Each cash-out leaves its fee in the vault until someone calls collectFees(asset), which sends it to the treasury. Revenue already counts these fees from
            the moment each cash-out is charged, so this is the part of Revenue not collected yet, not money on top of it. Priced at today&apos;s prices, dollar
            stablecoins at $1{d.unpriced.length ? `; not priced right now, so left out of the dollars: ${d.unpriced.join(", ")}` : ""}. Each network&apos;s
            post-quantum vault and its old one are both read. Solana and Starknet are not here: their fees reach the treasury with each cash-out, so nothing waits.
          </Note>
        </>
      )}
    </Panel>
  );
}
