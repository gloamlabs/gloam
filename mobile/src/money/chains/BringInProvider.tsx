/**
 * Money on its way from the Gloam wallet into Starknet (./bringIn), carried on
 * while the app is open: it lives above the pages, so closing one stops
 * nothing, and a closed app picks each one up again from what is written down.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { useAuth } from '@/auth/Auth';
import type { Move } from '@/data/mock';
import { MONEY_LIVE } from '@/data/mode';

import { bringInKey, bringInMove, parseBringIns, withBringIn, type BringIn } from './bringIn';
import { followDeps, type BringEngine } from './bringInDeps';
import { follow, type BringEnd } from './bringInFollow';
import { sendBringIn, type BringPlan } from './bringInSend';
import { useChains } from './ChainsProvider';
import { chains as engine } from './index';

export type Stuck = { why: string; /** Gloam's fee now, past what was agreed. */ fee?: bigint };
export type BringIns = {
  /** Newest first, with any that ended without arriving until they are seen. */
  list: readonly BringIn[];
  /** Why one isn't moving right now. */
  stuck: Readonly<Record<string, Stuck>>;
  /** How the ones that ended while the app was open ended. */
  ended: Readonly<Record<string, { r: BringIn; end: BringEnd }>>;
  moves: readonly Move[];
  /** Pays for one and takes it from there. Null while the wallet can't sign. Throws only when nothing left the wallet. */
  start: ((plan: BringPlan) => Promise<BringIn>) | null;
  /** Carries on at Gloam's fee now. */
  agree: (id: string, fee: bigint) => void;
  /** The person has seen how it ended. */
  seen: (id: string) => void;
};

