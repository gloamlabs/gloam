/**
 * Solana, Starknet and Stellar private accounts on the phone: which ones this account
 * has, opened in the chains WebView (./ChainsHost), with their balances. Stellar's
 * wait until Gloam is open there (./assets STELLAR_OPEN).
 *
 * Where they come from (./keys): the backup codes the recovery backup
 * carries (MoneyProvider backupCodes), the codes
 * typed or made on this phone (filed in that backup too: ./codesBackup), and the account seeds gloam.trade sent with Add this
 * phone (./codes, ./sources). Each is opened here to read its balance, and to
 * pay or cash out from it (act); nothing is registered or added. A Solana
 * account's sealed snapshot is kept between reads so a sync only reads what is
 * new. What each account sent from this phone is kept sealed here too (./moves)
 * and listed in Activity, with what each account's own history shows
 * (./history: moves made on gloam.trade or another phone too), placed in time
 * by the block clocks (./solanaClock, ./starknetClock); Stellar's own history
 * already says when.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '@/auth/Auth';
import type { Move } from '@/data/mock';
import { MONEY_LIVE } from '@/data/mode';
import { notifyArrived } from '@/notify';
import { useSession } from '@/session';

import { useMoney } from '../MoneyProvider';
import type { CrossingEnd } from '../crossing';
import type { SentTo } from '../payees';
import { usdPrices } from '../prices';
import { randomBytes } from '../vault/random';
import { arrivals, arrivalsKey, openSeen, paidIn, sealSeen } from './arrivals';
import { CHAIN_ASSETS, CHAIN_NETWORK, OPEN_CHAINS, type ChainNetwork } from './assets';
import { keptCodes, keptSeeds, noCodes, type SentSeed } from './codes';
import { owedCodes, type CodeOwners } from './codesBackup';
import { onPageLost } from './host';
import { chains } from './index';
import { BAD_CODE_TEXT, CODE_SECRET_BYTES, fromHex, secretFromBackupCode, seedFromRoot, toHex, type ChainKey } from './keys';
import { idOf, seedOf, sourcesFrom, type Kept, type Source, type SourceKind } from './sources';
import { crossedTo, moveIdOf, movesKey, movesStorageKey, openMoves, recordMove, recordPayee, sealMoves, settled, withMove, type ChainMoveRecord } from './moves';
import { historyMoves, starknetHex, starknetHistoryMoves, stellarHistoryMoves } from './history';
import { CLOCK_STORAGE_KEY, parsePoints, slotTime, withPoint, type ClockPoint } from './solanaClock';
import { solanaSlotNow } from './solanaTip';
import { STARKNET_CLOCK_KEY, starknetClock } from './starknetClock';
import { starknetBlockNow } from './starknetTip';
import type { SolanaHistoryRow, StarknetHistoryTx, StellarHistoryRow } from './types';

export type ChainAccount = {
  chain: ChainKey;
  /** The app's name for it: a hash of its seed, never the seed. */
  id: string;
  address: string;
  /** Where this phone got it: the recovery backup, a typed code, or gloam.trade with Add this phone. */
  source: SourceKind;
  /** Private balance per listed asset id, base units. */
  balances: Record<string, bigint>;
  /** Solana and Starknet: what sits at the account's own address, ready to add (not private yet). The last one read, if this read couldn't. */
  waiting?: Record<string, bigint>;
  /** Solana: this read couldn't look there, so `waiting` may be old, or missing. */
  unlooked?: boolean;
  /** Stellar: payments received that wait to be accepted. Their sender can still take them back, so they aren't balance. */
  incoming?: readonly { id: string; amount: bigint }[];
  /** Solana: the account's private history, newest first (the last one read, if this read couldn't). */
  history?: readonly SolanaHistoryRow[];
  /** Starknet: the account's history, newest first (the last one read, if this read couldn't). */
  starknetHistory?: readonly StarknetHistoryTx[];
  /** Stellar: the same. */
  stellarHistory?: readonly StellarHistoryRow[];
  readAt: number;
  error: string | null;
};

export type ChainHolding = { chain: ChainKey; network: ChainNetwork; symbol: string; units: bigint; decimals: number; usd: number | null };

