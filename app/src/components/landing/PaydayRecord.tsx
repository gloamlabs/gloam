import type { ReactNode } from "react";
import { SealDots } from "@/components/ui/SealDots";

/**
 * One payday, as a stranger with an explorer reads it, twice: paid from a
 * normal wallet, and paid with Gloam. Left, each row carries who paid, who got
 * paid and how much. Right, the same five payments: sent by Gloam's relay into
 * the vault, with no name and no amount. The figures are an example and the
 * page says so; the fields are the ones each kind of transaction really shows.
 */

const SALARIES = [
  { to: "0x91c4…b0e7", amount: 6000 },
  { to: "0x2ad8…c06b", amount: 4800 },
  { to: "0x3fd0…77a2", amount: 4200 },
  { to: "0xc6b8…1e95", amount: 3600 },
  { to: "0x58e1…d43c", amount: 2900 },
];
const TOTAL = SALARIES.reduce((sum, s) => sum + s.amount, 0);
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2 });

function Record({
  title,
  from,
  rows,
  foot,
  sealed = false,
}: {
  title: string;
  from: string;
  rows: { to: string; amount: ReactNode }[];
  foot: string;
  sealed?: boolean;
}) {
  return (
    <figure
      className={`flex min-w-0 flex-col overflow-hidden rounded-[18px] border bg-panel ${
        sealed ? "border-[color-mix(in_srgb,var(--sealed)_32%,var(--line))]" : "border-line"
      }`}
    >
      <figcaption className="flex items-baseline justify-between gap-4 px-5 pb-4 pt-5 sm:px-7 sm:pt-6">
        <span className="text-[19px] tracking-[-0.01em] text-foreground">{title}</span>
        <span className="tnum min-w-0 truncate text-[13px] text-mute">{from}</span>
      </figcaption>
      <ul className="divide-y divide-line border-y border-line">
        {rows.map((r, i) => (
          <li key={i} className="tnum flex min-h-[54px] items-center justify-between gap-4 px-5 text-[15px] sm:px-7">
            <span className={`min-w-0 truncate ${sealed ? "text-mute" : "text-foreground"}`}>{r.to}</span>
            <span className="shrink-0 text-foreground">{r.amount}</span>
          </li>
        ))}
      </ul>
      <p className={`px-5 py-5 text-[14px] leading-relaxed sm:px-7 ${sealed ? "text-sealed" : "text-mute"}`}>{foot}</p>
    </figure>
  );
}

export function PaydayRecord() {
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Record
        title="From a normal wallet"
        from="Sent by 0x7a3e…5f21"
        rows={SALARIES.map((s) => ({
          to: s.to,
          amount: (
            <>
              {money(s.amount)} <span className="text-mute">USDC</span>
            </>
          ),
        }))}
        foot={`Anyone can read every salary, the ${TOTAL.toLocaleString("en-US")} USDC total and the wallet it came from.`}
      />
      <Record
        sealed
        title="With Gloam"
        from="Sent by Gloam"
        rows={SALARIES.map(() => ({
          to: "Private transfer",
          amount: <SealDots n={6} className="text-foreground/60" />,
        }))}
        foot="Anyone can read that five private transfers happened. Who paid, who got paid and how much stay hidden."
      />
    </div>
  );
}
