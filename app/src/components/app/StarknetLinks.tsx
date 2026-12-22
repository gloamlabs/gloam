"use client";

/**
 * Claim links on Starknet (lib/starknetPrivacy/claimLink, claim, claimSession):
 *
 *  - StarknetPayOrLink: Pay privately, to a private account or as a claim link.
 *  - StarknetLinkView: make one. It runs as a one-row payroll run (the same
 *    engine, saved before anything is sent, so a closed tab resumes it), and
 *    says what it costs before it starts: Gloam's fee three times (opening the
 *    link's one-time account, paying it, and its claim, which the link carries).
 *    When the account's spare is ready (lib/starknetPrivacy/spareLink: a link
 *    opened ahead, made in the background once this account sent a link from
 *    here), Create takes it and only pays it; without one it runs as before.
 *  - StarknetSentLinks: the links this account sent, whether each is still
 *    waiting, Copy, and Take back for one nobody used.
 *  - StarknetClaimCard: the claim a link opens, on Receive. A link locked with
 *    a phrase (lib/claimLock) asks for it first and opens on this device. The
 *    link is kept for the tab (lib/starknetPrivacy/claimKeep), so signing in and
 *    opening a private account on the way never lose it, and a link that is
 *    empty always says so (LINK_EMPTY) instead of leaving Receive blank.
 *  - StarknetClaimWaiting: the way back to that claim from Home and the Vault.
 *
 * What shows on Starknet, said once: paying a link shows its one-time account
 * (it is new, so the payment opens a channel to it), never who paid; a claim
 * shows the claimer's private account (each link is a new payer to it, so its
 * payment opens a channel), never which link it came from or how much.
 */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { appClaimPathFor, claimBody, unlockClaimBody, type StarknetClaim, type StarknetLinkRead, type StarknetLockedClaim } from "@/lib/starknetPrivacy/claimLink";
import { dropStarknetClaim, starknetClaimInTab } from "@/lib/starknetPrivacy/claimKeep";
import { hasPhrase } from "@/lib/claimLock";
import { setClaimWaiting } from "@/lib/claimLinkStore";
import { claimMessage, holdingMessage, linkStanding, type ClaimResult, type LinkHolding } from "@/lib/starknetPrivacy/claim";
import { newRun, runOpen, runPayroll, type PayrollRun } from "@/lib/starknetPrivacy/payroll";
import { isLockedLink, sentLinkKey, sentLinkUrl, type StarknetSentLink } from "@/lib/starknetPrivacy/sentLinks";
import type { StarknetToken } from "@/lib/starknetPrivacy/config";
import { copyText } from "@/lib/copyText";
import { Spinner } from "@/components/ui/Spinner";
import { SolanaSteps } from "./SolanaParts";
import { parseStarkAmount, useStarknet, type StarknetLinksEngine, type StarknetPayrollEngine } from "./StarknetAccount";
import { STARKNET_NAME, StarknetAmountCard, starkAmount, starkAmountProblem } from "./StarknetParts";
import { LOCKED_LINE, LOCKED_SHARE_LINE, LockPhraseField, PHRASE_AGAIN, UnlockPhraseField } from "./ClaimPhrase";
import { ClaimStateLine } from "./ClaimStateLine";

/** What a link costs and shows, said where links are made. */
export const LINK_PRIVACY_NOTE =
  "Paying a link shows its one-time account, never who paid. A claim shows the private account it lands in, never which link or how much.";

const ONE_LINK_STEPS = ["Keeping the link in this browser", "Opening the link", "Paying it privately"];
/** Create with a spare: its account was opened ahead, so only the payment runs. */
const SPARE_LINK_STEPS = ["Using a link set up ahead", "Paying it privately"];

/** A new one-link run, stamped now. `lock`: the link is to be locked with a phrase (the phrase itself is never kept). */
function linkRun(engine: StarknetPayrollEngine, name: string, amount: bigint, lock: boolean): PayrollRun {
  const run = newRun({
    id: crypto.randomUUID(),
    network: engine.network,
    owner: engine.owner,
    token: engine.token.address,
    rows: [{ line: 1, name: name.trim().slice(0, 60) || "Claim link", address: "", amountInput: "", amount, error: null, link: true }],
    now: Date.now(),
  });
  if (lock) run.rows[0] = { ...run.rows[0]!, link: { lock: true } };
  return run;
}

