"use client";

/**
 * The Vault on Stellar: the same overview, action row and forms as on the
 * other networks, over the Stellar account (StellarAccount). Add privately
 * pays in from any public Stellar wallet; Pay goes to another private
 * address; a payment received is accepted before it is yours for good, since
 * its sender can take it back until then; Cash out goes to any Stellar
 * account that can hold USDC. Both ends reach other networks too, through
 * Circle's CCTP (StellarBringIn, StellarCashOutTo). Swap, Agent top-ups and Public send are not on
 * Stellar yet, so they are not listed.
 */
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useId, useState } from "react";
import { nextUnread, privateNote } from "@/lib/balanceWords";
import { countAdd } from "@/lib/funnel";
import { STELLAR_NETS } from "@/lib/stellarNet";
import { STELLAR_APP, STELLAR_NAME, currentVault } from "@/lib/stellarPrivate/deployment";
import { REQUEST_KEY } from "@/lib/stellarPrivate/links";
import type { Note } from "@/lib/stellarPrivate/note";
import type { StellarRequest, StellarRequestOnPay } from "@/lib/stellarPrivate/requestLink";
import { STELLAR_VAULT_ACTIONS } from "@/lib/stellarPrivate/vaultActions";
import { requestAmountText } from "@/lib/starknetPrivacy/requestLink";
import { ADD_FIRST, type VaultActionId, type VaultActionInfo } from "@/lib/vaultHub";
import { CashOutAddresses } from "./CashOutAddresses";
import { FadingHint } from "./SolanaParts";
import { StarknetAmountCard, starkAmountProblem } from "./StarknetParts";
import { parseStarkAmount } from "./StarknetAccount";
import { STELLAR_TOKEN, shortStellar, useStellar, type StellarDone } from "./StellarAccount";
import { StellarNetPicker, StellarOnTheWay, useBringInSources, useCashOutNets, type Ended } from "./StellarBridgeParts";
import { StellarActionButton, StellarError, StellarGate, StellarPaused, StellarPrivacyNote, StellarSteps, relayStop, stellarAmount } from "./StellarParts";
import { StellarLastAdd } from "./StellarLastAdd";
import { StellarQr } from "./StellarQr";
import { StellarAddressQr, StellarRequestBanner, StellarRequestCard, StellarRequestLead, useStellarRequestInHash } from "./StellarRequests";
import { StellarClaimCard, StellarClaimLead, StellarClaimWaiting, StellarPayOrLink, useStellarClaimInTab, useStellarClaimWaiting } from "./StellarLinks";
import { SuccessModal } from "./SuccessModal";
import { PayReasonAsk } from "./PayReasonAsk";
import { TokenLogo } from "./TokenLogo";
import { ActionTile, BalancePane, QuickRow, type Holding } from "./VaultHome";

// To and from other networks: loaded once one is picked.
const StellarCashOutTo = dynamic(() => import("./StellarCashOutTo").then((m) => m.StellarCashOutTo));
const StellarBringIn = dynamic(() => import("./StellarBringIn").then((m) => m.StellarBringIn));
const StellarBringInSolana = dynamic(() => import("./StellarBringInSolana").then((m) => m.StellarBringInSolana));

const { symbol, decimals } = STELLAR_TOKEN;
const TESTNET = STELLAR_APP !== "mainnet";
/** The relay's smallest cash out on mainnet (lib/stellarPrivate/relayPolicy MIN_CASH_OUT), base units. */
const MIN_OUT = TESTNET ? 1n : 1_000_000n;

const holding = (v: bigint | null): Holding[] =>
  v === null || v <= 0n ? [] : [{ id: "usdc", symbol, logoId: "usdc", text: stellarAmount(v), amount: Number(v) / 10 ** decimals, dollar: true }];

/** A balance as Stellar writes it ("12.5000000"), in base units. */
function units(text: string): bigint {
  const [whole = "0", frac = ""] = text.split(".");
  return BigInt(whole + (frac + "0".repeat(decimals)).slice(0, decimals));
}

/** USDC in the public wallet money is added from: null until one is connected and read. */
function useWalletUsdc(): bigint | null {
  const f = useStellar()?.funding;
  if (!f || f.funds === undefined) return null;
  return f.funds?.usdc ? units(f.funds.usdc) : 0n;
}

// ---------------------------------------------------------------- overview

