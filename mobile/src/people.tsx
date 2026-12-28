import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { useActivity } from '@/activity';
import { useAuth } from '@/auth/Auth';
import { useChains } from '@/money/chains/ChainsProvider';
import { shortAddress } from '@/money/chains/rules';
import type { BookPorts } from '@/money/accountBook';
import { useMoney } from '@/money/MoneyProvider';
import { savedPayeesIn, withPayee, withoutPayee, type PayeeKind, type SavedPayee, type SentTo } from '@/money/payees';
import { filed, owedTo, takeIn } from '@/money/payeesBackup';
import { NO_PEOPLE, hasPerson, paidBefore, peopleIn, withEarlier, withPaid, withPerson, withoutPerson, type PeopleBook } from '@/money/peopleStore';
import { peopleStore, savedPayeeStore } from '@/money/walletKeyStore';
import { load } from '@/storage';

/**
 * People you've saved to pay again: an @name or a full address each. Kept for
 * each account in the Keychain or Keystore (money/peopleStore), and in the copy
 * a new phone reads (money/accountBook):
 * the next person to sign in here never sees who you pay, and they are here
 * again when you sign back in.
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
  /** The people of the account signed in, whole, for its copy (accountBook). Null while there is none. */
  book: BookPorts['people'] | null;
};

const kept = savedPayeesIn(savedPayeeStore);
const signIn = () => Promise.reject(new Error('Sign in first.'));

const known = peopleIn(peopleStore);
/** Where both lists were before, for whoever was signed in: taken into that account once, then removed. */
const EARLIER = ['gloam.people.v1', 'gloam.people.paid.v1'];

const Ctx = createContext<People>({ saved: [], has: () => false, add: () => {}, remove: () => {}, paidTo: () => false, markPaid: () => {}, wallets: [], saveWallet: signIn, removeWallet: signIn, book: null });

export function PeopleProvider({ children }: { children: ReactNode }) {
  // Each account's own, read again whenever the account changes; the last one's never show for the next.
  const { signedIn, address } = useAuth();
  const owner = signedIn === true && address ? address.toLowerCase() : null;
  const [book, setBook] = useState<{ owner: string; list: SavedPayee[] } | null>(null);
  const [people, setPeople] = useState<{ owner: string | null; book: PeopleBook }>({ owner: null, book: NO_PEOPLE });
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

  useEffect(() => {
    if (!owner) return;
    let live = true;
    (async () => {
      const [saved, paid] = await Promise.all(EARLIER.map((k) => load<unknown>(k)));
      const b = await known.change(owner, (was) => withEarlier(was, saved, paid));
      if (saved || paid) await AsyncStorage.multiRemove(EARLIER);
      if (live) setPeople({ owner, book: b });
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, [owner]);
  // Shown at once, then kept. With no account there is nowhere to keep it: it lasts while the app is open.
  const change = useCallback(
    (f: (b: PeopleBook) => PeopleBook) => {
      setPeople((p) => ({ owner, book: f(p.owner === owner ? p.book : NO_PEOPLE) }));
      if (owner) known.change(owner, f).then((b) => setPeople((p) => (p.owner === owner ? { owner, book: b } : p)), () => {});
    },
    [owner],
  );
  const mine = people.owner === owner ? people.book : NO_PEOPLE;
  const ready = people.owner === owner;
  const whole = useMemo<BookPorts['people'] | null>(
    () => (owner && ready ? { read: () => known.read(owner), put: (f) => known.put(owner, f).then((b) => setPeople((p) => (p.owner === owner ? { owner, book: b } : p))) } : null),
    [owner, ready],
  );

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
      saved: mine.saved,
      has: (to) => hasPerson(mine, to),
      add: (to) => change((b) => withPerson(b, to)),
      remove: (to) => change((b) => withoutPerson(b, to)),
      paidTo: (tag) => paidBefore(mine, tag),
      markPaid: (tag) => change((b) => withPaid(b, tag)),
      wallets,
      saveWallet,
      removeWallet,
      book: whole,
    }),
    [mine, change, wallets, saveWallet, removeWallet, whole],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Forget everyone an account paid or saved (deleting the account). */
export const forgetPeople = (owner: string) => Promise.all([kept.clear(owner), known.clear(owner)]);

/** Saved people and addresses handed in, kept in memory only (app/dev-flows). */
export function PeoplePreview({ list, saved, children }: { list: SavedPayee[]; saved?: string[]; children: ReactNode }) {
  const base = useContext(Ctx);
  const [wallets, setWallets] = useState(list);
  const value = useMemo<People>(
    () => ({
      ...base,
      ...(saved ? { saved } : {}),
      wallets,
      saveWallet: async (kind, to, name) => setWallets(withPayee(wallets, kind, to, name, Date.now())),
      removeWallet: async (kind, to) => setWallets(withoutPayee(wallets, kind, to)),
    }),
    [base, saved, wallets],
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
