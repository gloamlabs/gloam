"use client";

/**
 * Claim links on Stellar (lib/stellarPrivate/claimLink), as on the other
 * networks:
 *
 *  - StellarPayOrLink: Pay's switch between a private address and a link. A
 *    link is shown only once its payment is on chain, and the ones sent from
 *    here are listed under it: copy one again, take back one nobody used,
 *    finish one that was never paid.
 *  - StellarClaimCard: Receive with a link: what it holds now, and Claim.
 *  - StellarClaimLead: above the open-your-account card, when a link brought
 *    someone here. It can also go straight to a public Stellar address, which
 *    needs no account.
 *  - StellarClaimWaiting: the way back to it from Home and the Vault.
 */
import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { hasPhrase } from "@/lib/claimLock";
import { setClaimWaiting } from "@/lib/claimLinkStore";
import { claimInTab, dropClaim } from "@/lib/stellarPrivate/claimKeep";
import { appClaimPath, linkProblem, unlockClaimBody, type StellarClaim, type StellarLink } from "@/lib/stellarPrivate/claimLink";
import { STELLAR_APP, STELLAR_NAME, currentVault } from "@/lib/stellarPrivate/deployment";
import type { Holding } from "@/lib/stellarPrivate/claim";
import { isLocked, sentLinkUrl, type SentLink } from "@/lib/stellarPrivate/sentLinks";
import { stellarTx } from "@/lib/stellarNet";
import { Spinner } from "@/components/ui/Spinner";
import { LOCKED_LINE, LOCKED_SHARE_LINE, LockPhraseField, UnlockPhraseField } from "./ClaimPhrase";
import { ClaimStateLine } from "./ClaimStateLine";
import { StarknetAmountCard, starkAmountProblem } from "./StarknetParts";
import { parseStarkAmount } from "./StarknetAccount";
import { STELLAR_TOKEN, shortStellar, useStellar, type StellarClaimed, type StellarLinkRow, type StellarLinksEngine } from "./StellarAccount";
import { StellarActionButton, StellarError, StellarPaused, StellarSteps, relayStop, stellarAmount } from "./StellarParts";
import { LinkButtons } from "./StellarRequests";
import { AddressField, useDestination } from "./StellarVault";

const { symbol, decimals } = STELLAR_TOKEN;
const label = (amount: bigint) => `${stellarAmount(amount)} ${symbol}`;
const vault = STELLAR_APP ? currentVault(STELLAR_APP) : null;
/** The relay's smallest cash out on mainnet (lib/stellarPrivate/relayPolicy MIN_CASH_OUT), base units. */
const MIN_OUT = STELLAR_APP === "mainnet" ? 1_000_000n : 1n;

// ---------------------------------------------------------------- Pay: to an address, or as a link

const WAYS = [
  ["address", "To a private address"],
  ["link", "As a claim link"],
] as const;

export function StellarPayOrLink({ spend }: { spend: ReactNode }) {
  const links = useStellar()?.links;
  const [way, setWay] = useState<(typeof WAYS)[number][0]>("address");
  if (!links) return <>{spend}</>;
  return (
    <div className="max-w-[720px] space-y-4">
      <div className="grid w-full max-w-[420px] grid-cols-2 gap-1.5 rounded-[14px] bg-surface p-1" role="radiogroup" aria-label="Pay">
        {WAYS.map(([w, words]) => (
          <button
            key={w}
            type="button"
            role="radio"
            aria-checked={way === w}
            onClick={() => setWay(w)}
            className={`gl-tap h-8 rounded-[10px] px-2 text-[13px] transition-colors duration-200 ${way === w ? "bg-panel text-foreground shadow-card" : "text-mute hover:text-foreground"}`}
          >
            {words}
          </button>
        ))}
      </div>
      {way === "address" ? spend : <LinkView links={links} />}
    </div>
  );
}

