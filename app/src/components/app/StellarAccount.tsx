"use client";

/**
 * Gloam on Stellar as one account the whole app shares while Stellar is the network picked
 * (NetworkProvider `stellar`), as StarknetAccount is for Starknet: the wallet that opens it, the
 * private account it opens (lib/stellarPrivate), its balance and history, the public Stellar
 * wallet money is added from, and every move with the step it is on.
 *
 * Where the private account comes from (lib/stellarPrivate/account):
 *  - a browser wallet signs one message: the same account on any device, nothing to back up.
 *  - a Gloam wallet never signs for it (Turnkey keeps its signatures): it opens from its passkey
 *    or a backup code.
 *  - someone with only a Stellar wallet signs the same message in Freighter.
 * The open account's seed is sealed on this device (lib/stellarPrivate/keep), so a reload reopens
 * it with no prompt. Signing out forgets it.
 *
 * The wallet that adds money is apart from all that: any public Stellar account can pay in, and it
 * never opens the private one. Payments and cash outs go through Gloam's relay, so no public
 * account signs them. Proofs are made on this device.
 *
 * Nothing here loads the Stellar SDK until Stellar is picked.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSignMessage } from "wagmi";
import { useNetwork } from "./NetworkProvider";
import { useAppAccount } from "@/lib/demo";
import { EMBEDDED_CONNECTOR_ID } from "@/lib/embeddedWallet";
import { onForgetClaim } from "@/lib/claimLinkStore";
import { SCREEN_BLOCKED_MESSAGE } from "@/lib/screening";
import { STELLAR_APP, currentVault, type StellarSymbol } from "@/lib/stellarPrivate/deployment";
import { forgetStellarAccount, keepStellarAccount, keptStellarAccount, stellarKeepDb } from "@/lib/stellarPrivate/keep";
import type { CashOutReceipt } from "@/lib/cashOutRecipients";
import type { Known } from "@/lib/stellarPrivate/activity";
import type { Proven, Request } from "@/lib/stellarPrivate/flow";
import type { Activity, Keys } from "@/lib/stellarPrivate/keys";
import type { MoveEngine } from "@/lib/stellarPrivate/moves";
import type { Note } from "@/lib/stellarPrivate/note";
import type { PendingAdd } from "@/lib/stellarPrivate/pendingAdd";
import type { Holding, Standing } from "@/lib/stellarPrivate/claim";
import type { ProofFor } from "@/lib/stellarPrivate/holderProof";
import type { StellarProof } from "@/lib/proofs/stellarProof";
import type { SentLink } from "@/lib/stellarPrivate/sentLinks";
import { claimBodyFromHash } from "@/lib/stellarPrivate/links";
import type { ScheduleStore } from "@/lib/starknetPrivacy/payrollSchedule";
import type { PayrollDeps } from "@/lib/stellarPrivate/payroll";
import type { StellarPayrollStore } from "@/lib/stellarPrivate/payrollStore";
import { useStellarSession } from "@/lib/stellarSession";
import type { Balances } from "@/lib/stellarWallet";
import type { WaitShape } from "@/lib/waitProgress";
import { useStellarBridge, type Onward, type StellarBridge } from "./useStellarBridge";

export type StellarOpener = { first: string; seed: (index: number) => Promise<Uint8Array> };
export type StellarTaskKind = "setup" | "wallet" | "trust" | "add" | "pay" | "cashout" | "accept" | "refresh" | "payroll" | "link" | "claim" | "bringin" | "onway";
export type StellarTask = WaitShape & { kind: StellarTaskKind };

/** USDC, the one asset the app moves on Stellar (mainnet's vault lists nothing else). */
export const STELLAR_TOKEN = { symbol: "USDC", name: "USD Coin", decimals: 7 } as const;
const SYMBOL: StellarSymbol = STELLAR_TOKEN.symbol;

/** The public Stellar account money is added from. `funds`: null when Stellar has no such account yet. */
export type StellarFunding = { kind: "Gloam" | "Freighter"; address: string; funds: Balances | null | undefined };
type Freighter = Awaited<ReturnType<typeof import("@/app/app/stellar/freighter").connectFreighter>>;

type Statement = { notes: readonly Note[]; incoming: readonly Note[]; activity: readonly Activity[] };

/** What payroll pays with (StellarPayrollView): the open account, and where its runs are kept. */
export type StellarPayrollEngine = {
  /** The account's own private address. */
  own: string;
  store(): Promise<StellarPayrollStore>;
  /** Its saved paydays, kept the same way. */
  schedules(): Promise<ScheduleStore>;
  /** The vault, the relay and the prover, ready to pay. */
  deps(): Promise<Pick<PayrollDeps, "most" | "pay" | "fate" | "refusal" | "message">>;
  /** Read the balance again. */
  sync(): Promise<bigint>;
  message(e: unknown): Promise<string>;
  /** Run `fn` while nothing else spends from this account here: false when another tab or action is. */
  alone(fn: () => Promise<void>): Promise<boolean>;
};

/** Claim links (StellarLinks): the ones this account sent. Each move says its own steps and error, as kind "link". */
export type StellarLinksEngine = {
  /** Make a link and pay it: the link once its payment is on chain, null when it isn't. */
  make(o: { amount: bigint; name: string; phrase?: string }): Promise<SentLink | null>;
  /** Pay a link that was written down and never paid. */
  finish(link: SentLink): Promise<SentLink | null>;
  /** The links, and where each stands by the vault's own history ("unknown" when that can't be read now). */
  list(): Promise<StellarLinkRow[]>;
  /** Move what a link holds back into this account. */
  takeBack(link: SentLink): Promise<StellarClaimed | null>;
  /** Forget a link nothing was ever paid into. */
  remove(link: SentLink): Promise<void>;
};
/** Proofs of what this account holds or was paid (StellarProve). Made on this device; a failure throws plain words. */
export type StellarProveEngine = {
  /** "I hold at least `least`." */
  funds(o: { least: bigint } & ProofFor): Promise<StellarProof>;
  /** A payment received, by its note: exactly what it was, or only that it was at least `least`. */
  payment(o: { note: bigint; least: bigint | null } & ProofFor): Promise<StellarProof>;
};
export type StellarLinkRow = { link: SentLink; at: Standing["at"] | "unknown" };
export type StellarClaimed = { amount: bigint; hash: string | null };

