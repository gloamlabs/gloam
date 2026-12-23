"use client";

/**
 * USDC between Stellar and other networks for the open account (StellarAccount
 * calls this; lib/stellarPrivate/cctp says the whole flow, cctpClient does it).
 *
 *  - cashOutTo: a cash out paid to a contract that can only send it to that one
 *    address, then sent on through Circle, one wait for all of it.
 *  - bringIn: a wallet's transfer on another network, carried to the person's
 *    Stellar wallet and added from there.
 *  - stopped, leaving, arriving: what a closed tab or a slow network left on the
 *    way, read again whenever the balance is, each with a way to carry on.
 *
 * This is on every page of the app, so nothing of CCTP or the Stellar SDK loads
 * before an account is open.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CctpSource } from "@/lib/cctp";
import type { StellarCctpInfo } from "@/lib/stellarPrivate/cctp";
import type { PendingIn, SavedExit, WaitingExit } from "@/lib/stellarPrivate/cctpClient";
import type { StellarVault } from "@/lib/stellarPrivate/deployment";
import type { Request } from "@/lib/stellarPrivate/flow";
import type { Activity, Keys } from "@/lib/stellarPrivate/keys";
import type { Move } from "@/lib/stellarPrivate/moves";
import type { Balances } from "@/lib/stellarWallet";

type Open = { keys: Keys; stop: AbortController };
type Step = (at: number, detail?: string, sent?: boolean) => void;
type Funding = { address: string; funds: Balances | null | undefined };

/** What StellarAccount lends this: its one task at a time, its mover and its deposit. */
export type BridgeHands<F extends Funding> = {
  on: boolean;
  vault: StellarVault | null;
  open: Open | null;
  view: { activity: readonly Activity[] } | null;
  /** Counts the balance reads: `view` is the same one again when a read finds nothing new. */
  reads: number;
  funding: F | null;
  /** "onway": carrying on with something that stopped, from its own card (StellarBridgeParts). */
  run<T>(kind: "bringin" | "onway", steps: string[], work: (step: Step) => Promise<T>): Promise<T | null>;
  move<T>(kind: "cashout", make: (feeBps: number, o: Open) => Promise<Onward<T>>): Promise<T | null>;
  /** One deposit from `f`, landed: its steps are 0 to 2. Its transaction, when known. */
  shield(o: Open, f: F, amount: bigint, step: Step): Promise<string | null>;
  /** The names of those steps for `f`. */
  shieldSteps(f: F | null): string[];
  read(o: Open): Promise<unknown>;
  readFunds(address: string): Promise<void>;
};

/** A move whose last part is sent its own way (`last`), with more to do once it landed: `after`, whose steps are `more`. */
export type Onward<T> = { move: Move; last?: () => Pick<Request, "relay" | "proved">; more?: string[]; after: (hash: string | null, step: Step) => Promise<T> };

export type CashedOutTo = { hash: string | null; dest: CctpSource; to: string; amount: bigint; delivered: boolean };
/** `added`: it is in the private balance. Otherwise it is in the Stellar wallet `to`. */
export type BroughtIn = { amount: bigint; hash: string | null; to: string; added: boolean };
export type BringInPlan = { source: CctpSource } & (
  | {
      steps: string[];
      /** Ask the wallet for the transfer to `to`; its transaction. `keep` is told of it at once, and gives what forgets it if it never went. */
      burn(step: Step, to: string, keep: (p: Pick<PendingIn, "tx" | "amount">) => () => void): Promise<string>;
    }
  /** One already sent: from its card, or `pasted` by the person. */
  | { tx: string; pasted?: true }
);
export type Leaving = { saved: SavedExit; dest: CctpSource };

export type StellarBridge = {
  /** What is on and Circle's fees, once read. */
  info: StellarCctpInfo | null;
  /** Read them again. */
  price(): Promise<void>;
  arriving: readonly PendingIn[];
  stopped: readonly WaitingExit[];
  leaving: readonly Leaving[];
  /** Cash out `value` to `to` on `dest`, where at least `arrives` gets there (what the page showed). */
  cashOutTo(dest: CctpSource, to: string, value: bigint, arrives: bigint): Promise<CashedOutTo | null>;
  /** Carry on with one that stopped. */
  sendOn(w: WaitingExit): Promise<CashedOutTo | null>;
  /** Look for one nobody has a record of, where the person says it was going. */
  find(w: WaitingExit, dest: CctpSource, to: string): Promise<boolean>;
  bringIn(plan: BringInPlan): Promise<BroughtIn | null>;
  /** Stop showing a bring-in that never arrived. */
  forget(p: PendingIn): Promise<void>;
  /** Addresses this browser cashed out to on other networks. */
  recipients(): Promise<{ id: string; to: string; createdAt: number }[]>;
};

