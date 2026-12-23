"use client";

/**
 * Prove on Stellar: that this account holds at least an amount, or that a
 * private payment was made to it (lib/proofs/stellarProof). The same two
 * proofs, made by the same circuits, as on the other vaults; only what they
 * are checked against differs. Made on this device, sealed for one reader and
 * an expiry, and never put on chain. `?mode=payment` opens on the second.
 */
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { formatUnits } from "viem";
import { formatRequestAmount } from "@/lib/amountText";
import { encodeStellarProof, type StellarProof } from "@/lib/proofs/stellarProof";
import { buildActivity, type Known } from "@/lib/stellarPrivate/activity";
import { STELLAR_NAME } from "@/lib/stellarPrivate/deployment";
import { fundsNotes, provablePayments } from "@/lib/stellarPrivate/holderProof";
import { track } from "@/lib/track";
import { EmptyCard, ExpiryPicker, Notice, ProofProgress, ProofShareCard, ProveLayout, SafeToShare, ShieldCheck, ShowsPanel, VerifierField } from "./prove/ProofParts";
import { expiresAtFor, longDate, proveFailReason, verifierLabel, type ExpiryId } from "./prove/proofUtils";
import { activityWhen } from "./StellarActivity";
import { StarknetAmountCard, starkAmountProblem } from "./StarknetParts";
import { parseStarkAmount } from "./StarknetAccount";
import { STELLAR_TOKEN, useStellar, type StellarProveEngine } from "./StellarAccount";
import { StellarError, StellarGate, stellarAmount } from "./StellarParts";
import { TokenLogo } from "./TokenLogo";

const { symbol, decimals } = STELLAR_TOKEN;
/** What a proof states, so every unit: the rest of the app shows two places. */
const exact = (v: bigint) => `${formatRequestAmount(formatUnits(v, decimals))} ${symbol}`;

const MODES = [
  { id: "funds", label: "At least" },
  { id: "payment", label: "Payment" },
] as const;
type Mode = (typeof MODES)[number]["id"];

