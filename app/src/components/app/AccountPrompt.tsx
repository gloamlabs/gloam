"use client";

import { WalletMenu } from "./WalletMenu";

/** WalletMenu chooses the available sign-in methods for this browser. */
export function AccountPrompt({ description }: { description: string }) {
  return (
    <div className="rounded-[16px] bg-surface px-5 py-8 text-center">
      <p className="mx-auto max-w-[42ch] text-[15px] leading-relaxed text-foreground">{description}</p>
      <div className="mx-auto mt-5 max-w-[18rem]">
        <WalletMenu variant="inline" />
      </div>
    </div>
  );
}
