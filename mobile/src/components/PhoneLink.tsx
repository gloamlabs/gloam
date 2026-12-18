import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { useAuth } from '@/auth/Auth';
import { useSession } from '@/session';
import { confirmWithBiometrics } from '@/security/biometrics';
import { GLOAM_ORIGIN } from '@/money/config';
import { randomBytes } from '@/money/vault/random';
import { accept, cachedView, forgetPhone, loadDevice, relay, remember, type Device } from '@/lib/pairedView';
import { decryptView, lifetime, message, proof, publicPart, type View } from '@/lib/phoneProtocol';

import { pendingPair, type Pending } from '@/lib/pendingPair';
type Link = {
  view?: View;
  pending?: { code: string };
  busy: boolean;
  issue: string;
  linked: boolean;
  selected: boolean;
  begin: () => void;
  open: () => void;
  cancel: () => void;
  stop: () => void;
  choose: (value: boolean) => void;
};
const context = createContext<Link | null>(null);
export const usePhone = () => useContext(context);
export function PhoneProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const { onboarded } = useSession();
  const owner = Platform.OS !== 'web' && auth.signedIn && auth.live && onboarded ? auth.address?.toLowerCase() : null;
  // Keep child navigation mounted while auth settles.
  return <Session owner={owner ?? ''}>{children}</Session>;
}
function Session({ owner, children }: { owner: string; children: ReactNode }) {
  const { signMessage } = useAuth();
  const { prefs } = useSession();
  const [state, setState] = useState<{
    owner: string;
    view?: View;
    linked?: boolean;
    code?: string;
    issue?: string;
    busy?: boolean;
    other?: boolean;
  }>({ owner });
  const manager = useRef<Pick<Link, 'begin' | 'cancel' | 'open' | 'stop'> | null>(null);
  const sign = useRef(signMessage);
  useEffect(() => {
    sign.current = signMessage;
  }, [signMessage]);
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) setState({ owner, busy: !!owner });
    });
    if (!owner)
      return () => {
        active = false;
      };
    const handshake = pendingPair(owner);
    let working = false;
    let loaded = false;
    let storing: Promise<void> | undefined;
    let cached = false;
    let epoch = 0;
    let device: Device | null = null;
    let pending: Pending | undefined;
    const change = (s: Partial<typeof state>) => {
      if (active) setState((old) => ({ ...old, ...s, owner }));
    };
    const clear = () => {
      pending?.secret.fill(0);
      pending = undefined;
    };
    const cancel = () => {
      if (!pending) return;
      epoch++;
      clear();
      void handshake.clear().catch(() => change({ issue: 'Unlock your phone to clear the pairing request.' }));
      change({ code: undefined, busy: false, issue: '' });
    };
    async function read() {
      if (working || !active) return;
      if (pending && Date.now() - pending.at >= lifetime) {
        cancel();
        change({ issue: 'Pairing expired. Start again.' });
      }
      if (AppState.currentState !== 'active' || (!pending && !device)) return;
      const turn = epoch;
      working = true;
      try {
        const initial = pending;
        const g = device;
        const update = await relay(initial?.write ?? g!.write, 'read', cached ? (g?.last ?? 0) : 0);
        if (!active || turn !== epoch) return;
        if (update === 'missing' && initial) {
          change({ issue: '' });
          return;
        }
        if (update === 'gone' || update === 'missing') {
          if (g) await forgetPhone(owner);
          else await handshake.clear();
          clear();
          device = null;
          cached = false;
          change({ linked: false, view: undefined, code: undefined, issue: 'Pairing ended. Pair this phone again.' });
        } else if (update === 'same') change({ issue: '' });
        else if (initial) {
          if (Date.now() - initial.at >= lifetime) {
            cancel();
            return;
          }
          const result = accept(owner, initial.write, initial.salt, initial.secret, update, initial.at - lifetime);
          // Keep the challenge until the Keychain write succeeds. iOS can
          // briefly deny access while returning from a locked browser.
          change({ busy: true });
          await (storing = remember(result.g, update));
          if (!active || turn !== epoch) return;
          clear();
          void handshake.clear().catch(() => {});
          cached = true;
          device = result.g;
          change({ linked: true, code: undefined, view: result.view, issue: '', busy: false, other: false });
        } else if (g) {
          const view = decryptView(g, update, cached ? g.last : g.last - 1);
          await (storing = remember(g, update));
          if (!active || turn !== epoch) return;
          cached = true;
          device = { ...g, last: update.at };
          change({ view, issue: '' });
        }
      } catch {
        change({ busy: false, issue: 'Couldn’t verify the latest update. Retrying…' });
      } finally {
        working = false;
      }
    }
    async function begin() {
      if (!active || device || pending || working || !sign.current) return;
      if (!loaded) {
        await restore();
        return;
      }
      working = true;
      change({ busy: true, issue: '' });
      try {
        if (prefs.faceId && !(await confirmWithBiometrics('Pair this phone'))) return;
        if (!active || !sign.current) return;
        const secret = randomBytes(32);
        const at = Date.now();
        const request = at + '.' + publicPart(secret);
        const sig = await sign.current(message(owner, request));
        if (!active) {
          secret.fill(0);
          return;
        }
        const challenge = { request, at, secret, ...proof(request, sig.r, sig.s) };
        try {
          await handshake.save(challenge);
        } catch {
          secret.fill(0);
          change({ issue: 'Unlock this phone to save the pairing request and try again.' });
          return;
        }
        if (!active) {
          secret.fill(0);
          return;
        }
        pending = challenge;
        change({ code: pending.code });
      } catch {
        change({ issue: 'Couldn’t start pairing. Check your sign-in and try again.' });
      } finally {
        working = false;
        change({ busy: false });
      }
    }
    async function stop() {
      if (!device || !active) return;
      epoch++;
      const g = device;
      device = null;
      change({ busy: true });
      try {
        await storing?.catch(() => {});
        await relay(g.write, 'stop', 0);
        await forgetPhone(owner);
        cached = false;
        change({ linked: false, view: undefined, issue: '', other: false });
      } catch {
        device = g;
        change({ issue: 'Disconnect failed. Check your connection and retry.' });
      } finally {
        change({ busy: false });
      }
    }
    manager.current = {
      begin,
      stop,
      cancel,
      open: () => {
        if (pending)
          void Linking.openURL(GLOAM_ORIGIN + '/app#gloam-pair=' + pending.request).catch(() =>
            change({ issue: 'Couldn’t open your browser.' }),
          );
      },
    };
    async function restore() {
      if (!active || working || loaded) return;
      working = true;
      try {
        device = await loadDevice(owner);
        if (!active) return;
        if (!device) {
          const saved = await handshake.resume();
          if (!active) {
            saved?.secret.fill(0);
            return;
          }
          loaded = true;
          pending = saved;
          change({ code: saved?.code, issue: '' });
          return;
        }
        loaded = true;
        void handshake.clear().catch(() => {});
        const view = await cachedView(device).catch(() => undefined);
        cached = !!view;
        change({ linked: true, view });
      } catch {
        change({ issue: 'Unlock this phone to load paired activity.' });
      } finally {
        working = false;
        change({ busy: false });
        void read();
      }
    }
    void restore();
    const interval = setInterval(() => {
      if (pending) void read();
    }, 3000);
    const update = setInterval(() => {
      if (!loaded && AppState.currentState === 'active') void restore();
      else if (device) void read();
    }, 30000);
    const sub = AppState.addEventListener('change', (status) => {
      if (status === 'active') void (loaded ? read() : restore());
    });
    return () => {
      active = false;
      manager.current = null;
      clear();
      clearInterval(interval);
      clearInterval(update);
      sub.remove();
    };
  }, [owner, prefs.faceId]);
  const value: Link | null =
    owner && state.owner === owner && signMessage
      ? {
          view: state.view,
          pending: state.code ? { code: state.code } : undefined,
          busy: !!state.busy,
          linked: !!state.linked,
          issue: state.issue ?? '',
          selected: !!state.linked && !state.other,
          begin: () => manager.current?.begin(),
          open: () => manager.current?.open(),
          cancel: () => manager.current?.cancel(),
          stop: () => manager.current?.stop(),
          choose: (enabled) => setState((s) => ({ ...s, other: !enabled })),
        }
      : null;
  return <context.Provider value={value}>{children}</context.Provider>;
}
