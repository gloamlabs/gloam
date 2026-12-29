"use client";

import { useId, useRef, useState } from "react";
import { amountTextError } from "@/lib/amountText";
import { readDemo } from "@/lib/demoFlag";
import { getActiveNetwork } from "@/lib/networks";
import { noteOwnerProblem } from "@/lib/noteVault";
import { encodeProof, FUNDS_MAX_NOTES, proveFunds } from "@/lib/proofs";
import {
  assetDecimals, assetLabel, formatAssetAmountExact, parseAssetAmount,
  updateLocalNotes, type LocalNote,
} from "@/lib/shield";
import {
  AssetMark, ExpiryPicker, LockIcon, NoBalanceCard, Notice, ProofShareCard,
  ProveLayout, ShieldCheck, VerifierField,
} from "./ProofParts";
import {
  expiresAtFor, isFundsNote, logoIdFor, longDate, networkFor, verifierLabel, type ExpiryId,
} from "./proofUtils";

type Snapshot = { id: string; notes: LocalNote[] };
type Stage = "edit" | "confirm" | "saving" | "proving" | "short" | "blocked" | "failed";
type Ready = { token: string; demo: boolean; until: number };

export function FundsFlow({ notes }: { notes: LocalNote[] }) {
  const groups = new Map<string, Snapshot>();
  for (const note of notes.filter(isFundsNote)) {
    const id = [note.chainId, note.pool.toLowerCase(), note.asset.toLowerCase()].join("/");
    if (!groups.has(id)) groups.set(id, { id, notes: [] });
    groups.get(id)!.notes.push(note);
  }
  const options = Array.from(groups.values());
  for (const group of options) group.notes.sort((a, b) => a.commitment < b.commitment ? -1 : a.commitment > b.commitment ? 1 : 0);
  const [choice, setChoice] = useState("");
  const snapshot = groups.get(choice) ?? options[0];
  if (!snapshot) return <NoBalanceCard />;
  // Drop stale review and share UI on any change to the statement's inputs.
  const key = [snapshot.id, ...snapshot.notes.map(n => n.commitment)].join("/");
  return <Review key={key} snapshot={snapshot} options={options} select={setChoice} />;
}