export function StellarVaultHome({ missing }: { missing?: string | null }) {
  const st = useStellar();
  const wallet = useWalletUsdc();
  const { show, modal } = useSuccess();
  if (!st) return null;
  const { tag, privateBalance, incoming } = st;
  const rows = holding(privateBalance);
  const hasPrivate = rows.length > 0;
  const known = Boolean(tag && privateBalance !== null);
  const failed = !st.task && st.error?.kind === "refresh";
  const blockedFor = (a: VaultActionInfo) => (known && !hasPrivate && (a.id === "pay" || a.id === "cashout") ? ADD_FIRST : null);

  return (
    <div className="space-y-6">
      {missing && (
        <p role="status" className="rounded-[16px] bg-surface px-4 py-3 text-[14px] text-soft">
          {missing} is not on Stellar yet. Here is what Gloam does on Stellar.
        </p>
      )}
      <QuickRow actions={STELLAR_VAULT_ACTIONS} blockedFor={blockedFor} />
      <StellarClaimWaiting />

      {!tag ? (
        <StellarGate />
      ) : (
        <>
          <StellarIncoming />
          <StellarOnTheWay onEnd={show} />
          {modal}
          <section className="gl-card overflow-hidden" aria-labelledby="vault-money-title">
            <h2 id="vault-money-title" className="px-5 pt-5 text-[15px] text-foreground sm:px-7 sm:pt-6">
              Your money on {STELLAR_NAME}
            </h2>
            <div className="mt-4 grid gap-px border-y border-line bg-line sm:grid-cols-2">
              <BalancePane
                sealed
                title="Private balance"
                badge="Only you"
                rows={rows}
                loading={privateBalance === null}
                empty="0.00"
                note={privateNote({ read: known, failed, has: hasPrivate })}
              />
              <BalancePane
                sealed={false}
                title="In your Stellar wallet"
                badge={null}
                rows={holding(wallet)}
                loading={Boolean(st.funding) && wallet === null}
                empty={st.funding ? "0.00" : "..."}
                note={st.funding ? "Not private yet. Anyone can see this on the explorer." : "Connect a Stellar wallet when you add money."}
              />
            </div>
            <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-7" aria-live="polite">
              <p className="min-w-0 text-[14px] leading-relaxed text-soft">
                {!known
                  ? nextUnread(failed).text
                  : hasPrivate
                  ? "Pay privately from your private balance, or cash out to any Stellar address."
                  : incoming.length > 0
                    ? "Accept what you were paid, then pay or cash out to any address."
                    : `Add ${symbol} from any Stellar wallet, then pay or cash out to any address.`}
              </p>
              {known && (
                <Link href={hasPrivate ? "/app/vault?tab=move" : "/app/vault?tab=shield"} className="btn btn-ink shrink-0 max-sm:w-full">
                  {hasPrivate ? "Pay privately" : "Add privately"}
                </Link>
              )}
            </div>
          </section>
          <StellarError kind="refresh" />
        </>
      )}

      <section aria-labelledby="vault-actions-title">
        <h2 id="vault-actions-title" className="t-eyebrow mb-3 px-1">
          What you can do
        </h2>
        <ul className="gl-card divide-y divide-line overflow-hidden xl:grid xl:grid-cols-4 xl:divide-x xl:divide-y-0">
          {STELLAR_VAULT_ACTIONS.map((a) => (
            <li key={a.id} className="min-w-0">
              <ActionTile action={a} blocked={blockedFor(a)} />
            </li>
          ))}
        </ul>
      </section>

      {tag && <StellarPrivacyNote className="max-w-[68ch] px-1 text-[13px]" />}
    </div>
  );
}

// ---------------------------------------------------------------- the panel under the action row

