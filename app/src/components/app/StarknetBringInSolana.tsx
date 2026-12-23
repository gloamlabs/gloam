"use client";

/**
 * Add privately on Starknet, from a Solana wallet: the wallet burns USDC on
 * Solana with Circle's CCTP (built and simulated by Gloam,
 * lib/starknetPrivacy/cctpSolanaServer), then it is the same bring-in as from
 * an EVM chain: Circle signs, Gloam's relay brings it to the Starknet account,
 * the private add follows.
 */
import { useEffect, useState } from "react";
import { cctpSourceByDomain, bringInCosts, circleFee } from "@/lib/starknetPrivacy/cctp";
import type { StarknetToken } from "@/lib/starknetPrivacy/config";
import { fromBase64, sendSolanaBurn, solanaBurnLanded } from "@/lib/solanaBurn";
import { SolanaWalletPick, type SolanaConn } from "./SolanaWalletPick";
import { parseStarkAmount, useStarknet } from "./StarknetAccount";
import { STARKNET_NAME, StarknetActionButton, StarknetAmountCard, StarknetError, StarknetSteps, starkAmount } from "./StarknetParts";

const SOLANA = cctpSourceByDomain(5)!;
/** The least a bring-in may be: a dollar, and more than the fees it pays. */
const MIN_BRING_IN = 1_000_000n;

