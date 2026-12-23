"use client";

/** In place of an amount nobody could pay: what to connect, and the button that does it. For money coming in from another network (StellarBringIn, StarknetBringIn). */
import type { ReactNode } from "react";
import { EvmWalletMenu } from "./WalletMenu";

export function ConnectToPay({ symbol, network, note }: { symbol: string; network: string; note?: ReactNode }) {
  return (
    <div className="gl-inputcard p-5 sm:p-6">
      <p className="text-[14px] leading-relaxed text-foreground">
        Connect the wallet that holds your {symbol} on {network}.
      </p>
      {note && <p className="mt-1 text-[13px] leading-relaxed text-mute">{note}</p>}
      <div className="mt-4">
        <EvmWalletMenu />
      </div>
    </div>
  );
}