export function StellarVaultPanel({ id, onReceive }: { id: VaultActionId; onReceive: () => void }) {
  const st = useStellar();
  const request = useStellarRequestInHash();
  // A claim link in the address bar (#xlm=...), or the one this tab kept when the bar lost it.
  const link = useStellarClaimInTab();
  // It opened Receive: only that payment, until the rest is asked for.
  const [rest, setRest] = useState(false);
  useStellarClaimWaiting(id === "receive" && Boolean(link) && Boolean(st?.relay?.on && st.relay.funded));
  if (!st) return null;
  if (!st.tag) {
    const lead = id === "receive" && link ? <StellarClaimLead key={link.body} link={link} /> : id === "pay" && request?.request ? <StellarRequestLead request={request.request} /> : undefined;
    return <StellarGate lead={lead} />;
  }
  if (id === "shield") return <AddView />;
  if (id === "pay") return <StellarPayOrLink spend={<SpendView kind="pay" onReceive={onReceive} fromUrl={request} />} />;
  if (id === "cashout") return <CashOutView onReceive={onReceive} />;
  if (id === "receive")
    return link && !rest ? (
      <div className="max-w-[720px] space-y-6">
        <StellarClaimCard key={link.body} link={link} />
        <div className="text-center">
          <button type="button" onClick={() => setRest(true)} className="btn btn-quiet btn-sm text-mute">
            More options
          </button>
        </div>
      </div>
    ) : (
      <ReceiveView />
    );
  return null;
}

type Shown = Ended & { paid?: boolean };

function useSuccess() {
  const [shown, setShown] = useState<Shown | null>(null);
  const href = shown?.hash && STELLAR_APP ? `${STELLAR_NETS[STELLAR_APP].explorer}/tx/${shown.hash}` : undefined;
  const modal = (
    <SuccessModal
      open={Boolean(shown)}
      title={shown?.title ?? ""}
      body={shown?.body ?? ""}
      logo={<TokenLogo id="usdc" symbol={symbol} size={56} />}
      amount={shown ? `${stellarAmount(shown.amount)} ${symbol}` : undefined}
      primaryHref={href}
      primaryLabel={href ? "View on explorer" : undefined}
      secondaryLabel="Done"
      after={shown?.paid ? <PayReasonAsk testnet={TESTNET} /> : undefined}
      onClose={() => setShown(null)}
    />
  );
  return { show: setShown, modal };
}

// ---------------------------------------------------------------- Add privately

function AddView() {
  const st = useStellar()!;
  const wallet = useWalletUsdc();
  const [amount, setAmount] = useState("");
  const { show, modal } = useSuccess();
  const sources = useBringInSources();
  const [from, setFrom] = useState<number | null>(null);
  const source = sources.find((s) => s.chainId === from) ?? null;
  const working = st.task?.kind === "add";
  const value = parseStarkAmount(amount, decimals);
  const { funding, maxAdd } = st;
  const short = starkAmountProblem(amount, STELLAR_TOKEN, wallet);
  const over =
    value === null || maxAdd === null || value <= maxAdd
      ? null
      : maxAdd === 0n
        ? "Deposits are paused for a moment"
        : `One deposit is at most ${stellarAmount(maxAdd)} ${symbol}`;
  const problem = short ?? over;
  const stop = st.adds.length && !working ? "Checking your last add" : !amount.trim() || !value ? "Enter an amount" : problem;
  // Add funds' daily totals (lib/funnel), as on every other network.
  const cameEmpty = wallet === 0n && !working;
  const [added, setAdded] = useState(false);
  useEffect(() => countAdd("add_opened", TESTNET), []);
  useEffect(() => {
    if (cameEmpty && !added) countAdd("add_empty", TESTNET);
  }, [cameEmpty, added]);

  return (
    <div className="max-w-[720px]">
      <StellarLastAdd className="mb-5" />
      <StellarOnTheWay onEnd={show} className="mb-5" />
      <section className="gl-card p-5 sm:p-7">
        <h2 className="gl-action-title t-title text-foreground">Add privately</h2>
        <p className="mt-1.5 max-w-[56ch] text-[14px] leading-relaxed text-mute">
          {source
            ? `Bring ${symbol} in from ${source.name} through your Stellar wallet. Adding shows that wallet and the amount.`
            : `Move ${symbol} from a Stellar wallet into your private balance. Adding shows that wallet and the amount.`}
        </p>
        {sources.length > 0 && (
          <div className="mt-5">
            <StellarNetPicker
              title="From"
              label="Add from"
              home={{ label: "Your Stellar wallet", description: `${symbol} already on Stellar` }}
              line={(n) => `${symbol} on ${n.name}`}
              nets={sources}
              value={source?.chainId ?? null}
              onChange={setFrom}
              quick
              disabled={Boolean(st.task)}
            />
          </div>
        )}
        <div className={sources.length > 0 ? "mt-3" : "mt-5"}>
          <FundingWallet through={Boolean(source)} />
        </div>
        {source && funding?.funds?.usdc != null && (
          <div className="mt-3">{source.kind === "svm" ? <StellarBringInSolana source={source} onEnd={show} /> : <StellarBringIn key={source.chainId} source={source} onEnd={show} />}</div>
        )}
        {!source && funding?.funds?.usdc != null && (
          <>
            <div className="mt-3">
              <StarknetAmountCard
                id="xlm-add-amount"
                label="Add"
                balanceLabel="In this wallet"
                balance={wallet}
                token={STELLAR_TOKEN}
                amount={amount}
                onAmount={setAmount}
                problem={problem}
                disabled={working}
              />
            </div>
            <p className="mt-3 text-[13px] text-mute">Gloam&apos;s fee: Free. Stellar takes a small network fee in XLM from this wallet.</p>
            <div className="mt-5">
              <StellarActionButton
                kind="add"
                label="Add privately"
                stop={stop}
                onClick={() => {
                  countAdd("add_started", TESTNET);
                  void st.add(value!).then((hash) => {
                    if (!hash) return;
                    countAdd("add_done", TESTNET);
                    setAdded(true);
                    setAmount("");
                    show({ title: "Added privately", body: "It's in your private balance now.", amount: value!, hash });
                  });
                }}
              />
            </div>
            <StellarSteps task={working ? st.task : null} amount={value ? `${stellarAmount(value)} ${symbol}` : undefined} className="mt-4" />
            <StellarError kind="add" className="mt-4" />
          </>
        )}
      </section>
      {modal}
    </div>
  );
}

