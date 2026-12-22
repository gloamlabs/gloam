/** An activity row's mark: money in, money out, or in and out of the private balance (Starknet's and Solana's lists). */
export function ActivityIcon({ kind }: { kind: "out" | "in" | "vault" }) {
  return (
    <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface text-foreground">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
        {kind === "vault" ? (
          <>
            <rect x="4.5" y="6" width="15" height="12.5" rx="2.75" stroke="currentColor" strokeWidth="1.6" />
            <circle cx="12" cy="12.25" r="2.4" stroke="currentColor" strokeWidth="1.6" />
          </>
        ) : kind === "out" ? (
          <path d="M7 17L17 7M9 7h8v8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <path d="M17 7L7 17M15 17H7V9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        )}
      </svg>
    </span>
  );
}