function LinkView({ links }: { links: StellarLinksEngine }) {
  const st = useStellar()!;
  const [amount, setAmount] = useState("");
  const [name, setName] = useState("");
  // It locks the link here and is kept nowhere (lib/claimLock).
  const [phrase, setPhrase] = useState("");
  const [made, setMade] = useState<SentLink | null>(null);
  const [rows, setRows] = useState<StellarLinkRow[] | null>(null);
  const [unread, setUnread] = useState(false);
  /** What runs now, or ran last: a new link, or one of the list. Its steps and its error show there. */
  const [at, setAt] = useState<"new" | string>("new");
  const working = st.task?.kind === "link";
  const making = working && at === "new";

  const read = useCallback(
    () =>
      links.list().then(
        (all) => {
          setRows(all);
          setUnread(false);
        },
        () => setUnread(true)
      ),
    [links]
  );
  useEffect(() => void read(), [read]);
  // One that may still land is looked at again until the vault says.
  const checking = Boolean(rows?.some((r) => r.at === "checking")) && !working;
  useEffect(() => {
    if (!checking) return;
    const t = window.setInterval(() => document.visibilityState === "visible" && void read(), 15_000);
    return () => window.clearInterval(t);
  }, [checking, read]);

  const act = async <T,>(where: string, go: () => Promise<T>) => {
    setAt(where);
    const done = await go();
    await read();
    return done;
  };

  const value = parseStarkAmount(amount, decimals);
  const problem = starkAmountProblem(amount, STELLAR_TOKEN, st.privateBalance);
  const stop = relayStop(st.relay) ?? (!amount.trim() || !value ? "Enter an amount" : problem);
  const create = async () => {
    setMade(null);
    const link = await act("new", () => links.make({ amount: value!, name, ...(hasPhrase(phrase) ? { phrase } : {}) }));
    if (!link) return;
    setMade(link);
    setAmount("");
    setName("");
    setPhrase("");
  };

  return (
    <>
      <section className="gl-card p-5 sm:p-7">
        <h2 className="gl-action-title t-title text-foreground">Send a claim link</h2>
        <p className="mt-1.5 max-w-[56ch] text-[14px] leading-relaxed text-mute">
          Whoever opens the link can claim it, even with no account yet. You can take back one nobody used.
        </p>
        <div className="mt-5 space-y-3">
          <StarknetAmountCard
            id="xlm-link-amount"
            label="Amount"
            balanceLabel="Private balance"
            balance={st.privateBalance}
            token={STELLAR_TOKEN}
            amount={amount}
            onAmount={setAmount}
            problem={problem}
            disabled={making}
          />
          <label className="gl-inputcard block p-5 sm:p-6">
            <span className="text-[13px] text-mute">For (only you see this)</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              disabled={making}
              autoComplete="off"
              placeholder="Ada"
              className="mt-2 w-full min-w-0 bg-transparent text-[16px] text-foreground outline-none! placeholder:text-faint"
            />
          </label>
          <div className="px-1 pt-1">
            <LockPhraseField id="xlm-link-phrase" value={phrase} onChange={setPhrase} disabled={making} />
          </div>
        </div>
        <StellarPaused />
        <div className="mt-5">
          {working && !making ? (
            <button type="button" disabled className="btn btn-ink btn-lg btn-block">
              Create link
            </button>
          ) : (
            <StellarActionButton kind="link" label="Create link" stop={stop} onClick={() => void create()} />
          )}
        </div>
        <StellarSteps task={making ? st.task : null} amount={value ? label(value) : undefined} className="mt-4" />
        {at === "new" && <StellarError kind="link" className="mt-4" />}
        {made && (
          <div className="mt-6 border-t border-line pt-5" aria-live="polite">
            <p className="text-[15px] text-foreground">Your link is ready</p>
            <p className="mt-1 text-[13px] leading-relaxed text-mute">{isLocked(made) ? LOCKED_SHARE_LINE : "Anyone with this link can claim it. Send it to them privately."}</p>
            <p className="tnum mt-3 select-all break-all rounded-[16px] border border-line px-4 py-3.5 text-[13.5px] leading-relaxed text-foreground">{sentLinkUrl(made, vault!, window.location.origin)}</p>
            <LinkButtons url={sentLinkUrl(made, vault!, window.location.origin)} text={`A private payment of ${label(BigInt(made.amount))} for you on Gloam.`} />
          </div>
        )}
      </section>
      <SentLinks
        rows={rows}
        unread={unread}
        at={at}
        onFinish={(l) =>
          void act(l.id, () => links.finish(l)).then((paid) => paid && setMade(paid))
        }
        onTakeBack={(l) => void act(l.id, () => links.takeBack(l))}
        onRemove={(l) => void act(l.id, () => links.remove(l).catch(() => {}))}
      />
    </>
  );
}

const STANDING: Record<StellarLinkRow["at"], string> = { waiting: "Waiting", used: "Claimed", checking: "Checking", "not paid": "Not paid", unknown: "Couldn't check" };

