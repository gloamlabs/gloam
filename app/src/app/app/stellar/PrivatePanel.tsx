"use client";

import { useState } from "react";
import { label, usePrivate, type PrivateProps } from "@/lib/stellarPrivate/usePrivate";
import { display } from "@/lib/stellarPrivate/flow";
import { webProof } from "./webProof";

const secondary = "min-h-11 rounded-full bg-surface px-4 py-2 text-sm font-medium disabled:opacity-50";
const primary = "w-full min-h-12 rounded-full bg-foreground px-4 py-3 text-sm font-medium text-background disabled:opacity-50";
const field = "w-full min-w-0 rounded-xl border border-line bg-panel p-3 text-base";
const muted = "text-sm leading-relaxed text-mute";

export default function PrivatePanel(props: PrivateProps) {
  const p = usePrivate(props, {
    prove: webProof,
    load: async key => localStorage.getItem(key),
    store: async (key, value) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value),
  });
  const [copied, setCopied] = useState("");
  const review = p.review;
  return (
    <section className="mt-4 space-y-4 rounded-3xl border border-line bg-panel p-4 sm:p-7">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-medium">Private payments</h2>
        {p.tag && <button className={secondary} disabled={!!p.busy} onClick={() => { p.reset(); setCopied(""); }}>Lock</button>}
      </div>
      {!p.tag ? p.backup ? (
        <>
          <p className={muted}>Save this testnet backup in a password manager. It lets anyone spend your notes. You’ll need it again after closing this screen.</p>
          <code className="block select-all break-all rounded-xl bg-surface p-3 text-sm">{p.backup}</code>
          <button className={primary} onClick={p.saved}>I saved my backup</button>
          <button className={secondary} onClick={p.reset}>Cancel</button>
        </>
      ) : (
        <>
          <p className={muted}>Use the same Stellar testnet backup on desktop and phone. Your Gloam sign-in alone won’t restore private funds.</p>
          <input type="password" autoCorrect="off" autoComplete="off" spellCheck={false} className={field}
            aria-label="Stellar testnet backup" placeholder="gst-key1.…" value={p.entry} onChange={e => p.setEntry(e.target.value)} />
          {p.entry && <button className={primary} disabled={!!p.busy} onClick={p.reload}>Unlock private notes</button>}
          {!p.entry && <button className={primary} disabled={!!p.busy} onClick={p.create}>Create private backup</button>}
        </>
      ) : review ? (
        <>
          <h3 className="text-2xl font-light">{label[review.kind]} {display(review.amount)} {review.symbol}</h3>
          <p className={muted}>{review.kind === "shield" ? "From this public account into your private testnet balance." :
            review.kind === "cash" ? "The whole note goes to your connected public account." :
            review.kind === "secure" ? "Moves this payment into a note only your backup can spend. Until it lands, the sender can still take it back." :
            "To this Stellar receive code. Any change returns to your private balance."}</p>
          {review.kind !== "secure" && <p className="break-all font-mono text-xs">{review.kind === "send"
            ? review.tag.slice(0, 20) + "…" + review.tag.slice(-20) : props.address}</p>}
          <p className={muted}>{p.fees} No vault fee.</p>
          <button className={primary} disabled={!!p.busy} onClick={p.confirm}>{review.kind === "secure" ? "Secure payment" : "Confirm " + label[review.kind].toLowerCase()}</button>
          <button className={secondary} disabled={!!p.busy} onClick={p.edit}>Edit</button>
        </>
      ) : !p.busy && (
        <>
          {p.notes && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="break-all text-3xl font-light tabular-nums">{p.total} {p.symbol}</div>
                <div className="flex gap-1">{(["XLM", "USDC"] as const).map(s =>
                  <button key={s} className={secondary + " aria-pressed:!bg-foreground aria-pressed:!text-background"} aria-pressed={p.symbol === s} onClick={() => p.choose(p.mode, s)}>{s}</button>)}</div>
              </div>
              {p.incoming.length > 0 && (
                <div className="space-y-2 rounded-xl border border-line p-3 text-sm">
                  <p className="font-medium tabular-nums">Received, not secured · {p.incomingTotal} {p.symbol}</p>
                  <p className="text-mute">{p.legacy ? "The sender can take these back until you cash them out." :
                    "The sender can take these back until you secure them. Securing moves each one into a note only your backup can spend."}</p>
                  {!p.legacy && p.incoming.map(n => <button className={secondary + " w-full"} key={String(n.commitment)} onClick={() => p.secure(n)}>Secure {display(n.amount)} {p.symbol} · #{n.index}</button>)}
                </div>
              )}
              {p.legacy ? <p className={muted}>Previous testnet vault. Cash out each note, then lock and create a new backup to use the new vault.</p> : <>
              <details className="rounded-xl bg-surface p-3 text-sm">
                <summary className="cursor-pointer font-medium">Receive privately</summary>
                <p className="my-2">Share this code with the payer. Refresh after they send, then secure the payment.</p>
                <textarea aria-label="Private receive code" readOnly className={field + " text-sm"} rows={2} value={p.tag} onFocus={e => e.target.select()} />
                <button className="min-h-11 underline" onClick={async () => {
                  try { await navigator.clipboard.writeText(p.tag!); setCopied("Copied"); }
                  catch { setCopied("Select and copy the code above"); }
                }}>{copied || "Copy receive code"}</button>
              </details>
              <div className="flex flex-wrap gap-4 border-b border-line text-sm">{(["shield", "send", "cash"] as const).map(m =>
                <button key={m} aria-pressed={p.mode === m} onClick={() => p.choose(m, p.symbol)}
                  className="min-h-11 border-b-2 border-transparent text-mute aria-pressed:border-foreground aria-pressed:text-foreground">{label[m]}</button>)}</div>
              </>}
              {p.mode === "cash" ? (
                <>
                  <p className={muted}>{p.available.length + p.incoming.length ? "Choose a whole note to return to your public wallet." : "No spendable notes in this asset."}</p>
                  {[...p.available, ...p.incoming].map(n => <button className={secondary + " w-full"} key={String(n.commitment)} onClick={() => p.prepare(n)}>
                    Cash out {display(n.amount)} {p.symbol} · #{n.index}{p.incoming.includes(n) && " · not secured"}</button>)}
                </>
              ) : (
                <>
                  {p.mode === "send" && (
                    <>
                      <textarea className={field} autoCapitalize="none" spellCheck={false} aria-label="Recipient code" value={p.to} onChange={e => p.setTo(e.target.value)} placeholder="Recipient’s gst1.… code" rows={2} />
                      <p className={muted}>Available from up to two notes · {p.maximum} {p.symbol}</p>
                    </>
                  )}
                  <div className="flex items-center gap-3">
                    <input className={field + " placeholder:text-faint"} inputMode="decimal" aria-label={"Amount in " + p.symbol} value={p.amount} placeholder="0.00" onChange={e => p.setAmount(e.target.value)} />
                    <span className="shrink-0 text-sm text-mute">{p.symbol}</span>
                  </div>
                  <button className={primary} onClick={() => p.prepare()}>Review {label[p.mode].toLowerCase()}</button>
                </>
              )}
            </>
          )}
          {p.historyCount > 0 && <div className="space-y-2 border-t border-line pt-3">
            <button className={secondary} aria-expanded={!!p.activity.length} onClick={p.activity.length ? p.hide : p.more}>
              {p.activity.length ? "Hide history" : p.symbol + " history · " + p.historyCount}
            </button>
            {p.activity.map((row, i) => <div key={i} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div><span>{row.label}{row.inputs === 2 && " · 2 notes"}{row.status === "open" && " · not secured"}{row.status === "taken back" && " · taken back by the sender"}</span><p className="text-xs text-mute">Ledger {row.ledger}</p></div>
              <span className="tabular-nums">{display(row.amount)} {p.symbol}</span>
            </div>)}
            {p.activity.length > 0 && p.activity.length < p.historyCount && <button className={secondary} onClick={p.more}>Show older</button>}
          </div>}
          <button className={secondary} onClick={p.reload}>Refresh notes</button>
        </>
      )}
      {p.busy && <p role="status" className={muted}>{p.busy}</p>}
      {p.info && <p role="status">{p.info}</p>}
      {p.error && <p role="alert">{p.error}</p>}
      {p.hash && <a className="block text-sm underline" target="_blank" rel="noreferrer" href={"https://stellar.expert/explorer/testnet/tx/" + p.hash}>Check transaction ↗</a>}
      <p className={muted}>Testnet only. Deposits, cash-outs and the signing account are public. Private sends hide the amount and recipient. History is stored in the vault. A testnet reset can erase it.</p>
    </section>
  );
}
