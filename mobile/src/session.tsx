import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { faceFrom, faceKey } from '@/data/avatars';
import { ALL, PRIVATE_NETWORKS, privateNetworkNamed } from '@/data/networks';
import { stopFollowingBridge } from '@/live/followBridge';
import { remindPaydays } from '@/notify';
import { load, save } from '@/storage';

/**
 * Who is signed in, and their settings. Saved on the phone so the app opens
 * where it was left. Keys never live here: Turnkey keeps its own session in the
 * Keychain or Keystore.
 */
type Session = {
  onboarded: boolean;
  /** A brand new wallet: home starts empty. An imported one shows its history. */
  fresh: boolean;
  backedUp: boolean;
  /** The portrait picked at sign-up, if any. */
  avatar: number | null;
  /** The first-open animation plays once. */
  /** Amounts shown as dots everywhere. */
  hidden: boolean;
  prefs: Prefs;
  /** The network Home is looking at, or every network. Kept while the app is open. */
  view: string;
  setView: (n: string) => void;
  /** Where Receive, Add, Send and Swap start: the network Home is on, else the default. */
  startNetwork: string;
  setHidden: (v: boolean) => void;
  setPref: <K extends keyof Prefs>(k: K, v: Prefs[K]) => void;
  finish: (opts: { fresh: boolean; backedUp: boolean }) => void;
  setBackedUp: (v: boolean) => void;
  /** Sets the face, and remembers it for `account` so signing back in skips the picker. */
  setAvatar: (a: number, account?: string | null) => void;
  /** The face this phone remembers for an account, or null. */
  faceOf: (account: string | null | undefined) => number | null;
  /** Names the wallet, and remembers it for `account`: signing out and back in keeps it. */
  nameWallet: (name: string, account?: string | null) => void;
  /** The name this phone remembers for an account, or null when it was never given one. */
  nameOf: (account: string | null | undefined) => string | null;
  /** Forgets both for an account that was deleted. */
  forget: (account: string) => void;
  signOut: () => void;
};

export type Prefs = {
  /** Face ID (or the phone's own lock) to open the app and to send. */
  faceId: boolean;
  /** Start every session with amounts hidden. */
  hideOnOpen: boolean;
  /** Say a payment came in, never how much. */
  notify: boolean;
  /** Lock again after this long in the background. */
  autoLock: 'now' | '1m' | '5m';
  /** Where Receive, Add and Send start. */
  defaultNetwork: string;
  /** What the wallet is called at the top of Home. */
  walletName: string;
};

export const WALLET_NAME = 'Wallet';

// Notifications start off: turning them on is what asks the phone.
const PREFS: Prefs = { faceId: true, hideOnOpen: false, notify: false, autoLock: '1m', defaultNetwork: 'Base', walletName: WALLET_NAME };

const KEY = 'gloam.session.v1';
type Saved = { onboarded: boolean; fresh: boolean; backedUp: boolean; face: string | null; prefs: Prefs; faces?: Record<string, string>; names?: Record<string, string> };

const Ctx = createContext<Session>({
  onboarded: false,
  fresh: false,
  backedUp: false,
  avatar: null,
  hidden: false,
  prefs: PREFS,
  view: ALL,
  setView: () => {},
  startNetwork: PREFS.defaultNetwork,
  setHidden: () => {},
  setPref: () => {},
  finish: () => {},
  setBackedUp: () => {},
  setAvatar: () => {},
  faceOf: () => null,
  nameWallet: () => {},
  nameOf: () => null,
  forget: () => {},
  signOut: () => {},
});

export function SessionProvider({ children }: { children: ReactNode }) {
  const [onboarded, setOnboarded] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [backedUp, setBackedUp] = useState(false);
  const [avatar, setAvatar] = useState<number | null>(null);
  /** Each account's face on this phone, kept through sign-out. */
  const [faces, setFaces] = useState<Record<string, string>>({});
  /** Each account's wallet name, the same way. */
  const [names, setNames] = useState<Record<string, string>>({});
  const [hidden, setHidden] = useState(false);
  const [prefs, setPrefs] = useState<Prefs>(PREFS);
  const [view, setView] = useState(ALL);
  const [ready, setReady] = useState(false);

  // Open where it was left: signed in, same face, same settings.
  useEffect(() => {
    load<Saved>(KEY).then((s) => {
      if (s) {
        const p = { ...PREFS, ...s.prefs };
        setOnboarded(!!s.onboarded);
        setFresh(!!s.fresh);
        setBackedUp(!!s.backedUp);
        setAvatar(faceFrom(s.face));
        if (s.faces && typeof s.faces === 'object') setFaces(s.faces);
        if (s.names && typeof s.names === 'object') setNames(s.names);
        setPrefs(p);
        setHidden(p.hideOnOpen);
      }
      setReady(true);
    });
  }, []);

  useEffect(() => {
    if (ready) save(KEY, { onboarded, fresh, backedUp, face: faceKey(avatar), prefs, faces, names } satisfies Saved);
  }, [ready, onboarded, fresh, backedUp, avatar, prefs, faces, names]);
  const value = useMemo<Session>(
    () => ({
      onboarded,
      fresh,
      backedUp,
      avatar,
      hidden,
      prefs,
      view,
      setView,
      // Solana and Starknet views look at their own accounts; payments still start on a vault network.
      startNetwork: view === ALL || !PRIVATE_NETWORKS.some((n) => n.name === view) ? privateNetworkNamed(prefs.defaultNetwork).name : view,
      setHidden,
      setPref: (k, v) => setPrefs((x) => ({ ...x, [k]: v })),
      finish: (o) => {
        setFresh(o.fresh);
        setBackedUp(o.backedUp);
        setHidden(prefs.hideOnOpen);
        setOnboarded(true);
      },
      setBackedUp,
      setAvatar: (a, account) => {
        setAvatar(a);
        const k = faceKey(a);
        if (account && k) setFaces((f) => ({ ...f, [account.toLowerCase()]: k }));
      },
      faceOf: (account) => (account ? faceFrom(faces[account.toLowerCase()]) : null),
      nameWallet: (name, account) => {
        setPrefs((x) => ({ ...x, walletName: name }));
        if (account) setNames((n) => ({ ...n, [account.toLowerCase()]: name }));
      },
      nameOf: (account) => (account ? (names[account.toLowerCase()] ?? null) : null),
      forget: (account) => {
        const without = (all: Record<string, string>) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== account.toLowerCase()));
        setFaces(without);
        setNames(without);
      },
      signOut: () => {
        // A bring-in still on the Lock Screen belongs to this account: it goes too.
        stopFollowingBridge();
        // So do the reminders of its paydays: the next sign-in sets them again.
        void remindPaydays([]);
        setOnboarded(false);
        setFresh(false);
        setBackedUp(false);
        setAvatar(null);
        setHidden(false);
        setPrefs(PREFS);
        setView(ALL);
      },
    }),
    [onboarded, fresh, backedUp, avatar, hidden, prefs, view, faces, names],
  );
  // Nothing renders until the saved state is back, so the app never flashes the wrong screen.
  if (!ready) return null;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  return useContext(Ctx);
}

/** Dev screens only: the session above with some fields set, so Home can be looked at on sample money. */
export function SessionPreview({ value, children }: { value: Partial<Session>; children: ReactNode }) {
  const parent = useContext(Ctx);
  return <Ctx.Provider value={{ ...parent, ...value }}>{children}</Ctx.Provider>;
}
