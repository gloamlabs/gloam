/**
 * Buys whose cash is on another network (./farBuy), carried on while the app is open: this
 * lives above the pages, so closing one stops nothing, and a closed app picks each one up
 * again from what is written down.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatUnits } from 'viem';

import { useAuth } from '@/auth/Auth';
import type { Move } from '@/data/mock';
import { MONEY_LIVE } from '@/data/mode';

import { chains as engine } from './chains';
import { useChains, type Chains } from './chains/ChainsProvider';
import { backByHand, crowded, farBuyKey, farMove, followFar, openAt, parseFarBuys, withFarBuy, type FarBuy, type FarDone } from './farBuy';
import { farBuyOf, farDeps, maybeWent, type FarPlan, type FarPort, type SolanaPort, type StarknetPort } from './farBuyPlan';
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
  /** Tries again to make money private that a bridge gave back to a Solana address. */
  again: (id: string) => void;
  /** All of a coin at a Solana account's own address was made private by hand, so a buy whose money waited there has it back. */
  cameHome: (account: string, asset: string, amount: bigint) => void;
  /** The person has seen how it ended. One whose money still waits at a Solana address stays. */
  seen: (id: string) => void;
};

const NONE: ReadonlySet<string> = new Set();
const OFF: FarBuys = { list: [], stuck: {}, ended: {}, moves: [], open: NONE, start: null, again: () => {}, cameHome: () => {}, seen: () => {} };
const Ctx = createContext<FarBuys>(OFF);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The Solana side of a trip, done by the account it leaves from. */
const solanaPort = (chains: Chains): SolanaPort => ({
  at: engine.solana.at,
  putBack: async (r) => {
    const { id, address, asset } = openAt(r)!;
    const got = await chains.act(id, () => engine.solana.putBack(id, asset));
    if (got.state === 'none') return 'none';
    // A coin bought here: what it was paid with is known only now, and kept with the add.
    if (r.into && asset === r.to.asset)
      await chains
        .remember(id, { v: 1, chain: 'solana', kind: 'add', tx: got.signature, asset, amount: got.amount, got: r.landed ?? got.amount, fee: '0', to: address, at: Date.now(), explorer: got.explorer, usd: Number(formatUnits(BigInt(r.from.amount), r.from.decimals)), trip: { id: r.id, land: r.to.network }, paid: { symbol: r.from.symbol, network: r.from.network, amount: r.from.amount, decimals: r.from.decimals }, ...(got.state === 'landed' ? {} : { pending: { blockhash: got.blockhash } }) })
        .catch(() => {});
    if (got.state === 'pending') throw new Error("Solana hasn't confirmed it yet. It may still go through.");
  },
});

const starknetPort: StarknetPort = { delivery: engine.starknet.delivery };

/** Sends it from the Starknet account to the person's own Gloam wallet, where `sent` is told the transaction to follow it by. */
async function leaveStarknet(chains: Chains, plan: FarPlan, r: FarBuy, sent: (tx: string) => Promise<unknown>): Promise<void> {
  const { id, to, burn, costs, relayFee } = plan.starknet!;
  const land = plan.stop ?? r.to;
  const got = await chains.act(id, () => engine.starknet.cashOutTo(id, { chainId: land.chainId, to, amount: burn, maxFee: relayFee, maxSpent: costs.spent, arrives: costs.arrives }));
  await sent(got.txHash);
  await chains
    .remember(id, { v: 1, chain: 'starknet', kind: 'cashout', tx: got.txHash, asset: r.from.asset, amount: burn.toString(), got: BigInt(got.arrives).toString(), fee: BigInt(got.fee).toString(), to, at: Date.now(), explorer: got.explorer, usd: null, net: land.chainId, trip: { id: r.id, land: land.network } })
    .catch(() => {});
}

/** Sends it from the Solana account, and writes the cash out down with the buy it belongs to. */
async function leaveSolana(chains: Chains, plan: FarPlan, r: FarBuy): Promise<void> {
  const from = plan.solana!;
  const got = await chains.act(from.id, () => engine.solana.cashOut(from.id, from.to, from.asset, from.amount));
  const [out, fee] = [BigInt(got.out), BigInt(got.fee)];
  await chains
    .remember(from.id, { v: 1, chain: 'solana', kind: 'cashout', tx: got.signature, asset: from.asset, amount: (out + fee).toString(), got: out.toString(), fee: fee.toString(), to: from.to, at: Date.now(), explorer: got.explorer, usd: r.sale ? Number(formatUnits(plan.lands, r.to.decimals)) : null, trip: { id: r.id, land: r.to.network }, ...(got.state === 'landed' ? {} : { pending: { blockhash: got.blockhash } }) })
    .catch(() => {});
}