/** The public Stellar wallet the money comes from (or `through`, from another network), and what it still needs before it can pay in. */
function FundingWallet({ through = false }: { through?: boolean }) {
  const st = useStellar()!;
  const { funding, gloamFunding } = st;
  const errors = <StellarError kind={["wallet", "trust"]} className="mt-3" />;
  if (!funding) {
    return (
      <>
        <div className="flex flex-wrap gap-2">
          {gloamFunding && (
            <button type="button" className="btn btn-ink" disabled={Boolean(st.task)} onClick={() => void st.connectFunding("Gloam")}>
              Use my Gloam wallet
            </button>
          )}
          <button type="button" className={`btn ${gloamFunding ? "btn-ghost" : "btn-ink"}`} disabled={Boolean(st.task)} onClick={() => void st.connectFunding("Freighter")}>
            Connect Freighter
          </button>
        </div>
        <StellarSteps task={st.task?.kind === "wallet" ? st.task : null} className="mt-4" />
        {errors}
      </>
    );
  }
  const { funds, address, kind } = funding;
  const box = "mt-3 rounded-[16px] bg-surface p-4";
  const text = "text-[13.5px] leading-relaxed text-soft";
  return (
    <>
      <div className="flex items-center gap-3 rounded-[16px] border border-line py-2.5 pl-3 pr-2">
        <TokenLogo id="stellar" symbol="Stellar" size={32} network />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] text-foreground">{kind === "Gloam" ? "Your Gloam wallet" : "Freighter"}</span>
          <span className="tnum block truncate text-[12.5px] text-mute">
            {shortStellar(address)}
            {funds ? ` · ${stellarAmount(units(funds.xlm))} XLM` : funds === undefined ? " · Reading" : ""}
          </span>
        </span>
        <button type="button" disabled={Boolean(st.task)} onClick={st.dropFunding} className="btn btn-quiet btn-sm h-10 text-mute">
          Change
        </button>
      </div>
      {funds === null && (
        <div className={box}>
          <p className={text}>This wallet isn&apos;t open on Stellar yet. Send at least 2 XLM to it from an exchange or another wallet, then check again.</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <StellarActionButton kind="refresh" label="Check again" onClick={() => void st.refresh()} className="btn btn-ink btn-sm h-10" />
            <CopyWhole text={address} label="Copy address" />
          </div>
          <StellarQr text={address} alt="QR code for this Stellar wallet's address" className="mt-4" />
        </div>
      )}
      {funds && funds.usdc === null && (
        <div className={box}>
          <p className={text}>A Stellar wallet turns {symbol} on once before it can hold it. Stellar sets aside 0.5 XLM in the wallet for that.</p>
          <StellarActionButton kind="trust" label={`Turn on ${symbol}`} onClick={() => void st.addUsdc()} className="btn btn-ink btn-sm mt-3 h-10" />
        </div>
      )}
      {!through && funds?.usdc != null && units(funds.usdc) === 0n && (
        <div className={box}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={`min-w-0 ${text}`}>
              Send {symbol} on {STELLAR_NAME} to this wallet first.
            </p>
            <span className="flex gap-2">
              <StellarActionButton kind="refresh" label="Check again" onClick={() => void st.refresh()} className="btn btn-quiet btn-sm h-10" />
              <CopyWhole text={address} label="Copy address" />
            </span>
          </div>
          <StellarQr text={address} alt="QR code for this Stellar wallet's address" className="mt-3" />
        </div>
      )}
      {errors}
    </>
  );
}