/** A run whose link is to be locked and isn't made yet: it needs the phrase again (Gloam never kept it). */
const needsPhrase = (run: PayrollRun) => Boolean(run.rows[0]?.link?.lock && !run.rows[0]?.link?.id);

/** Copy, saying Copied only once the clipboard holds the text (lib/copyText), and saying so when it could not. */
function CopyButton({ text, label = "Copy link", className = "", onFailed }: { text: string; label?: string; className?: string; onFailed?: (failed: boolean) => void }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <button
      type="button"
      className={`btn btn-quiet btn-sm h-10 shrink-0 ${className}`}
      aria-live="polite"
      onClick={() => {
        void copyText(text).then((ok) => {
          onFailed?.(!ok);
          // With no line of its own to say it, the button says it.
          const next = ok ? "copied" : onFailed ? "idle" : "failed";
          setState(next);
          if (next !== "idle") window.setTimeout(() => setState("idle"), 1600);
        });
      }}
    >
      {state === "copied" ? "Copied" : state === "failed" ? "Not copied" : label}
    </button>
  );
}

/** A link, shown whole, with Copy: it is a bearer secret, and the line under it says so (or that it is locked). */
export function LinkBox({ url, locked = false }: { url: string; locked?: boolean }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="rounded-[16px] border border-line px-4 py-3.5">
      <div className="flex items-center gap-3">
        <span className="tnum min-w-0 flex-1 select-all break-all text-[13.5px] leading-relaxed text-foreground">{url}</span>
        <CopyButton text={url} label="Copy" onFailed={setFailed} />
      </div>
      {failed ? (
        <p role="alert" className="mt-2 text-[12.5px] leading-relaxed text-danger">
          Could not copy. Select the link and copy it.
        </p>
      ) : (
        <p className="mt-2 text-[12.5px] leading-relaxed text-mute">{locked ? LOCKED_SHARE_LINE : "Anyone with this link can claim it. Send it to them privately."}</p>
      )}
    </div>
  );
}