export function FarBuyProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const { far: port, refresh } = useMoney();
  const chains = useChains();
  const owner = MONEY_LIVE && auth.signedIn === true && auth.address ? auth.address.toLowerCase() : null;
  const [list, setList] = useState<readonly FarBuy[]>([]);
  const [stuck, setStuck] = useState<Record<string, string>>({});
  const [ended, setEnded] = useState<Record<string, { r: FarBuy; end: FarDone }>>({});
  const now = useRef<{ owner: string | null; port: FarPort | null }>({ owner: null, port: null });
  const listRef = useRef(list);
  useEffect(() => {
    listRef.current = list;
  }, [list]);
  const solana = useRef(chains);
  useEffect(() => {
    solana.current = chains;
  }, [chains]);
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
      // Another account may have signed in while it was being sent.
      if (!who || r.wallet.toLowerCase() !== who || r.end || running.current.has(r.id)) return;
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
        const done = await followFar(r, farDeps(at, (x) => change(who, (l) => withFarBuy(l, x)), () => solanaPort(solana.current), () => starknetPort), { live: () => live && now.current.owner === who, changed: (x, why) => say(x.id, why), sleep: pause });
        if (running.current.get(r.id) === mine) running.current.delete(r.id);
        if (!done || now.current.owner !== who) return;
        const { end } = done;
        say(r.id, null);
        setEnded((m) => ({ ...m, [r.id]: done }));
        await change(who, (l) => (end.state === 'bought' || end.state === 'sold' ? l.filter((x) => x.id !== r.id) : withFarBuy(l, { ...done.r, end }))).catch(() => {});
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
      let r = farBuyOf(plan, owner);
      const ahead = crowded(listRef.current, r);
      if (ahead) throw new Error(`Your ${ahead.sale ? 'sale' : 'buy'} of ${ahead.to.coin} is still on its way. Start this one once it’s done.`);
      sending.current.add(r.id);
      try {
        // Written down before anything leaves, so the money is never on its way with nobody following it.
        await change(owner, (l) => withFarBuy(l, r));
        try {
          if (plan.starknet)
            await leaveStarknet(solana.current, plan, r, (tx) => {
              r = { ...r, from: { ...r.from, starknet: { ...r.from.starknet!, tx } } };
              // Not kept, it is found where it lands instead.
              return change(owner, (l) => withFarBuy(l, r)).catch(() => {});
            });
          else await (plan.solana ? leaveSolana(solana.current, plan, r) : port.leave(plan.cash!));
        } catch (e) {
          if (!maybeWent(e)) {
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
      if (who) change(who, (l) => l.filter((x) => x.id !== id || !x.end || x.end.state === 'address')).catch(() => {});
    },
    [change],
  );
  const again = useCallback(
    (id: string) => {
      const who = now.current.owner;
      if (!who) return;
      setEnded(({ [id]: _, ...rest }) => rest);
      // Without its end it is picked up again from there.
      change(who, (l) => l.map((x) => (x.id === id && x.end?.state === 'address' ? { ...x, end: undefined, looked: true as const, stage: x.into ? ('landed' as const) : ('returning' as const), since: Date.now() } : x))).catch(() => {});
    },
    [change],
  );

  const cameHome = useCallback(
    (account: string, asset: string, amount: bigint) => {
      const who = now.current.owner;
      if (!who) return;
      const ids = new Set(listRef.current.filter((x) => backByHand(x, account, asset, amount)).map((x) => x.id));
      if (!ids.size) return;
      setEnded((m) => Object.fromEntries(Object.entries(m).filter(([id]) => !ids.has(id))));
      // One bought into the account is over now: it has what it was for.
      change(who, (l) => l.filter((x) => !(ids.has(x.id) && x.into)).map((x) => (ids.has(x.id) ? { ...x, back: true, end: { state: 'home' as const, why: `Your ${x.from.symbol} is in your private balance on ${x.from.network} again.` } } : x))).catch(() => {});
    },
    [change],
  );

  const value = useMemo<FarBuys>(() => (owner ? { list, stuck, ended, moves: list.map(farMove), open: new Set(list.filter((r) => !r.end).map((r) => r.id)), start, again, cameHome, seen } : OFF), [owner, list, stuck, ended, start, again, cameHome, seen]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Handed a stand-in (app/dev-flows): nothing is sent or read. */
export function FarBuyPreview({ value, children }: { value: Partial<FarBuys>; children: ReactNode }) {
  return <Ctx.Provider value={{ ...OFF, ...value }}>{children}</Ctx.Provider>;
}

export const useFarBuys = () => useContext(Ctx);