export type Chains = {
  status: 'off' | 'idle' | 'reading' | 'ready';
  /** The chains an account can be opened on now. */
  open: readonly ChainKey[];
  accounts: ChainAccount[];
  /** How many accounts this phone keeps, read yet or not (accounts lists only the ones read). */
  known: number;
  /** Chains whose balance isn't in the total yet: an account there is still being read for the first time. */
  unread: readonly ChainKey[];
  /** Chains whose last read failed. `counted`: the balance it showed before is still in the total. */
  failed: readonly { chain: ChainKey; counted: boolean }[];
  /** This phone's accounts are known and each has been read, so nothing held is still missing from the total. */
  settled: boolean;
  /** Every private balance above zero, with its dollar value (null while its price can't be read). */
  holdings: ChainHolding[];
  /** Opens the private account a typed backup code is for and keeps the code on this phone. Resolves to its address. */
  addCode: (chain: ChainKey, text: string) => Promise<string>;
  /** Chains where a new account needs no code saved by hand: the backup has room for its code. */
  backs: readonly ChainKey[];
  /** Opens a new private account on one of those. Its code is in the backup before the account opens; if that fails, nothing opens. */
  openNew: (chain: ChainKey) => Promise<void>;
  /** Keeps the account seeds gloam.trade sent with Add this phone (lib/addPhoneProtocol Handoff.chains). */
  addSeeds: (list: readonly SentSeed[]) => Promise<void>;
  /**
   * Run a payment or cash out from account `id`: it is opened in the page first
   * if it isn't, a Solana snapshot the run returns is kept, and the balances
   * are read again afterwards, whatever happened (`reread` false: a look that
   * moves nothing, like the relay's fee).
   */
  act: <T>(id: string, run: () => Promise<T>, reread?: boolean) => Promise<T>;
  /** What the accounts sent from this phone, and what each account's history shows, as Activity rows. */
  moves: Move[];
  /** Who those payments and cash outs went to, newest first (money/payees). */
  sent: SentTo[];
  /** Write down a move account `id` sent and saw land (sealed on this phone). */
  remember: (id: string, r: ChainMoveRecord) => Promise<void>;
  /** A change to account `id`'s kept moves (a link paid or used), sealed back. */
  edit: (id: string, f: (list: ChainMoveRecord[]) => ChainMoveRecord[]) => Promise<void>;
  /** The link account `id` made whose one-time account is `address`, as it is kept now. Null when it isn't. */
  linkAt: (id: string, address: string) => Promise<{ url: string; used?: 'claimed' | 'taken' } | null>;
  /** How a cash out from here to another network ended (row `moveId` of Activity), once the bridge said. A row that isn't one of these is left alone. */
  crossed: (moveId: string, end: CrossingEnd, tx?: string) => Promise<void>;
  /** Stellar: accept a payment that waits, so it is this account's and its sender can't take it back. Goes on if the sheet closes. */
  accept: (id: string, payment: string) => Promise<void>;
  /** The payments being accepted now. */
  accepting: readonly string[];
  refresh: () => void;
};

const signIn = () => Promise.reject(new Error('Sign in first.'));
const OFF: Chains = { status: 'off', open: OPEN_CHAINS, accounts: [], known: 0, unread: [], failed: [], settled: true, holdings: [], addCode: signIn, backs: [], openNew: signIn, addSeeds: signIn, act: signIn, moves: [], sent: [], remember: signIn, edit: signIn, linkAt: async () => null, crossed: async () => {}, accept: signIn, accepting: [], refresh: () => {} };
const Ctx = createContext<Chains>(OFF);

const READ_GAP_MS = 20_000;
/** Codes that couldn't be put in the backup are tried again after this. */
const FILE_AGAIN_MS = 60_000;
/** A payment that couldn't be accepted by itself is tried again after this. */
const ACCEPT_AGAIN_MS = 5 * 60_000;
/** After something done here, what lands in that account is what was just done (a link claimed), not news. */
const QUIET_MS = 90_000;

type Clocked = 'solana' | 'starknet';
/** Each network's block clock: where the points this phone saw are kept, and how one more is added. */
const CLOCKS: Record<Clocked, { key: string; withPoint: typeof withPoint; parse: typeof parsePoints }> = {
  solana: { key: CLOCK_STORAGE_KEY, withPoint, parse: parsePoints },
  starknet: { key: STARKNET_CLOCK_KEY, withPoint: starknetClock.withPoint, parse: starknetClock.parse },
};
type Clocks = Record<Clocked, ClockPoint[]>;

/** A balance as text, to see whether it moved since the last read. */
const balanceSig = (b: Record<string, bigint>) =>
  Object.keys(b)
    .sort()
    .map((k) => `${k}:${b[k]}`)
    .join(',');
/** How long a balance already read waits for the look at the account's own address. */
const LOOK_MS = 3_000;
const snapshotKey = (id: string) => `gloam.solana-snapshot.v1:${id}`;