/** What the cards of these would say. */
const what = (x: { stopped: readonly WaitingExit[]; leaving: readonly Leaving[] }) =>
  JSON.stringify([x.stopped.map((w) => [w.exit, String(w.amount), Boolean(w.terms)]), x.leaving.map((l) => l.saved.id)]);

/** The engine, with the rules it goes by. */
const lib = async () => {
  const [c, rules] = await Promise.all([import("@/lib/stellarPrivate/cctpClient"), import("@/lib/stellarPrivate/cctp")]);
  return { ...c, ...rules };
};
/** Bring-ins kept here from networks Gloam lists. */
const waitingIns = (c: Awaited<ReturnType<typeof lib>>, network: StellarVault["network"]) => c.pendingIns(network).filter((p) => c.chainByDomain(c.stellarCctp(network), p.domain));
const refuse = async (message: string): Promise<never> => {
  throw new (await import("@/lib/stellarWallet")).WalletError(message);
};

export function useStellarBridge<F extends Funding>({ on, vault, open, view, reads, funding, run, move, shield, shieldSteps, read, readFunds }: BridgeHands<F>): StellarBridge {
  const network = vault?.network ?? "testnet";
  const [info, setInfo] = useState<StellarCctpInfo | null>(null);
  const [arriving, setArriving] = useState<readonly PendingIn[]>([]);
  // What was found belongs to the account it was read for.
  const [found, setFound] = useState<{ o: Open; stopped: readonly WaitingExit[]; leaving: readonly Leaving[] } | null>(null);
  // The wallet as it is when a bring-in lands, minutes after it began.
  const source = useRef(funding);
  useEffect(() => { source.current = funding; }, [funding]);

  const price = useCallback(async () => {
    const next = await (await lib()).readCctpInfo(network);
    setInfo((had) => (next.on || !had ? next : had));
  }, [network]);
  useEffect(() => {
    if (!on || !open) return;
    let live = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- set once it answered
    void price().catch(() => {});
    void lib().then((c) => live && setArriving(waitingIns(c, network))).catch(() => {});
    return () => { live = false; };
  }, [on, open, network, price]);

  // Every time the balance is read: whether anything this account cashed out to another network is still on its way.
  const cashedOut = view?.activity.some((a) => a.label === "Cashed out") ?? false;
  useEffect(() => {
    if (!open || !cashedOut) return;
    const o = open;
    let live = true;
    void (async () => {
      const c = await lib();
      const store = await c.exitStore(o.keys);
      const [stopped, sent] = await Promise.all([c.openExits(o.keys, store, { signal: o.stop.signal }), c.onTheirWay(o.keys, store)]);
      const looked = await Promise.all(sent.map(async (s) => ({ s, now: await c.followOut(o.keys, s.saved.burn!, s.saved.id, store, { waitMs: 0 }) })));
      const leaving = looked.filter((x) => x.now.status !== "delivered").map((x) => x.s);
      // The same as last time changes nothing on screen.
      if (live) setFound((was) => (was?.o === o && what(was) === what({ stopped, leaving }) ? was : { o, stopped, leaving }));
    })().catch(() => {
      /* read again with the next balance */
    });
    return () => { live = false; };
  }, [open, reads, cashedOut]);

  const cashOutTo = useCallback(async (dest: CctpSource, typed: string, value: bigint, arrives: bigint) => {
    const done = await move<CashedOutTo>("cashout", async (bps, o) => {
      const c = await lib();
      const store = await c.exitStore(o.keys);
      const { info: now, costs, exit } = await c.planOut({ keys: o.keys, dest, typed, value, arrives, feeBps: bps, store });
      setInfo(now);
      return {
        move: { kind: "cash", amount: costs.gross, to: exit.to, feeBps: bps },
        last: () => ({ relay: exit.relay(), proved: exit.proved }),
        more: [`Sending to ${dest.name}`, `Arriving on ${dest.name}`],
        after: async (hash, step) => {
          step(0);
          const { delivered } = await c.carryOut(o.keys, exit.terms, store, () => step(1, undefined, true)).catch(() =>
            refuse(`It left your private balance and hasn’t gone on to ${dest.name} yet. It can only go to that address. Carry on with it from Cash out.`));
          return { hash, dest, to: typed, amount: costs.arrives, delivered };
        },
      };
    });
    // It may have stopped on the price: show the one there is now.
    if (!done) void price().catch(() => {});
    return done;
  }, [move, price]);

  const sendOn = useCallback(async (w: WaitingExit) => {
    const o = open, { terms, dest, to } = w;
    if (!o || !terms || !dest || !to) return null;
    const done = await run<CashedOutTo>("onway", [`Sending to ${dest.name}`, `Arriving on ${dest.name}`], async (step) => {
      const c = await lib();
      const store = await c.exitStore(o.keys);
      const { burn, delivered } = await c.carryOut(o.keys, terms, store, () => step(1, undefined, true));
      return { hash: burn, dest, to, amount: w.amount - terms.maxFee, delivered };
    });
    void read(o).catch(() => {});
    return done;
  }, [open, run, read]);

  const find = useCallback(async (w: WaitingExit, dest: CctpSource, to: string) => {
    const o = open;
    if (!o) return false;
    return (await run("onway", ["Looking for it"], async () => {
      const c = await lib();
      const terms = await c.findLost(o.keys, w, { dest, typed: to });
      if (!terms) return refuse("It wasn’t going there. Check the network and the address.");
      // Kept, so it isn't asked again.
      await (await c.exitStore(o.keys)).save({ id: w.exit, createdAt: Date.now(), exit: { ...terms, maxFee: String(terms.maxFee) }, net: String(w.amount), to: to.trim(), burn: null, done: false }).catch(() => {});
      setFound((f) => (f?.o === o ? { ...f, stopped: f.stopped.map((x) => (x.exit === w.exit ? { ...x, terms, dest, to: to.trim() } : x)) } : f));
      return true;
    })) === true;
  }, [open, run]);

  const bringIn = useCallback(async (plan: BringInPlan) => {
    const o = open;
    if (!o || !vault) return null;
    const lead = "burn" in plan ? plan.steps : [];
    const done = await run<BroughtIn>("burn" in plan || plan.pasted ? "bringin" : "onway", [...lead, "On its way to Stellar", "Arriving on Stellar", ...shieldSteps(source.current)], async (step) => {
      const c = await lib();
      let tx: string;
      if ("burn" in plan) {
        const to = source.current?.address;
        if (!to) return refuse("Connect your Stellar wallet first. Nothing was sent.");
        const [w, n] = await Promise.all([import("@/lib/stellarWallet"), import("@/lib/stellarNet")]);
        // Read now, not as the page last saw it: a wallet that can't hold USDC can't be paid it.
        const funds = await w.balances(to, o.stop.signal, n.stellarNet(network));
        if (!funds) return refuse("Your Stellar wallet isn’t open yet. Send at least 2 XLM to it first. Nothing was sent.");
        if (funds.usdc === null) return refuse("Turn on USDC in your Stellar wallet first. Nothing was sent.");
        tx = await plan.burn(step, to, (p) => {
          c.keepPendingIn(network, { ...p, to, domain: plan.source.domain, chainId: plan.source.chainId, at: Date.now() });
          setArriving(waitingIns(c, network));
          return () => c.dropPendingIn(network, p.tx);
        });
      } else tx = plan.tx;
      const landed = await c.deliverIn(network, { domain: plan.source.domain, tx, pasted: "tx" in plan && plan.pasted }, plan.source, (at, seen) => step(lead.length + at, seen ? undefined : "Checking that transaction"));
      c.dropPendingIn(network, tx);
      setArriving(waitingIns(c, network));
      const f = source.current;
      if (f?.address !== landed.to) return { ...landed, added: false };
      try {
        const hash = await shield(o, f, landed.amount, (at, detail, sent) => step(lead.length + 2 + at, detail, sent));
        return { ...landed, hash, added: true };
      } catch (e) {
        const { WalletError } = await import("@/lib/stellarWallet");
        return refuse(`It arrived in your Stellar wallet, and isn’t private yet. Add it from there.${e instanceof WalletError ? ` ${e.message}` : ""}`);
      }
    });
    // Read either way: whatever stopped, the wallet and the list say where it is.
    setArriving(waitingIns(await lib(), network));
    void read(o).catch(() => {});
    if (source.current) void readFunds(source.current.address).catch(() => {});
    return done;
  }, [open, vault, network, run, shield, shieldSteps, read, readFunds]);

  const forget = useCallback(async (p: PendingIn) => {
    const c = await lib();
    c.dropPendingIn(network, p.tx);
    setArriving(waitingIns(c, network));
  }, [network]);

  const recipients = useCallback(async () => {
    if (!open) return [];
    const store = await (await lib()).exitStore(open.keys);
    return (await store.load()).map(({ id, to, createdAt }) => ({ id, to, createdAt }));
  }, [open]);

  const mine = found?.o === open ? found : null;
  return useMemo(
    () => ({ info, price, arriving, stopped: mine?.stopped ?? [], leaving: mine?.leaving ?? [], cashOutTo, sendOn, find, bringIn, forget, recipients }),
    [info, price, arriving, mine, cashOutTo, sendOn, find, bringIn, forget, recipients],
  );
}
