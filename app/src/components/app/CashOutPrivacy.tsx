"use client";

/**
 * The cash-out privacy kit (lib/cashOutPrivacy), drawn the same way wherever
 * money leaves the private balance for a public address: round amounts under
 * the amount field, quiet warnings for an address or amount that ties the cash
 * out back to you, and one plain line on what goes public and what stays
 * private, above the button that sends it. The caller owns the state; these
 * only draw it. Nothing here blocks a cash out.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PRIVATE_LINE, publicLine, type CashOutSender, type CashOutWarning, type PresetAmount } from "@/lib/cashOutPrivacy";

/** Round amounts and Max as small chips. */
export function CashOutAmountChips({
  presets,
  current,
  maxActive,
  onPick,
  onMax,
  disabled,
}: {
  /** lib/cashOutPrivacy presetAmounts: already only those up to the balance. */
  presets: PresetAmount[];
  /** The amount in the field now (base units), or null while it is not valid. */
  current: bigint | null;
  /** The whole balance is in the field. (An empty field is no amount, never the whole balance.) */
  maxActive: boolean;
  onPick: (value: string) => void;
  onMax: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="mt-3">
      <div role="group" aria-label="Amount presets" className="flex flex-wrap gap-1.5">
        {presets.map((p) => {
          const on = !maxActive && current === p.wei;
          return (
            <button
              key={p.value}
              type="button"
              disabled={disabled}
              aria-pressed={on}
              onClick={() => onPick(p.value)}
              className="gl-chip tnum"
            >
              {p.label}
            </button>
          );
        })}
        <button
          type="button"
          disabled={disabled}
          aria-pressed={maxActive}
          onClick={onMax}
          className="gl-chip"
        >
          Max
        </button>
      </div>
    </div>
  );
}

const PERCENTS = [25, 50, 75] as const;

/** A share of the balance, floored and cut to 4 decimals so it reads and types cleanly. */
export function percentOf(balance: bigint, pct: number, decimals: number): bigint {
  const raw = (balance * BigInt(pct)) / 100n;
  if (decimals <= 4) return raw;
  const step = 10n ** BigInt(decimals - 4);
  return (raw / step) * step;
}

/**
 * 25%, 50%, 75% and Max under an amount field. Any other amount is typed in
 * the field itself, so no chip stands for it.
 */
export function CashOutPercentChips({
  balance,
  decimals,
  current,
  maxActive,
  onPick,
  onMax,
  disabled,
}: {
  /** The whole balance this cash out spends, base units. */
  balance: bigint;
  decimals: number;
  /** The amount in the field now (base units), or null while it is not valid. */
  current: bigint | null;
  /** The whole balance is going out. */
  maxActive: boolean;
  /** A share was picked: the amount as plain text for the field. */
  onPick: (value: string) => void;
  onMax: () => void;
  disabled?: boolean;
}) {
  const shares = PERCENTS.map((pct) => ({ pct, wei: percentOf(balance, pct, decimals) })).filter((s) => s.wei > 0n);
  const shareOn = shares.find((s) => !maxActive && current === s.wei)?.pct ?? null;
  return (
    <div className="mt-3">
      <div role="group" aria-label="Amount" className="flex flex-wrap gap-1.5">
        {shares.map((s) => (
          <button
            key={s.pct}
            type="button"
            disabled={disabled}
            aria-pressed={shareOn === s.pct}
            onClick={() => onPick(trimZeros(formatUnitsPlain(s.wei, decimals)))}
            className="gl-chip tnum"
          >
            {s.pct}%
          </button>
        ))}
        <button type="button" disabled={disabled} aria-pressed={maxActive} onClick={onMax} className="gl-chip">
          Max
        </button>
      </div>
    </div>
  );
}

function formatUnitsPlain(wei: bigint, decimals: number): string {
  const neg = wei < 0n;
  const v = neg ? -wei : wei;
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  const frac = (v % base).toString().padStart(decimals, "0");
  return `${neg ? "-" : ""}${whole}${decimals > 0 ? `.${frac}` : ""}`;
}

function trimZeros(s: string): string {
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}

/** How long a hint stays before it fades by itself, ms (founder review, 22 Dec 2026: the banner read as an alarm). */
export const HINT_SHOW_MS = 4_000;
/** The fade itself, ms. */
const HINT_FADE_MS = 400;
/** After the pointer or focus leaves a hint it stays this much longer, ms. */
const HINT_AFTER_MS = 1_500;
/** The bottom of the screen a hint must clear to count as read: the phone nav bar and a little more, px. */
const HINT_CLEAR_BOTTOM_PX = 96;