function units(v: string | undefined): bigint {
  try {
    return v ? BigInt(v) : 0n;
  } catch {
    return 0n;
  }
}

export function ChainsProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const money = useMoney();
  const { prefs } = useSession();
  const owner = MONEY_LIVE && auth.signedIn === true && auth.address ? auth.address.toLowerCase() : null;
  const [kept, setKept] = useState<({ owner: string } & Kept) | null>(null);
  const [accounts, setAccounts] = useState<ChainAccount[]>([]);
  const [status, setStatus] = useState<Chains['status']>('idle');
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [rerun, setRerun] = useState(0);
  const [records, setRecords] = useState<Record<string, ChainMoveRecord[]>>({});
  const recordsRef = useRef(records);
  const [clock, setClock] = useState<Clocks>({ solana: [], starknet: [] });
  const clockRef = useRef(clock);
  const lastBalance = useRef(new Map<string, string>()); // Starknet id -> its balance at the last read
  const pricesRef = useRef(prices);
  const moveKeys = useRef(new Map<string, Uint8Array>()); // id -> the key its moves are sealed under
  const writing = useRef<Promise<void>>(Promise.resolve()); // one change to the kept moves at a time
  const opened = useRef(new Map<string, string>()); // id -> address, open in the page now
  const reading = useRef<Promise<void> | null>(null);
  const again = useRef(false); // asked for while a read ran: read once more after it
  const lastRead = useRef(0);
  const current = useRef<string | null>(null);
  useEffect(() => {
    current.current = owner;
  }, [owner]);

  // A new account (or a sign-out) starts clean: its codes, nothing from the last one.
  const [was, setWas] = useState(owner);
  if (was !== owner) {
    setWas(owner);
    setKept(null);
    setAccounts([]);
    setRecords({});
    setStatus('idle');
  }
  useEffect(() => {
    if (!owner) return;
    let live = true;
    void Promise.all([keptCodes.get(owner).catch(noCodes), keptSeeds.get(owner).catch(noCodes)]).then(([codes, seeds]) => live && setKept({ owner, codes, seeds }));
    const map = opened.current;
    const keys = moveKeys.current;
    return () => {
      live = false;
      for (const k of keys.values()) k.fill(0);
      keys.clear();
      const open = [...map.keys()];
      map.clear();
      for (const id of open) chains[id.slice(0, id.indexOf(':')) as ChainKey].close(id).catch(() => {});
    };
  }, [owner]);
  useEffect(() => onPageLost(() => opened.current.clear()), []);

  // The block clocks' points this phone saw (no secret, kept across accounts), and one more after each read.
  const tick = useCallback((chain: Clocked, p: ClockPoint) => {
    const c = CLOCKS[chain];
    const next = c.withPoint(clockRef.current[chain], p, Date.now());
    clockRef.current = { ...clockRef.current, [chain]: next };
    setClock(clockRef.current);
    AsyncStorage.setItem(c.key, JSON.stringify(next)).catch(() => {});
  }, []);
  useEffect(() => {
    let live = true;
    for (const chain of Object.keys(CLOCKS) as Clocked[]) {
      const c = CLOCKS[chain];
      void AsyncStorage.getItem(c.key)
        .catch(() => null)
        .then((text) => {
          if (!live) return;
          // A point read while storage was opening is kept too.
          let next = c.parse(text);
          for (const p of clockRef.current[chain]) next = c.withPoint(next, p, Date.now());
          clockRef.current = { ...clockRef.current, [chain]: next };
          setClock(clockRef.current);
        });
    }
    return () => {
      live = false;
    };
  }, []);

  const mine = kept && kept.owner === owner ? kept : null;
  const backup = money.status === 'ready' ? money.backupCodes : undefined;
  const sources = useMemo(() => (owner && mine ? sourcesFrom(backup, mine).filter((s) => OPEN_CHAINS.includes(s.chain)) : []), [owner, mine, backup]);
  const sourcesRef = useRef(sources);
  // Each read of the backup makes a new list; only a different set of accounts is a change.
  const sig = sources.map((x) => x.id).join(',');

  const readOne = useCallback(async (s: Source): Promise<ChainAccount> => {
    let address = opened.current.get(s.id);
    if (!address) {
      const seed = seedOf(s);
      try {
        if (s.chain === 'solana') {
          const snapshot = (await AsyncStorage.getItem(snapshotKey(s.id)).catch(() => null)) ?? undefined;
          address = (await chains.solana.open(s.id, seed, snapshot)).address;
        } else if (s.chain === 'stellar') {
          address = (await chains.stellar.open(s.id, seed, 'mainnet')).address;
        } else {
          address = (await chains.starknet.open(s.id, seed)).address;
        }
      } finally {
        seed.fill(0);
      }
      opened.current.set(s.id, address);
    }
    const balances: Record<string, bigint> = {};
    if (s.chain === 'solana') {
      // Money sent to its own address from a wallet or an exchange, asked for beside the balance, which stands without it.
      const looking = chains.solana.waiting(s.id).catch(() => undefined);
      const got = await chains.solana.balances(s.id);
      if (got.snapshot) AsyncStorage.setItem(snapshotKey(s.id), got.snapshot).catch(() => {});
      for (const a of CHAIN_ASSETS.solana) balances[a.id] = units(got.balances[a.id]);
      // The history the sync just read (offline, from the wallet); a failure keeps the last one.
      const history = await chains.solana.history(s.id).catch(() => undefined);
      const open = await Promise.race([looking, new Promise<undefined>((r) => setTimeout(() => r(undefined), LOOK_MS))]);
      const waiting = open && Object.fromEntries(CHAIN_ASSETS.solana.map((a) => [a.id, units(open[a.id])]));
      return { chain: s.chain, id: s.id, address, source: s.source, balances, history, waiting, unlooked: !open, readAt: Date.now(), error: null };
    }
    if (s.chain === 'stellar') {
      const got = await chains.stellar.balances(s.id);
      for (const a of CHAIN_ASSETS.stellar) balances[a.id] = units(got.balances[a.id]);
      const incoming = got.waiting.map((w) => ({ id: w.id, amount: units(w.amount) }));
      const stellarHistory = await chains.stellar.history(s.id).catch(() => undefined);
      return { chain: s.chain, id: s.id, address, source: s.source, balances, incoming, stellarHistory, readAt: Date.now(), error: null };
    }
    const got = await chains.starknet.balances(s.id);
    const waiting: Record<string, bigint> = {};
    for (const a of CHAIN_ASSETS.starknet) {
      balances[a.id] = units(got.balances[a.id]?.private);
      waiting[a.id] = units(got.balances[a.id]?.public);
    }
    // The history as the discovery service lists it (the engine gives a fresh one again for a little while,
    // unless the balance moved since the last read); a failure keeps the last one.
    const sigNow = balanceSig(balances);
    const moved = lastBalance.current.get(s.id) !== sigNow;
    lastBalance.current.set(s.id, sigNow);
    const starknetHistory = await chains.starknet.history(s.id, moved).catch(() => undefined);
    return { chain: s.chain, id: s.id, address, source: s.source, balances, waiting, starknetHistory, readAt: Date.now(), error: null };
  }, []);

  const readAll = useCallback(
    (force = false): Promise<void> => {
      if (reading.current) {
        if (force) again.current = true;
        return reading.current;
      }
      if (!force && Date.now() - lastRead.current < READ_GAP_MS) return Promise.resolve();
      const who = current.current;
      const list = sourcesRef.current;
      if (!who || !list.length) return Promise.resolve();
      setStatus('reading');
      const run = (async () => {
        const ids = list.flatMap((s) => CHAIN_ASSETS[s.chain].map((a) => a.coingecko).filter((x): x is string => !!x));
        // A price that can't be read this time stays what it was.
        const priced = usdPrices(ids)
          .catch(() => ({}) as Record<string, number>)
          .then((got) => {
            if (current.current === who) setPrices((was) => ({ ...was, ...got }));
          });
        const tip = list.some((s) => s.chain === 'solana') ? solanaSlotNow() : Promise.resolve(null);
        const starkTip = list.some((s) => s.chain === 'starknet') ? starknetBlockNow() : Promise.resolve(null);
        const at = new Map(list.map((s, i) => [s.id, i]));
        // Each account shows as soon as it is read. One that failed keeps the balance it last showed, marked with
        // the error; one whose history couldn't be read keeps the history it showed.
        const place = (a: ChainAccount) =>
          setAccounts((before) => {
            const was = before.find((b) => b.id === a.id);
            const next = a.error
              ? { ...(was ?? a), error: a.error }
              : { ...a, waiting: a.waiting ?? was?.waiting, history: a.history ?? was?.history, starknetHistory: a.starknetHistory ?? was?.starknetHistory, stellarHistory: a.stellarHistory ?? was?.stellarHistory };
            return [...before.filter((b) => b.id !== a.id), next].sort((x, y) => (at.get(x.id) ?? list.length) - (at.get(y.id) ?? list.length));
          });
        // The chains side by side, so a slow one never holds up another; the accounts on one chain in turn.
        await Promise.all(
          [...new Set(list.map((s) => s.chain))].map(async (chain) => {
            for (const s of list.filter((x) => x.chain === chain)) {
              const got = await readOne(s).catch((e): ChainAccount => ({ chain, id: s.id, address: opened.current.get(s.id) ?? '', source: s.source, balances: {}, readAt: Date.now(), error: e instanceof Error ? e.message : String(e) }));
              if (current.current !== who) return;
              place(got);
            }
          }),
        );
        await priced;
        const point = await tip;
        const starkPoint = await starkTip;
        if (current.current !== who) return;
        lastRead.current = Date.now();
        if (point) tick('solana', point);
        if (starkPoint) tick('starknet', starkPoint);
        setStatus('ready');
      })().finally(() => {
        reading.current = null;
        // Accounts added while this read ran are read next, not at the next timer.
        const now = sourcesRef.current.map((x) => x.id).join(',');
        const more = again.current;
        again.current = false;
        if (current.current === who && (more || now !== list.map((x) => x.id).join(','))) setRerun((n) => n + 1);
      });
      reading.current = run;
      return run;
    },
    [readOne, tick],
  );

  // Read when the sources change and after each read of the private balance (Home's refresh, the timer).
  useEffect(() => {
    sourcesRef.current = sources;
  }, [sources]);
  useEffect(() => {
    recordsRef.current = records;
  }, [records]);
  useEffect(() => {
    pricesRef.current = prices;
  }, [prices]);

  const keyOf = useCallback((s: Source) => {
    let k = moveKeys.current.get(s.id);
    if (!k) {
      const seed = seedOf(s);
      try {
        k = movesKey(seed, s.id);
      } finally {
        seed.fill(0);
      }
      moveKeys.current.set(s.id, k);
    }
    return k;
  }, []);

  /** A change to one account's kept moves, read from storage, sealed back, one at a time. */
  const change = useCallback(
    (id: string, f: (list: ChainMoveRecord[]) => ChainMoveRecord[]): Promise<void> => {
      const who = current.current;
      const s = sourcesRef.current.find((x) => x.id === id);
      if (!who || !s) return Promise.reject(new Error('That account is not on this phone.'));
      const run = writing.current.then(async () => {
        const slot = movesStorageKey(who, id);
        const key = keyOf(s);
        const list = f(openMoves(key, id, await AsyncStorage.getItem(slot).catch(() => null)));
        // Signed out meanwhile: its key is wiped, so nothing is sealed with it (and the caller is told: a link not kept is never paid).
        if (current.current !== who) throw new Error('Signed out, so nothing was written down.');
        await AsyncStorage.setItem(slot, sealMoves(key, id, list));
        if (current.current === who) setRecords((r) => ({ ...r, [id]: list }));
      });
      writing.current = run.catch(() => {});
      return run;
    },
    [keyOf],
  );

  const linkAt = useCallback(
    async (id: string, address: string) => {
      const who = current.current;
      const s = sourcesRef.current.find((x) => x.id === id);
      if (!who || !s) return null;
      await writing.current;
      const text = await AsyncStorage.getItem(movesStorageKey(who, id));
      if (current.current !== who) return null;
      const r = openMoves(keyOf(s), id, text).find((x) => x.kind === 'link' && x.to === address);
      return r?.link ? { url: r.link, ...(r.used ? { used: r.used } : {}) } : null;
    },
    [keyOf],
  );

  // Each account's kept moves, read when the accounts change (after any change still being written).
  useEffect(() => {
    const who = current.current;
    if (!who || !sig) return;
    let live = true;
    const list = sourcesRef.current;
    const run = writing.current.then(async () => {
      const out: Record<string, ChainMoveRecord[]> = {};
      for (const s of list) out[s.id] = openMoves(keyOf(s), s.id, await AsyncStorage.getItem(movesStorageKey(who, s.id)).catch(() => null));
      if (live && current.current === who) setRecords(out);
    });
    writing.current = run.catch(() => {});
    return () => {
      live = false;
    };
  }, [sig, keyOf]);

  // A Solana move sent but not confirmed yet: asked again after each read, until it lands (or never can).
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const [id, list] of Object.entries(recordsRef.current)) {
        for (const r of list) {
          if (!live || r.chain !== 'solana' || !r.pending) continue;
          try {
            const st = await chains.solana.status(r.tx, r.pending.blockhash);
            if (live && st.state !== 'pending') await change(id, (l) => settled(l, r.tx, st.state));
          } catch {
            // asked again after the next read
          }
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [accounts, change]);

  const remember = useCallback(
    (id: string, r: ChainMoveRecord) => {
      // A token with no dollar price when it landed gets today's, if there is one.
      const asset = CHAIN_ASSETS[r.chain].find((a) => a.id === r.asset);
      const price = asset?.coingecko ? pricesRef.current[asset.coingecko] : undefined;
      const usd = r.usd ?? (asset && price !== undefined ? (Number(BigInt(r.amount)) / 10 ** asset.decimals) * price : null);
      return change(id, (l) => withMove(l, { ...r, usd }));
    },
    [change],
  );
  const crossed = useCallback(
    async (moveId: string, end: CrossingEnd, tx?: string) => {
      for (const [id, list] of Object.entries(recordsRef.current)) {
        const r = list.find((x) => x.cross && !x.cross.end && moveIdOf(x) === moveId);
        if (r) return change(id, (l) => crossedTo(l, r.tx, end, tx));
      }
    },
    [change],
  );
  useEffect(() => {
    if (sig) readAll(true);
  }, [sig, rerun, readAll]);
  useEffect(() => {
    if (money.readAt) readAll();
  }, [money.readAt, readAll]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') readAll();
    });
    return () => sub.remove();
  }, [readAll]);

  const addCode = useCallback(
    async (chain: ChainKey, text: string) => {
      const who = current.current;
      if (!who) throw new Error('Sign in first.');
      if (!OPEN_CHAINS.includes(chain)) throw new Error(`Gloam isn't open on ${CHAIN_NETWORK[chain]} yet.`);
      const secret = secretFromBackupCode(text);
      if (!secret) throw new Error(BAD_CODE_TEXT);
      const hex = toHex(secret);
      secret.fill(0);
      // Open it before keeping it: a code that opens nothing here is never kept.
      const seed = seedFromRoot(chain, fromHex(hex), 'code');
      const id = idOf(chain, seed);
      seed.fill(0);
      const account = await readOne({ chain, id, secret: hex, source: 'code' });
      const next = await keptCodes.add(who, chain, hex);
      if (current.current === who) {
        setAccounts((before) => [...before.filter((b) => b.id !== account.id), account]);
        setKept((k) => ({ owner: who, codes: next, seeds: k?.owner === who ? k.seeds : noCodes() }));
      }
      return account.address;
    },
    [readOne],
  );

  // Who a code here is filed under. Solana's owner is the Gloam wallet's own address there, once it has one.
  const { fileCode } = money;
  const { solanaAddress, openSolana } = auth;
  const owners = useMemo<CodeOwners>(() => (owner ? { starknet: owner, stellar: owner, ...(solanaAddress ? { solana: solanaAddress } : {}) } : {}), [owner, solanaAddress]);
  const backs = useMemo(
    () => (fileCode && mine ? OPEN_CHAINS.filter((c) => (owners[c] ? !backup?.[c]?.some((e) => e.owner === owners[c]) : c === 'solana' && Boolean(openSolana))) : []),
    [fileCode, mine, owners, backup, openSolana],
  );

  const openNew = useCallback(
    async (chain: ChainKey) => {
      const who = current.current;
      if (!who || !fileCode) throw new Error('Your backup is not open.');
      const under = owners[chain] ?? (chain === 'solana' && openSolana ? await openSolana() : null);
      if (!under) throw new Error('Your backup is not open.');
      const fresh = randomBytes(CODE_SECRET_BYTES);
      // Saved first, so no account ever opens whose code is only here. One the backup already had is the one to open.
      const hex = await fileCode(chain, { owner: under, secret: toHex(fresh) }).finally(() => fresh.fill(0));
      if (current.current !== who) throw new Error('Account changed');
      // The backup has it by now, so a Keychain that won't take it doesn't stop the account from opening.
      const next = await keptCodes.add(who, chain, hex).catch(() => null);
      const seed = seedFromRoot(chain, fromHex(hex), 'code');
      const id = idOf(chain, seed);
      seed.fill(0);
      // A first read that fails is tried again with the rest: the account is made, and its code is safe.
      const account = await readOne({ chain, id, secret: hex, source: 'backup' }).catch(() => null);
      if (current.current !== who) return;
      if (account) setAccounts((before) => [...before.filter((b) => b.id !== account.id), account]);
      if (next) setKept((k) => ({ owner: who, codes: next, seeds: k?.owner === who ? k.seeds : noCodes() }));
    },
    [fileCode, owners, openSolana, readOne],
  );

  // A code this phone keeps that the backup lacks goes in it, as gloam.trade does with its own.
  const filing = useRef({ busy: false, at: 0 });
  useEffect(() => {
    if (!fileCode || !mine || filing.current.busy || Date.now() - filing.current.at < FILE_AGAIN_MS) return;
    const owed = owedCodes(mine.codes, backup, owners);
    if (!owed.length) return;
    filing.current = { busy: true, at: Date.now() };
    void (async () => {
      for (const { chain, ...code } of owed) await fileCode(chain, code);
    })()
      .catch(() => undefined)
      .finally(() => {
        filing.current.busy = false;
      });
  }, [fileCode, mine, backup, owners, money.readAt]);

  const addSeeds = useCallback(async (list: readonly SentSeed[]) => {
    const who = current.current;
    if (!who) throw new Error('Sign in first.');
    if (!list.length) return;
    const seeds = await keptSeeds.addAll(who, list);
    const codes = await keptCodes.get(who).catch(noCodes);
    // The read that follows (the sources changed) opens them and shows their balances.
    if (current.current === who) setKept({ owner: who, codes, seeds });
  }, []);

  const moving = useRef(0); // payments and cash outs under way
  const quiet = useRef(new Map<string, number>()); // id -> until when what lands there is our own doing
  const act = useCallback(
    async <T,>(id: string, run: () => Promise<T>, reread = true): Promise<T> => {
      const s = sourcesRef.current.find((x) => x.id === id);
      if (!s) throw new Error('That account is not on this phone.');
      if (reread) moving.current++;
      try {
        if (!opened.current.has(id)) await readOne(s);
        const out = await run();
        const snap = out && typeof out === 'object' ? (out as { snapshot?: unknown }).snapshot : undefined;
        if (typeof snap === 'string') await AsyncStorage.setItem(snapshotKey(id), snap).catch(() => {});
        return out;
      } finally {
        if (reread) {
          moving.current--;
          quiet.current.set(id, Date.now() + QUIET_MS);
          void readAll(true);
        }
      }
    },
    [readOne, readAll],
  );

  const [accepting, setAccepting] = useState<readonly string[]>([]);
  const acceptingNow = useRef(new Map<string, Promise<void>>());
  const accept = useCallback(
    (id: string, payment: string): Promise<void> => {
      // Asked for twice (by hand while it runs by itself): the one that runs answers both.
      const under = acceptingNow.current.get(payment);
      if (under) return under;
      const run = act(id, () => chains.stellar.accept(id, payment))
        .then(() => undefined)
        .finally(() => {
          acceptingNow.current.delete(payment);
          setAccepting([...acceptingNow.current.keys()]);
        });
      acceptingNow.current.set(payment, run);
      setAccepting([...acceptingNow.current.keys()]);
      return run;
    },
    [act],
  );
  // With Auto-secure payments on (Settings), payments that wait are accepted while the app is open: one at a
  // time, and never beside a payment someone is making. Each read that follows brings the next.
  const triedAccept = useRef(new Map<string, number>());
  useEffect(() => {
    if (!money.autoReceive || moving.current || AppState.currentState !== 'active') return;
    const now = Date.now();
    const next = accounts
      .flatMap((a) => (a.error ? [] : (a.incoming ?? []).map((n) => ({ id: a.id, payment: n.id }))))
      .find((x) => now - (triedAccept.current.get(x.payment) ?? 0) > ACCEPT_AGAIN_MS);
    if (!next) return;
    triedAccept.current.set(next.payment, now);
    accept(next.id, next.payment).catch(() => {});
  }, [accounts, money.autoReceive, accept]);

  const value = useMemo<Chains>(() => {
    if (!owner) return OFF;
    // Only the accounts this account still has (a code or backup entry gone takes its row with it).
    const ids = new Set(sig ? sig.split(',') : []);
    // Where each comes from as it stands now: a code put in the backup since the last read is the backup's.
    const from = new Map(sources.map((s) => [s.id, s.source]));
    const shown = accounts.filter((a) => ids.has(a.id)).map((a) => ({ ...a, source: from.get(a.id) ?? a.source }));
    const holdings: ChainHolding[] = [];
    for (const a of shown) {
      for (const asset of CHAIN_ASSETS[a.chain]) {
        const u = a.balances[asset.id] ?? 0n;
        if (u <= 0n) continue;
        const price = asset.stable ? 1 : asset.coingecko ? prices[asset.coingecko] : undefined;
        const usd = price === undefined ? null : (Number(u) / 10 ** asset.decimals) * price;
        holdings.push({ chain: a.chain, network: CHAIN_NETWORK[a.chain], symbol: asset.symbol, units: u, decimals: asset.decimals, usd });
      }
    }
    const moves: Move[] = [];
    const sent: SentTo[] = [];
    for (const id of ids) {
      for (const r of records[id] ?? []) {
        const to = recordPayee(r);
        if (to) sent.push(to);
        const asset = CHAIN_ASSETS[r.chain].find((a) => a.id === r.asset);
        moves.push(recordMove(r, asset?.coingecko ? prices[asset.coingecko] : undefined, id));
      }
    }
    const when = (slot: number) => slotTime(slot, clock.solana);
    const whenBlock = (block: number) => starknetClock.time(block, clock.starknet);
    const hexOrNone = (tx: string) => {
      try {
        return starknetHex(tx);
      } catch {
        return tx;
      }
    };
    for (const a of shown) {
      if (a.chain === 'solana' && a.history) {
        moves.push(...historyMoves(a.id, a.history, new Set((records[a.id] ?? []).map((r) => r.tx)), when, prices));
      } else if (a.chain === 'starknet' && a.starknetHistory && a.address) {
        moves.push(...starknetHistoryMoves(a.id, a.address, a.starknetHistory, new Set((records[a.id] ?? []).map((r) => hexOrNone(r.tx))), whenBlock));
      } else if (a.chain === 'stellar' && a.stellarHistory) {
        moves.push(...stellarHistoryMoves(a.id, a.stellarHistory, records[a.id] ?? []));
      }
    }
    const read = new Set(shown.map((a) => a.id));
    const unread = [...new Set(sources.filter((s) => !read.has(s.id)).map((s) => s.chain))];
    // With two accounts on a chain, one that was never read is what the total lacks.
    const failed = [...new Set(shown.filter((a) => a.error).map((a) => a.chain))].map((chain) => ({ chain, counted: shown.every((a) => a.chain !== chain || !a.error || Object.keys(a.balances).length > 0) }));
    return { status, open: OPEN_CHAINS, accounts: shown, known: ids.size, unread, failed, settled: mine !== null && !unread.length, holdings, addCode, backs, openNew, addSeeds, act, moves, sent, remember, edit: change, linkAt, crossed, accept, accepting, refresh: () => void readAll(true) };
  }, [owner, sig, sources, mine, status, accounts, prices, records, clock, addCode, backs, openNew, addSeeds, act, remember, change, linkAt, crossed, accept, accepting, readAll]);

  // A payment that came in since the last look: the same quiet heads-up a vault's gets, never how much or from whom.
  const { moves } = value;
  const notifyOn = prefs.notify;
  const looking = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    const who = owner;
    if (!who) return;
    // What this phone did itself is known by its records, so they come first.
    const here = accounts.filter((a) => !a.error && records[a.id] && (a.history ?? a.starknetHistory ?? a.stellarHistory));
    if (!here.length) return;
    looking.current = looking.current
      .then(async () => {
        let fresh = 0;
        for (const a of here) {
          const s = sourcesRef.current.find((x) => x.id === a.id);
          if (current.current !== who || !s) return;
          const key = keyOf(s);
          const slot = arrivalsKey(who, a.id);
          const seen = openSeen(key, a.id, await AsyncStorage.getItem(slot));
          const got = arrivals(seen, paidIn(a.id, moves));
          if (seen && !got.fresh) continue;
          if (current.current !== who) return;
          await AsyncStorage.setItem(slot, sealSeen(key, a.id, got.keep));
          if (Date.now() > (quiet.current.get(a.id) ?? 0)) fresh += got.fresh;
        }
        if (fresh && notifyOn && current.current === who) await notifyArrived();
      })
      .catch(() => {});
  }, [owner, accounts, records, moves, notifyOn, keyOf]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The chains layer handed a stand-in (app/dev-flows). No account, no key, nothing read. */
export function ChainsPreview({ value, children }: { value: Partial<Chains>; children: ReactNode }) {
  return <Ctx.Provider value={{ ...OFF, status: 'ready', ...value }}>{children}</Ctx.Provider>;
}

export function useChains() {
  return useContext(Ctx);
}

/** A row of the private balance: the vaults' (money.holdings) and the other chains' accounts', priced ones only. */
export type BalanceRow = { symbol: string; network: string; usd: number; vault: 'new' | 'old'; units?: number };

export function balanceRows(vaults: readonly BalanceRow[], chainHoldings: readonly ChainHolding[]): BalanceRow[] {
  return [
    ...vaults,
    ...chainHoldings.flatMap((h) => (h.usd === null ? [] : [{ symbol: h.symbol, network: h.network, usd: h.usd, vault: 'new' as const, units: Number(h.units) / 10 ** h.decimals }])),
  ];
}
