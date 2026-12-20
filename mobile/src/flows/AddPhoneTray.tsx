import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { AppState, Linking, View } from 'react-native';

import { useAuth } from '@/auth/Auth';
import { Button } from '@/components/Button';
import { Waiting } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { SuccessMark } from '@/components/Sealing';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { AddPhoneError, addLink, checkAdd, finishAdd, pendingAdd, refuseAdd, startAdd, type Arrived, type PendingAdd } from '@/money/addPhone';
import { useChains } from '@/money/chains/ChainsProvider';
import { useMoney } from '@/money/MoneyProvider';
import { pendingAddStore } from '@/money/walletKeyStore';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';

type Step = 'start' | 'waiting' | 'confirm' | 'joining' | 'done';

const spaced = (code: string) => `${code.slice(0, 4)} ${code.slice(4)}`;
const shortTag = (t: string) => `${t.slice(0, 14)}…${t.slice(-6)}`;
const shortWallet = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const CHAIN_NAME = { solana: 'Solana', starknet: 'Starknet' } as const;

/** "Your Solana and Starknet private accounts came too.", or null when none came. */
function cameToo(chains: readonly ('solana' | 'starknet')[]): string | null {
  const names = [...new Set(chains)].map((c) => CHAIN_NAME[c]);
  if (!names.length) return null;
  return `Your ${names.join(' and ')} private account${names.length > 1 ? 's' : ''} came too.`;
}

/**
 * "Add this phone": brings the wallet from gloam.trade, where its backup key
 * lives (a passkey, usually), onto this phone, once. The browser sends the keys
 * after the person types the code shown here; this phone checks them against
 * the backup and keeps them. From then on the phone opens the same wallet by
 * itself, with no browser (money/addPhone, lib/addPhoneProtocol).
 */