type StellarCtx = {
  /** Stellar is the network picked (and on). */
  on: boolean;
  relay: { on: boolean; funded: boolean } | null;
  /** The wallet that opens the private account, once connected. */
  wallet: { address: string; gloam: boolean; freighter: boolean } | null;
  /** The private address to be paid at, once the account is open. */
  tag: string | null;
  /** What this account can spend, base units, once read. */
  privateBalance: bigint | null;
  /** Payments received and not accepted yet: their sender can still take them back. */
  incoming: readonly Note[];
  activity: readonly Activity[] | null;
  notes: readonly Note[];
  /** The asset's contract on this network. */
  asset: string;
  /** The vault's cash-out fee, in basis points, once read. */
  feeBps: number | null;
  /** The most one deposit may be right now, base units, once read. */
  maxAdd: bigint | null;
  funding: StellarFunding | null;
  /** Signed in with a Gloam wallet, which can hold a public Stellar account too. */
  gloamFunding: boolean;
  restoring: boolean;
  task: StellarTask | null;
  error: { kind: StellarTaskKind; message: string } | null;
  setUp(open?: StellarOpener): Promise<boolean>;
  /** Open with Freighter's signature, for someone with no other wallet here. */
  openWithFreighter(): Promise<boolean>;
  connectFunding(kind: StellarFunding["kind"]): Promise<boolean>;
  dropFunding(): void;
  addUsdc(): Promise<boolean>;
  refresh(): Promise<boolean>;
  add(amount: bigint): Promise<string | null>;
  /** Adds sent and not known to have landed yet, from before this page opened or whose answer was lost. */
  adds: readonly PendingAdd[];
  /** What became of the last of those, once the vault says. */
  lastAdd: StellarLastAdd | null;
  dismissAdd(): void;
  pay(tag: string, amount: bigint): Promise<StellarDone | null>;
  cashOut(to: string, amount: bigint): Promise<StellarDone | null>;
  accept(note: Note): Promise<StellarDone | null>;
  /** What the activity list adds to its rows: hours, links and who was paid (lib/stellarPrivate/activityRead). */
  known: ((rows: readonly Activity[], soon?: (k: Known) => void) => Promise<Known>) | null;
  /** The claim links this account sent, null until it is open. */
  links: StellarLinksEngine | null;
  /** What a claim link holds now. Needs no account of one's own. */
  readClaim(secret: Uint8Array): Promise<Holding>;
  /** Move what a link holds into this private account, or straight out to a public address, which needs no account here. */
  claim(secret: Uint8Array): Promise<StellarClaimed | null>;
  claimOut(secret: Uint8Array, to: string): Promise<StellarClaimed | null>;
  /** Who was paid, or cashed out to, and how often (lib/stellarPrivate/activityRead sentTo). */
  sentTo: ((rows: readonly Activity[], kind: "pay" | "cashout") => Promise<CashOutReceipt[]>) | null;
  /** Payroll, once the account is open. */
  payroll: StellarPayrollEngine | null;
  /** Proofs, once the account is open. */
  prove: StellarProveEngine | null;
  /** USDC to and from other networks. */
  bridge: StellarBridge;
  close(): void;
};
/** A move that landed. No hash when the vault shows it and its transaction isn't known. */
export type StellarDone = { hash: string | null };

export type StellarLastAdd = { landed: boolean; amount: bigint; hash: string };

const Ctx = createContext<StellarCtx | null>(null);

/** The Stellar account, or null outside the app (or while Stellar is off). */
export function useStellar(): StellarCtx | null {
  return useContext(Ctx);
}

/** Short form of a Stellar address or a private address: "GABC...WXYZ". */
export const shortStellar = (a: string) => (a.length > 14 ? `${a.slice(0, 5)}...${a.slice(-4)}` : a);

type Open = { keys: Keys; stop: AbortController };
/** Open accounts for this visit, by the wallet that opened them. In memory only. */
const kept = new Map<string, Open>();

