import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { useSession } from '@/session';
import { load, save } from '@/storage';

/**
 * People you've saved to pay again: an @name or a full address each. Kept on
 * this phone only, and forgotten on sign out, so the next person to sign in
 * here never sees who you pay.
 */
type People = {
  saved: string[];
  has: (to: string) => boolean;
  add: (to: string) => void;
  remove: (to: string) => void;
  /** Whether this phone has paid this Gloam address (the address, never the @name: a name can pass to someone else). */
  paidTo: (tag: string) => boolean;
  markPaid: (tag: string) => void;
};

const KEY = 'gloam.people.v1';
const PAID_KEY = 'gloam.people.paid.v1';
/** Enough to recognise everyone you pay; the oldest drop off. */
const PAID_MAX = 300;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const Ctx = createContext<People>({ saved: [], has: () => false, add: () => {}, remove: () => {}, paidTo: () => false, markPaid: () => {} });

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

  const value = useMemo<People>(
    () => ({
      saved,
      has: (to) => saved.some((x) => same(x, to)),
      add: (to) => setSaved((s) => (s.some((x) => same(x, to)) ? s : [to, ...s])),
      remove: (to) => setSaved((s) => s.filter((x) => !same(x, to))),
      paidTo: (tag) => paid.includes(tag),
      markPaid: (tag) => setPaid((t) => (t.includes(tag) ? t : [tag, ...t].slice(0, PAID_MAX))),
    }),
    [saved, paid],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePeople() {
  return useContext(Ctx);
}

/** An address shown short: 0x7a3f…c21e. An @name as it is. */
export function personLabel(to: string) {
  const v = to.trim();
  if (v.startsWith('@')) return v;
  return v.length > 14 ? `${v.slice(0, 6)}…${v.slice(-4)}` : v;
}
