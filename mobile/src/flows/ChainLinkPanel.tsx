/**
 * On the receipt of a Starknet claim link this phone made: the link again,
 * whether anyone claimed it (read from the link's one-time account now), and
 * taking it back while nobody has. Taking back is a claim into the account
 * that made it, through Gloam's relay, less Gloam's fee for the move; sending
 * it happens only with MONEY_SEND_LIVE on.
 */
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { LinkCopyShare } from '@/components/LinkCopyShare';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { BIO_NAME } from '@/data/platform';
import { chains as engine } from '@/money/chains';
import { CHAIN_ASSETS } from '@/money/chains/assets';
import { useChains } from '@/money/chains/ChainsProvider';
import { linkUsed, type ChainMoveRecord } from '@/money/chains/moves';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

type State = 'reading' | 'waiting' | 'unpaid' | 'claimed' | 'taken' | 'unknown';
type Step = 'idle' | 'confirm' | 'taking' | 'checked' | 'done';

const STATE_TEXT: Record<State, string> = {
  reading: 'Checking',
  waiting: 'Not used yet',
  unpaid: 'Nothing in it yet',
  claimed: 'Used',
  taken: 'You took it back',
  unknown: 'Status unknown',
};

export function ChainLinkPanel({ link, onBusy }: { link: { url: string; account: string; paid: boolean; used?: 'claimed' | 'taken' }; onBusy?: (busy: boolean) => void }) {
  const p = usePalette();
  const { prefs } = useSession();
  const chains = useChains();
  const [state, setState] = useState<State>(link.used ?? 'reading');
  const [step, setStep] = useState<Step>('idle');
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);
  const [fails, setFails] = useState(0);

  // What the link's account holds now. Used is written down only once the payment into it was seen to land.
  useEffect(() => {
    if (link.used) return;
    let live = true;
    engine.starknet.readLink(link.url).then(
      (r) => {
        if (!live || r.locked) return;
        if (BigInt(r.balance) > 0n) return setState('waiting');
        if (r.open && link.paid) {
          setState('claimed');
          void chains.edit(link.account, (l) => linkUsed(l, link.url, 'claimed')).catch(() => {});
          return;
        }
        setState('unpaid');
      },
      () => live && setState('unknown'),
    );
    return () => {
      live = false;
    };
    // once per receipt
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link.url]);

  useEffect(() => {
    if (step !== 'taking') return;
    let live = true;
    chains
      .act(link.account, () => engine.starknet.claimLink(link.account, link.url))
      .then(async (r) => {
        if (!live) return;
        if (r.state === 'claimed') {
          const back: ChainMoveRecord = { v: 1, chain: 'starknet', tx: r.txHash, kind: 'claim', back: true, asset: CHAIN_ASSETS.starknet[0].id, amount: r.amount, got: r.amount, fee: r.fee, to: 'link', at: Date.now(), explorer: r.explorer, usd: null };
          await chains.edit(link.account, (l) => linkUsed(l, link.url, 'taken')).catch(() => {});
          await chains.remember(link.account, back).catch(() => {});
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setState('taken');
          setStep('done');
          return;
        }
        setFails((n) => n + 1);
        setStep('idle');
        if (r.state === 'too_small') setProblem('There is less in it than Gloam’s fee to move it.');
        else {
          setState(r.open ? 'claimed' : 'unpaid');
          setProblem(r.open ? 'Someone claimed it first. There is nothing left in it.' : 'Nothing has arrived in it yet.');
        }
      })
      .catch((e) => {
        if (!live) return;
        setFails((n) => n + 1);
        setStep('idle');
        setProblem(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const busy = step === 'taking';
  // The receipt stays shut while it works: closed midway, the result would be lost and a second try could follow.
  useEffect(() => onBusy?.(busy), [busy]); // eslint-disable-line react-hooks/exhaustive-deps

  if (step === 'done') {
    return (
      <T size={14} tone="seal" style={{ textAlign: 'center', marginTop: 16 }}>
        {"It's back in your private balance. The link holds nothing now."}
      </T>
    );
  }
  if (state === 'taken') return null;
  const open = state === 'waiting';

  return (
    <View style={{ marginTop: 16, gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Icon name="link" size={16} color={p.textSoft} />
        <T size={13} tone="soft" style={{ flex: 1 }}>
          Claim link
        </T>
        <T size={12} weight="medium" tone={open ? 'seal' : 'soft'}>
          {STATE_TEXT[state]}
        </T>
      </View>
      {open || state === 'unknown' ? <LinkCopyShare link={link.url} /> : null}
      {problem ? (
        <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
          {problem}
        </T>
      ) : denied > 0 ? (
        <T size={14} tone="danger" announce key={denied} style={{ textAlign: 'center' }}>
          {`Not confirmed with ${BIO_NAME}. Slide again to try.`}
        </T>
      ) : null}
      {open && (step === 'confirm' || step === 'taking') ? (
        <SlideToConfirm
          key={`${denied}-${fails}`}
          label="Slide to take it back"
          working={step === 'taking' ? 'Taking it back privately' : undefined}
          onDone={async () => {
            if (prefs.faceId && !(await confirmWithBiometrics('Take back this link'))) {
              setDenied((d) => d + 1);
              return;
            }
            setProblem(null);
            setStep(MONEY_SEND_LIVE ? 'taking' : 'checked');
          }}
        />
      ) : step === 'checked' ? (
        <T size={14} tone="soft" style={{ textAlign: 'center' }}>
          Sending is off in this build, so the link still holds the money.
        </T>
      ) : open ? (
        <Button
          label="Take back"
          kind="secondary"
          icon="back"
          onPress={() => {
            setProblem(null);
            setStep('confirm');
          }}
        />
      ) : null}
    </View>
  );
}