function CopyWhole({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-quiet btn-sm h-10 shrink-0"
      onClick={() => {
        void navigator.clipboard
          ?.writeText(text)
          .then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
          })
          .catch(() => {});
      }}
    >
      {copied ? "Copied" : label}
    </button>
  );
}

// ---------------------------------------------------------------- Pay privately and Cash out

/** What is wrong with a private address to pay, or null. */
async function payProblem(to: string, own: string | null): Promise<string | null> {
  if (/^G[A-Z2-7]{55}$/.test(to)) return "That's a public Stellar address. Ask for their private address, or use Cash out.";
  const { recipient } = await import("@/lib/stellarPrivate/keys");
  try {
    recipient(to, currentVault(STELLAR_APP!)!);
  } catch {
    return "That isn't a full private address. Ask them to copy it again.";
  }
  return to === own ? "That's your own private address" : null;
}

/** What is wrong with a public address to cash out to, or null. */
async function outProblem(to: string): Promise<string | null> {
  const [{ validateAddress }, { canReceive }] = await Promise.all([import("@/lib/stellarWallet"), import("@/lib/stellarPrivate/flow")]);
  try {
    validateAddress(to);
  } catch {
    return /^M[A-Z2-7]{68}$/.test(to) ? "Addresses that start with M don't work here. Use one that starts with G." : "That isn't a Stellar address";
  }
  // A node that doesn't answer isn't a reason to stop: the relay reads this again before it sends.
  const can = await canReceive(currentVault(STELLAR_APP!)!, symbol, to).catch(() => "yes" as const);
  if (can === "yes") return null;
  if (can === "needs memo") return "This address needs a memo, as exchanges' do, and a cash out can't carry one. Cash out to your own wallet, then send it on.";
  return can === "not open" ? "That Stellar account isn't open yet, so it can't be paid." : `That account hasn't turned on ${symbol}, so it can't be paid ${symbol} yet.`;
}

/** Where it goes, checked a moment after typing stops. */
export function useDestination(kind: "pay" | "cashout", to: string, own: string | null) {
  const [read, setRead] = useState<{ to: string; problem: string | null }>({ to: "", problem: null });
  useEffect(() => {
    if (!to) return;
    let live = true;
    const t = window.setTimeout(() => {
      void (kind === "pay" ? payProblem(to, own) : outProblem(to))
        .catch(() => "Couldn't check that address. Check your connection.")
        .then((problem) => live && setRead({ to, problem }));
    }, 350);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [kind, to, own]);
  const known = read.to === to;
  return { ok: Boolean(to) && known && !read.problem, problem: to && known ? read.problem : null, checking: Boolean(to) && !known };
}

export function AddressField({ kind, value, onChange, problem, disabled }: { kind: "pay" | "cashout"; value: string; onChange: (v: string) => void; problem: string | null; disabled: boolean }) {
  const id = useId();
  const pay = kind === "pay";
  return (
    <div className="gl-inputcard p-5 sm:p-6" data-invalid={Boolean(problem) || undefined}>
      <label htmlFor={id} className="text-[13px] text-mute">
        {pay ? "To (their private address)" : "To a Stellar wallet"}
      </label>
      <input
        id={id}
        value={value}
        disabled={disabled}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value.trim())}
        placeholder={pay ? "Their private address on Stellar" : "Paste a Stellar wallet address, G..."}
        className="tnum mt-2 w-full min-w-0 truncate bg-transparent text-[16px] text-foreground outline-none! placeholder:text-faint"
      />
      <p className={`mt-1 min-h-5 text-[13px] ${problem ? "text-danger" : "text-mute"}`} role={problem ? "alert" : undefined}>
        {problem ?? (pay ? " " : "Not an exchange address: a cash out can't carry a memo.")}
      </p>
    </div>
  );
}