const OFF: BringIns = { list: [], stuck: {}, ended: {}, moves: [], start: null, agree: () => {}, seen: () => {} };
const Ctx = createContext<BringIns>(OFF);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function BringInProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const chains = useChains();
  const owner = MONEY_LIVE && auth.signedIn === true && auth.address ? auth.address.toLowerCase() : null;
  const [list, setList] = useState<readonly BringIn[]>([]);
  const [stuck, setStuck] = useState<Record<string, Stuck>>({});
  const [ended, setEnded] = useState<Record<string, { r: BringIn; end: BringEnd }>>({});
  const now = useRef<{ owner: string | null; list: readonly BringIn[] }>({ owner: null, list: [] });
  const writing = useRef<Promise<unknown>>(Promise.resolve());
  const running = useRef(new Map<string, { stop: () => void }>());
  /** Being sent right now: nothing else may follow them yet. */
  const sending = useRef(new Set<string>());

  const [was, setWas] = useState(owner);
  if (was !== owner) {
    setWas(owner);
    setList([]);
    setStuck({});
    setEnded({});
  }

  /** One change at a time, on the phone before it counts. */
  const change = useCallback((who: string, f: (l: readonly BringIn[]) => BringIn[]): Promise<void> => {
    const run = writing.current.then(async () => {
      const next = f(parseBringIns(await AsyncStorage.getItem(bringInKey(who)), who));
      await AsyncStorage.setItem(bringInKey(who), JSON.stringify(next));
      if (now.current.owner !== who) return;
      now.current.list = next;
      setList(next);
    });
    writing.current = run.catch(() => {});
    return run;
  }, []);

  useEffect(() => {
    now.current = { owner, list: [] };
    const all = running.current;
    if (owner) change(owner, (l) => [...l]).catch(() => {});
    return () => {
      for (const x of all.values()) x.stop();
      all.clear();
    };
  }, [owner, change]);

  const { act, refresh } = chains;
  const doing = useRef({ act, refresh });
  useEffect(() => {
    doing.current = { act, refresh };
  }, [act, refresh]);

  const go = useCallback(
    (r: BringIn) => {
      const who = now.current.owner;
      if (!who || r.end || running.current.has(r.id)) return;
      let live = true;
      const mine = { stop: () => void (live = false) };
      running.current.set(r.id, mine);
      const account: BringEngine = {
        receive: async (x, s) => {
          const got = await doing.current.act(x.account, () => engine.starknet.receive(x.account, { message: s.message, attestation: s.attestation, maxFee: BigInt(x.fee) }), false);
          if (got.state === 'landed') return { state: 'landed', amount: BigInt(got.amount) };
          if (got.state === 'already') return { state: 'already', minted: BigInt(got.minted) };
          return got.state === 'fee' ? { state: 'fee', fee: BigInt(got.fee) } : { state: 'expired' };
        },
        onAccount: async (x) => BigInt((await doing.current.act(x.account, () => engine.starknet.balances(x.account), false)).balances.usdc?.public ?? '0'),
        add: async (x, amount, approved) => ({ fee: BigInt((await doing.current.act(x.account, () => engine.starknet.add(x.account, 'usdc', amount, BigInt(x.addFee), approved))).fee) }),
      };
      const keep = (x: BringIn) => change(who, (l) => withBringIn(l, x));
      const say = (id: string, s: Stuck | null) =>
        setStuck((m) => {
          if (!s && !(id in m)) return m;
          const { [id]: _, ...rest } = m;
          return s ? { ...rest, [id]: s } : rest;
        });
      void (async () => {
        let last = r;
        const end = await follow(r, followDeps(account, keep), {
          live: () => live && now.current.owner === who,
          known: () => now.current.list.filter((x) => x.id !== r.id).flatMap((x) => [x.sent, x.burn].filter((h): h is string => Boolean(h))),
          changed: (x, s) => {
            last = x;
            say(x.id, s);
          },
          sleep: pause,
        });
        if (running.current.get(r.id) === mine) running.current.delete(r.id);
        if (!end || now.current.owner !== who) return;
        say(r.id, null);
        setEnded((m) => ({ ...m, [r.id]: { r: last, end } }));
        const kept = end.state === 'back' || end.state === 'never' || end.state === 'unsure' ? { state: end.state, why: end.why } : null;
        await change(who, (l) => (kept ? withBringIn(l, { ...last, end: kept }) : l.filter((x) => x.id !== r.id))).catch(() => {});
        doing.current.refresh();
      })();
    },
    [change],
  );

  // Those written down are picked up once the accounts have been read, so their account is there to receive.
  const ready = chains.status === 'ready';
  useEffect(() => {
    if (!ready) return;
    for (const r of list) if (!sending.current.has(r.id)) go(r);
  }, [ready, list, go]);

  const { sendTransaction } = auth;
  const start = useMemo<BringIns['start']>(() => {
    if (!owner || !sendTransaction) return null;
    return async (plan) => {
      if (plan.wallet.toLowerCase() !== owner) throw new Error('Your wallet changed. Go back and try again.');
      let id: string | null = null;
      try {
        const r = await sendBringIn(plan, {
          sendTx: sendTransaction,
          keep: (x) => {
            id = x.id;
            sending.current.add(x.id);
            return change(owner, (l) => withBringIn(l, x));
          },
          drop: (x) => change(owner, (l) => l.filter((y) => y.id !== x)),
        });
        sending.current.delete(r.id);
        go(r);
        return r;
      } finally {
        if (id) sending.current.delete(id);
      }
    };
  }, [owner, sendTransaction, change, go]);

  const agree = useCallback(
    (id: string, fee: bigint) => {
      const who = now.current.owner;
      const r = now.current.list.find((x) => x.id === id);
      if (!who || !r) return;
      running.current.get(id)?.stop();
      running.current.delete(id);
      const next = { ...r, fee: fee.toString() };
      setStuck(({ [id]: _, ...rest }) => rest);
      change(who, (l) => withBringIn(l, next)).then(
        () => go(next),
        () => go(r),
      );
    },
    [change, go],
  );
  const seen = useCallback(
    (id: string) => {
      const who = now.current.owner;
      if (who && now.current.list.some((x) => x.id === id && x.end)) change(who, (l) => l.filter((x) => x.id !== id)).catch(() => {});
    },
    [change],
  );

  const value = useMemo<BringIns>(() => (owner ? { list, stuck, ended, moves: list.map(bringInMove), start, agree, seen } : OFF), [owner, list, stuck, ended, start, agree, seen]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Handed a stand-in (app/dev-flows): nothing is sent or read. */
export function BringInPreview({ value, children }: { value: Partial<BringIns>; children: ReactNode }) {
  return <Ctx.Provider value={{ ...OFF, ...value }}>{children}</Ctx.Provider>;
}

export const useBringIns = () => useContext(Ctx);

/** Accounts whose newly landed money is being made private by itself: no button offers to do it a second time. */
export function useBringing(): ReadonlySet<string> {
  const { list } = useBringIns();
  return useMemo(() => new Set(list.filter((r) => !r.end && (r.stage === 'burned' || r.stage === 'landed' || r.stage === 'adding')).map((r) => r.account)), [list]);
}