export function AddPhoneTray({ onClose }: { onClose: () => void }) {
  const auth = useAuth();
  const money = useMoney();
  const chainAccounts = useChains();
  const { prefs } = useSession();
  const owner = auth.address?.toLowerCase() ?? '';
  const [step, setStep] = useState<Step>('start');
  const [pending, setPending] = useState<PendingAdd | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  // sent from a browser on another wallet: held here until the person says it is theirs
  const [arrived, setArrived] = useState<Arrived | null>(null);
  // the Solana and Starknet accounts that came with the wallet, for the done screen
  const [brought, setBrought] = useState<('solana' | 'starknet')[]>([]);
  const live = useRef(true);
  const store = useRef(pendingAdd(pendingAddStore(owner)));

  useEffect(() => {
    live.current = true;
    store.current = pendingAdd(pendingAddStore(owner));
    if (!owner) return;
    // a request made before a switch to the browser, or a restart
    void store.current.resume(owner).then((p) => {
      if (p && live.current) {
        setPending(p);
        setStep('waiting');
      } else p?.secret.fill(0);
    }).catch(() => {});
    return () => {
      live.current = false;
    };
  }, [owner]);

  // the latest joinWallet, without restarting the wait on every balance change
  const join = useRef(money.joinWallet);
  useEffect(() => {
    join.current = money.joinWallet;
  }, [money.joinWallet]);
  const keepSeeds = useRef(chainAccounts.addSeeds);
  useEffect(() => {
    keepSeeds.current = chainAccounts.addSeeds;
  }, [chainAccounts.addSeeds]);
  /** Keeps the accounts that came with the wallet. One that can't be kept still opens from its backup code. */
  const keepChains = async (got: Arrived) => {
    if (!got.chains.length) return;
    try {
      await keepSeeds.current(got.chains);
      if (live.current) setBrought(got.chains.map((c) => c.chain));
    } catch {
      /* the wallet itself is kept; these stay on gloam.trade */
    }
  };

  useEffect(() => {
    if (step !== 'waiting' || !pending) return;
    let active = true;
    let checking = false;
    const fail = async (message: string) => {
      await store.current.clear().catch(() => {});
      await refuseAdd(pending);
      if (!active) return;
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      setPending(null);
      setError(message);
      setStep('start');
    };
    const check = async () => {
      const joinWallet = join.current;
      if (!active || checking || !joinWallet) return;
      checking = true;
      let got: Arrived | null;
      try {
        got = await checkAdd(pending);
      } catch (e) {
        if (!active) return;
        if (e instanceof AddPhoneError) await fail(e.message);
        else setError("Couldn't reach gloam.trade. Still waiting.");
        return;
      } finally {
        checking = false;
      }
      if (!got || !active) return;
      if (got.other) {
        setArrived(got);
        setStep('confirm');
        return;
      }
      // Moving to 'joining' ends this wait (its cleanup turns `active` off), so the join
      // reports to the tray for as long as the tray is open, not for as long as the wait runs.
      setError(null);
      setStep('joining');
      try {
        await joinWallet(got.joined);
        await keepChains(got);
        await finishAdd(pending);
        await store.current.clear().catch(() => {});
        pending.secret.fill(0);
        if (!live.current) return;
        setPending(null);
        setStep('done');
      } catch (e) {
        if (!live.current) return;
        // the keys are fine and still in the mailbox: waiting again checks again
        setError(e instanceof Error ? e.message : "Couldn't open the wallet. Trying again.");
        setStep('waiting');
      }
    };
    const first = setTimeout(() => void check(), 0);
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void check();
    }, 3000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void check();
    });
    return () => {
      active = false;
      clearTimeout(first);
      clearInterval(timer);
      sub.remove();
    };
  }, [step, pending]);

  const begin = async () => {
    if (busy || !auth.signMessage || !owner) return;
    setBusy(true);
    setError(null);
    try {
      if (prefs.faceId && !(await confirmWithBiometrics('Add this phone'))) return;
      const p = await startAdd(owner, auth.signMessage);
      try {
        await store.current.save(p);
      } catch {
        p.secret.fill(0);
        setError('Unlock this phone and try again.');
        return;
      }
      if (!live.current) return;
      setPending(p);
      setStep('waiting');
    } catch {
      setError("Couldn't start. Check you're signed in and try again.");
    } finally {
      setBusy(false);
    }
  };

  /** Keeps a wallet sent from another wallet's browser, once the person said it is theirs. */
  const keep = async () => {
    if (!arrived || !pending || busy) return;
    const joinWallet = join.current;
    if (!joinWallet) return;
    setBusy(true);
    setError(null);
    setStep('joining');
    try {
      await joinWallet(arrived.joined);
      await keepChains(arrived);
      await finishAdd(pending);
      await store.current.clear().catch(() => {});
      pending.secret.fill(0);
      if (!live.current) return;
      setArrived(null);
      setPending(null);
      setStep('done');
    } catch (e) {
      if (!live.current) return;
      setStep('confirm');
      setError(e instanceof Error ? e.message : "Couldn't open the wallet. Try again.");
    } finally {
      setBusy(false);
    }
  };

  /** Not theirs: the browser is told, and nothing on this phone changes. */
  const turnDown = async () => {
    if (pending) {
      await refuseAdd(pending);
      pending.secret.fill(0);
      await store.current.clear().catch(() => {});
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    setArrived(null);
    setPending(null);
    setError('Turned down. Nothing changed on this phone.');
    setStep('start');
  };

  const cancel = async () => {
    if (pending) {
      pending.secret.fill(0);
      await store.current.clear().catch(() => {});
    }
    setPending(null);
    setError(null);
    setStep('start');
  };

  if (step === 'joining') {
    return (
      <Tray title="" stepKey="joining" onClose={onClose} locked>
        <Waiting
          label="Opening your wallet"
          slowNote="Taking a while. Closing this won't stop it."
          action={{ label: 'Close', onPress: onClose }}
        />
      </Tray>
    );
  }

  if (step === 'confirm' && arrived) {
    return (
      <Tray title="Is this your wallet?" stepKey="confirm" onClose={onClose}>
        <View style={{ paddingTop: 10, gap: 14 }}>
          <T size={15} tone="soft">
            {arrived.from
              ? `Sent from gloam.trade, signed in with ${shortWallet(arrived.from)}.`
              : 'Sent from gloam.trade, signed in with another wallet.'}
          </T>
          <T size={15} tone="soft">
            This phone will use that wallet&apos;s private balance and history from now on. Only keep it if you just sent it yourself.
          </T>
          {error ? (
            <T size={14} accessibilityRole="alert">
              {error}
            </T>
          ) : null}
          <Button label="Keep this wallet" busy={busy} onPress={keep} />
          <Button kind="secondary" label="Not mine" onPress={turnDown} />
        </View>
      </Tray>
    );
  }

  if (step === 'done') {
    return (
      <Tray bare stepKey="done" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingVertical: 22, gap: 16 }}>
          <SuccessMark haptic />
          <View style={{ alignItems: 'center', gap: 4 }}>
            <T size={20} weight="bold">
              This phone has your wallet
            </T>
            <T size={14} tone="soft" style={{ textAlign: 'center' }}>
              {/* the address the app now shows, in the form gloam.trade prints it (money/receiveAddress), once the wallet has opened */}
              {money.joined && money.receiveTag ? `Same balance and address as gloam.trade: ${shortTag(money.receiveTag)}` : 'Same balance and history as gloam.trade.'}
            </T>
            {cameToo(brought) && (
              <T size={14} tone="soft" style={{ textAlign: 'center' }}>
                {cameToo(brought)}
              </T>
            )}
          </View>
        </View>
        <Button label="Done" onPress={onClose} />
      </Tray>
    );
  }

  if (step === 'waiting' && pending) {
    const link = addLink(pending);
    return (
      <Tray title="Add this phone" stepKey="waiting" onClose={onClose}>
        <View style={{ paddingTop: 10, gap: 16 }}>
          <T size={15} tone="soft">
            Open the link where you use Gloam on the web and type this code. Any wallet you use there works.
          </T>
          <View style={{ alignItems: 'center', paddingVertical: 8 }}>
            <T size={36} weight="bold" style={{ letterSpacing: 4, fontVariant: ['tabular-nums'] }} accessibilityLabel={`Code ${pending.code.split('').join(' ')}`}>
              {spaced(pending.code)}
            </T>
          </View>
          {error ? (
            <T size={14} accessibilityRole="alert">
              {error}
            </T>
          ) : null}
          <Button label="Open gloam.trade on this phone" onPress={() => void Linking.openURL(link).catch(() => setError("Couldn't open your browser."))} />
          <Button
            kind="secondary"
            label={copied ? 'Link copied' : 'Copy link for a computer'}
            onPress={async () => {
              await Clipboard.setStringAsync(link);
              setCopied(true);
              setTimeout(() => live.current && setCopied(false), 2500);
            }}
          />
          <Press haptic="select" onPress={cancel} style={{ alignSelf: 'center', paddingVertical: 10 }}>
            <T size={14} tone="soft">Cancel</T>
          </Press>
        </View>
      </Tray>
    );
  }

  return (
    <Tray title="Add this phone" stepKey="start" onClose={onClose}>
      <View style={{ paddingTop: 10, gap: 14 }}>
        <T size={15} tone="soft">
          {money.joined
            ? 'This phone already has your wallet. Adding it again brings the Solana and Starknet accounts open on gloam.trade.'
            : 'Bring your wallet from gloam.trade. This phone gets the same private balance, address and history, and works on its own after this.'}
        </T>
        <T size={14} tone="soft">
          You confirm once on the web with a code. Your backup must be on there.
        </T>
        {error ? (
          <T size={14} accessibilityRole="alert">
            {error}
          </T>
        ) : null}
        <Button label="Get a code" busy={busy} onPress={begin} />
      </View>
    </Tray>
  );
}
