import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { useActivity } from '@/activity';
import { useAuth } from '@/auth/Auth';
import { useChains } from '@/money/chains/ChainsProvider';
import { shortAddress } from '@/money/chains/rules';
import { useMoney } from '@/money/MoneyProvider';
import { savedPayeesIn, withPayee, withoutPayee, type PayeeKind, type SavedPayee, type SentTo } from '@/money/payees';
import { filed, owedTo, takeIn } from '@/money/payeesBackup';
import { savedPayeeStore } from '@/money/walletKeyStore';
import { useSession } from '@/session';
import { load, save } from '@/storage';

/**
 * People you've saved to pay again: an @name or a full address each. Kept on
 * this phone only, and forgotten on sign out, so the next person to sign in
 * here never sees who you pay.
 *
 * And wallet addresses saved with a name (money/payees): kept in the Keychain or
 * Keystore for this account, so they are here again after signing back in, and in
 * its backup (money/payeesBackup), so they are on a new phone and on gloam.trade too.
 */
type People = {
  saved: string[];
  has: (to: string) => boolean;
  add: (to: string) => void;
  remove: (to: string) => void;
  /** Whether this phone has paid this Gloam address (the address, never the @name: a name can pass to someone else). */
  paidTo: (tag: string) => boolean;
  markPaid: (tag: string) => void;
  /** Wallet addresses saved with a name, newest first. */
  wallets: SavedPayee[];
  /** Rejects with why, in words. */
  saveWallet: (kind: PayeeKind, to: string, name: string) => Promise<void>;
  removeWallet: (kind: PayeeKind, to: string) => Promise<void>;
};

const kept = savedPayeesIn(savedPayeeStore);
const signIn = () => Promise.reject(new Error('Sign in first.'));

const KEY = 'gloam.people.v1';
const PAID_KEY = 'gloam.people.paid.v1';
/** Enough to recognise everyone you pay; the oldest drop off. */
const PAID_MAX = 300;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const Ctx = createContext<People>({ saved: [], has: () => false, add: () => {}, remove: () => {}, paidTo: () => false, markPaid: () => {}, wallets: [], saveWallet: signIn, removeWallet: signIn });

export function PeopleProvider({ children }: { children: ReactNode }) {
  const { onboarded } = useSession();
  const [saved, setSaved] = useState<string[]>([]);
  const [paid, setPaid] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [was, setWas] = useState(onboarded);

  useEffect(() => {
    Promise.all([load<string[]>(KEY), load<string[]>(PAID_KEY)]).then(([s, t]) => {
      if (Array.isArray(s)) setSaved(s.filter((x) => typeof x === 'string'));
      if (Array.isArray(t)) setPaid(t.filter((x) => typeof x === 'string'));
      setReady(true);
    });
  }, []);

  // Signing out forgets them, in the same render.
  if (was !== onboarded) {
    setWas(onboarded);
    if (!onboarded) {
      setSaved([]);
      setPaid([]);
    }
  }

  useEffect(() => {
    if (ready) save(KEY, saved);
  }, [ready, saved]);
  useEffect(() => {
    if (ready) save(PAID_KEY, paid);
  }, [ready, paid]);

  // Each account's own, read again whenever the account changes; the last one's never show for the next.
  const { signedIn, address } = useAuth();
  const owner = signedIn === true && address ? address.toLowerCase() : null;
  const [book, setBook] = useState<{ owner: string; list: SavedPayee[] } | null>(null);
  useEffect(() => {
    if (!owner) return;
    let live = true;
    kept.get(owner).then(
      (list) => live && setBook({ owner, list }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [owner]);

  // What the backup carries comes in after each read, and what changed here goes to it once: one at a time.
  // Offline, or with the backup closed, it stays owed until the next read.
  const { backupPayees, filePayees } = useMoney();
  const file = useRef({ backupPayees, filePayees });
  useEffect(() => {
    file.current = { backupPayees, filePayees };
  }, [backupPayees, filePayees]);
  const filing = useRef<Promise<unknown>>(Promise.resolve());
  const settle = useCallback((who: string) => {
    filing.current = filing.current
      .then(async () => {
        const { backupPayees: to, filePayees: write } = file.current;
        if (!write || to?.owner !== who) return;
        const owed = owedTo(await kept.change(who, (b) => b), to.mark);
        if (!owed) return;
        await write(to, owed);
        await kept.change(who, (b) => filed(b, owed, to.mark));
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!owner || backupPayees?.owner !== owner) return;
    let live = true;
    kept
      .change(owner, (b) => takeIn(b, backupPayees.list, backupPayees.mark))
      .then((b) => {
        if (live) setBook((was) => (was?.owner === owner && JSON.stringify(was.list) === JSON.stringify(b.list) ? was : { owner, list: b.list }));
        settle(owner);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [owner, backupPayees, settle]);

  const wallets = useMemo(() => (owner && book?.owner === owner ? book.list : []), [owner, book]);
  const saveWallet = useCallback(
    async (kind: PayeeKind, to: string, name: string) => {
      if (!owner) return signIn();
      const list = await kept.save(owner, kind, to, name, Date.now());
      setBook({ owner, list });
      settle(owner);
    },
    [owner, settle],
  );
  const removeWallet = useCallback(
    async (kind: PayeeKind, to: string) => {
      if (!owner) return signIn();
      const list = await kept.remove(owner, kind, to, Date.now());
      setBook({ owner, list });
      settle(owner);
    },
    [owner, settle],
  );

  const value = useMemo<People>(
    () => ({
      saved,
      has: (to) => saved.some((x) => same(x, to)),
      add: (to) => setSaved((s) => (s.some((x) => same(x, to)) ? s : [to, ...s])),
      remove: (to) => setSaved((s) => s.filter((x) => !same(x, to))),
      paidTo: (tag) => paid.includes(tag),
      markPaid: (tag) => setPaid((t) => (t.includes(tag) ? t : [tag, ...t].slice(0, PAID_MAX))),
      wallets,
      saveWallet,
      removeWallet,
    }),
    [saved, paid, wallets, saveWallet, removeWallet],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Forget an account's saved addresses (deleting the account). */
export const forgetWallets = (owner: string) => kept.clear(owner);

/** Saved addresses handed in, kept in memory only (app/dev-flows). */
export function PeoplePreview({ list, children }: { list: SavedPayee[]; children: ReactNode }) {
  const base = useContext(Ctx);
  const [wallets, setWallets] = useState(list);
  const value = useMemo<People>(
    () => ({
      ...base,
      wallets,
      saveWallet: async (kind, to, name) => setWallets(withPayee(wallets, kind, to, name, Date.now())),
      removeWallet: async (kind, to) => setWallets(withoutPayee(wallets, kind, to)),
    }),
    [base, wallets],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Every wallet this phone sent to, from its own records: the vaults' cash outs, and Solana's and Starknet's payments and cash outs. */
export function useSentTo(): SentTo[] {
  const { moves } = useActivity();
  const { sent } = useChains();
  return useMemo(() => {
    const out = [...sent];
    for (const m of moves) {
      if (m.kind !== 'cashout' || !m.again || !m.to) continue;
      out.push({ kind: m.to.startsWith('0x') ? 'evm' : 'solana', to: m.to, at: m.at });
    }
    return out;
  }, [moves, sent]);
}

export function usePeople() {
  return useContext(Ctx);
}

/** An address shown short: 0x7a3f…c21e. An @name as it is. */
export function personLabel(to: string) {
  const v = to.trim();
  return v.startsWith('@') ? v : shortAddress(v);
}