function SpendView({ kind, onReceive, fromUrl = null }: { kind: "pay" | "cashout"; onReceive: () => void; fromUrl?: StellarRequestOnPay | null }) {
  const st = useStellar()!;
  const pay = kind === "pay";
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const { show, modal } = useSuccess();
  const nets = useCashOutNets();
  const [net, setNet] = useState<number | null>(null);
  const across = pay ? null : (nets.find((n) => n.chainId === net) ?? null);
  // A request link fills in who and how much, once per link.
  const [request, setRequest] = useState<StellarRequest | null>(null);
  const [filledFor, setFilledFor] = useState<StellarRequestOnPay | null>(null);
  if (pay && fromUrl?.request && filledFor !== fromUrl) {
    setFilledFor(fromUrl);
    setRequest(fromUrl.request);
    setTo(fromUrl.request.to);
    setAmount(fromUrl.request.amount !== null ? requestAmountText(fromUrl.request.amount, decimals) : "");
  }
  const asked =
    pay && request ? (
      <StellarRequestBanner request={request} onDismiss={() => setRequest(null)} />
    ) : pay && fromUrl?.problem ? (
      <p role="alert" className="mt-4 text-[13.5px] leading-relaxed text-danger">
        {fromUrl.problem}
      </p>
    ) : null;
  // A request link pasted where the address goes opens as the link does.
  const onTo = (v: string) => {
    const link = pay ? v.indexOf(`#${REQUEST_KEY}=`) : -1;
    if (link < 0) return setTo(v);
    setFilledFor(null);
    window.location.hash = v.slice(link);
  };
  const dest = useDestination(kind, to, st.tag);
  const balance = st.privateBalance;
  const working = st.task?.kind === kind;
  const value = parseStarkAmount(amount, decimals);
  const problem = starkAmountProblem(amount, STELLAR_TOKEN, balance) ?? (!pay && value !== null && value < MIN_OUT ? `Cash out at least 0.1 ${symbol}` : null);
  // The vault keeps its fee out of what a cash out sends, rounded down (lib/stellarPrivate/flow cashOutFee).
  const fee = !pay && value && st.feeBps !== null ? (value * BigInt(st.feeBps)) / 10_000n : 0n;
  const { activity, sentTo } = st;
  const used = useCallback(async () => (activity && sentTo ? sentTo(activity, kind) : []), [activity, sentTo, kind]);
  const mine = pay ? null : (st.funding?.address ?? (st.wallet?.freighter ? st.wallet.address : null));
  let stop = relayStop(st.relay);
  if (!stop) {
    if (!to) stop = pay ? "Enter a private address" : "Enter an address";
    else if (dest.checking) stop = "Checking the address";
    else if (!dest.ok) stop = "Check the address";
    else if (!amount.trim() || !value) stop = "Enter an amount";
    else stop = problem;
  }
  const title = <h2 className="gl-action-title t-title text-foreground">{pay ? "Pay privately" : "Cash out"}</h2>;

  if (balance === 0n && !working) {
    // A move that spent the whole balance lands here: its success shows over the empty state.
    const waiting = st.incoming.length > 0;
    return (
      <section className="gl-card max-w-[720px] p-5 sm:p-7">
        {title}
        {asked}
        <p className="mt-2 max-w-[56ch] text-[14px] leading-relaxed text-mute">
          {waiting ? "Accept what you were paid first, then you can spend it." : "Your private balance is empty. Add money, or get paid, first."}
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          {!waiting && (
            <Link href="/app/vault?tab=shield" className="btn btn-ink">
              Add privately
            </Link>
          )}
          <button type="button" onClick={onReceive} className={`btn ${waiting ? "btn-ink" : "btn-ghost"}`}>
            Receive
          </button>
        </div>
        {modal}
      </section>
    );
  }

  const go = () =>
    void (pay ? st.pay(to, value!) : st.cashOut(to, value!)).then((done: StellarDone | null) => {
      if (!done) return;
      setAmount("");
      if (request) {
        // Paid: a reload no longer fills the request in again.
        setRequest(null);
        history.replaceState(null, "", window.location.pathname + window.location.search);
      }
      if (pay) show({ title: "Paid privately", body: "They'll see it on Receive, to accept. It is theirs once they do.", amount: value!, hash: done.hash, paid: true });
      else show({ title: "Cashed out", body: `It went to ${to === mine ? "your Stellar wallet" : shortStellar(to)}, public there like any transfer.`, amount: value! - fee, hash: done.hash });
    });

  const pickNet = !pay && nets.length > 0 && (
    <div className="mt-5">
      <StellarNetPicker
        title="To network"
        label="Cash out to network"
        home={{ label: "Stellar", description: "Any Stellar address" }}
        line={(n) => `Any address on ${n.name}`}
        nets={nets}
        value={across?.chainId ?? null}
        onChange={setNet}
        disabled={Boolean(st.task)}
      />
    </div>
  );
  if (across) {
    return (
      <section className="gl-card max-w-[720px] p-5 sm:p-7">
        {title}
        <p className="mt-1.5 max-w-[56ch] text-[14px] leading-relaxed text-mute">Send from your private balance to an address on {across.name}. Nothing is needed there.</p>
        {pickNet}
        <div className="mt-3">
          <StellarCashOutTo key={across.chainId} dest={across} min={MIN_OUT} onEnd={show} />
        </div>
        {modal}
      </section>
    );
  }

  return (
    <section className="gl-card max-w-[720px] p-5 sm:p-7">
      {title}
      <p className="mt-1.5 max-w-[56ch] text-[14px] leading-relaxed text-mute">
        {pay
          ? "Pay another private address on Stellar. The explorer never shows who paid, who was paid or how much."
          : "Send from your private balance to any Stellar address. The explorer shows where it went and how much."}
      </p>
      {asked}
      {pickNet}
      <div className={`${pickNet ? "mt-3" : "mt-5"} space-y-3`}>
        <AddressField kind={kind} value={to} onChange={onTo} problem={dest.problem} disabled={working} />
        {mine && to !== mine && (
          <button type="button" onClick={() => setTo(mine)} disabled={working} className="gl-chip">
            My Stellar wallet
          </button>
        )}
        {mine && to === mine && (
          <FadingHint key={to} className="-mt-1">
            This is your Stellar wallet. To pay someone else, paste their address.
          </FadingHint>
        )}
        <CashOutAddresses key={st.tag} kind={pay ? "stellar-private" : "stellar"} own={(pay ? st.tag : mine) ?? ""} value={to} load={used} disabled={working} onSelect={setTo} />
        <StarknetAmountCard
          id={`xlm-${kind}-amount`}
          plain={!pay}
          label={pay ? "Pay" : "Cash out"}
          balanceLabel="Private balance"
          balance={balance}
          token={STELLAR_TOKEN}
          amount={amount}
          onAmount={setAmount}
          problem={problem}
          disabled={working}
        />
      </div>
      {!pay && value !== null && !problem && st.feeBps !== null && (
        <dl className="tnum mt-4 space-y-1.5 px-1 text-[13px]">
          <div className="flex justify-between gap-4">
            <dt className="text-mute">Gloam&apos;s fee ({st.feeBps / 100}%)</dt>
            <dd className="text-soft">
              {fee > 0n && fee < 100_000n ? "Under 0.01" : stellarAmount(fee)} {symbol}
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-mute">They get</dt>
            <dd className="text-foreground">
              {stellarAmount(value - fee)} {symbol}
            </dd>
          </div>
        </dl>
      )}
      <StellarPaused />
      <div className="mt-5">
        <StellarActionButton
          kind={kind}
          label={pay ? "Pay privately" : to === mine ? "Cash out to my wallet" : to ? `Cash out to ${shortStellar(to)}` : "Cash out"}
          stop={stop}
          onClick={go}
        />
      </div>
      <StellarSteps task={working ? st.task : null} amount={value ? `${stellarAmount(value)} ${symbol}` : undefined} className="mt-4" />
      <StellarError kind={kind} className="mt-4" />
      {modal}
    </section>
  );
}