/**
 * Quiet hints, one muted line each, under the field they are about: an address
 * or amount that ties this cash out back to you. Each fades out by itself a few
 * seconds after it comes into view (HINT_SHOW_MS), folds away without moving
 * the form in a jump, and stays gone for this cash out (`scope`, e.g. the
 * balance it spends: a new address or amount shows its own). While the pointer
 * or focus is on one it stays, so "Cash out somewhere else" can always be
 * reached. The region is always there, so a screen reader hears a hint when it
 * appears and nothing more. Nothing here blocks a cash out.
 */
export function CashOutWarnings({
  warnings,
  scope,
  onElsewhere,
  amountAction,
  disabled,
  className = "",
}: {
  warnings: CashOutWarning[];
  scope: string;
  /** "Cash out somewhere else": move to the address field. */
  onElsewhere?: () => void;
  /** A next step shown with a warning about the amount ("Cash out privately instead"). */
  amountAction?: ReactNode;
  /** A cash out is on its way: the actions wait. */
  disabled?: boolean;
  className?: string;
}) {
  const [gone, setGone] = useState<Set<string>>(() => new Set());
  const shown = warnings.filter((w) => !gone.has(`${scope}|${w.key}`));
  return (
    <div role="status" className={shown.length ? className : "sr-only"}>
      {shown.map((w) => (
        <FadingHint key={`${scope}|${w.key}`} onGone={() => setGone((s) => new Set(s).add(`${scope}|${w.key}`))}>
          {w.text}{" "}
          {w.aboutAddress && onElsewhere && (
            <button
              type="button"
              disabled={disabled}
              onClick={onElsewhere}
              className="-my-2 inline-flex min-h-10 cursor-pointer items-center font-medium text-foreground underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-foreground disabled:opacity-50"
            >
              Cash out somewhere else
            </button>
          )}
          {!w.aboutAddress && amountAction}
        </FadingHint>
      ))}
    </div>
  );
}

/**
 * One hint: shown, then faded and folded away and handed back (onGone). Its
 * clock starts once it is on screen, and it is held while hovered or focused.
 */
function FadingHint({ onGone, children }: { onGone: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  const [held, setHeld] = useState(false);
  const [fading, setFading] = useState(false);
  const [waited, setWaited] = useState(false);
  const goneRef = useRef(onGone);
  useEffect(() => {
    goneRef.current = onGone;
  }, [onGone]);
  // a hint below the fold, or under the phone's bottom bar, has not been read yet: its seconds start when it shows
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), {
      threshold: 1,
      rootMargin: `0px 0px -${HINT_CLEAR_BOTTOM_PX}px 0px`,
    });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  useEffect(() => {
    if (held || !seen) return;
    const t = window.setTimeout(() => {
      setWaited(true);
      setFading(true);
    }, waited ? HINT_AFTER_MS : HINT_SHOW_MS);
    return () => window.clearTimeout(t);
  }, [held, waited, seen]);
  useEffect(() => {
    if (!fading || held) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const t = window.setTimeout(() => goneRef.current(), still ? 0 : HINT_FADE_MS + 50);
    return () => window.clearTimeout(t);
  }, [fading, held]);
  const hold = () => {
    setHeld(true);
    setFading(false);
  };
  const out = fading && !held;
  return (
    // the row's height folds to nothing as it fades, so what is under it slides up instead of jumping
    <div
      ref={ref}
      onPointerEnter={hold}
      onPointerLeave={() => setHeld(false)}
      onFocus={hold}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHeld(false);
      }}
      style={{ transitionDuration: `${HINT_FADE_MS}ms` }}
      className={`grid transition-[grid-template-rows,opacity] ease-out motion-reduce:transition-none ${
        out ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100"
      }`}
    >
      <div className={`min-h-0 ${out ? "overflow-hidden" : ""}`}>
        <p className="flex items-start gap-2 pt-2 text-[12.5px] leading-relaxed text-mute">
          <InfoGlyph />
          <span className="min-w-0">{children}</span>
        </p>
      </div>
    </div>
  );
}

/**
 * What a cash out makes public and what stays private, said once, plainly,
 * where the person confirms it.
 */
export function CashOutPrivacyLine({ sender, pieces = false }: { sender: CashOutSender; pieces?: boolean }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] items-start gap-x-3 gap-y-1.5 rounded-[14px] border border-line px-4 py-3 text-[12.5px] leading-relaxed">
      <dt className="text-foreground">Public</dt>
      <dd className="text-soft">{publicLine({ sender, pieces })}</dd>
      <dt className="flex items-center gap-1.5 text-sealed">
        <LockGlyph />
        Private
      </dt>
      <dd className="text-soft">{PRIVATE_LINE}</dd>
    </dl>
  );
}

function InfoGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden className="mt-[3px] shrink-0 text-faint">
      <path d="M12 11v5.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="12" cy="7.75" r="1.05" fill="currentColor" />
      <circle cx="12" cy="12" r="8.75" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

function LockGlyph() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" stroke="currentColor" strokeWidth="2" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
