"use client";

import dynamic from "next/dynamic";
import { voteWalletId } from "./voteBrowserWallet";
import type { useVoteWallet } from "./voteHooks";

const BrowserWalletSheet = dynamic(() => import("../app/BrowserWalletSheet").then(m => m.BrowserWalletSheet), { ssr: false });
const WalletConnectSheet = dynamic(() => import("../app/WalletConnectSheet").then(m => m.WalletConnectSheet), { ssr: false });

type Wallet = ReturnType<typeof useVoteWallet>;

export function VoteWalletSheets({ wallet }: { wallet: Wallet }) {
  if (wallet.sheet === "phone") return <WalletConnectSheet open onClose={wallet.closeSheet} />;
  if (wallet.sheet !== "picker") return null;
  return <BrowserWalletSheet wallets={wallet.wallets} lastWalletId={voteWalletId}
    onPick={wallet.pick} onUseApp={wallet.openPhone} onClose={wallet.closeSheet} />;
}

export function ConnectForResults({ wallet }: { wallet: Wallet }) {
  if (wallet.address || !wallet.canConnect) return null;
  return (
    <div className="mt-5">
      <button type="button" className="btn btn-ghost" disabled={wallet.connecting || wallet.reconnecting} onClick={wallet.open}>
        {wallet.connecting ? "Check your wallet…" : "Connect wallet to check your votes"}
      </button>
      {wallet.connectFailed && <p role="alert" className="mt-2 text-sm text-danger">Your wallet didn’t connect. Try again.</p>}
    </div>
  );
}
