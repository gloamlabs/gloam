"use client";

/**
 * Pay from more than one balance (lib/multiNotePay): what the payment will be
 * before it is sent, and each part's progress once it goes. One payment on
 * screen, said plainly to go as several private payments from several balances.
 */
import type { MultiNotePlan } from "@gloamtrade/sdk";
import type { Hex } from "viem";
import { assetLabel, formatAssetAmount, formatAssetLabel, type LocalNote } from "@/lib/shield";
import {
  multiPayDone,
  multiPayRest,
  multiPayRetryable,
  multiPaySent,
  multiPayUnsure,
  type MultiPartState,
  type MultiPayRun,
} from "@/lib/multiNotePay";

const COUNT_WORDS = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const count = (n: number) => COUNT_WORDS[n] ?? String(n);

/** Under the amount, when the balance picked can't cover it on its own. */
export function MultiNotePlanCard({
  plan,
  blocker,
  onUseBalance,
  disabled,
}: {
  plan: MultiNotePlan<LocalNote>;
  /** Why it can't go as several payments here, in plain words, or null. */
  blocker: string | null;
  /** One other balance covers it: pick that one. */
  onUseBalance: (id: string) => void;
  disabled?: boolean;
}) {
  const parts = plan.parts;
  if (plan.kind === "single") {
    const only = parts[0]!;
    return (
      <div className="rounded-[16px] bg-surface px-4 py-3.5 text-[13px] leading-relaxed">
        <p className="text-foreground">
          This balance holds less than that. Your{" "}
          <span className="tnum">{formatAssetLabel(only.noteAmount.toString(), only.note.asset)}</span> balance covers it.
        </p>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onUseBalance(only.noteId)}
          className="mt-2 inline-flex min-h-10 items-center font-medium text-foreground underline underline-offset-4 disabled:opacity-50"
        >
          Pay from that balance
        </button>
      </div>
    );
  }
  if (plan.kind === "short" || plan.kind === "too_many") {
    return null;
  }
  const asset = parts[0]!.note.asset;
  const symbol = assetLabel(asset);
  return (
    <div className="rounded-[16px] bg-sealed-soft px-4 py-4 sm:px-5" aria-live="polite">
      <p className="text-[13px] font-medium text-sealed">{`Sent as ${count(parts.length)} private payments`}</p>
      <p className="mt-1 text-[13px] leading-relaxed text-foreground">
        {`No one balance holds ${formatAssetLabel(plan.amount.toString(), asset)}, so it comes from ${count(parts.length)} of them.`}
      </p>
      <ul className="mt-2">
        {parts.map((p) => (
          <li key={p.noteId} className="flex items-baseline justify-between gap-3 py-1.5 text-[14px]">
            <span className="tnum text-foreground">
              {formatAssetAmount(p.amount.toString(), asset)} <span className="text-mute">{symbol}</span>
            </span>
            <span className="tnum text-right text-[12.5px] text-mute">
              {p.change > 0n
                ? `from ${formatAssetAmount(p.noteAmount.toString(), asset)}, ${formatAssetAmount(p.change.toString(), asset)} stays yours`
                : "all of one balance"}
            </span>
          </li>
        ))}
      </ul>
      {blocker ? (
        <p role="alert" className="mt-2 text-[12.5px] leading-relaxed text-warn">
          {blocker}
        </p>
      ) : (
        <p className="mt-2 text-[12.5px] leading-relaxed text-mute">
          They go one after another through the Gloam relay, so the chain can show they were sent together. The amounts
          and who you pay stay hidden.
        </p>
      )}
    </div>
  );
}

/** Why the amount can't be paid from these balances, for the line under the amount; null when it can. */
export function multiNoteShortLine(plan: MultiNotePlan<LocalNote> | null, asset: string): string | null {
  if (!plan) return null;
  if (plan.kind === "short") {
    return `Your ${assetLabel(asset)} balances hold ${formatAssetLabel(plan.available.toString(), asset)} in all, ${formatAssetLabel(plan.short.toString(), asset)} short of this.`;
  }
  if (plan.kind === "too_many") {
    return `This needs ${plan.needed} of your ${assetLabel(asset)} balances. One payment can come from up to ${plan.maxParts}, which hold ${formatAssetLabel(plan.most.toString(), asset)}.`;
  }
  return null;
}

const STATE_WORDS: Record<MultiPartState, string> = {
  waiting: "Waiting",
  proving: "Proving",
  sending: "Sending",
  landing: "Landing",
  landed: "Landed",
  failed: "Didn't go through",
  unknown: "May have gone out",
};

