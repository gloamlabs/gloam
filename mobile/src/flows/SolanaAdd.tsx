/**
 * Add privately on Solana: money that sits on the private account's own
 * address (sent there from any wallet or exchange) moved into its private
 * balance. The account deposits all of one coin and Gloam pays the fee, so
 * what arrived is what the balance gets. The deposit is public: the account,
 * the amount, and before it the wallet it came from. Safe to ask for twice,
 * since a deposit that landed leaves nothing there. Nothing moves until the
 * slide, and only with MONEY_SEND_LIVE on.
 */
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { View } from 'react-native';

import { EndPage } from '@/components/EndPage';
import { Explorer } from '@/components/Explorer';
import { Fact } from '@/components/Facts';
import { CheckedNotSent, NotConfirmed } from '@/components/NotConfirmed';
import { OthersSee } from '@/components/OthersSee';
import { CoinOn } from '@/components/Picks';
import { ReviewPage } from '@/components/ReviewPage';
import { SlideToConfirm } from '@/components/Slide';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { networkNamed } from '@/data/networks';
import { chains as engine } from '@/money/chains';
import { CHAIN_ASSETS, type ChainAsset } from '@/money/chains/assets';
import { toAdd } from '@/money/chains/beingAdded';
import { useChains, type ChainAccount } from '@/money/chains/ChainsProvider';
import { unitsText } from '@/money/chains/rules';
import { useFarBuys } from '@/money/FarBuyProvider';
import { tokenLogo } from '@/money/tokenLogo';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

type Step = 'review' | 'adding' | 'checked' | 'done' | 'unsure';

export function SolanaAdd({ account, onClose }: { account: ChainAccount; onClose: () => void }) {
  const p = usePalette();
  const chains = useChains();
  const { cameHome } = useFarBuys();
  const { prefs, hidden } = useSession();
  const here = toAdd(account);
  const [at, setAt] = useState(0);
  const asset: ChainAsset = here[at] ?? CHAIN_ASSETS.solana[1]!;
  const next = here.length > 1 ? here[(at + 1) % here.length] : undefined;
  const [step, setStep] = useState<Step>('review');
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);
  const [done, setDone] = useState<{ explorer: string; got: bigint } | null>(null);

  const waiting = (a: ChainAsset) => account.waiting?.[a.id] ?? 0n;
  const tokens = (u: bigint, a = asset) => `${unitsText(u, a.decimals, a.stable)} ${a.symbol}`;

  const add = async () => {
    if (prefs.faceId && !(await confirmWithBiometrics('Confirm the add'))) {
      setDenied((d) => d + 1);
      return;
    }
    setProblem(null);
    setDenied(0);
    if (!MONEY_SEND_LIVE) return setStep('checked');
    setStep('adding');
    try {
      const got = await chains.act(account.id, () => engine.solana.putBack(account.id, asset.id));
      if (got.state === 'none') {
        setProblem('Nothing is there any more. It may be private already, so check your balance.');
        return setStep('review');
      }
      if (got.state === 'pending') {
        setProblem("Solana hasn't said yet. If it went through, it shows in your private balance in a minute.");
        return setStep('unsure');
      }
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      const all = BigInt(got.amount);
      cameHome(account.id, asset.id, all);
      setDone({ explorer: got.explorer, got: all });
      setStep('done');
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      const message = e instanceof Error ? e.message : String(e);
      setProblem(message);
      setStep(/may still go through/i.test(message) ? 'unsure' : 'review');
    }
  };

  if (step === 'done' && done) {
    return (
      <EndPage front={<CoinOn logo={tokenLogo(asset.symbol)} badge={asset.id === 'sol' ? undefined : networkNamed('Solana').logo} size={92} on={p.bg} />} big title={hidden ? '••••' : tokens(done.got)} sub="Private now, in your balance on Solana" onClose={onClose}>
        <Explorer url={done.explorer} />
      </EndPage>
    );
  }
  if (step === 'checked') return <CheckedNotSent title="Not added" text="Sending is off in this build, so the money stays on your account." onClose={onClose} />;
  if (step === 'unsure') return <NotConfirmed text={problem} onClose={onClose} />;

  return (
    <ReviewPage
      onClose={onClose}
      locked={step === 'adding'}
      picture={<CoinOn logo={tokenLogo(asset.symbol)} badge={asset.id === 'sol' ? undefined : networkNamed('Solana').logo} size={52} on={p.bg} />}
      amount={tokens(waiting(asset))}
      sub="On Solana, into your private balance"
      problem={problem}
      denied={denied}
      action={<SlideToConfirm key={`${asset.id}-${denied}-${problem ?? ''}`} label="Slide to add" working={step === 'adding' ? 'Adding privately' : undefined} onDone={() => void add()} />}>
      <OthersSee front={`${tokens(waiting(asset))} from your account`} says="Your private account, the amount, and the wallet it came from." />
      <View>
        <Fact first label="Fee" value="Free" />
        {next ? (
          <Fact
            label="Also there"
            value={tokens(waiting(next), next)}
            hint="Shows that one instead"
            onPress={
              step === 'adding'
                ? undefined
                : () => {
                    setAt((i) => (i + 1) % here.length);
                    setProblem(null);
                  }
            }
          />
        ) : null}
      </View>
    </ReviewPage>
  );
}
