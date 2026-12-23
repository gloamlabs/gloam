"use client";

/**
 * Add privately on Stellar, from a Solana wallet: Gloam builds the burn, this
 * page reads its exact bytes before the wallet is asked (cctpIn
 * checkSolanaBurn), and then it is the same as from any other network
 * (StellarBringIn).
 */
import { useEffect, useState } from "react";
import type { CctpSource } from "@/lib/cctp";
import { fromBase64, sendSolanaBurn, solanaBurnLanded } from "@/lib/solanaBurn";
import { CCTP_PATHS } from "@/lib/stellarPrivate/cctp";
import { SolanaWalletPick, type SolanaConn } from "./SolanaWalletPick";
import { StarknetAmountCard } from "./StarknetParts";
import { useStellar } from "./StellarAccount";
import { CCTP, type Ended } from "./StellarBridgeParts";
import { BringInRest, CIRCLE_USDC, useBringInAmount } from "./StellarBringIn";
import type { BringInPlan } from "./useStellarBridge";

type Built = { ok?: boolean; tx?: string; lastValidBlockHeight?: number; bps?: number; error?: { message?: string } };
const ask = (body: Record<string, unknown>) =>
  fetch(CCTP_PATHS.solana, { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ network: CCTP.network, ...body }) });

export function StellarBringInSolana({ source, onEnd }: { source: CctpSource; onEnd: (e: Ended) => void }) {
  const st = useStellar()!;
  const [conn, setConn] = useState<SolanaConn | null>(null);
  const owner = conn?.account.address ?? null;
  // The wallet's USDC, read through Gloam (no Solana RPC in the page).
  const [held, setHeld] = useState<{ owner: string; usdc: bigint | null } | null>(null);
  useEffect(() => {
    if (!owner) return;
    let live = true;
    const read = () =>
      void ask({ owner, balances: true })
        .then((r) => r.json() as Promise<{ ok?: boolean; usdc?: string | null }>)
        .then((b) => live && setHeld({ owner, usdc: b.ok && b.usdc != null ? BigInt(b.usdc) : null }))
        .catch(() => {});
    read();
    const t = window.setInterval(read, 30_000);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [owner]);
  const balance = held && held.owner === owner ? held.usdc : null;
  const a = useBringInAmount(source, balance);
  const working = st.task?.kind === "bringin";

  const plan = (): BringInPlan | null => {
    const { value, bps } = a;
    if (!conn || !value || bps === null) return null;
    return {
      source,
      steps: ["Sending from Solana"],
      burn: async (step, to, keep) => {
        const [{ checkSolanaBurn }, { WalletError }] = await Promise.all([import("@/lib/stellarPrivate/cctpIn"), import("@/lib/stellarWallet")]);
        step(0, "Getting it ready");
        const built = (await ask({ owner: conn.account.address, amount: String(value), to }).then((r) => r.json(), () => null).catch(() => null)) as Built | null;
        if (!built?.ok || !built.tx || !built.lastValidBlockHeight || typeof built.bps !== "number") throw new WalletError(built?.error?.message ?? "Couldn’t make that transfer on Solana. Try again.");
        if (built.bps > bps) throw new WalletError("The transfer fee just went up. Nothing moved. Check it and try again.");
        const tx = fromBase64(built.tx);
        await checkSolanaBurn(tx, conn.account.address, { cctp: CCTP, source, to, amount: value, bps: built.bps });
        step(0, "Confirm in your wallet");
        const signature = await sendSolanaBurn(conn, tx).catch((e: unknown) => {
          throw new WalletError(e instanceof Error ? e.message : "Couldn’t send it to Solana. Try again.");
        });
        const drop = keep({ tx: signature, amount: String(value) });
        step(0, "Waiting for Solana");
        const landed = await solanaBurnLanded(`${CCTP_PATHS.solana}?network=${CCTP.network}&signature=${signature}&lastValid=${built.lastValidBlockHeight}`);
        if (landed === "failed" || landed === "expired") {
          drop();
          throw new WalletError(landed === "failed" ? "It didn’t go through on Solana. Nothing moved." : "Solana didn’t take it in time. Nothing moved. Try again.");
        }
        return signature;
      },
    };
  };

  return (
    <>
      <SolanaWalletPick conn={conn} onConn={setConn} disabled={working} />
      <div className="mt-3">
        <StarknetAmountCard
          id="xlm-bring-solana"
          label="Bring in"
          balanceLabel="In your Solana wallet"
          balance={balance}
          token={CIRCLE_USDC}
          amount={a.amount}
          onAmount={a.setAmount}
          problem={a.problem}
          disabled={working}
        />
      </div>
      <BringInRest
        source={source}
        stop={conn ? a.stop : "Connect a Solana wallet"}
        fee={a.fee}
        lands={a.lands}
        network="In your wallets, on Solana and Stellar, with about 0.004 SOL held for the transfer"
        plan={plan}
        onEnd={onEnd}
        onSent={() => a.setAmount("")}
      />
    </>
  );
}
