import AsyncStorage from '@react-native-async-storage/async-storage';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAuth } from '@/auth/Auth';
import { Button } from '@/components/Button';
import { Orbit } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { checkAccountFunds, deleteBackupOnServer, forgetAccount, type FundsCheck, type Left } from '@/money/accountFunds';
import { OPEN_BRIDGE_KEY, openFor, type OpenBridge } from '@/money/bridgeIn';
import { useMoney } from '@/money/MoneyProvider';
import { forgetPhone } from '@/lib/pairedView';
import { passkeyKeys } from '@/money/passkey';
import { OPEN_CHAINS, chainList } from '@/money/chains/assets';
import { useChains } from '@/money/chains/ChainsProvider';
import { keptCodes, keptSeeds } from '@/money/chains/codes';
import { chainsLeft } from '@/money/chains/left';
import { walletKeys } from '@/money/walletKeys';
import { keyStore } from '@/money/vault/keyStore';
import { forgetWallets } from '@/people';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { load } from '@/storage';
import { usePalette } from '@/theme';

type Step = 'checking' | 'left' | 'unread' | 'confirm' | 'deleting' | 'failed';

/** Only this account's own bring-in holds a deletion back, never one another account left here. */
const bringInOpen = (wallet: string) => async () => openFor(await load<OpenBridge>(OPEN_BRIDGE_KEY), wallet);

function line(l: Left): string {
  if (l.kind === 'arriving') return l.network ? `A payment waiting for you to accept on ${l.network}` : 'A payment on its way';
  if (l.kind === 'bring-in') return "A bring-in from another chain that hasn't finished";
  const what = l.symbol && l.amount ? `${l.amount} ${l.symbol}` : l.symbol ? `Some ${l.symbol}` : "A balance the app can't read";
  return l.kind === 'private' ? `${what}, private on ${l.network}` : `${what} in your Gloam wallet on ${l.network}`;
}

/** Long enough for a slow node on every account on Solana, Starknet and Stellar; then the check says it couldn't read them. */
const CHAINS_WAIT_MS = 45_000;

/**
 * Settings, Delete account. Checks the account is empty (the networks above,
 * and the Solana, Starknet and Stellar accounts on this phone, read again once it opens),
 * asks once, then deletes it at Turnkey, removes its backup and this phone's
 * copy, and signs out.
 */
