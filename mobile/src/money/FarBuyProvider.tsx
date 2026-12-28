/**
 * Buys whose cash is on another network (./farBuy), carried on while the app is open: this
 * lives above the pages, so closing one stops nothing, and a closed app picks each one up
 * again from what is written down.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { useAuth } from '@/auth/Auth';
import type { Move } from '@/data/mock';
import { MONEY_LIVE } from '@/data/mode';

import { farBuyKey, farMove, followFar, parseFarBuys, withFarBuy, type FarBuy, type FarDone } from './farBuy';
import { farBuyOf, farDeps, type FarPlan, type FarPort } from './farBuyPlan';
import { notConfirmed } from './landing';
import { useMoney } from './MoneyProvider';

export type FarBuys = {
  /** Newest first, with any that ended without the coin until they are seen. */
  list: readonly FarBuy[];
  /** Why one isn't moving right now. */
  stuck: Readonly<Record<string, string>>;
  /** How the ones that ended while the app was open ended. */
  ended: Readonly<Record<string, { r: FarBuy; end: FarDone }>>;
  moves: readonly Move[];
  /** The ones still going: their steps in history are told by their own row. */
  open: ReadonlySet<string>;
  /** Sends the cash off and takes it from there. Null while the account can't. Throws only when nothing left the balance. */
  start: ((plan: FarPlan) => Promise<string>) | null;
  /** The person has seen how it ended. */
  seen: (id: string) => void;
};

const NONE: ReadonlySet<string> = new Set();
const OFF: FarBuys = { list: [], stuck: {}, ended: {}, moves: [], open: NONE, start: null, seen: () => {} };
const Ctx = createContext<FarBuys>(OFF);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function FarBuyProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const { far: port, refresh } = useMoney();
  const owner = MONEY_LIVE && auth.signedIn === true && auth.address ? auth.address.toLowerCase() : null;
  const [list, setList] = useState<readonly FarBuy[]>([]);
  const [stuck, setStuck] = useState<Record<string, string>>({});
  const [ended, setEnded] = useState<Record<string, { r: FarBuy; end: FarDone }>>({});
  const now = useRef<{ owner: string | null; port: FarPort | null }>({ owner: null, port: null });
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
  const change = useCallback((who: string, f: (l: readonly FarBuy[]) => FarBuy[]): Promise<void> => {
    const run = writing.current.then(async () => {
      const next = f(parseFarBuys(await AsyncStorage.getItem(farBuyKey(who)), who));
      await AsyncStorage.setItem(farBuyKey(who), JSON.stringify(next));
      if (now.current.owner === who) setList(next);
    });
    writing.current = run.catch(() => {});
    return run;
  }, []);

  useEffect(() => {
    now.current = { owner, port: null };
    const all = running.current;
    if (owner) change(owner, (l) => [...l]).catch(() => {});
    return () => {
      for (const x of all.values()) x.stop();
      all.clear();
    };
  }, [owner, change]);
  // The account's own functions are made again with every balance read; the newest are used.
  useEffect(() => {
    if (port && owner && port.account.toLowerCase() === owner) now.current.port = port;
  }, [port, owner]);

  const go = useCallback(
    (r: FarBuy) => {
      const who = now.current.owner;
      if (!who || r.end || running.current.has(r.id)) return;
      let live = true;
      const mine = { stop: () => void (live = false) };
      running.current.set(r.id, mine);
      const at = () => {
        const p = now.current.port;
        if (!p || now.current.owner !== who || !live) throw new Error('Your private balance is still opening');
        return p;
      };
      const say = (id: string, why: string | null) =>
        setStuck((m) => {
          if ((m[id] ?? null) === why) return m;
          const { [id]: _, ...rest } = m;
          return why ? { ...rest, [id]: why } : rest;
        });
      void (async () => {
        const done = await followFar(r, farDeps(at, (x) => change(who, (l) => withFarBuy(l, x))), { live: () => live && now.current.owner === who, changed: (x, why) => say(x.id, why), sleep: pause });
        if (running.current.get(r.id) === mine) running.current.delete(r.id);
        if (!done || now.current.owner !== who) return;
        const { end } = done;
        say(r.id, null);
        setEnded((m) => ({ ...m, [r.id]: done }));
        await change(who, (l) => (end.state === 'bought' ? l.filter((x) => x.id !== r.id) : withFarBuy(l, { ...done.r, end }))).catch(() => {});
        refresh();
      })();
    },
    [change, refresh],
  );

  // Those written down are picked up once the balance is open, so what they add and spend is there.
  const ready = Boolean(port);
  useEffect(() => {
    if (!ready) return;
    for (const r of list) if (!sending.current.has(r.id)) go(r);
  }, [ready, list, go]);

  const start = useMemo<FarBuys['start']>(() => {
    if (!owner || !port) return null;
    return async (plan) => {
      if (port.account.toLowerCase() !== owner) throw new Error('Your wallet changed. Go back and try again.');
      const r = farBuyOf(plan, owner);
      sending.current.add(r.id);
      try {
        // Written down before anything leaves, so the money is never on its way with nobody following it.
        await change(owner, (l) => withFarBuy(l, r));
        try {
          await port.leave(plan.cash);
        } catch (e) {
          if (!notConfirmed(e)) {
            await change(owner, (l) => l.filter((x) => x.id !== r.id)).catch(() => {});
            throw e;
          }
        }
      } finally {
        sending.current.delete(r.id);
      }
      go(r);
      return r.id;
    };
  }, [owner, port, change, go]);

  const seen = useCallback(
    (id: string) => {
      const who = now.current.owner;
      if (who) change(who, (l) => l.filter((x) => x.id !== id || !x.end)).catch(() => {});
    },
    [change],
  );

  const value = useMemo<FarBuys>(() => (owner ? { list, stuck, ended, moves: list.map(farMove), open: new Set(list.filter((r) => !r.end).map((r) => r.id)), start, seen } : OFF), [owner, list, stuck, ended, start, seen]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Handed a stand-in (app/dev-flows): nothing is sent or read. */
export function FarBuyPreview({ value, children }: { value: Partial<FarBuys>; children: ReactNode }) {
  return <Ctx.Provider value={{ ...OFF, ...value }}>{children}</Ctx.Provider>;
}

export const useFarBuys = () => useContext(Ctx);