/** Each part's progress, and what is left once it stops. */
export function MultiNoteProgress({
  run,
  running,
  explorerTx,
  onRetry,
  onPayRest,
  onDone,
}: {
  run: MultiPayRun;
  /** A pass is under way: no buttons. */
  running: boolean;
  explorerTx: (hash: Hex) => string;
  /** Sends the parts that did not land, each from its own balance. */
  onRetry: () => void;
  /** A part's balance is gone: the rest, as a new payment to review. */
  onPayRest: (rest: bigint) => void;
  onDone: () => void;
}) {
  const asset = run.asset;
  const done = multiPayDone(run);
  const sent = multiPaySent(run);
  const rest = multiPayRest(run);
  const unsure = multiPayUnsure(run);
  const n = run.parts.length;
  const total = formatAssetLabel(run.amount, asset);
  const title = done
    ? `Paid ${total} to ${run.toLabel}`
    : running || sent === 0n
      ? `Paying ${total} to ${run.toLabel}`
      : `Sent ${formatAssetAmount(sent.toString(), asset)} of ${total} to ${run.toLabel}`;
  const memoFailed = run.parts.filter((p) => p.state === "landed" && p.memo === "failed").map((p) => p.index);
  const memoWaiting = run.parts.some((p) => p.state === "landed" && !p.memo);
  return (
    <div className="rounded-[16px] border border-line px-4 py-4 sm:px-5">
      <p className="tnum text-[14.5px] text-foreground">{title}</p>
      <p className="mt-0.5 text-[12.5px] text-mute">{`As ${count(n)} private payments, one from each balance`}</p>
      <ul className="mt-2 divide-y divide-line" aria-live="polite">
        {run.parts.map((p) => {
          const busy = p.state === "proving" || p.state === "sending" || p.state === "landing";
          const bad = p.state === "failed" || p.state === "unknown";
          return (
            <li key={p.index} className="py-2.5">
              <div className="flex items-center justify-between gap-3 text-[14px]">
                <span className="tnum text-foreground">
                  <span className="text-mute">{`${p.index}.`}</span> {formatAssetAmount(p.amount, asset)}{" "}
                  <span className="text-mute">{assetLabel(asset)}</span>
                </span>
                <span className={`flex items-center gap-2 text-[12.5px] ${bad ? "text-warn" : "text-mute"}`}>
                  {busy && <Dot />}
                  {`${STATE_WORDS[p.state]}${busy ? "…" : ""}`}
                  {p.state === "landed" && p.hash && (
                    <a
                      href={explorerTx(p.hash)}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium text-foreground underline-offset-4 hover:underline"
                    >
                      View
                    </a>
                  )}
                </span>
              </div>
              {p.error && bad && <p className="mt-1 text-[12.5px] leading-relaxed text-soft">{p.error}</p>}
            </li>
          );
        })}
      </ul>

      {!running && done && (
        <p className="mt-2 text-[12.5px] leading-relaxed text-mute">
          {memoFailed.length
            ? `Their heads-up for payment ${memoFailed.join(" and ")} didn't post. Its code is under Sent links: share it with them.`
            : memoWaiting
              ? "Letting them know privately…"
              : "They've been told privately. Who you paid and how much stay hidden."}
        </p>
      )}
      {!running && !done && (
        <p className="mt-2 text-[12.5px] leading-relaxed text-mute">
          {unsure
            ? "Nothing else goes out until that payment shows on chain. Check again in a minute."
            : sent > 0n
              ? `${formatAssetLabel(rest.toString(), asset)} is still to send. What landed is never sent again.`
              : "Nothing was sent."}
        </p>
      )}

      {!running && (
        <div className="mt-3 flex flex-wrap gap-2">
          {!done && multiPayRetryable(run) && (
            <button type="button" onClick={onRetry} className="btn btn-ink btn-sm">
              {unsure ? "Check again" : sent > 0n ? "Send the rest" : "Try again"}
            </button>
          )}
          {!done && !multiPayRetryable(run) && rest > 0n && (
            <button type="button" onClick={() => onPayRest(rest)} className="btn btn-ink btn-sm">
              Pay the rest
            </button>
          )}
          <button type="button" onClick={onDone} className="btn btn-quiet btn-sm">
            Done
          </button>
        </div>
      )}
    </div>
  );
}

function Dot() {
  return <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-sealed motion-reduce:animate-none" />;
}