/** Pay privately on Starknet: to a private account (the Vault's own view), or as a claim link. */
export function StarknetPayOrLink({ spend }: { spend: ReactNode }) {
  const sn = useStarknet();
  const [mode, setMode] = useState<"account" | "link">("account");
  if (!sn?.payroll || !sn.links) return <>{spend}</>;
  return (
    <div className="max-w-[720px] space-y-4">
      <div className="grid w-full max-w-[420px] grid-cols-2 gap-1.5 rounded-[14px] bg-surface p-1" role="radiogroup" aria-label="Pay">
        {(
          [
            ["account", "To a private account"],
            ["link", "As a claim link"],
          ] as const
        ).map(([m, label]) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={mode === m}
            onClick={() => setMode(m)}
            className={`gl-tap h-8 rounded-[10px] px-2 text-[13px] transition-colors duration-200 ${mode === m ? "bg-panel text-foreground shadow-card" : "text-mute hover:text-foreground"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {mode === "account" ? spend : <StarknetLinkView engine={sn.payroll} links={sn.links} balance={sn.privateBalance} fee={sn.fee} />}
    </div>
  );
}

/** Make a claim link: an amount, what it costs, then the link. */
export function StarknetLinkView({ engine, links, balance, fee }: { engine: StarknetPayrollEngine; links: StarknetLinksEngine; balance: bigint | null; fee: bigint }) {
  const sn = useStarknet();
  const token = engine.token;
  const [amount, setAmount] = useState("");
  const [name, setName] = useState("");
  const [open, setOpen] = useState<PayrollRun | null>(null);
  const [working, setWorking] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ url: string; locked: boolean } | null>(null);
  const [tick, setTick] = useState(0);
  // The link's phrase (lib/claimLock): it locks the link, and is never kept.
  const [phrase, setPhrase] = useState("");
  const stopRef = useRef(false);
  // A spare link ready for the next Create, and whether this Create took one (its steps are shorter).
  const [spareReady, setSpareReady] = useState(false);
  const [usedSpare, setUsedSpare] = useState(false);
  const usedSpareRef = useRef(false);
  const steps = usedSpare ? SPARE_LINK_STEPS : ONE_LINK_STEPS;

  // A link left half made (a closed tab, a pause): it resumes here, never a second one.
  useEffect(() => {
    let live = true;
    void links
      .linkRuns()
      .then((s) => s.load())
      .then((runs) => {
        if (live) setOpen(runs.find(runOpen) ?? null);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [links, tick]);
  useEffect(
    () => () => {
      stopRef.current = true;
    },
    []
  );
  // The spare (lib/starknetPrivacy/spareLink): read, and made in the background when it is wanted and
  // missing, on arrival and after each Create. Nothing here waits on it.
  useEffect(() => {
    let live = true;
    const read = () =>
      void links
        .spareReady()
        .then((r) => live && setSpareReady(r))
        .catch(() => undefined);
    read();
    void links.prepareSpare().then(read);
    return () => {
      live = false;
    };
  }, [links, tick]);

  const value = parseStarkAmount(amount, token.decimals);
  const cost = 3n * fee;
  const problem = starkAmountProblem(amount, token, balance, cost);
  const relayStop = sn?.relay?.funded === false ? "Paused for a moment" : sn?.relay?.moves === "off" ? "Not open yet" : null;
  const stop = relayStop ?? (!amount.trim() || !value ? "Enter an amount" : problem);

  const go = useCallback(
    async (start: PayrollRun, linkPhrase: string) => {
      setWorking(true);
      setError(null);
      setMade(null);
      stopRef.current = false;
      usedSpareRef.current = spareReady;
      setUsedSpare(spareReady);
      setStep(0);
      try {
        const store = await links.linkRuns();
        // The stored copy is the truth (another tab may have moved it on); a new one is saved before anything.
        const fresh = (await store.load()).find((r) => r.id === start.id) ?? start;
        // Never a quiet unlocked link: a link meant to be locked waits for its phrase.
        if (needsPhrase(fresh) && !hasPhrase(linkPhrase)) {
          setError(PHRASE_AGAIN);
          return;
        }
        const onSpare = (used: boolean) => {
          usedSpareRef.current = used;
          setUsedSpare(used);
        };
        const deps = { ...(await engine.deps()), ...(await links.linkDeps({ ...(needsPhrase(fresh) ? { phrase: linkPhrase } : {}), spare: true, onSpare })) };
        await store.save(fresh);
        const { withRunLock } = await import("@/lib/starknetPrivacy/payrollStore");
        let done: PayrollRun = fresh;
        // One spender at a time per account: payroll runs and links take the same lock.
        const ran = await withRunLock(engine.owner, async () => {
          done = await runPayroll(fresh, {
            ...deps,
            message: engine.message,
            save: (x) => store.save(x),
            sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
            now: () => Date.now(),
            stopRequested: () => stopRef.current,
            onChange: (x, d) => {
              const row = x.rows[0];
              setStep(usedSpareRef.current ? (row?.link?.open ? 1 : 0) : row?.link?.open ? 2 : row?.link?.id ? 1 : 0);
              setDetail(d ?? null);
            },
          });
        });
        if (!ran) {
          setError("A payroll run or another link is paying in another tab. Finish it there first.");
          return;
        }
        const row = done.rows[0];
        if (done.state === "done" && row?.status === "paid" && row.link?.id) {
          const l = (await (await links.sentLinks()).load()).find((x) => x.id === row.link!.id);
          if (l) setMade({ url: sentLinkUrl(l, window.location.origin), locked: isLockedLink(l) });
          setAmount("");
          setName("");
          setPhrase("");
        } else if (done.error) setError(done.error);
        else if (row?.status === "unknown") setError(row.reason ?? "Couldn't tell whether the link was paid. Check Sent links before paying again.");
      } catch (e) {
        setError(engine.message(e));
      } finally {
        setWorking(false);
        setDetail(null);
        setTick((n) => n + 1);
        await engine.sync().catch(() => undefined);
      }
    },
    [engine, links, spareReady]
  );

  return (
    <div className="space-y-4">
      <section className="gl-card p-5 sm:p-7">
        <h2 className="t-title text-foreground">Send a claim link</h2>
        <p className="mt-1.5 max-w-[56ch] text-[14px] leading-relaxed text-mute">
          Whoever opens the link claims it into their own private account on {STARKNET_NAME}. You can take back a link nobody used.
        </p>
        {open && !working ? (
          <div className="mt-5 rounded-[16px] bg-surface px-4 py-3.5">
            <p className="text-[14px] text-foreground">A link wasn&apos;t finished</p>
            <p className="mt-1 text-[13px] leading-relaxed text-mute">
              {open.rows[0]?.name}, {starkAmount(BigInt(open.rows[0]?.amount ?? "0"), token)} {token.symbol}. {open.error ?? "Finish it before making another."}
            </p>
            {needsPhrase(open) && (
              <div className="mt-3">
                <LockPhraseField id="sn-link-phrase-again" value={phrase} onChange={setPhrase} again />
              </div>
            )}
            <button type="button" className="btn btn-ink btn-sm mt-3 h-10" disabled={Boolean(relayStop) || (needsPhrase(open) && !hasPhrase(phrase))} onClick={() => void go(open, phrase)}>
              Finish this link
            </button>
          </div>
        ) : (
          <>
            <div className="mt-5 space-y-3">
              <StarknetAmountCard
                id="sn-link-amount"
                label="Amount"
                balanceLabel="Private balance"
                balance={balance}
                token={token}
                amount={amount}
                onAmount={setAmount}
                problem={problem}
                disabled={working}
                fee={cost}
              />
              <label className="gl-inputcard block p-5 sm:p-6">
                <span className="text-[13px] text-mute">For (only you see this)</span>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={60}
                  disabled={working}
                  placeholder="Ada"
                  className="mt-2 w-full min-w-0 bg-transparent text-[16px] text-foreground outline-none! placeholder:text-faint"
                />
              </label>
              <div className="px-1 pt-1">
                <LockPhraseField id="sn-link-phrase" value={phrase} onChange={setPhrase} disabled={working} />
              </div>
            </div>
            {fee > 0n && (
              <p className="tnum mt-3 text-[13px] text-mute">
                Gloam&apos;s fee: {starkAmount(cost, token)} {token.symbol}, from your private balance. That is {starkAmount(fee, token)} each to open the link, to pay it, and for its claim, so they get the
                whole amount.
              </p>
            )}
            <p className="mt-2 text-[12.5px] leading-relaxed text-mute">
              {spareReady ? "Ready in a moment: a link is already set up, so it takes one proof now and one when it is claimed." : "It takes two proofs now and one when it is claimed."}{" "}
              {LINK_PRIVACY_NOTE}
            </p>
            <button
              type="button"
              aria-busy={working || undefined}
              disabled={working || Boolean(stop)}
              onClick={() => value && void go(linkRun(engine, name, value, hasPhrase(phrase)), phrase)}
              className="btn btn-ink btn-lg btn-block mt-5"
            >
              {working ? (
                <>
                  <Spinner />
                  <span className="truncate">{steps[step]}</span>
                </>
              ) : (
                (stop ?? "Create link")
              )}
            </button>
          </>
        )}
        {working && <SolanaSteps className="mt-4" task={{ kind: "pay", steps, at: step, detail: detail ?? undefined }} />}
        {error && !working && (
          <p role="alert" className="mt-4 break-words rounded-xl bg-danger-soft px-4 py-3 text-[13.5px] leading-relaxed text-danger">
            {error}
          </p>
        )}
        {made && (
          <div className="mt-5" aria-live="polite">
            <p className="mb-2 text-[14px] text-foreground">Your link is ready</p>
            <LinkBox url={made.url} locked={made.locked} />
          </div>
        )}
      </section>
      <StarknetSentLinks links={links} token={token} refreshKey={tick} />
    </div>
  );
}

type Standing = { at: "waiting" | "used" | "not_paid" | "reading" | "unknown"; holding?: LinkHolding };

/** The links this account sent: still waiting or used, Copy, Take back. */
export function StarknetSentLinks({ links, token, refreshKey = 0 }: { links: StarknetLinksEngine; token: StarknetToken; refreshKey?: number }) {
  const [list, setList] = useState<StarknetSentLink[] | null>(null);
  const [standing, setStanding] = useState<Record<string, Standing>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);

  const load = useCallback(async () => {
    const all = await (await links.sentLinks()).load();
    setList(all);
    return all;
  }, [links]);

  const read = useCallback(
    async (l: StarknetSentLink) => {
      setStanding((m) => ({ ...m, [l.id]: { at: "reading" } }));
      try {
        const h = await links.read(sentLinkKey(l));
        const at = linkStanding(h, l.state === "paid" || l.state === "used");
        setStanding((m) => ({ ...m, [l.id]: { at, holding: h } }));
        // Empty after it was paid: claimed (or taken back). Saved, so it stops being read.
        if (at === "used" && l.state !== "used") await (await links.sentLinks()).update(l.id, (x) => ({ ...x, state: "used" }));
      } catch {
        setStanding((m) => ({ ...m, [l.id]: { at: "unknown" } }));
      }
    },
    [links]
  );

  useEffect(() => {
    let live = true;
    void links
      .sentLinks()
      .then((st) => st.load())
      .then((all) => {
        if (!live) return;
        setList(all);
        // The ones that may still hold money are read now, a few at most.
        for (const l of all.filter((x) => x.state !== "used").slice(0, 5)) void read(l);
      })
      .catch(() => live && setError("This browser can't read your sent links."));
    return () => {
      live = false;
    };
  }, [links, read, refreshKey]);

  if (!list || list.length === 0) {
    return list ? <p className="px-1 text-[12.5px] leading-relaxed text-mute">Claim links you send show up here, so you can copy one again or take back one nobody used.</p> : null;
  }

  async function takeBack(l: StarknetSentLink) {
    setBusy(l.id);
    setError(null);
    setConfirm(null);
    try {
      const r: ClaimResult = await links.claim(sentLinkKey(l), (at) => setStep(at));
      const said = claimMessage(r);
      if (r.state === "claimed") await (await links.sentLinks()).update(l.id, (x) => ({ ...x, state: "used", takenBack: true }));
      else if (said) setError(said);
      await load();
      await read(l);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't go through. Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="gl-card p-5 sm:p-6" aria-labelledby="sn-sent-links">
      <h3 id="sn-sent-links" className="text-[15px] text-foreground">
        Sent links
      </h3>
      <ul className="mt-3 divide-y divide-line border-y border-line">
        {list.map((l) => {
          const st = standing[l.id]?.at ?? (l.state === "used" ? "used" : l.state === "paid" ? "waiting" : "not_paid");
          const label = l.takenBack ? "Taken back" : st === "used" ? "Claimed" : st === "waiting" ? "Waiting" : st === "reading" ? "Checking" : st === "unknown" ? "Couldn't check" : "Not paid";
          const mine = busy === l.id;
          return (
            <li key={l.id} className="py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-[14px] text-foreground">{l.name || "Claim link"}</p>
                  <p className="tnum mt-0.5 text-[12.5px] text-mute">
                    {starkAmount(BigInt(l.amount), token)} {token.symbol}, {new Date(l.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                    {isLockedLink(l) ? ", locked with a phrase" : ""}
                  </p>
                </div>
                <span className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium ${st === "waiting" ? "bg-surface text-soft" : st === "used" ? "bg-sealed-soft text-foreground" : "bg-surface text-mute"}`}>
                  {st === "reading" && <Spinner className="h-3 w-3" />}
                  {label}
                </span>
              </div>
              {st === "waiting" && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <CopyButton text={sentLinkUrl(l, window.location.origin)} />
                  <button type="button" className={`btn btn-quiet btn-sm h-10 ${confirm === l.id ? "text-warn" : ""}`} disabled={Boolean(busy)} onClick={() => (confirm === l.id ? void takeBack(l) : setConfirm(l.id))}>
                    {mine ? (
                      <>
                        <Spinner />
                        {["Waiting for Starknet", "Taking it back"][step]}
                      </>
                    ) : confirm === l.id ? (
                      "Take it back now"
                    ) : (
                      "Take back"
                    )}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {error && (
        <p role="alert" className="mt-3 text-[13px] leading-relaxed text-warn">
          {error}
        </p>
      )}
      <p className="mt-3 text-[12.5px] leading-relaxed text-mute">Kept in this browser only, sealed with your private account. Taking one back returns the amount to your private balance; the fee it carried for its claim pays for that.</p>
    </section>
  );
}

/**
 * The claim link in this tab (a "#sn=" link, locked or not): the one in the
 * address bar, or the one this tab kept when the bar lost it on the way
 * (signing in, opening a private account). Read on arrival and on each new link.
 */
export function useStarknetClaimInTab(): StarknetLinkRead | null {
  const [link, setLink] = useState<StarknetLinkRead | null>(null);
  useEffect(() => {
    const read = () => setLink(starknetClaimInTab(window.location.hash));
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  return link;
}

/**
 * While Receive holds a claim link that can be claimed here, the new wallet
 * sheet (EmbeddedWalletFlow) sends a person who just made a wallet back to it,
 * not to Add funds. Only on Receive, where closing the sheet shows the claim.
 */
export function useStarknetClaimWaiting(waiting: boolean): void {
  useEffect(() => {
    if (!waiting) return;
    setClaimWaiting(true);
    return () => setClaimWaiting(false);
  }, [waiting]);
}

/** On Home and the Vault's overview while a claim link waits in this tab: the way back to it on Receive. */
export function StarknetClaimWaiting() {
  const link = useStarknetClaimInTab();
  if (!link) return null;
  const body = link.claim ? claimBody(link.claim) : link.locked.body;
  return (
    <section className="gl-card flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6" aria-labelledby="sn-claim-waiting">
      <div className="min-w-0">
        <p id="sn-claim-waiting" className="t-eyebrow">
          A claim link
        </p>
        <p className="mt-1.5 text-[14px] leading-relaxed text-soft">You opened a claim link in this tab. Receive shows what it holds now.</p>
      </div>
      <Link href={appClaimPathFor(body)} className="btn btn-ink shrink-0 max-sm:w-full">
        Open the claim
      </Link>
    </section>
  );
}

/** Above the open-your-account card when a claim link brought someone here. */
export function StarknetClaimLead({ claim, token }: { claim: Pick<StarknetClaim, "amount">; token: StarknetToken | null }) {
  return (
    <section className="gl-card p-5 sm:p-6">
      <p className="t-eyebrow">A claim link</p>
      <p className="tnum mt-2 text-[28px] font-light leading-none tracking-[-0.02em] text-foreground">
        {token ? `${starkAmount(claim.amount, token)} ${token.symbol}` : "..."}
      </p>
      <p className="mt-2 text-[14px] leading-relaxed text-mute">Open your private account on {STARKNET_NAME} below, then claim it into it.</p>
    </section>
  );
}

/** Receive on Starknet with a claim link in the address bar: claim it into this account, once its phrase opens a locked one. */
export function StarknetClaimCard({ link }: { link: StarknetLinkRead }) {
  // A locked link opened with its phrase: its claim, in this page only (never kept, never sent).
  const [opened, setOpened] = useState<{ from: string; claim: StarknetClaim } | null>(null);
  const claim = link.claim ?? (opened && opened.from === link.locked.body ? opened.claim : null);
  if (claim) return <OpenClaimCard claim={claim} />;
  return <LockedClaimCard key={link.locked!.body} locked={link.locked!} onOpen={(c) => setOpened({ from: link.locked!.body, claim: c })} />;
}

/** A locked link on Receive: what it holds, and the phrase that opens it. */
function LockedClaimCard({ locked, onOpen }: { locked: StarknetLockedClaim; onOpen: (claim: StarknetClaim) => void }) {
  const sn = useStarknet();
  const [phrase, setPhrase] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [wrong, setWrong] = useState(false);
  const token = sn?.token ?? null;
  if (!sn || !sn.links || !token) return null;
  const wrongNetwork = locked.network !== sn.network;

  async function unlock() {
    setUnlocking(true);
    setWrong(false);
    try {
      const c = await unlockClaimBody(locked.body, phrase);
      if (c) onOpen(c);
      else setWrong(true);
    } finally {
      setUnlocking(false);
    }
  }

  return (
    <section className="gl-card max-w-[720px] p-5 sm:p-7" aria-live="polite">
      <p className="t-eyebrow">A claim link</p>
      <p className="tnum mt-2 text-[34px] font-light leading-none tracking-[-0.02em] text-foreground">
        {starkAmount(locked.amount, token)} {token.symbol}
      </p>
      <p className="mt-3 max-w-[56ch] text-[14px] leading-relaxed text-mute">{wrongNetwork ? "This link is for another Starknet network than this app." : LOCKED_LINE}</p>
      {!wrongNetwork && (
        <UnlockPhraseField
          id="sn-claim-phrase"
          value={phrase}
          onChange={(v) => {
            setPhrase(v);
            setWrong(false);
          }}
          onUnlock={() => void unlock()}
          unlocking={unlocking}
          wrong={wrong}
        />
      )}
    </section>
  );
}

/** A claim link that is open (never locked, or opened with its phrase): claim it into this account. */
function OpenClaimCard({ claim }: { claim: StarknetClaim }) {
  const sn = useStarknet();
  const [holding, setHolding] = useState<LinkHolding | null>(null);
  const [readError, setReadError] = useState(false);
  const [working, setWorking] = useState(false);
  const [step, setStep] = useState(0);
  const [result, setResult] = useState<ClaimResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const links = sn?.links ?? null;
  const token = sn?.token ?? null;
  const wrongNetwork = Boolean(sn && claim.network !== sn.network);

  useEffect(() => {
    if (!links || wrongNetwork) return;
    let live = true;
    void links
      .read(claim)
      .then((h) => live && setHolding(h))
      .catch(() => live && setReadError(true));
    return () => {
      live = false;
    };
  }, [links, claim, wrongNetwork]);

  if (!sn || !links || !token) return null;
  const done = result?.state === "claimed";
  // Empty (claimed, taken back, or not paid yet): said as soon as the link is read, never a blank Receive.
  const said = result ? claimMessage(result) : holding ? holdingMessage(holding) : null;
  const canClaim = Boolean(holding && holding.open && holding.balance > 0n) && !done && !wrongNetwork;

  return (
    <section className="gl-card max-w-[720px] p-5 sm:p-7" aria-live="polite">
      {/* whether it can be claimed, said first; the lines below say why when it can't */}
      {canClaim ? <ClaimStateLine state="ready" /> : holding === null && !readError && !done && !wrongNetwork ? <ClaimStateLine state="checking" /> : <p className="t-eyebrow">A claim link</p>}
      <p className="tnum mt-2 text-[34px] font-light leading-none tracking-[-0.02em] text-foreground">
        {starkAmount(done ? result.amount : claim.amount, token)} {token.symbol}
      </p>
      <p className="mt-3 max-w-[56ch] text-[14px] leading-relaxed text-mute">
        {done
          ? "Claimed. It's in your private balance now."
          : wrongNetwork
            ? "This link is for another Starknet network than this app."
            : `Claiming moves it into your private account on ${STARKNET_NAME}. The claim shows your private account, never this link or the amount.`}
      </p>
      {readError && <p className="mt-4 text-[13.5px] text-warn">Couldn&apos;t read the link on {STARKNET_NAME}. Try again in a moment.</p>}
      {said && !done && <p className="mt-4 rounded-[16px] bg-surface px-4 py-3 text-[13.5px] leading-relaxed text-soft">{said}</p>}
      {done && (
        <Link href="/app" className="btn btn-ink btn-lg btn-block mt-5">
          See your balance
        </Link>
      )}
      {canClaim && (
        <button
          type="button"
          aria-busy={working || undefined}
          disabled={working}
          className="btn btn-ink btn-lg btn-block mt-5"
          onClick={() => {
            setWorking(true);
            setError(null);
            void links
              .claim(claim, (at) => setStep(at))
              .then((r) => {
                setResult(r);
                if (r.state === "claimed") {
                  history.replaceState(null, "", window.location.pathname + window.location.search);
                  dropStarknetClaim();
                }
              })
              .catch((e: unknown) => setError(e instanceof Error ? e.message : "That didn't go through. Try again."))
              .finally(() => setWorking(false));
          }}
        >
          {working ? (
            <>
              <Spinner />
              {["Waiting for Starknet", "Claiming privately"][step]}
            </>
          ) : (
            `Claim ${starkAmount(holding!.balance, token)} ${token.symbol}`
          )}
        </button>
      )}
      {working && <SolanaSteps className="mt-4" task={{ kind: "pay", steps: ["Waiting for Starknet", "Claiming privately"], at: step }} />}
      {error && (
        <p role="alert" className="mt-4 break-words rounded-xl bg-danger-soft px-4 py-3 text-[13.5px] leading-relaxed text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