/** Bring USDC in from a Solana wallet and add it privately. */
export function StarknetBringInSolana({ token, onDone }: { token: StarknetToken; onDone: (hash: string, lands: bigint) => void }) {
  const sn = useStarknet()!;
  const [conn, setConn] = useState<SolanaConn | null>(null);
  const [usdc, setUsdc] = useState<bigint | null>(null);
  const [amount, setAmount] = useState("");
  const owner = conn?.account.address ?? null;

  // The wallet's USDC, read through Gloam (no Solana RPC in the page).
  useEffect(() => {
    if (!owner) return;
    let live = true;
    const read = () =>
      void fetch("/api/starknet/cctp/solana", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ owner, balances: true }) })
        .then((r) => r.json() as Promise<{ ok?: boolean; usdc?: string | null }>)
        .then((b) => live && setUsdc(b.ok && b.usdc != null ? BigInt(b.usdc) : null))
        .catch(() => {});
    read();
    const t = window.setInterval(read, 30_000);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [owner]);

  const value = parseStarkAmount(amount, token.decimals);
  const bps = sn.cctp?.sources.find((s) => s.domain === SOLANA.domain)?.fastBps ?? null;
  const receiveFee = BigInt(sn.cctp?.fee ?? "0");
  const costs = value !== null && bps !== null ? bringInCosts(value, SOLANA, bps, receiveFee, sn.fee) : null;
  const working = sn.task?.kind === "bringin";
  const cap = sn.maxAdd > 0n ? sn.maxAdd + receiveFee : 0n;
  const stop =
    !sn.relay?.funded || sn.relay.moves === "off"
      ? "Paused for a moment"
      : !conn
        ? "Connect a Solana wallet"
        : bps === null
          ? "The transfer fee isn't available right now"
          : !amount.trim() || !value
            ? "Enter an amount"
            : usdc !== null && value > usdc
              ? `More than you have: ${starkAmount(usdc, token)} USDC`
              : value < MIN_BRING_IN
                ? `At least ${starkAmount(MIN_BRING_IN, token)} ${token.symbol}`
                : !costs
                  ? "That is less than the fees"
                  : cap > 0n && value > cap
                    ? `At most ${starkAmount(cap, token)} ${token.symbol} at once`
                    : null;

  const start = async () => {
    if (!conn || !value || !sn.address) return;
    const lands = costs?.lands ?? 0n;
    const hash = await sn.bringIn({
      from: SOLANA.chainId,
      sourceSteps: ["Sending from Solana"],
      burn: async (step) => {
        step(0, "Getting it ready");
        const res = await fetch("/api/starknet/cctp/solana", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ owner: conn.account.address, amount: amount.trim(), account: sn.address }) });
        const built = (await res.json().catch(() => null)) as { ok?: boolean; tx?: string; lastValidBlockHeight?: number; error?: { message?: string } } | null;
        if (!res.ok || !built?.ok || !built.tx || !built.lastValidBlockHeight) throw new Error(built?.error?.message ?? "Couldn't make that transfer on Solana. Try again.");
        step(0, "Confirm in your wallet");
        const signature = await sendSolanaBurn(conn, fromBase64(built.tx));
        // Wait for Solana to confirm it, or for its blockhash to run out unseen (then it never went).
        step(0, "Waiting for Solana");
        const st = await solanaBurnLanded(`/api/starknet/cctp/solana?signature=${signature}&lastValid=${built.lastValidBlockHeight}`);
        if (st === "landed") return { domain: SOLANA.domain, chainId: SOLANA.chainId, tx: signature, amount: value.toString(), at: Date.now() };
        if (st === "failed") throw new Error("It didn't go through on Solana. Nothing moved.");
        if (st === "expired") throw new Error("Solana didn't take it in time. Nothing moved. Try again.");
        throw new Error("Solana hasn't confirmed it yet. Check your wallet before you try again.");
      },
    });
    if (!hash) return;
    setAmount("");
    onDone(hash, lands);
  };

  return (
    <>
      <SolanaWalletPick conn={conn} onConn={setConn} disabled={working} />
      <div className="mt-3">
        <StarknetAmountCard
          id="sn-bring-solana"
          label="Bring in"
          balanceLabel=""
          balanceText={conn ? `USDC in your Solana wallet: ${usdc === null ? "..." : starkAmount(usdc, token)}` : ""}
          balance={null}
          token={token}
          amount={amount}
          onAmount={setAmount}
          problem={null}
          disabled={working}
        />
      </div>
      <dl className="mt-3 divide-y divide-line text-[13.5px]">
        <div className="flex min-h-11 items-center justify-between gap-3">
          <dt className="text-mute">You add privately</dt>
          <dd className="tnum text-right text-foreground">{costs ? `${starkAmount(costs.lands, token)} ${token.symbol} or a little more` : value !== null && bps !== null ? "Less than the fees" : `0.00 ${token.symbol}`}</dd>
        </div>
        <div className="flex min-h-11 items-center justify-between gap-3">
          <dt className="text-mute">Transfer fee</dt>
          <dd className="tnum text-right text-foreground">{bps === null ? "Not available right now" : value !== null ? `${starkAmount(circleFee(value, bps), token)} ${token.symbol} at most` : `${Number((bps / 100).toFixed(4))}% of the amount`}</dd>
        </div>
        <div className="flex min-h-11 items-center justify-between gap-3">
          <dt className="text-mute">Gloam&apos;s fee</dt>
          <dd className="tnum text-right text-foreground">
            {starkAmount(receiveFee + sn.fee, token)} {token.symbol}
          </dd>
        </div>
        <div className="flex min-h-11 items-center justify-between gap-3">
          <dt className="text-mute">Network fee</dt>
          <dd className="text-right text-foreground">In your wallet, on Solana, with about 0.004 SOL held for the transfer</dd>
        </div>
        <div className="flex min-h-11 items-center justify-between gap-3">
          <dt className="text-mute">Arrives</dt>
          <dd className="text-right text-foreground">In a few minutes</dd>
        </div>
      </dl>
      <StarknetActionButton kind="bringin" label="Bring in privately" stop={stop} className="mt-5" onClick={() => void start()} />
      <StarknetSteps task={working ? sn.task : null} className="mt-4" />
      <StarknetError kind="bringin" className="mt-4" />
      <p className="mt-4 text-[12.5px] leading-relaxed text-mute">
        Your Solana wallet sends USDC to your {STARKNET_NAME} account. That transfer is public. It becomes private once it is added.
      </p>
    </>
  );
}