export function DeleteAccountTray({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const auth = useAuth();
  const s = useSession();
  const money = useMoney();
  const chains = useChains();
  const [step, setStep] = useState<Step>(auth.live ? 'checking' : 'confirm');
  // The balances on those chains count only once read after this.
  const [since, setSince] = useState(() => Date.now());
  const onChains = chainsLeft(chains, since);
  const [left, setLeft] = useState<Left[]>([]);
  const arriving = money.moves.filter((m) => m.state === 'arriving').length;

  const check = useCallback(async (): Promise<FundsCheck> => {
    if (!auth.live) return { kind: 'empty', backup: null };
    if (!auth.address || !auth.signMessage) return { kind: 'unread' };
    // The backup lists Solana accounts too: until it has been opened (or there is none), they can't all be counted.
    if ((money.status !== 'ready' && money.status !== 'nobackup') || onChains.kind !== 'read') return { kind: 'unread' };
    const r = await checkAccountFunds({ address: auth.address as `0x${string}`, sign: auth.signMessage, arriving, bringInOpen: bringInOpen(auth.address) });
    if (r.kind === 'unread') return r;
    const left = [...(r.kind === 'left' ? r.left : []), ...onChains.left];
    return left.length ? { kind: 'left', left } : r;
  }, [auth.live, auth.address, auth.signMessage, arriving, money.status, onChains]);

  const show = useCallback((r: FundsCheck) => {
    if (r.kind === 'left') {
      setLeft(r.left);
      setStep('left');
    } else setStep(r.kind === 'unread' ? 'unread' : 'confirm');
  }, []);

  const recheck = useCallback(() => {
    setSince(Date.now());
    setStep('checking');
    chains.refresh();
  }, [chains]);

  // Read those accounts again on open; the check runs once they have been read (or one failed).
  useEffect(() => {
    if (auth.live) chains.refresh();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const chainsDone = onChains.kind !== 'reading';
  useEffect(() => {
    if (!auth.live || step !== 'checking') return;
    if (!chainsDone) {
      const t = setTimeout(() => setStep('unread'), CHAINS_WAIT_MS);
      return () => clearTimeout(t);
    }
    let live = true;
    check().then((r) => live && show(r));
    return () => {
      live = false;
    };
    // Runs again for "Check again" (since) and when the chain reads finish, not on every render.
  }, [chainsDone, since, step]); // eslint-disable-line react-hooks/exhaustive-deps

  const deleteNow = async () => {
    if (s.prefs.faceId && !(await confirmWithBiometrics('Delete your Gloam account'))) return;
    setStep('deleting');
    // Read once more: money could have landed since the first check.
    const r = await check();
    if (r.kind !== 'empty') return show(r);
    const address = auth.address;
    if (auth.live) {
      if (!auth.deleteAccount) return setStep('failed');
      try {
        await auth.deleteAccount();
      } catch {
        return setStep('failed');
      }
      // The account is gone; its backup can't be opened any more, so failing to remove it is not a stop.
      if (r.backup) await deleteBackupOnServer(r.backup);
    }
    if (address) {
      await forgetAccount(
        address,
        {
          get: (k) => AsyncStorage.getItem(k),
          set: (k, v) => AsyncStorage.setItem(k, v),
          remove: (k) => AsyncStorage.removeItem(k),
          all: () => AsyncStorage.getAllKeys(),
        },
        () => keyStore.clear(),
      ).catch(() => undefined);
      await forgetPhone(address.toLowerCase());
      await passkeyKeys.clear(address);
      await walletKeys.clear(address).catch(() => undefined);
      await keptCodes.clear(address).catch(() => undefined);
      await keptSeeds.clear(address).catch(() => undefined);
      await forgetWallets(address).catch(() => undefined);
    }
    onClose();
    if (!auth.live) await auth.signOut().catch(() => undefined);
    s.signOut();
    router.replace('/welcome');
  };

  if (step === 'checking' || step === 'deleting') {
    return (
      <Tray title="Delete account" stepKey={step} onClose={onClose} locked={step === 'deleting'}>
        <View style={{ paddingTop: 18, paddingBottom: 8, alignItems: 'center', gap: 14 }}>
          <Orbit size={34} />
          <T size={15} tone="soft">
            {step === 'checking' ? "Checking what's left in your account" : 'Deleting your account'}
          </T>
        </View>
      </Tray>
    );
  }

  if (step === 'left') {
    return (
      <Tray title="Money left" stepKey="left" onClose={onClose}>
        <View style={{ paddingTop: 10, gap: 14 }}>
          <T size={14} tone="soft">
            Your account still holds money. Cash it out first, then come back to delete it.
          </T>
          <View style={{ backgroundColor: p.surface, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 6 }}>
            {left.map((l, i) => (
              <View key={i} style={{ paddingVertical: 11, borderTopWidth: i ? 1 : 0, borderTopColor: p.line }}>
                <T size={14}>{line(l)}</T>
              </View>
            ))}
          </View>
          <Button label="Check again" kind="secondary" onPress={recheck} />
        </View>
      </Tray>
    );
  }

  if (step === 'unread' || step === 'failed') {
    return (
      <Tray title="Delete account" stepKey={step} onClose={onClose}>
        <View style={{ paddingTop: 10, gap: 14 }}>
          <T size={14} tone="soft">
            {step === 'unread'
              ? "Couldn't check your account just now. Nothing was deleted. Check your connection and try again."
              : "Your account wasn't deleted. Try again in a moment."}
          </T>
          <Button label="Try again" kind="secondary" onPress={recheck} />
        </View>
      </Tray>
    );
  }

  return (
    <Tray title="Delete account" stepKey="confirm" onClose={onClose}>
      <View style={{ paddingTop: 10, gap: 12 }}>
        <T size={14}>{"This deletes your Gloam account and your wallet's keys for good. It can't be undone."}</T>
        <T size={14} tone="soft">
          {"Your sign-in, your backup and this phone's copy go with it. Payments sent to your @name or receive code after this can't be opened."}
        </T>
        <T size={14} tone="soft">
          {`${chainList(OPEN_CHAINS, 'or')} accounts this phone hasn't added, and money kept only in a browser on gloam.trade, go with it too, and this app can't see them. Cash them out there first.`}
        </T>
        <Press haptic="select" onPress={deleteNow} style={{ alignSelf: 'center', paddingVertical: 12 }}>
          <T size={15} weight="medium" tone="danger">
            Delete my account
          </T>
        </Press>
        <Button label="Keep my account" kind="secondary" onPress={onClose} />
      </View>
    </Tray>
  );
}
