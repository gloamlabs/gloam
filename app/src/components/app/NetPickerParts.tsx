"use client";

/** What the pickers of another network share: Starknet's and Stellar's, coming in and going out. */
import { chainLogoSrc } from "@/lib/chainLogo";
import { logoImg } from "@/lib/logoImage";

export function ChainMark({ id, size = 22 }: { id: number; size?: number }) {
  return (
    <span className="relative inline-block shrink-0 overflow-hidden rounded-full" style={{ width: size, height: size }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- small local logos */}
      <img {...logoImg(chainLogoSrc(id), size)} alt="" width={size} height={size} className="h-full w-full object-cover dark:hidden" />
      {/* eslint-disable-next-line @next/next/no-img-element -- small local logos */}
      <img {...logoImg(chainLogoSrc(id, true), size)} alt="" width={size} height={size} className="hidden h-full w-full object-cover dark:block" />
    </span>
  );
}

/** Networks shown as buttons under From before the rest stay in its list. */
const QUICK_PICKS = 4;

/**
 * Under From while it says the account itself: the networks money can come in
 * from, as buttons, so bringing it in is in sight and not only inside the list
 * (on 15 Dec 2026 it read as not live there).
 */
export function BringInQuickPick({ sources, onPick, disabled }: { sources: { chainId: number; name: string }[]; onPick: (chainId: number) => void; disabled?: boolean }) {
  if (!sources.length) return null;
  const shown = sources.slice(0, QUICK_PICKS);
  const more = sources.length - shown.length;
  return (
    <div className="mt-4">
      <p className="text-[13px] text-mute">Or bring USDC in from another network</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {shown.map((s) => (
          <button
            key={s.chainId}
            type="button"
            onClick={() => onPick(s.chainId)}
            disabled={disabled}
            className="inline-flex h-10 items-center gap-2 rounded-full border border-line bg-panel pl-2 pr-3.5 text-[13.5px] text-foreground transition-colors duration-150 hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/40 disabled:opacity-50"
          >
            <ChainMark id={s.chainId} size={22} />
            {s.name}
          </button>
        ))}
        {more > 0 && <span className="text-[13px] text-mute">and {more} more in the list</span>}
      </div>
    </div>
  );
}