// ---------------------------------------------------------------- Receive

/** Cash out, under what is still on its way to other networks (which shows with an empty balance too). */
function CashOutView({ onReceive }: { onReceive: () => void }) {
  const { show, modal } = useSuccess();
  return (
    <div className="max-w-[720px]">
      <StellarOnTheWay onEnd={show} className="mb-4" />
      <SpendView kind="cashout" onReceive={onReceive} />
      {modal}
    </div>
  );
}

/** What was paid to this account and isn't accepted yet, each with its one button. */
export function StellarIncoming() {
  const st = useStellar();
  const [taking, setTaking] = useState<bigint | null>(null);
  const { show, modal } = useSuccess();
  if (!st) return null;
  const { incoming } = st;
  const working = st.task?.kind === "accept";
  const accept = (note: Note) => {
    setTaking(note.commitment);
    void st.accept(note).then((done) => {
      setTaking(null);
      if (done) show({ title: "Accepted", body: "It's yours now, in your private balance.", amount: note.amount, hash: done.hash });
    });
  };
  return (
    <>
      {incoming.length > 0 && (
        <section className="gl-card overflow-hidden" aria-label="Payments to accept">
          <header className="px-5 pb-3 pt-5 sm:px-7">
            <h2 className="text-[17px] text-foreground">{incoming.length === 1 ? "You were paid" : `${incoming.length} payments to accept`}</h2>
            <p className="mt-0.5 text-[13px] text-mute">Accept to keep it. Until you do, whoever sent it can still take it back.</p>
          </header>
          <ul className="divide-y divide-line border-t border-line">
            {incoming.map((note) => {
              const mine = working && taking === note.commitment;
              return (
                <li key={note.commitment.toString()} className="px-5 py-3.5 sm:px-7">
                  <div className="flex items-center gap-3">
                    <TokenLogo id="usdc" symbol={symbol} size={34} />
                    <p className="tnum min-w-0 flex-1 truncate text-[16px] text-foreground">
                      {stellarAmount(note.amount)} {symbol}
                    </p>
                    {(mine || !working) && (
                      <StellarActionButton kind="accept" label="Accept" stop={relayStop(st.relay)} onClick={() => accept(note)} className="btn btn-ink btn-sm h-10" />
                    )}
                  </div>
                  {mine && <StellarSteps task={st.task} className="mt-3" />}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <StellarError kind="accept" />
      {modal}
    </>
  );
}

function ReceiveView() {
  const st = useStellar()!;
  const [looked, setLooked] = useState(false);
  const none = looked && !st.task && !st.error && st.incoming.length === 0;
  return (
    <div className="max-w-[720px] space-y-6">
      <StellarIncoming />
      <section className="gl-card p-5 sm:p-7">
        <h2 className="gl-action-title t-title text-foreground">Receive</h2>
        <p className="mt-1.5 max-w-[56ch] text-[14px] leading-relaxed text-mute">
          Share your private address with anyone who pays with Gloam on Stellar. The explorer never shows what it receives.
        </p>
        <StellarTag tag={st.tag!} className="mt-5" />
        <StellarAddressQr tag={st.tag!} />
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2" aria-live="polite">
          <StellarActionButton kind="refresh" label="Check for payments" onClick={() => void st.refresh().then(() => setLooked(true))} className="btn btn-ghost" />
          {none && <p className="text-[13px] text-mute">Nothing new yet.</p>}
        </div>
        <StellarError kind="refresh" className="mt-4" />
        <div className="mt-6 border-t border-line pt-6">
          <h3 className="text-[15px] font-medium text-foreground">Request a payment</h3>
          <p className="mt-1 text-[13px] leading-relaxed text-mute">A link with the amount and a note, like an invoice.</p>
          <StellarRequestCard />
        </div>
      </section>
    </div>
  );
}

/** The private address. It carries a post-quantum key, so it is long: its ends are shown and Copy takes it whole. */
export function StellarTag({ tag, className = "" }: { tag: string; className?: string }) {
  return (
    <div className={`rounded-[16px] border border-line px-4 py-3.5 ${className}`}>
      <p className="text-[13px] text-mute">Your private address on Stellar</p>
      <div className="mt-1 flex items-center gap-3">
        <span className="tnum min-w-0 flex-1 truncate text-[14px] text-foreground">
          {tag.slice(0, 10)}...{tag.slice(-6)}
        </span>
        <CopyWhole text={tag} label="Copy" />
      </div>
      <p className="mt-1 text-[12.5px] leading-relaxed text-mute">It is long, so only its ends show here. Copy takes all of it.</p>
    </div>
  );
}
