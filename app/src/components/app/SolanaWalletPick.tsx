"use client";

/** The Solana wallet a bring-in is paid from: its name and address once connected, else the ones in this browser. */
import { useState } from "react";
import { connectSolana, useSolanaWallets, type SolanaAccount, type SolanaWallet } from "@/lib/solanaWallet";
import { shortStark } from "./StarknetAccount";

export type SolanaConn = { wallet: SolanaWallet; account: SolanaAccount };

export function SolanaWalletPick({ conn, onConn, disabled }: { conn: SolanaConn | null; onConn: (c: SolanaConn | null) => void; disabled: boolean }) {
  const wallets = useSolanaWallets();
  const [connectError, setConnectError] = useState<string | null>(null);
  return (
    <div className="gl-inputcard p-5 sm:p-6">
      <p className="text-[13px] text-mute">Solana wallet</p>
      {conn ? (
        <div className="mt-2 flex items-center justify-between gap-3">
          <span className="tnum min-w-0 truncate text-[15px] text-foreground">
            {conn.wallet.name}, {shortStark(conn.account.address)}
          </span>
          <button type="button" className="btn btn-quiet btn-sm h-10 shrink-0" disabled={disabled} onClick={() => onConn(null)}>
            Change
          </button>
        </div>
      ) : wallets.length === 0 ? (
        <p className="mt-2 text-[14px] leading-relaxed text-mute">No Solana wallet found in this browser. Install one, such as Phantom or Solflare, then come back.</p>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          {wallets.map((w) => (
            <button
              key={w.name}
              type="button"
              className="btn btn-ghost h-10"
              onClick={() => {
                setConnectError(null);
                void connectSolana(w)
                  .then((account) => onConn({ wallet: w, account }))
                  .catch((e: unknown) => setConnectError(e instanceof Error ? e.message : "That wallet didn't connect."));
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- the wallet's own icon */}
              <img src={w.icon} alt="" width={20} height={20} className="h-5 w-5 rounded" />
              {w.name}
            </button>
          ))}
        </div>
      )}
      {connectError && (
        <p role="alert" className="mt-2 text-[13px] text-danger">
          {connectError}
        </p>
      )}
    </div>
  );
}
