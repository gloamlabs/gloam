"use client";

/**
 * The pieces every Stellar screen shares, drawn like their Starknet twins: the
 * open-your-account card, the wait, the one action button, and the plain card
 * for a part of the app Stellar doesn't have.
 */
import Link from "next/link";
import { useSyncExternalStore, type ReactNode } from "react";
import { gloamPasskeys, noGloamPasskeys, onGloamPasskeys } from "@/lib/gloamPasskeys";
import { Spinner } from "@/components/ui/Spinner";
import { displayAmount } from "@/lib/amountShort";
import { STELLAR_NAME } from "@/lib/stellarPrivate/deployment";
import { STELLAR_CODES } from "@/lib/stellarPrivate/gloamCodes";
import { STELLAR_PRIVACY_NOTE } from "@/lib/stellarPrivate/vaultActions";
import { shortStep } from "@/lib/waitProgress";
import { GloamRootOpen } from "./GloamAccountParts";
import { SolanaSteps } from "./SolanaParts";
import { STELLAR_TOKEN, shortStellar, useStellar, type StellarTask, type StellarTaskKind } from "./StellarAccount";
import { TokenLogo } from "./TokenLogo";
import { WalletMenu } from "./WalletMenu";

/** An amount as shown: two places, cut down (lib/amountShort). */
export const stellarAmount = (v: bigint) => displayAmount(v, STELLAR_TOKEN.decimals);

export function StellarSteps({ task, amount, className = "" }: { task: StellarTask | null; amount?: string; className?: string }) {
  // SolanaSteps draws only the steps; Stellar's own kinds don't matter to it.
  return <SolanaSteps task={task ? { ...task, kind: "setup" } : null} amount={amount} className={className} />;
}

function SentGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="m5.5 12.5 4 4 9-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The one action's button: while its wait runs it says where it is in a word or two, and ignores more taps. */
export function StellarActionButton({
  kind,
  label,
  stop,
  onClick,
  className = "btn btn-ink btn-lg btn-block",
}: {
  kind: StellarTaskKind;
  label: string;
  /** Why it can't go yet, said on the button. */
  stop?: string | null;
  onClick: () => void;
  className?: string;
}) {
  const task = useStellar()?.task ?? null;
  const mine = task?.kind === kind;
  const word = task && mine ? shortStep(task) : "";
  return (
    <button
      type="button"
      aria-busy={mine || undefined}
      disabled={!mine && (Boolean(stop) || Boolean(task))}
      onClick={() => {
        if (!task && !stop) onClick();
      }}
      className={className}
    >
      {mine ? (
        <>
          {word === "Sent" ? <SentGlyph /> : <Spinner />}
          <span className="truncate">{word}</span>
        </>
      ) : (
        (stop ?? label)
      )}
    </button>
  );
}

export function StellarError({ kind, className = "" }: { kind: StellarTaskKind | StellarTaskKind[]; className?: string }) {
  const error = useStellar()?.error;
  if (!error || !(Array.isArray(kind) ? kind : [kind]).includes(error.kind)) return null;
  return (
    <p role="alert" className={`break-words rounded-xl bg-danger-soft px-4 py-3 text-[13.5px] leading-relaxed text-danger ${className}`}>
      {error.message}
    </p>
  );
}

/** What Stellar shows, said once, quietly. */
export function StellarPrivacyNote({ className = "" }: { className?: string }) {
  return <p className={`text-[12.5px] leading-relaxed text-mute ${className}`}>{STELLAR_PRIVACY_NOTE}</p>;
}

/** Why Gloam's relay can't send a payment now, or null when it can. */
export function relayStop(relay: { on: boolean; funded: boolean } | null): string | null {
  if (!relay) return "One moment";
  return relay.on && relay.funded ? null : "Paused for a moment";
}

export function StellarPaused() {
  const relay = useStellar()?.relay;
  if (!relay || (relay.on && relay.funded)) return null;
  return (
    <p className="mt-4 rounded-[16px] bg-warn-soft px-4 py-3 text-[13px] leading-relaxed text-warn">
      Payments and cash outs on {STELLAR_NAME} are paused for a moment. Your balance is safe. Try again later.
    </p>
  );
}