/** The links this account sent, each with what can still be done with it. */
function SentLinks({
  rows,
  unread,
  at,
  onFinish,
  onTakeBack,
  onRemove,
}: {
  rows: StellarLinkRow[] | null;
  unread: boolean;
  at: string;
  onFinish: (l: SentLink) => void;
  onTakeBack: (l: SentLink) => void;
  onRemove: (l: SentLink) => void;
}) {
  const st = useStellar()!;
  const [confirm, setConfirm] = useState<string | null>(null);
  const working = st.task?.kind === "link";
  if (!rows) return unread ? <p className="px-1 text-[13px] text-mute">Your sent links couldn&apos;t be read just now.</p> : null;
  // The one being made is above, with its own steps.
  const shown = rows.filter((r) => !(working && at === "new" && r.at === "not paid"));
  if (!shown.length) return <p className="px-1 text-[12.5px] leading-relaxed text-mute">Links you send show here, so you can copy one again or take back one nobody used.</p>;
  const small = "btn btn-quiet btn-sm h-10";
  return (
    <section className="gl-card overflow-hidden" aria-labelledby="xlm-sent-links">
      <header className="px-5 pb-3 pt-5 sm:px-7">
        <h3 id="xlm-sent-links" className="text-[17px] text-foreground">
          Sent links
        </h3>
        <p className="mt-0.5 text-[13px] leading-relaxed text-mute">Kept in this browser, and in your backup when it is on. Copy a link again or take it back from here.</p>
      </header>
      <ul className="divide-y divide-line border-t border-line">
        {shown.map(({ link: l, at: now }) => {
          const mine = working && at === l.id;
          const good = now === "waiting" || (now === "unknown" && l.state === "paid");
          return (
            <li key={l.id} className="px-5 py-3.5 sm:px-7">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-[14px] text-foreground">{l.name || "Claim link"}</p>
                  <p className="tnum mt-0.5 text-[12.5px] text-mute">
                    {label(BigInt(l.amount))}, {new Date(l.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                    {isLocked(l) ? ", locked with a phrase" : ""}
                  </p>
                </div>
                <span className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium ${now === "used" ? "bg-sealed-soft text-foreground" : "bg-surface text-soft"}`}>
                  {now === "checking" && <Spinner className="h-3 w-3" />}
                  {l.takenBack ? "Taken back" : STANDING[now]}
                </span>
              </div>
              {good && !mine && <LinkButtons quiet url={sentLinkUrl(l, vault!, window.location.origin)} text={`A private payment of ${label(BigInt(l.amount))} for you on Gloam.`} />}
              {(good || now === "not paid") && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {good && (mine || !working) && (
                    <StellarActionButton
                      kind="link"
                      label={confirm === l.id ? "Take it back now" : "Take back"}
                      stop={confirm === l.id ? relayStop(st.relay) : null}
                      className={`${small} -ml-3 ${confirm === l.id ? "text-warn" : "text-mute"}`}
                      onClick={() => {
                        if (confirm !== l.id) return setConfirm(l.id);
                        setConfirm(null);
                        onTakeBack(l);
                      }}
                    />
                  )}
                  {now === "not paid" && (mine || !working) && (
                    <>
                      <StellarActionButton kind="link" label="Finish" stop={relayStop(st.relay)} className="btn btn-ink btn-sm h-10" onClick={() => onFinish(l)} />
                      {!mine && (
                        <button type="button" className={`${small} text-mute`} onClick={() => onRemove(l)}>
                          Remove
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
              {mine && <StellarSteps task={st.task} className="mt-3" />}
              {at === l.id && <StellarError kind="link" className="mt-3" />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- a link that was opened here

/** The claim link in this tab: the one in the address bar, or the one kept when the bar lost it. */
export function useStellarClaimInTab(): StellarLink | null {
  const [link, setLink] = useState<StellarLink | null>(null);
  useEffect(() => {
    const read = () => setLink(claimInTab(window.location.hash));
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  return link;
}

/** While Receive holds a link that can be claimed, a new wallet's sheet sends its maker back to it. */
export function useStellarClaimWaiting(waiting: boolean): void {
  useEffect(() => {
    if (!waiting) return;
    setClaimWaiting(true);
    return () => setClaimWaiting(false);
  }, [waiting]);
}

/** On Home and the Vault while a link waits in this tab. */
export function StellarClaimWaiting() {
  const link = useStellarClaimInTab();
  if (!link) return null;
  return (
    <section className="gl-card flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6" aria-labelledby="xlm-claim-waiting">
      <div className="min-w-0">
        <p id="xlm-claim-waiting" className="t-eyebrow">
          A claim link
        </p>
        <p className="mt-1.5 text-[14px] leading-relaxed text-soft">You opened a claim link in this tab. Receive shows what it holds now.</p>
      </div>
      <Link href={appClaimPath(link.body)} className="btn btn-ink shrink-0 max-sm:w-full">
        Open the claim
      </Link>
    </section>
  );
}

/** Its claim, once its phrase opened a locked one. The phrase and what it opens stay on this page. */
function useOpened(link: StellarLink) {
  const [claim, setClaim] = useState<StellarClaim | null>(link.claim ?? null);
  const [phrase, setPhrase] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [wrong, setWrong] = useState(false);
  const unlock = async () => {
    setUnlocking(true);
    try {
      const opened = await unlockClaimBody(link.body, phrase);
      setClaim(opened);
      setWrong(!opened);
    } catch {
      setWrong(true);
    } finally {
      setUnlocking(false);
    }
  };
  const field = claim ? null : (
    <UnlockPhraseField
      id="xlm-claim-phrase"
      value={phrase}
      onChange={(v) => {
        setPhrase(v);
        setWrong(false);
      }}
      onUnlock={() => void unlock()}
      unlocking={unlocking}
      wrong={wrong}
    />
  );
  return { claim, field };
}

/** What a link holds now, by the vault's whole history: never asked about this one link. */
function useHolding(claim: StellarClaim | null) {
  const readClaim = useStellar()?.readClaim;
  const [holding, setHolding] = useState<Holding | null>(null);
  const [failed, setFailed] = useState(false);
  const look = useCallback(() => {
    if (!claim || !readClaim) return;
    setFailed(false);
    void readClaim(claim.secret).then(setHolding, () => setFailed(true));
  }, [claim, readClaim]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- read once the link is open, and again for another account
  useEffect(look, [look]);
  return { holding, failed, look };
}

/** Why there is nothing to claim, with another look at it. */
function Nothing({ holding, failed, look }: ReturnType<typeof useHolding>) {
  if (!failed && (!holding || holding.notes.length)) return null;
  return (
    <div className="mt-4" role="status">
      <p className="max-w-[56ch] text-[14px] leading-relaxed text-soft">
        {failed
          ? "The link couldn't be read just now. Whatever it holds is safe."
          : holding!.used
            ? "This link is empty now. It was claimed, or taken back by the person who sent it."
            : "Nothing has arrived in this link yet. If it was just sent, check again in a minute."}
      </p>
      {(failed || !holding!.used) && (
        <button type="button" onClick={look} className="btn btn-ghost btn-sm mt-3 h-10">
          Check again
        </button>
      )}
    </div>
  );
}

/** Claimed or sent on: the tab forgets the link, so a reload doesn't bring it back empty. */
function forget() {
  history.replaceState(null, "", window.location.pathname + window.location.search);
  dropClaim();
}

const Amount = ({ value }: { value: bigint }) => <p className="tnum mt-2 text-[34px] font-light leading-none tracking-[-0.02em] text-foreground">{label(value)}</p>;

function OnExplorer({ hash }: { hash: string | null }) {
  return hash && STELLAR_APP ? (
    <a href={stellarTx(STELLAR_APP, hash)} target="_blank" rel="noreferrer" className="btn btn-ghost">
      View on explorer
    </a>
  ) : null;
}

/** Receive, opened by a claim link: claim it into this account. */
export function StellarClaimCard({ link }: { link: StellarLink }) {
  const st = useStellar()!;
  const shown = link.claim ?? link.locked;
  const problem = linkProblem(shown, vault);
  const { claim, field } = useOpened(link);
  const held = useHolding(problem ? null : claim);
  const [done, setDone] = useState<StellarClaimed | null>(null);
  const { holding } = held;
  const ready = Boolean(holding?.notes.length);
  const working = st.task?.kind === "claim";

  if (done)
    return (
      <section className="gl-card p-5 sm:p-7" role="status">
        <p className="t-eyebrow">Claimed</p>
        <Amount value={done.amount} />
        <p className="mt-3 text-[14px] leading-relaxed text-mute">It&apos;s in your private balance now, and only yours.</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Link href="/app" className="btn btn-ink">
            See your balance
          </Link>
          <OnExplorer hash={done.hash} />
        </div>
      </section>
    );
  return (
    <section className="gl-card p-5 sm:p-7" aria-live="polite">
      {ready || (claim && !problem && !holding && !held.failed) ? <ClaimStateLine state={ready ? "ready" : "checking"} /> : <p className="t-eyebrow">A claim link</p>}
      <Amount value={ready ? holding!.amount : shown.amount} />
      <p className="mt-3 max-w-[56ch] text-[14px] leading-relaxed text-mute">
        {problem ?? (field ? LOCKED_LINE : "Claiming moves it into your private balance. The explorer doesn't show who claimed it or how much.")}
      </p>
      {!problem && field}
      {!problem && <Nothing {...held} />}
      {ready && (
        <div className="mt-5">
          <StellarActionButton
            kind="claim"
            label={`Claim ${label(holding!.amount)}`}
            stop={relayStop(st.relay)}
            onClick={() =>
              void st.claim(claim!.secret).then((r) => {
                if (!r) return held.look();
                forget();
                setDone(r);
              })
            }
          />
        </div>
      )}
      <StellarSteps task={working ? st.task : null} className="mt-4" />
      <StellarError kind="claim" className="mt-4" />
    </section>
  );
}

/** Above the open-your-account card, when a claim link brought someone here. */
export function StellarClaimLead({ link }: { link: StellarLink }) {
  const shown = link.claim ?? link.locked;
  const problem = linkProblem(shown, vault);
  const [out, setOut] = useState(false);
  const [done, setDone] = useState<(StellarClaimed & { to: string }) | null>(null);
  if (done)
    return (
      <section className="gl-card p-5 sm:p-6" role="status">
        <p className="t-eyebrow">Sent</p>
        <Amount value={done.amount} />
        <p className="mt-3 text-[14px] leading-relaxed text-mute">It went to {shortStellar(done.to)}, public there like any transfer.</p>
        <div className="mt-5 empty:hidden">
          <OnExplorer hash={done.hash} />
        </div>
      </section>
    );
  return (
    <section className="gl-card p-5 sm:p-6">
      <p className="t-eyebrow">A claim link</p>
      <Amount value={shown.amount} />
      <p className="mt-3 max-w-[56ch] text-[14px] leading-relaxed text-mute">{problem ?? `Open your private account on ${STELLAR_NAME} below, then claim it. Nobody sees who claimed it.`}</p>
      {!problem &&
        (out ? (
          <ClaimOut
            link={link}
            onDone={(r, to) => {
              forget();
              setDone({ ...r, to });
            }}
          />
        ) : (
          <button type="button" onClick={() => setOut(true)} className="btn btn-quiet btn-sm -ml-3 mt-2 h-10 text-mute">
            Send it to a Stellar address instead
          </button>
        ))}
    </section>
  );
}

/** Straight from the link to a public Stellar address, with no private account. */
function ClaimOut({ link, onDone }: { link: StellarLink; onDone: (r: StellarClaimed, to: string) => void }) {
  const st = useStellar()!;
  const { claim, field } = useOpened(link);
  const held = useHolding(claim);
  const [to, setTo] = useState("");
  const dest = useDestination("cashout", to, null);
  const amount = held.holding?.amount ?? 0n;
  const working = st.task?.kind === "claim";
  // The vault keeps its fee out of each payment a cash out sends, rounded down (lib/stellarPrivate/flow cashOutFee).
  const fee = st.feeBps === null ? null : (held.holding?.notes ?? []).reduce((s, n) => s + (n.amount * BigInt(st.feeBps!)) / 10_000n, 0n);
  const stop =
    relayStop(st.relay) ??
    (held.holding?.notes.some((n) => n.amount < MIN_OUT) ? "Too small to send this way" : fee === null ? "One moment" : !to ? "Enter an address" : dest.checking ? "Checking the address" : !dest.ok ? "Check the address" : null);
  return (
    <div className="mt-5 border-t border-line pt-5">
      {field ? (
        <>
          <p className="text-[14px] leading-relaxed text-mute">{LOCKED_LINE}</p>
          {field}
        </>
      ) : held.holding?.notes.length ? (
        <>
          <AddressField kind="cashout" value={to} onChange={setTo} problem={dest.problem} disabled={working} />
          <p className="tnum mt-3 max-w-[56ch] px-1 text-[13px] leading-relaxed text-mute">
            {fee ? `They get ${label(amount - fee)} after Gloam's fee (${st.feeBps! / 100}%). ` : ""}The explorer shows this address and the amount.
          </p>
          <div className="mt-4">
            <StellarActionButton kind="claim" label={`Send to ${shortStellar(to)}`} stop={stop} onClick={() => void st.claimOut(claim!.secret, to).then((r) => (r ? onDone(r, to) : held.look()))} />
          </div>
          <StellarSteps task={working ? st.task : null} className="mt-4" />
        </>
      ) : held.failed || held.holding ? (
        <Nothing {...held} />
      ) : (
        <ClaimStateLine state="checking" />
      )}
      <StellarError kind="claim" className="mt-4" />
    </div>
  );
}