function Review({ snapshot, options, select }: {
  snapshot: Snapshot; options: Snapshot[]; select: (id: string) => void;
}) {
  const id = useId();
  const running = useRef(false);
  const [amount, setAmount] = useState("");
  const [reader, setReader] = useState("");
  const [expiry, setExpiry] = useState<ExpiryId>("1d");
  const [until, setUntil] = useState(0);
  const [stage, setStage] = useState<Stage>("edit");
  const [ready, setReady] = useState<Ready | null>(null);
  const { notes } = snapshot;
  const { asset, chainId, pool } = notes[0]!;
  const symbol = assetLabel(asset);
  const network = networkFor(chainId)?.label ?? `Chain ${chainId}`;
  const threshold = parseAssetAmount(amount, asset);
  const invalid = amountTextError(amount, assetDecimals(asset));
  const label = verifierLabel(reader);
  const tooMany = notes.length > FUNDS_MAX_NOTES;
  const valid = !invalid && !tooMany && !!label && threshold != null && threshold > 0n && threshold < (1n << 128n);
  const summary = threshold ? `${formatAssetAmountExact(threshold, asset)} ${symbol}` : "";
  const busy = stage === "saving" || stage === "proving";

  async function confirm() {
    if (running.current || stage !== "confirm" || !valid || !threshold || !label) return;
    running.current = true;
    setStage("saving");
    try {
      const { reviewFunds, saveQuestion } = await import("@/lib/raspel/funds");
      if (until <= Math.floor(Date.now() / 1000) || notes.some(n => noteOwnerProblem(n))) {
        setStage("failed");
        return;
      }
      const demo = readDemo();
      const active = getActiveNetwork();
      if (!demo && (active.chainId !== chainId || active.pool?.toLowerCase() !== pool.toLowerCase())) {
        setStage("failed");
        return;
      }
      const result = await reviewFunds({
        chainId, pool, asset, threshold, notes, verifier: label, expiresAt: until,
      }, demo, saveQuestion, async args => {
        setStage("proving");
        if (readDemo() !== demo) throw new Error("Session changed");
        const at = Date.now();
        if (args.notes.some(n => noteOwnerProblem(n))) throw new Error("Account changed");
        await updateLocalNotes(Object.fromEntries(args.notes.map(n => [n.id, { fundsProofAt: at }])));
        return proveFunds(args);
      });
      if (result.kind !== "ready") {
        setStage(result.kind);
        return;
      }
      if (notes.some(n => noteOwnerProblem(n)) || readDemo() !== demo || until <= Math.floor(Date.now() / 1000)) throw new Error("Session changed");
      setReady({ token: encodeProof(result.proof), demo, until });
      setStage("edit");
    } catch {
      setStage("failed");
    } finally {
      running.current = false;
    }
  }

  const aside = (
    <section className="gl-card space-y-4 p-5 text-[13.5px] leading-relaxed text-mute">
      <h3 className="flex items-center gap-2 text-[15px] text-foreground"><LockIcon /> What they can learn</h3>
      <p>Anyone with the proof can see the minimum, asset, network, reader label and expiry. The proof leaves out your exact total.</p>
      <p>Each included balance has a public spend marker. Readers can link repeat proofs and tell when that balance is spent.</p>
      <div className="border-t border-line pt-4">
        <p className="text-foreground">One minimum per balance</p>
        <p className="mt-1">This browser saves the question even if you fall short. A different minimum, another set using any of these balances, or a minimum payment receipt for one of them will be blocked. Clearing site data erases the record.</p>
      </div>
    </section>
  );

  return (
    <ProveLayout aside={aside}>
      {ready ? (
        <ProofShareCard token={ready.token} badge={ready.demo ? "Demo only" : "Proof ready"}
          headline={<>Holds at least {summary}</>}
          rows={[{ label: "For", value: label }, { label: "Network", value: network },
            { label: "Good until", value: longDate(ready.until * 1000) }]}
          onEdit={() => setReady(null)} />
      ) : (
        <section className="gl-card space-y-5 p-5 sm:p-7">
          <div>
            <h2 className="text-[22px] font-light tracking-tight text-foreground">
              {stage === "edit" ? "Prove funds" : "Review the request"}
            </h2>
            <p className="mt-1 text-[14px] leading-relaxed text-mute">
              {stage === "edit" ? "Enter the minimum they asked for. Your total stays off the form." : "Nothing goes to the reader unless you share a proof."}
            </p>
          </div>
          {stage === "edit" ? (
            <>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Asset">
                {options.map(group => {
                  const n = group.notes[0]!;
                  const name = assetLabel(n.asset);
                  return <button type="button" key={group.id} aria-pressed={snapshot.id === group.id}
                    className="inline-flex min-h-11 items-center gap-2 rounded-full border border-line px-3 text-[14px] aria-pressed:border-foreground"
                    onClick={() => select(group.id)}>
                    <AssetMark symbol={name} id={logoIdFor(n.asset, n.chainId)} size={24} />{name}
                    {options.some(g => g !== group && g.notes[0]!.asset.toLowerCase() === n.asset.toLowerCase()) &&
                      <span className="text-mute">{n.pool.slice(-6)}</span>}
                  </button>;
                })}
              </div>
              <div>
                <label className="text-[13px] text-mute" htmlFor={id}>At least</label>
                <div className="gl-inputcard mt-2 flex items-center gap-3 rounded-[16px] px-4 py-3">
                  <input id={id} inputMode="decimal" autoComplete="off" maxLength={80}
                    value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00"
                    className="gl-amount-input tnum min-w-0 flex-1 bg-transparent text-[32px] font-light outline-none! placeholder:text-faint" />
                  <span className="text-mute">{symbol}</span>
                </div>
                {invalid && <Notice tone="warn">{invalid}</Notice>}
                {threshold != null && threshold >= (1n << 128n) && <Notice tone="warn">This minimum is too large.</Notice>}
              </div>
              <VerifierField value={reader} onChange={setReader} />
              <ExpiryPicker value={expiry} onChange={setExpiry} />
              {tooMany && <Notice tone="warn">This vault has more than four eligible balances for this asset. This check needs the full set and cannot run.</Notice>}
              <button type="button" disabled={!valid} className="btn btn-ink btn-lg max-sm:w-full"
                onClick={() => { setUntil(expiresAtFor(expiry)); setStage("confirm"); }}>Review request</button>
            </>
          ) : (
            <>
              <div className="space-y-2 break-words rounded-2xl bg-surface px-5 py-4">
                <p className="text-[13px] text-mute">For {label}</p>
                <p className="tnum text-[26px] font-light leading-tight">At least {summary}</p>
                <p className="text-[13px] text-mute">{network} · {notes.length} eligible {notes.length === 1 ? "balance" : "balances"} · Expires {longDate(until * 1000)}</p>
              </div>
              {stage === "confirm" && <p className="text-[14px] leading-relaxed text-mute">This uses all eligible balances for this asset in this vault. Confirming saves this minimum before checking funds. Only this same question can be repeated with these balances, even if proof creation fails.</p>}
              {stage === "blocked" && <Notice tone="warn">Privacy limit reached. An earlier check used these balances differently. We stopped before checking the amount. This says nothing about whether you qualify.</Notice>}
              {stage === "short" && <Notice tone="warn">These balances cannot cover the minimum. The question was saved. No proof was created and no reply was sent.</Notice>}
              {stage === "failed" && <Notice tone="danger">We could not complete this check. Nothing is available to share. The question may already be saved.</Notice>}
              {busy ? <p role="status" className="text-mute">{stage === "saving" ? "Checking disclosure history…" : "Creating proof…"}</p> :
                <div className="flex flex-wrap gap-3">
                  {stage === "confirm" && <button type="button" className="btn btn-ink btn-lg" onClick={() => void confirm()}><ShieldCheck className="h-4 w-4" />Save and check</button>}
                  <button type="button" className="btn btn-ghost btn-lg" onClick={() => setStage("edit")}>Edit request</button>
                </div>}
            </>
          )}
        </section>
      )}
    </ProveLayout>
  );
}