export function StellarProve() {
  const st = useStellar();
  const router = useRouter();
  const pathname = usePathname();
  const mode: Mode = useSearchParams().get("mode") === "payment" ? "payment" : "funds";
  if (!st) return null;
  if (!st.tag || !st.prove) return <StellarGate />;
  return (
    <div className="space-y-6">
      <div role="tablist" aria-label="What to prove" className="inline-flex max-w-full rounded-full bg-surface-2 p-1 max-sm:flex max-sm:w-full dark:bg-panel dark:ring-1 dark:ring-line">
        {MODES.map((m) => (
          <button
            key={m.id}
            id={`xlm-prove-${m.id}`}
            type="button"
            role="tab"
            aria-selected={m.id === mode}
            aria-controls="xlm-prove-panel"
            onClick={() => router.replace(m.id === "funds" ? pathname : `${pathname}?mode=${m.id}`, { scroll: false })}
            className={`gl-tap h-8 whitespace-nowrap rounded-full px-4 text-[13px] transition-colors duration-200 max-sm:flex-auto max-sm:px-3 ${
              m.id === mode ? "bg-panel font-medium text-foreground shadow-card dark:bg-surface-2" : "text-mute hover:text-foreground"
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>
      <div id="xlm-prove-panel" role="tabpanel" aria-labelledby={`xlm-prove-${mode}`} className="min-w-0">
        {st.activity === null ? <Reading /> : mode === "funds" ? <Funds engine={st.prove} /> : <Payment engine={st.prove} />}
      </div>
    </div>
  );
}

/** Until the balance is read: its shape, or why it couldn't be read and a way to try again. */
function Reading() {
  const st = useStellar()!;
  const failed = st.error?.kind === "refresh";
  return (
    <section className="gl-card max-sm:p-5 sm:p-7" aria-busy={!failed}>
      {failed ? (
        <div className="space-y-4">
          <StellarError kind="refresh" />
          <button type="button" onClick={() => void st.refresh()} className="btn btn-ghost">
            Try again
          </button>
        </div>
      ) : (
        <div className="space-y-4" aria-label="Loading">
          <span className="gl-skeleton block h-6 w-56" />
          <span className="gl-skeleton block h-[120px]" />
        </div>
      )}
    </section>
  );
}

/** Who it is for, how long it is good for, and the wait while it is made: the end of both forms. */
function useMaking(kind: "funds" | "payment") {
  const [verifier, setVerifier] = useState("");
  const [expiry, setExpiry] = useState<ExpiryId>("7d");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<StellarProof | null>(null);
  const label = verifierLabel(verifier);
  async function create(make: (o: { verifier: string; expiresAt: number }) => Promise<StellarProof>) {
    if (busy || !label) return;
    setErr(null);
    setBusy(true);
    try {
      const proof = await make({ verifier: label, expiresAt: expiresAtFor(expiry) });
      setDone(proof);
      track("proof_created", { kind: proof.kind });
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : "That didn’t work. Try again.");
      track("proof_create_failed", { kind: `stellar-${kind}`, reason: proveFailReason(e) });
    } finally {
      setBusy(false);
    }
  }
  return {
    label, verifier, expiry, done, busy, create,
    again: () => setDone(null),
    /** `missing`: what is left to fill in, said beside the button. */
    form: (missing: string | null, onCreate: () => void): ReactNode => (
      <>
        <div className="mt-7 space-y-6 border-t border-line pt-6">
          <VerifierField value={verifier} onChange={setVerifier} />
          <ExpiryPicker value={expiry} onChange={setExpiry} />
        </div>
        <div className="mt-7 space-y-4">
          {err && <Notice tone="danger">{err}</Notice>}
          {busy ? (
            <ProofProgress kind={kind} />
          ) : (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <button type="button" onClick={onCreate} disabled={Boolean(missing) || !label} className="btn btn-ink btn-lg max-sm:w-full">
                <ShieldCheck className="h-4 w-4" />
                Create proof
              </button>
              {(missing || !label) && <span className="text-[13px] text-mute">{missing ?? "Say who it is for"}</span>}
            </div>
          )}
        </div>
      </>
    ),
  };
}

function Shared({ proof, headline, hidden, onEdit }: { proof: StellarProof; headline: string; hidden: { label: string; value: string }; onEdit: () => void }) {
  return (
    <ProofShareCard
      token={encodeStellarProof(proof)}
      headline={headline}
      rows={[
        { label: "For", value: proof.verifier },
        { label: "Good until", value: longDate(proof.expiresAt * 1000) },
        { label: "Network", value: STELLAR_NAME },
        hidden,
      ]}
      onEdit={onEdit}
    />
  );
}

const unset = <span className="text-faint">Not set yet</span>;
const sealedRows = (label: string, until: number) => [
  { label: "Who it is for", value: label.trim() || unset },
  { label: "Good until", value: longDate(until * 1000) },
];

// ---------------------------------------------------------------- at least

function Funds({ engine }: { engine: StellarProveEngine }) {
  const st = useStellar()!;
  const id = useId();
  const [text, setText] = useState("");
  const m = useMaking("funds");
  const total = st.privateBalance ?? 0n;
  // One proof covers up to four of the balance's pieces: usually all of it.
  const fit = fundsNotes(st.notes, st.asset, total);
  const most = "most" in fit ? fit.most : total;
  const least = parseStarkAmount(text, decimals);
  const problem = least !== null && least > most && least <= total ? `One proof can show up to ${stellarAmount(most)} ${symbol} of your balance` : starkAmountProblem(text, STELLAR_TOKEN, total);

  const shown = m.done ? BigInt(m.done.least) : least;
  const aside = (
    <>
      <ShowsPanel
        shows={[
          { label: "At least", value: shown && !(problem && !m.done) ? exact(shown) : unset },
          ...sealedRows(m.done?.verifier ?? m.label ?? "", m.done?.expiresAt ?? expiresAtFor(m.expiry)),
        ]}
        never={["Your balance", "Your private address", "Your wallet", "Your history"]}
        note={
          <ul className="space-y-2">
            <li>If you later spend the money behind the proof, whoever has it can tell it was spent, and when.</li>
            <li>A cash out from this browser moves that money to a fresh balance first, so the proof doesn&apos;t lead to where it went.</li>
          </ul>
        }
      />
      <SafeToShare />
    </>
  );
  if (m.done)
    return (
      <ProveLayout aside={aside}>
        <Shared proof={m.done} headline={`Holds at least ${exact(BigInt(m.done.least))}`} hidden={{ label: "Balance", value: "Hidden" }} onEdit={m.again} />
      </ProveLayout>
    );
  if (total === 0n)
    return (
      <ProveLayout aside={aside}>
        <EmptyCard
          title="No private balance yet"
          body="Add money first, or accept a payment you were sent. Then you can prove you hold it, without showing anything else."
          action={
            <Link href="/app/vault?tab=shield" className="btn btn-ink">
              Add privately
            </Link>
          }
        />
      </ProveLayout>
    );
  return (
    <ProveLayout aside={aside}>
      <section className="gl-card min-w-0 max-sm:p-5 sm:p-7">
        <h2 className="text-[17px] text-foreground">Prove you hold at least an amount</h2>
        <p className="mt-1 max-w-[52ch] text-[13.5px] leading-relaxed text-mute">They see that you hold at least what you name. Your balance stays hidden.</p>
        <div className="mt-6">
          <StarknetAmountCard
            id={`${id}-least`}
            label="At least"
            balanceLabel={most < total ? "One proof can show" : "Private balance"}
            balance={most}
            token={STELLAR_TOKEN}
            amount={text}
            onAmount={setText}
            problem={problem}
            disabled={m.busy}
          />
        </div>
        {m.form(problem ? "Change the amount" : least === null ? "Enter an amount" : null, () => void m.create((o) => engine.funds({ least: least!, ...o })))}
      </section>
    </ProveLayout>
  );
}

// ---------------------------------------------------------------- a payment

const NO_ROWS: never[] = [];

function Payment({ engine }: { engine: StellarProveEngine }) {
  const st = useStellar()!;
  const ids = useId();
  const rows = useMemo(() => provablePayments(st.activity ?? NO_ROWS), [st.activity]);
  const read = st.known;
  const [known, setKnown] = useState<Known | null>(null);
  useEffect(() => {
    if (!read || !rows.length) return;
    let live = true;
    void read(rows).then((k) => live && setKnown(k)).catch(() => {});
    return () => {
      live = false;
    };
  }, [read, rows]);
  const items = useMemo(() => buildActivity(rows, known), [rows, known]);
  const [picked, setPicked] = useState<bigint | null>(null);
  const [reveal, setReveal] = useState(true);
  const [text, setText] = useState("");
  const m = useMaking("payment");

  const at = Math.max(0, rows.findIndex((r) => r.note === picked));
  const row = rows[at];
  const least = parseStarkAmount(text, decimals);
  const problem = reveal || !row ? null : starkAmountProblem(text, STELLAR_TOKEN, null) ?? (least !== null && least > row.amount ? `Can’t be more than you received: ${stellarAmount(row.amount)} ${symbol}` : null);

  const done = m.done;
  const showing = done ? done.amount !== null : reveal;
  const figure = done ? BigInt(done.least) : reveal ? (row?.amount ?? null) : problem ? null : least;
  const aside = (
    <>
      <ShowsPanel
        shows={[
          { label: "Amount", value: figure ? (showing ? exact(figure) : `At least ${exact(figure)}`) : unset },
          ...sealedRows(done?.verifier ?? m.label ?? "", done?.expiresAt ?? expiresAtFor(m.expiry)),
        ]}
        never={[...(showing ? [] : ["The exact amount"]), "Your balance", "Your other payments", "Your private address"]}
        note={<p>The proof points at this payment&apos;s record in the vault, so they can see when it landed. It shows a private payment was made, not who paid whom.</p>}
      />
      <SafeToShare />
    </>
  );
  if (done)
    return (
      <ProveLayout aside={aside}>
        <Shared
          proof={done}
          headline={done.amount !== null ? `A payment of ${exact(BigInt(done.amount))}` : `A payment of at least ${exact(BigInt(done.least))}`}
          hidden={{ label: "Exact amount", value: done.amount !== null ? "Shown" : "Hidden" }}
          onEdit={m.again}
        />
      </ProveLayout>
    );
  if (!row)
    return (
      <ProveLayout aside={aside}>
        <EmptyCard
          title={st.incoming.length ? "Accept the payment first" : "No received payments yet"}
          body={st.incoming.length ? "A payment can be proved once you have accepted it." : "When someone pays you privately and you accept it, it shows up here, and you can prove it to anyone."}
          action={
            <Link href="/app/vault?tab=move&mode=receive" className="btn btn-ink">
              Go to Receive
            </Link>
          }
        />
      </ProveLayout>
    );
  return (
    <ProveLayout aside={aside}>
      <section className="gl-card min-w-0 max-sm:p-5 sm:p-7">
        <h2 className="text-[17px] text-foreground">Prove you were paid</h2>
        <p className="mt-1 max-w-[52ch] text-[13.5px] leading-relaxed text-mute">Pick a payment you received. Show the amount, or only that it was at least a figure you choose.</p>

        <p id={`${ids}-pay`} className="mt-6 text-[13px] text-mute">
          Payment
        </p>
        <ul role="radiogroup" aria-labelledby={`${ids}-pay`} className="mt-2 max-h-[300px] space-y-2 overflow-y-auto">
          {rows.map((r, i) => (
            <li key={String(r.note)}>
              <Choice on={i === at} onPick={() => setPicked(r.note!)} disabled={m.busy}>
                <TokenLogo id="usdc" symbol={symbol} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="tnum block break-words text-[16px] text-foreground">
                    {stellarAmount(r.amount)} <span className="text-mute">{symbol}</span>
                  </span>
                  <span className="block truncate text-[12px] text-mute">{["Received privately", activityWhen(items[i]!)].filter(Boolean).join(", ")}</span>
                </span>
              </Choice>
            </li>
          ))}
        </ul>

        <p id={`${ids}-show`} className="mt-6 text-[13px] text-mute">
          What they see
        </p>
        <div role="radiogroup" aria-labelledby={`${ids}-show`} className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {([
            [true, "The amount", exact(row.amount)],
            [false, "Only at least…", "The exact amount stays hidden"],
          ] as const).map(([value, label, hint]) => (
            <Choice key={label} on={reveal === value} onPick={() => setReveal(value)} disabled={m.busy}>
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] text-foreground">{label}</span>
                <span className="tnum mt-0.5 block text-[12.5px] text-mute">{hint}</span>
              </span>
            </Choice>
          ))}
        </div>
        {!reveal && (
          <div className="mt-4">
            <StarknetAmountCard id={`${ids}-least`} label="At least" balanceLabel="You received" balance={row.amount} token={STELLAR_TOKEN} amount={text} onAmount={setText} problem={problem} disabled={m.busy} />
          </div>
        )}
        {m.form(problem ? "Change the amount" : !reveal && least === null ? "Enter the minimum to show" : null, () => void m.create((o) => engine.payment({ note: row.note!, least: reveal ? null : least, ...o })))}
      </section>
    </ProveLayout>
  );
}

/** One of a few, as a wide button with its dot. */
function Choice({ on, onPick, disabled, children }: { on: boolean; onPick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      disabled={disabled}
      onClick={onPick}
      className={`flex min-h-[60px] w-full items-center gap-3 rounded-[14px] border px-4 py-2.5 text-left transition-colors ${on ? "border-foreground bg-panel" : "border-line hover:border-line-strong hover:bg-surface"}`}
    >
      {children}
      <span aria-hidden className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border transition-colors ${on ? "border-foreground bg-foreground" : "border-line-strong"}`}>
        {on && <span className="h-2 w-2 rounded-full bg-panel" />}
      </span>
    </button>
  );
}
