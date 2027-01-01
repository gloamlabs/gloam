import { DEPOSITS_PAUSED_TITLE } from "@/lib/depositsPause";

/** Said where a person would start a deposit while deposits are paused (lib/depositsPause). */
export function DepositsPausedNote({ className = "mt-3" }: { className?: string }) {
  return (
    <p role="status" className={`${className} text-[13.5px] leading-relaxed text-mute`}>
      <span className="font-medium text-foreground">{DEPOSITS_PAUSED_TITLE}.</span> Your private balance, payments and cash
      out work as usual.
    </p>
  );
}

/** The same, above the card that opens a private account when Add funds led there. */
export function DepositsPausedLead() {
  return (
    <section className="gl-card p-5 sm:p-6">
      <DepositsPausedNote className="" />
    </section>
  );
}