const seedFromRoot = (root: Uint8Array, kind: "passkey" | "code", index: number) =>
  import("@/lib/stellarPrivate/account").then((a) => a.seedFromGloamRoot(root, kind, index));

/**
 * Until the private account is open: connect a wallet, then open it. A browser
 * wallet signs, a Gloam wallet uses its passkey or a backup code, and someone
 * with only a Stellar wallet signs in Freighter. A device that opened it
 * before reopens it with no prompt. The same card on every Stellar screen, under
 * `lead` when a link brought someone here.
 */
export function StellarGate({ lead }: { lead?: ReactNode }) {
  const st = useStellar();
  const passkeys = useSyncExternalStore(onGloamPasskeys, gloamPasskeys, noGloamPasskeys);
  if (!st) return null;
  const { wallet } = st;
  const wait = (
    <>
      <StellarSteps task={st.task?.kind === "setup" ? st.task : null} className="mt-4" />
      <StellarError kind="setup" className="mt-4" />
    </>
  );

  let body: ReactNode;
  if (!wallet) {
    body = (
      <>
        <h2 className="t-title text-foreground">Connect a wallet</h2>
        <p className="mt-1.5 max-w-[56ch] text-[14px] leading-relaxed text-mute">
          Sign in, connect the wallet you already use with Gloam, or open with a Stellar wallet.
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-2">
          <WalletMenu />
          <StellarActionButton kind="setup" label="Use Freighter" onClick={() => void st.openWithFreighter()} className="btn btn-ghost" />
        </div>
        {wait}
      </>
    );
  } else if (st.restoring) {
    body = (
      <p role="status" aria-live="polite" className="flex items-center gap-2.5 text-[14px] text-foreground">
        <Spinner />
        Opening your private account
      </p>
    );
  } else if (wallet.gloam) {
    body = (
      <>
        <h2 className="t-title text-foreground">Open your private account</h2>
        <GloamRootOpen
          key={wallet.address}
          owner={wallet.address}
          passkeys={passkeys}
          task={st.task}
          returning={false}
          codes={STELLAR_CODES}
          seedFromRoot={seedFromRoot}
          open={(opener) => void st.setUp(opener)}
          action={(label, onClick, stop) => (
            <div className="mt-5">
              <StellarActionButton kind="setup" label={label} stop={stop ?? null} onClick={onClick} />
            </div>
          )}
        />
        {wait}
      </>
    );
  } else {
    body = (
      <>
        <h2 className="t-title text-foreground">Open your private account</h2>
        <p className="mt-1.5 max-w-[56ch] text-[14px] leading-relaxed text-mute">
          Your wallet signs one message, twice the first time. It opens the same private account on any device, so there is nothing to back up.
        </p>
        <div className="mt-5 flex items-center gap-3 rounded-[16px] border border-line px-3 py-2.5">
          <TokenLogo id="stellar" symbol="Stellar" size={32} network />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] text-foreground">{STELLAR_NAME}</span>
            <span className="tnum block truncate text-[12.5px] text-mute">Opened by {shortStellar(wallet.address)}</span>
          </span>
        </div>
        <div className="mt-5">
          <StellarActionButton kind="setup" label="Sign to open" onClick={() => void (wallet.freighter ? st.openWithFreighter() : st.setUp())} />
        </div>
        {wait}
      </>
    );
  }

  const card = (
    <section className="gl-card p-5 sm:p-7">
      {body}
      <div className="mt-6 border-t border-line pt-5">
        <StellarPrivacyNote />
      </div>
    </section>
  );
  return lead ? (
    <div className="space-y-6">
      {lead}
      {card}
    </div>
  ) : (
    card
  );
}

/** A part of the app Stellar doesn't have yet, said plainly, with the way back. */
export function StellarNotHere() {
  return (
    <div className="gl-card max-w-[620px] p-6 sm:p-8">
      <p className="t-title text-foreground">Not on Stellar yet</p>
      <p className="mt-2 max-w-[52ch] text-[14px] leading-relaxed text-mute">
        On Stellar, Gloam adds, pays privately, runs payroll, receives, cashes out and makes proofs. Pick another network from the menu for the rest.
      </p>
      <Link href="/app/vault" className="btn btn-ghost mt-5">
        Open the Vault
      </Link>
    </div>
  );
}