/** The Freighter account that opened the private one here, so a reload knows whose it is. A public address. */
const OPENER_KEY = "gloam.stellar-opener";
function storedOpener(): string | null {
  try {
    const v = window.localStorage.getItem(OPENER_KEY);
    return v && /^G[A-Z2-7]{55}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}
function storeOpener(address: string | null) {
  try {
    if (address) window.localStorage.setItem(OPENER_KEY, address);
    else window.localStorage.removeItem(OPENER_KEY);
  } catch {
    /* storage off: it holds for this visit */
  }
}

const parts = () => Promise.all([import("@/lib/stellarPrivate/flow"), import("@/lib/stellarPrivate/keys"), import("@/lib/stellarPrivate/account")]);

/** What a failure says, plainly; never a stack. */
async function say(e: unknown): Promise<string> {
  const { WalletError } = await import("@/lib/stellarWallet");
  return words(e, WalletError);
}
function words(e: unknown, WalletError: typeof import("@/lib/stellarWallet").WalletError): string {
  if (e instanceof WalletError) return e.message;
  const m = e instanceof Error ? e.message : String(e);
  if (/user rejected|denied|rejected the request/i.test(m)) return "The wallet did not sign. Try again when you’re ready.";
  if (e instanceof Error && e.name === "GloamRootError") return m;
  if (/passkey|NotAllowed/i.test(m)) return "Your passkey didn’t open it. Try again, or use your backup code.";
  return "Couldn’t reach Stellar. Check your connection and try again.";
}

/** Says which step a move is on, and whether it has been sent. */
type Step = (at: number, detail?: string, sent?: boolean) => void;

const PROOF = "Making the proof on this device";
const WAIT = "Waiting for Stellar";
/** A deposit's three steps, from the wallet `f`. */
const shieldSteps = (f: StellarFunding | null) => [PROOF, f?.kind === "Freighter" ? "Confirm in Freighter" : "Sending", WAIT];
const CLAIMING = [PROOF, "Claiming privately", "Claiming on Stellar"];
/** The same steps when a sender takes a link back. */
const asBack = (step: string) => step.replace(/^Claiming/, "Taking it back");
/** Which of a move's own three steps the engine's words are about (lib/stellarPrivate/flow progress). */
function phaseOf(label: string): 0 | 1 | 2 {
  if (/^Waiting|went through/.test(label)) return 2;
  if (/^(Sending|Signing|Checking shield)/.test(label)) return 1;
  return 0;
}

const landed = async (hash: string | null): Promise<StellarDone> => ({ hash });
/** Whether two reads say the same, so a quiet one that found nothing new changes nothing on screen. */
function sameStatement(a: Statement, b: Statement): boolean {
  const same = (x: readonly Note[], y: readonly Note[]) => x.length === y.length && x.every((n, i) => n.nullifier === y[i]!.nullifier);
  return same(a.notes, b.notes) && same(a.incoming, b.incoming) && a.activity.length === b.activity.length &&
    a.activity.every((r, i) => r.status === b.activity[i]!.status && r.record?.[1] === b.activity[i]!.record?.[1]);
}

const total = (notes: readonly Note[]) => notes.reduce((sum, n) => sum + n.amount, 0n);

export function StellarAccountProvider({ children }: { children: ReactNode }) {
  const { stellar, selectStellar } = useNetwork();
  // A claim link opens on Stellar whatever network was picked here, and is kept for the tab at once
  // (lib/stellarPrivate/claimKeep): signing in or opening the account may lose the address bar.
  useEffect(() => {
    const body = STELLAR_APP ? claimBodyFromHash(window.location.hash) : null;
    if (!body) return;
    void import("@/lib/stellarPrivate/claimKeep").then((k) => k.keepClaim(body));
    if (!stellar) selectStellar();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per arrival, by the link in the address bar
  }, []);
  const vault = STELLAR_APP ? currentVault(STELLAR_APP) : null;
  const on = Boolean(vault) && stellar;
  const asset = vault?.assets[SYMBOL] ?? "";
  const account = useAppAccount();
  const { signMessageAsync } = useSignMessage();
  const session = useStellarSession();

  const main = account.isConnected && account.address ? account.address.toLowerCase() : null;
  const [opener, setOpener] = useState<string | null>(null);
  // A wallet connected here opens its own account; Freighter opens one only while there is none.
  const owner = main ?? opener;
  const gloam = Boolean(main) && account.connector?.id === EMBEDDED_CONNECTOR_ID;

  const [relay, setRelay] = useState<StellarCtx["relay"]>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [view, setView] = useState<Statement | null>(null);
  /** Balance reads so far, for what is looked up beside each one: a read that finds nothing new leaves `view` as it was. */
  const [reads, setReads] = useState(0);
  const [feeBps, setFeeBps] = useState<number | null>(null);
  const [maxAdd, setMaxAdd] = useState<bigint | null>(null);
  const [source, setFunding] = useState<StellarFunding | null>(null);
  // A Gloam wallet signed out: its public account goes with it.
  const funding = source?.kind === "Gloam" && !session ? null : source;
  const [restoring, setRestoring] = useState(false);
  const [task, setTask] = useState<StellarTask | null>(null);
  const [error, setError] = useState<StellarCtx["error"]>(null);
  const [adds, setAdds] = useState<readonly PendingAdd[]>([]);
  const [lastAdd, setLastAdd] = useState<StellarLastAdd | null>(null);
  const freighter = useRef<Freighter | null>(null);
  const busy = useRef(false);
  const active = useRef<Open | null>(null);
  useEffect(() => {
    active.current = open;
    return () => { active.current = null; };
  }, [open]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- only this browser knows it: read once after mount
    if (on) setOpener(storedOpener());
  }, [on]);

  useEffect(() => {
    if (!on) return;
    let live = true;
    void fetch("/api/stellar/relay", { cache: "no-store" })
      .then((r) => r.json())
      .then((b: { networks?: { network: string; vault: string; on: boolean; funded: boolean }[] }) => {
        const mine = b.networks?.find((n) => n.network === STELLAR_APP && n.vault === vault?.contract);
        if (live) setRelay({ on: mine?.on === true, funded: mine?.funded === true });
      })
      .catch(() => live && setRelay({ on: true, funded: false }));
    return () => { live = false; };
  }, [on, vault]);

  // Another wallet (or none) shows its own account, or none.
  useEffect(() => {
    const next = owner ? (kept.get(owner) ?? null) : null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- follow the connected wallet
    setOpen(next);
    if (next !== active.current) {
      setView(null);
      setAdds([]);
      setLastAdd(null);
    }
    setError(null);
  }, [owner]);

  const dropFunding = useCallback(() => {
    freighter.current = null;
    setFunding(null);
  }, []);
  const restoredFor = useRef<string | null>(null);
  const forgetAll = useCallback(() => {
    for (const k of kept.values()) k.stop.abort();
    kept.clear();
    restoredFor.current = null;
    storeOpener(null);
    setOpener(null);
    setOpen(null);
    setView(null);
    setAdds([]);
    setLastAdd(null);
    dropFunding();
    const db = stellarKeepDb();
    if (db) void forgetStellarAccount(db).catch(() => {});
  }, [dropFunding]);
  useEffect(() => onForgetClaim(() => {
    forgetAll();
    // A claim link this tab kept goes too, so the next person here never sees it.
    void import("@/lib/stellarPrivate/claimKeep").then((k) => k.dropClaim());
  }), [forgetAll]);

  // Opened on this device before: reopen it from its sealed seed, with no prompt.
  useEffect(() => {
    if (!on || !vault || !owner || kept.has(owner) || restoredFor.current === owner) return;
    restoredFor.current = owner;
    const db = stellarKeepDb();
    if (!db) return;
    let live = true;
    void (async () => {
      const slot = { network: vault.network, owner, index: 0 };
      const seed = await keptStellarAccount(db, slot).catch(() => null);
      if (!seed) return;
      if (live) setRestoring(true);
      try {
        const [, k] = await parts();
        const again = seed.slice();
        // Sealed again from today: an account in use never runs out.
        void keepStellarAccount(db, { ...slot, seed: again }).catch(() => {}).finally(() => again.fill(0));
        const opened = { keys: k.openAccount(seed, vault), stop: new AbortController() };
        if (!live) return;
        kept.set(owner, opened);
        setOpen(opened);
      } catch {
        /* it opens by hand */
      } finally {
        seed.fill(0);
        if (live) setRestoring(false);
      }
    })();
    return () => {
      live = false;
      // Stopped before it finished (the wallet changed, or React ran this twice): it may try again.
      if (!kept.has(owner)) restoredFor.current = null;
      setRestoring(false);
    };
  }, [on, vault, owner]);

  const read = useCallback(async (o: Open): Promise<Statement> => {
    const [flow] = await parts();
    const next = await flow.statement(o.keys, o.stop.signal);
    if (active.current === o) {
      setView((was) => (was && sameStatement(was, next) ? was : next));
      setReads((n) => n + 1);
    }
    return next;
  }, []);

  /** What the vault says became of adds this browser sent and never saw land. */
  const settleAdds = useCallback(async (o: Open, rows: readonly Activity[], readAt: number) => {
    const [p, t] = await Promise.all([import("@/lib/stellarPrivate/pendingAdd"), import("@/lib/stellarPrivate/recordTimes")]);
    const store = await p.pendingAddStore(o.keys);
    const waiting = await store.load();
    if (!waiting.length) {
      if (active.current === o) setAdds([]);
      return;
    }
    const at = p.fates(waiting, rows, asset, await t.recordTimes(o.keys.vault, o.stop.signal).catch(() => null), readAt);
    // An add this page is making right now says its own result.
    if (busy.current) return;
    for (const a of waiting) if (at.get(a.id) !== "waiting") await store.remove(a.id);
    if (active.current !== o) return;
    setAdds(waiting.filter((a) => at.get(a.id) === "waiting"));
    const done = waiting.find((a) => at.get(a.id) !== "waiting");
    if (done) setLastAdd({ landed: at.get(done.id) === "landed", amount: BigInt(done.amount), hash: done.id });
  }, [asset]);

  useEffect(() => {
    if (!open || !on || !vault) return;
    let live = true;
    const readAt = Date.now();
    read(open).then((v) => settleAdds(open, v.activity, readAt).catch(() => {}), async (e: unknown) => {
      const message = await say(e);
      if (live) setError({ kind: "refresh", message });
    });
    void parts().then(async ([flow]) => {
      const [bps, most] = await Promise.all([flow.cashOutFeeBps(vault).catch(() => null), flow.depositLimit(vault, SYMBOL).catch(() => null)]);
      if (!live) return;
      setFeeBps(bps);
      setMaxAdd(most);
    });
    return () => { live = false; };
  }, [open, on, vault, read, settleAdds]);

  // A payment that arrives while the app is open shows by itself (lib/stellarPrivate/quietCheck).
  const waitingAdd = adds.length > 0;
  useEffect(() => {
    if (!open || !on) return;
    let live = true;
    let stop = () => {};
    let seen: Statement | null = null;
    void import("@/lib/stellarPrivate/quietCheck").then(({ quietCheck }) => {
      if (!live) return;
      stop = quietCheck({
        soon: () => waitingAdd,
        look: async () => {
          if (busy.current) return false;
          const readAt = Date.now();
          const next = await read(open);
          const fresh = seen !== null && !sameStatement(seen, next);
          seen = next;
          // It reads now, so an earlier failure to read no longer holds.
          setError((e) => (e?.kind === "refresh" ? null : e));
          if (waitingAdd) await settleAdds(open, next.activity, readAt).catch(() => {});
          return fresh;
        },
      });
    });
    return () => { live = false; stop(); };
  }, [open, on, read, settleAdds, waitingAdd]);

  const readFunds = useCallback(async (address: string) => {
    if (!vault) return;
    const [w, n] = await Promise.all([import("@/lib/stellarWallet"), import("@/lib/stellarNet")]);
    const funds = await w.balances(address, new AbortController().signal, n.stellarNet(vault.network));
    setFunding((f) => (f?.address === address ? { ...f, funds } : f));
  }, [vault]);

  const run = useCallback(async <T,>(kind: StellarTaskKind, steps: string[], work: (step: Step, name: (steps: string[]) => void) => Promise<T>): Promise<T | null> => {
    if (busy.current) return null;
    busy.current = true;
    setError(null);
    let current: StellarTask = { kind, steps, at: 0 };
    setTask(current);
    try {
      return await work(
        (at, detail, sent) => {
          current = { ...current, at: Math.min(at, current.steps.length - 1), detail, sent: sent || undefined };
          setTask(current);
        },
        (named) => {
          current = { ...current, steps: named };
          setTask(current);
        },
      );
    } catch (e) {
      setError({ kind, message: await say(e) });
      return null;
    } finally {
      busy.current = false;
      setTask(null);
    }
  }, []);

  const openSeed = useCallback(async (who: string, seed: Uint8Array) => {
    if (!vault) return;
    const [, k] = await parts();
    const opened = { keys: k.openAccount(seed, vault), stop: new AbortController() };
    kept.get(who)?.stop.abort();
    kept.set(who, opened);
    restoredFor.current = who;
    setOpen(opened);
    const db = stellarKeepDb();
    if (db) await keepStellarAccount(db, { network: vault.network, owner: who, index: 0, seed }).catch(() => {});
  }, [vault]);

  /** Whether nothing was ever added to or paid to the account `seed` opens. */
  const isNew = useCallback(async (seed: Uint8Array) => {
    const [flow, k] = await parts();
    const v = await flow.statement(k.openAccount(seed, vault!));
    return v.activity.length === 0 && v.notes.length === 0;
  }, [vault]);

  const AGAIN = "Sign once more, so Gloam knows your wallet signs the same way each time";
  const setUp = useCallback(async (from?: StellarOpener) => {
    if (!on || !main) return false;
    const steps = from ? [from.first, "Opening your private account"] : ["Confirm in your wallet", "Opening your private account"];
    return (await run("setup", steps, async (step) => {
      const [, , a] = await parts();
      let seed: Uint8Array;
      if (from) seed = await from.seed(0);
      // A Gloam wallet's signatures are Turnkey's to keep: its private account never comes from one.
      else if (gloam) throw new Error("Open your private account with your passkey or backup code.");
      else seed = await a.seedFromWallet((message) => signMessageAsync({ message }), 0, isNew, () => step(0, AGAIN));
      try {
        step(1);
        await openSeed(main, seed);
        return true;
      } finally {
        seed.fill(0);
      }
    })) === true;
  }, [on, main, gloam, run, signMessageAsync, isNew, openSeed]);

  const reachFreighter = useCallback(async () => {
    const { connectFreighter } = await import("@/app/app/stellar/freighter");
    const f = await connectFreighter(new AbortController().signal, STELLAR_APP!);
    freighter.current = f;
    setFunding({ kind: "Freighter", address: f.address, funds: undefined });
    return f;
  }, []);

  const openWithFreighter = useCallback(async () => {
    if (!on || main) return false;
    return (await run("setup", ["Confirm in Freighter", "Opening your private account"], async (step) => {
      const [, , a] = await parts();
      const f = await reachFreighter();
      const seed = await a.seedSignedTwice(f.signText, 0, isNew, () => step(0, AGAIN));
      try {
        step(1);
        await openSeed(f.address, seed);
        storeOpener(f.address);
        setOpener(f.address);
        void readFunds(f.address).catch(() => {});
        return true;
      } finally {
        seed.fill(0);
      }
    })) === true;
  }, [on, main, run, reachFreighter, isNew, openSeed, readFunds]);

  const connectFunding = useCallback(async (kind: StellarFunding["kind"]) => (await run("wallet", [kind === "Freighter" ? "Confirm in Freighter" : "Opening your Stellar wallet"], async () => {
    let address: string;
    if (kind === "Freighter") address = (await reachFreighter()).address;
    else {
      if (!session) throw new Error("Sign in again.");
      address = await session.connect(new AbortController().signal);
      freighter.current = null;
      setFunding({ kind, address, funds: undefined });
    }
    await readFunds(address);
    return true;
  })) === true, [run, reachFreighter, session, readFunds]);

  // A Gloam wallet that already has a Stellar account shows it without being asked.
  useEffect(() => {
    if (!on || !open || funding || !session) return;
    let live = true;
    void session.existing().then((address) => {
      if (!address || !live) return;
      setFunding({ kind: "Gloam", address, funds: undefined });
      void readFunds(address).catch(() => {});
    }).catch(() => {});
    return () => { live = false; };
  }, [on, open, funding, session, readFunds]);

  // Freighter moved to another account or network: what it said no longer holds.
  const external = funding?.kind === "Freighter" ? funding.address : null;
  useEffect(() => {
    if (!external || !vault) return;
    let stop = () => {};
    let live = true;
    void Promise.all([import("@stellar/freighter-api"), import("@/lib/stellarNet")]).then(([api, n]) => {
      if (!live) return;
      const watcher = new api.WatchWalletChanges();
      watcher.watch(({ address, networkPassphrase, error: failed }) => {
        if (live && (failed || address !== external || networkPassphrase !== n.stellarNet(vault.network).passphrase)) dropFunding();
      });
      stop = () => watcher.stop();
    });
    return () => { live = false; stop(); };
  }, [external, vault, dropFunding]);

  const addUsdc = useCallback(async () => {
    const f = funding;
    if (!f || !vault) return false;
    return (await run("trust", [f.kind === "Freighter" ? "Confirm in Freighter" : "Sending", WAIT], async () => {
      const signal = new AbortController().signal;
      const [w, n] = await Promise.all([import("@/lib/stellarWallet"), import("@/lib/stellarNet")]);
      const funds = f.kind === "Gloam" && session
        ? await session.enable(f.address, signal, vault.network)
        : await w.enableUsdc(f.address, signal, freighter.current!.sign, n.stellarNet(vault.network));
      setFunding((cur) => (cur?.address === f.address ? { ...cur, funds } : cur));
      return true;
    })) === true;
  }, [funding, vault, session, run]);

  const request = useCallback(async (o: Open, intent: Request["intent"], progress: (label: string) => void, sent?: () => void): Promise<Request> => {
    const [{ webProof }, { httpRelay }] = await Promise.all([import("@/app/app/stellar/webProof"), import("@/lib/stellarPrivate/relayClient")]);
    return { keys: o.keys, intent, signal: o.stop.signal, prove: webProof(o.stop.signal, intent), relay: httpRelay(), progress, pending: () => sent?.() };
  }, []);

  const refresh = useCallback(async () => {
    if (!open) return false;
    return (await run("refresh", ["Reading your balance"], async () => {
      await read(open);
      if (funding) await readFunds(funding.address).catch(() => {});
      return true;
    })) === true;
  }, [open, funding, run, read, readFunds]);

  /** One deposit from `f`, landed. */
  const shield = useCallback(async (o: Open, f: StellarFunding, amount: bigint, step: (at: number) => void) => {
    const store = import("@/lib/stellarPrivate/pendingAdd").then((p) => p.pendingAddStore(o.keys));
    setLastAdd(null);
    const screened = await fetch("/api/screen", { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", body: JSON.stringify({ stellar: f.address }) })
      .then((r) => r.json() as Promise<{ allowed?: boolean }>).catch(() => null);
    const [flow] = await parts();
    const { WalletError } = await import("@/lib/stellarWallet");
    // Asked again by the node route before a deposit is passed on, so a lost answer here can wait.
    if (screened?.allowed === false) throw new WalletError(SCREEN_BLOCKED_MESSAGE);
    const [{ addsLike }, { ChainRejected }] = await Promise.all([import("@/lib/stellarPrivate/pendingAdd"), import("@/lib/stellarPrivate/confirmation")]);
    const before = addsLike((await flow.statement(o.keys, o.stop.signal)).activity, asset, f.address, amount);
    let sent: string | null = null;
    const forget = async () => { if (sent) await (await store).remove(sent).catch(() => {}); };
    const req: Request = {
      ...(await request(o, { kind: "shield", symbol: SYMBOL, amount }, (label) => step(phaseOf(label)))),
      from: f.address,
      // Written down before it goes out, so a page closed now comes back to what became of it.
      pending: async (id, _stage, expiry) => {
        sent = id;
        const until = Number.isSafeInteger(expiry) && expiry > 0 ? expiry : Math.floor(Date.now() / 1000) + 300;
        await (await store).save({ v: 1, id, createdAt: Date.now(), expiry: until, amount: amount.toString(), from: f.address, before }).catch(() => {});
      },
    };
    try {
      const hash = await (f.kind === "Gloam" && session ? session.pay(req) : flow.execute(req, freighter.current?.sign ?? null));
      await forget();
      return hash;
    } catch (e) {
      // Stellar ran it and refused it: settled. Anything else may still land, and stays written down.
      if (e instanceof ChainRejected) await forget();
      throw e;
    }
  }, [asset, session, request]);
  /** The balance, and what became of any add still on its way. */
  const readAdds = useCallback(async (o: Open) => {
    const readAt = Date.now();
    await settleAdds(o, (await read(o)).activity, readAt);
  }, [read, settleAdds]);

  const add = useCallback(async (amount: bigint) => {
    const o = open, f = funding;
    if (!o || !f || !vault) return null;
    const hash = await run("add", shieldSteps(f), (step) => shield(o, f, amount, step));
    // Behind the result, whether it went through or not: a deposit whose answer was lost may still have landed.
    void readAdds(o).catch(() => {});
    void readFunds(f.address).catch(() => {});
    void parts().then(([flow]) => flow.depositLimit(vault, SYMBOL)).then(setMaxAdd, () => {});
    return hash;
  }, [open, funding, vault, run, shield, readAdds, readFunds]);
  const dismissAdd = useCallback(() => setLastAdd(null), []);

  /**
   * One payment or cash out of `o`, with the moves it needs first and what follows it (Onward).
   * `proved` hears each payment before it is sent, and stops it by throwing; without one, who was
   * paid is written down for this browser.
   */
  const moving = useCallback(async <T,>(o: Open, make: (feeBps: number, o: Open) => Promise<Onward<T>>, step: Step, name: (steps: string[]) => void, proved?: (move: Proven) => Promise<void>): Promise<T> => {
    const [[flow], moves] = await Promise.all([parts(), import("@/lib/stellarPrivate/moves")]);
    const { move: what, last: own, more = [], after } = await make(feeBps ?? (await flow.cashOutFeeBps(o.keys.vault)), o);
    const notes = (await flow.statement(o.keys, o.stop.signal)).notes;
    // Notes a proof of funds has shown are moved on before a cash out, whose record is public.
    const shown = what.kind !== "cash" ? undefined : new Set(await import("@/lib/stellarPrivate/proved")
      .then(async (p) => (await p.provedStore(o.keys)).load()).then((all) => all.map((x) => BigInt(x.id)), () => []));
    // Each move before the one that pays is proved, sent and waited for too: three steps of the bar.
    const before = 3 * (moves.movesBefore(notes, asset, what.amount, what.kind, shown) ?? 0);
    name([...Array.from({ length: before }, () => "Getting your balance ready"), PROOF, "Sending privately", WAIT, ...more]);
    let ready = 0;
    const engine: MoveEngine = {
      symbol: SYMBOL,
      asset,
      shown,
      read: async () => (await flow.statement(o.keys, o.stop.signal)).notes,
      run: async (intent) => {
        const last = intent.kind !== "arrange";
        let sent = false;
        // One that goes on to another network isn't "Sent" until it has.
        const req = await request(o, intent, (label) => step((last ? before : ready) + phaseOf(label), undefined, sent), () => { sent = last && !own; });
        // Only this browser can ever say who was paid. A full or blocked store never stops the payment.
        if (intent.kind === "send") req.proved = proved ?? (async ({ payment }) => {
          await import("@/lib/stellarPrivate/activityRead").then((a) => a.keepPaid(o.keys, payment!, intent.tag.trim())).catch(() => {});
        });
        return flow.execute(last && own ? { ...req, ...own() } : req, null);
      },
    };
    const hash = await moves.makeMove(engine, what, (n) => { ready = 3 * n; step(ready); });
    return after(hash, (at, detail, sent) => step(before + 3 + at, detail, sent));
  }, [asset, feeBps, request]);

  const move = useCallback(async <T,>(kind: "pay" | "cashout", make: (feeBps: number, o: Open) => Promise<Onward<T>>): Promise<T | null> => {
    const o = open;
    if (!o) return null;
    const done = await run<T>(kind, [PROOF, "Sending privately", WAIT], (step, name) => moving(o, make, step, name));
    void read(o).catch(() => {});
    return done;
  }, [open, moving, run, read]);

  const pay = useCallback((tag: string, amount: bigint) => move("pay", async () => ({ move: { kind: "pay", tag, amount }, after: landed })), [move]);
  const cashOut = useCallback((to: string, amount: bigint) => move("cashout", async (bps) => ({ move: { kind: "cash", to, amount, feeBps: bps }, after: landed })), [move]);
  const bridge = useStellarBridge<StellarFunding>({ on, vault, open, view, reads, funding, run, move, shield, shieldSteps, read: readAdds, readFunds });

  const accept = useCallback(async (note: Note) => {
    const o = open;
    if (!o) return null;
    const done = await run<StellarDone>("accept", [PROOF, "Accepting", "Accepting on Stellar"], async (step) => {
      const [flow] = await parts();
      let sent = false;
      const req = await request(o, { kind: "secure", symbol: SYMBOL, amount: note.amount, commitment: note.commitment }, (label) => step(phaseOf(label), undefined, sent), () => { sent = true; });
      return { hash: await flow.execute(req, null) };
    });
    // Read either way: a payment its sender took back reads as such.
    void read(o).catch(() => {});
    return done;
  }, [open, run, request, read]);

  const readClaim = useCallback(async (secret: Uint8Array) => {
    const [[flow], c] = await Promise.all([parts(), import("@/lib/stellarPrivate/claim")]);
    const link = c.linkAccount(secret, vault!);
    // With no account open, the link can only go out, so what that costs is read with it.
    if (!open) setFeeBps(await flow.cashOutFeeBps(vault!));
    // Read with the open account's own copy of the vault's history when there is one.
    return c.readHolding(link, await flow.vaultHistory(open?.keys ?? link), asset);
  }, [open, vault, asset]);

  /** Empty a link: into `o`, or out to `to`. One move for each payment in it, almost always one. */
  const empty = useCallback(async (secret: Uint8Array, o: Open | null, to: string | null, step: Step, name: (steps: string[]) => void, proved?: (move: Proven) => Promise<void>): Promise<StellarClaimed> => {
    const [[flow], c, { WalletError }] = await Promise.all([parts(), import("@/lib/stellarPrivate/claim"), import("@/lib/stellarWallet")]);
    const link = c.linkAccount(secret, vault!);
    const by = o ?? { keys: link, stop: new AbortController() };
    const h = await c.readHolding(link, await flow.vaultHistory(by.keys, by.stop.signal), asset, by.stop.signal);
    const said = c.holdingMessage(h);
    if (said) throw new WalletError(said);
    const words = to ? [PROOF, "Cashing out", WAIT] : CLAIMING;
    name(h.notes.flatMap(() => words));
    let hash: string | null = null, amount = 0n;
    for (const [i, note] of h.notes.entries()) {
      let sent = false;
      const what = { symbol: SYMBOL, amount: note.amount, commitment: note.commitment };
      const fee = to ? (feeBps ?? (await flow.cashOutFeeBps(vault!))) : 0;
      const req = await request(by, to ? { kind: "cash", ...what, to, feeBps: fee, fromLink: true } : { kind: "claim", ...what, link }, (label) => step(3 * i + phaseOf(label), undefined, sent), () => { sent = true; });
      req.proved = proved;
      hash = await flow.execute(req, null);
      amount += note.amount - flow.cashOutFee(note.amount, fee);
    }
    return { amount, hash };
  }, [vault, asset, feeBps, request]);

  const claim = useCallback(async (secret: Uint8Array) => {
    const o = open;
    if (!o) return null;
    const done = await run("claim", CLAIMING, (step, name) => empty(secret, o, null, step, name));
    void read(o).catch(() => {});
    return done;
  }, [open, run, empty, read]);
  const claimOut = useCallback((secret: Uint8Array, to: string) => run("claim", [PROOF, "Cashing out", WAIT], (step, name) => empty(secret, null, to, step, name)), [run, empty]);

  const links = useMemo<StellarLinksEngine | null>(() => {
    const o = open;
    if (!o || !vault) return null;
    const load = () => Promise.all([import("@/lib/stellarPrivate/claim"), Promise.all([import("@/lib/stellarPrivate/sentLinks"), import("@/lib/stellarPrivate/linkBackup")]).then(async ([s, b]) => ({ ...s, store: await b.linksStore(o.keys) })), parts().then(([flow]) => flow)]);
    /** One payer at a time across tabs, as payroll is. */
    const paying = async (l: () => Promise<SentLink>, again?: (l: SentLink) => Promise<SentLink>) => {
      const done = await run("link", [PROOF, "Sending privately", WAIT], async (step, name) => {
        const [c, { store }] = await load();
        const [{ oneTab }, { WalletError }] = await Promise.all([import("@/lib/stellarPrivate/payrollStore"), import("@/lib/stellarWallet")]);
        let made: SentLink | null = null;
        const ran = await oneTab(o.keys, async () => {
          made = await c.payLink(store, await l(), vault, (tag, amount, proved) => moving(o, async () => ({ move: { kind: "pay", tag, amount }, after: landed }), step, name, proved), Date.now, again);
        });
        if (!ran) throw new WalletError("Payroll or another link is paying in another tab. Finish it there first.");
        return made as SentLink | null;
      });
      void read(o).catch(() => {});
      return done;
    };
    return {
      make: (what) => paying(async () => (await load())[0].newLink(vault, what)),
      finish: (l) => paying(async () => {
        const [c, { store }, flow] = await load();
        const history = await flow.vaultHistory(o.keys, o.stop.signal);
        const now = await c.withFound((await store.load()).find((x) => x.id === l.id) ?? l, vault, history, o.stop.signal);
        const at = c.standing(now, vault, history, Date.now()).at;
        if (at === "not paid") return now;
        const { WalletError } = await import("@/lib/stellarWallet");
        throw new WalletError(at === "checking" ? "The last payment may still land. Look again in a few minutes." : c.LINK_PAID);
      }, async (now) => {
        const [c, , flow] = await load();
        return c.withFound(now, vault, await flow.vaultHistory(o.keys, o.stop.signal), o.stop.signal);
      }),
      list: async () => {
        const [c, { store }, flow] = await load();
        const all = await store.load();
        // A used link stays used, so a list of only those reads nothing.
        const history = all.some((l) => l.state !== "used") ? await flow.vaultHistory(o.keys, o.stop.signal).catch(() => null) : null;
        const out: StellarLinkRow[] = [];
        for (const l of all) {
          if (l.state === "used" || !history) {
            out.push({ link: l, at: l.state === "used" ? "used" : "unknown" });
            continue;
          }
          let { at } = c.standing(l, vault, history, Date.now());
          const all = at === "not paid" ? await c.withFound(l, vault, history, o.stop.signal) : l;
          if (all !== l) at = c.standing(all, vault, history, Date.now()).at;
          const link = c.settledLink(all, at, history);
          if (link !== l) await store.edit(l.id, (x) => c.settledLink({ ...x, tries: link.tries }, at, history)).catch(() => {});
          out.push({ link, at });
        }
        return out;
      },
      takeBack: async (l) => {
        const done = await run("link", CLAIMING.map(asBack), async (step, name) => {
          const [, s] = await load();
          const back = await empty(s.secretOf(l), o, null, step, (steps) => name(steps.map(asBack)),
            ({ payment }) => s.store.edit(l.id, (x) => ({ ...x, back: String(payment) })).catch(() => {}));
          await s.store.edit(l.id, (x) => ({ ...x, state: "used", takenBack: true })).catch(() => {});
          return back;
        });
        void read(o).catch(() => {});
        return done;
      },
      remove: async (l) => {
        const [[c, { store }, flow], { oneTab }] = await Promise.all([load(), import("@/lib/stellarPrivate/payrollStore")]);
        // Never while another tab may be paying it, and never one that was paid.
        await oneTab(o.keys, async () => {
          const now = (await store.load()).find((x) => x.id === l.id);
          if (!now) return;
          const history = await flow.vaultHistory(o.keys, o.stop.signal);
          if (c.standing(await c.withFound(now, vault, history, o.stop.signal), vault, history, Date.now()).at === "not paid") await store.remove(l.id);
        });
      },
    };
  }, [open, vault, run, read, moving, empty]);

  const known = useMemo<StellarCtx["known"]>(() => {
    const o = open;
    return o && (async (rows, soon) => (await import("@/lib/stellarPrivate/activityRead")).readKnown(o.keys, rows, o.stop.signal, soon));
  }, [open]);
  const sentTo = useMemo<StellarCtx["sentTo"]>(() => {
    const o = open;
    return o && (async (rows, kind) => (await import("@/lib/stellarPrivate/activityRead")).sentTo(o.keys, rows, kind));
  }, [open]);

  const payroll = useMemo<StellarPayrollEngine | null>(() => {
    const o = open;
    if (!o || !vault) return null;
    return {
      own: o.keys.tag,
      store: async () => (await import("@/lib/stellarPrivate/payrollStore")).stellarPayrollStore(o.keys),
      schedules: async () => {
        const [{ stellarScheduleStore }, { recipient }] = await Promise.all([import("@/lib/stellarPrivate/payrollStore"), import("@/lib/stellarPrivate/keys")]);
        return stellarScheduleStore(o.keys, (a) => {
          try {
            return Boolean(recipient(a, vault));
          } catch {
            return false;
          }
        });
      },
      deps: async () => {
        const [{ stellarPayrollDeps }, { WalletError }] = await Promise.all([import("@/lib/stellarPrivate/payrollSession"), import("@/lib/stellarWallet")]);
        return {
          ...stellarPayrollDeps({ keys: o.keys, symbol: SYMBOL, signal: o.stop.signal, request: (intent) => request(o, intent, () => {}) }),
          message: (e) => words(e, WalletError),
        };
      },
      sync: async () => total((await read(o)).notes.filter((n) => n.asset === asset)),
      message: say,
      alone: async (fn) => {
        if (busy.current) return false;
        busy.current = true;
        setError(null);
        setTask({ kind: "payroll", steps: ["Paying your team"], at: 0 });
        try {
          return await (await import("@/lib/stellarPrivate/payrollStore")).oneTab(o.keys, fn);
        } finally {
          busy.current = false;
          setTask(null);
        }
      },
    };
  }, [open, vault, asset, request, read]);

  const prove = useMemo<StellarProveEngine | null>(() => {
    const o = open;
    if (!o) return null;
    const make = async (work: (h: typeof import("@/lib/stellarPrivate/holderProof"), source: Awaited<ReturnType<typeof import("@/lib/stellarPrivate/flow").proofSource>>, run: import("@/lib/stellarPrivate/holderProof").HolderProver) => Promise<StellarProof>) => {
      try {
        const [[flow], h, { stellarHolderProver }] = await Promise.all([parts(), import("@/lib/stellarPrivate/holderProof"), import("@/lib/proofs/stellarProofClient")]);
        return await work(h, await flow.proofSource(o.keys, o.stop.signal), stellarHolderProver(o.keys.vault.network));
      } catch (e) {
        throw new Error(await say(e));
      }
    };
    return {
      funds: (what) => make(async (h, { history, notes }, prover) => h.proveFunds({ keys: o.keys, history, notes, asset, ...what }, await (await import("@/lib/stellarPrivate/proved")).provedStore(o.keys), prover)),
      payment: (what) => make((h, { history, all }, prover) => h.provePayment({ keys: o.keys, history, all, ...what }, prover)),
    };
  }, [open, asset]);

  const close = useCallback(() => {
    if (!owner || !vault) return;
    kept.get(owner)?.stop.abort();
    kept.delete(owner);
    const db = stellarKeepDb();
    if (db) void forgetStellarAccount(db, { network: vault.network, owner, index: 0 }).catch(() => {});
    if (owner === opener) {
      storeOpener(null);
      setOpener(null);
    }
    setOpen(null);
    setView(null);
    setAdds([]);
    setLastAdd(null);
    dropFunding();
  }, [owner, opener, vault, dropFunding]);

  // Apart from the rest of the value, so a wait's steps don't make the lists look new.
  const lists = useMemo(() => {
    const mine = (n: { asset: string }) => n.asset === asset;
    return { notes: view?.notes.filter(mine) ?? [], incoming: view?.incoming.filter(mine) ?? [], activity: view ? view.activity.filter(mine) : null };
  }, [view, asset]);
  const value = useMemo<StellarCtx>(() => {
    return {
      on, relay, asset, feeBps, maxAdd, funding, restoring, task, error, ...lists,
      wallet: owner ? { address: owner, gloam, freighter: !main } : null,
      tag: open?.keys.tag ?? null,
      privateBalance: view ? total(lists.notes) : null,
      gloamFunding: Boolean(session),
      setUp, openWithFreighter, connectFunding, dropFunding, addUsdc, refresh, add, adds, lastAdd, dismissAdd, pay, cashOut, accept, readClaim, claim, claimOut, links, known, sentTo, payroll, prove, bridge, close,
    };
  }, [on, relay, asset, feeBps, maxAdd, funding, restoring, task, error, view, lists, owner, gloam, main, open, session,
    setUp, openWithFreighter, connectFunding, dropFunding, addUsdc, refresh, add, adds, lastAdd, dismissAdd, pay, cashOut, accept, readClaim, claim, claimOut, links, known, sentTo, payroll, prove, bridge, close]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
