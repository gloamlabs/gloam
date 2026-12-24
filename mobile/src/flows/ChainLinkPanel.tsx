/**
 * On the receipt of a claim link this phone made from a Solana, Starknet or Stellar account: the link again,
 * whether anyone claimed it (read from the link's one-time account now), and
 * taking it back while nobody has. Taking back is a claim into the account
 * that made it, through Gloam's relay (less Gloam's fee for the move on
 * Starknet, free on the others); sending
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
import { claimLinkIn } from '@/money/chains/claimLinks';
import type { ChainKey } from '@/money/chains/keys';
import { linkUsed, type ChainMoveRecord } from '@/money/chains/moves';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

type State = 'reading' | 'waiting' | 'unpaid' | 'claimed' | 'taken' | 'unknown';
type Step = 'idle' | 'confirm' | 'taking' | 'checked' | 'done';

type Held = 'locked' | 'waiting' | 'used' | 'empty';

/** What the link's one-time account holds, read now. */
async function heldIn(chain: ChainKey, url: string, account: string): Promise<Held> {
  if (chain === 'stellar') {
    const r = await engine.stellar.readLink(url, account);
    if (r.locked) return 'locked';
    return BigInt(r.holds) > 0n ? 'waiting' : r.used ? 'used' : 'empty';
  }
  if (chain === 'solana') {
    const r = await engine.solana.readLink(url);
    if (r.locked) return 'locked';
    if (Object.values(r.unspent).some((v) => BigInt(v) > 0n)) return 'waiting';
    return r.notes > 0 ? 'used' : 'empty';
  }
  const r = await engine.starknet.readLink(url);
  if (r.locked) return 'locked';
  return BigInt(r.balance) > 0n ? 'waiting' : r.open ? 'used' : 'empty';
}

type Back =
  | { state: 'back'; moved: { tx: string; asset: string; amount: string; fee: string; explorer: string | null }[] }
  | { state: 'too_small' | 'used' | 'empty' | 'gone' };

/** The link claimed into the account that made it. */
async function takeBack(chain: ChainKey, account: string, url: string): Promise<Back> {
  if (chain === 'stellar') {
    const r = await engine.stellar.claimLink(account, url);
    if (r.state !== 'claimed') return { state: r.state };
    // Landed without its transaction being known: the account's own history shows it.
    return { state: 'back', moved: r.moved.flatMap((m) => (m.txHash ? [{ tx: m.txHash, asset: CHAIN_ASSETS.stellar[0].id, amount: m.amount, fee: '0', explorer: m.explorer }] : [])) };
  }
  if (chain === 'solana') {
    const r = await engine.solana.claimLink(account, url);
    if (r.state !== 'claimed') return { state: r.state };
    return { state: 'back', moved: r.moved.map((m) => ({ tx: m.signature, asset: m.asset, amount: m.amount, fee: '0', explorer: m.explorer ?? null })) };
  }
  const r = await engine.starknet.claimLink(account, url);
  if (r.state === 'claimed') return { state: 'back', moved: [{ tx: r.txHash, asset: CHAIN_ASSETS.starknet[0].id, amount: r.amount, fee: r.fee, explorer: r.explorer }] };
  return { state: r.state === 'too_small' ? 'too_small' : r.open ? 'used' : 'empty' };
}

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
  const chain = claimLinkIn(link.url)?.chain ?? 'starknet';
  const [state, setState] = useState<State>(link.used ?? 'reading');
  const [step, setStep] = useState<Step>('idle');
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);
  const [fails, setFails] = useState(0);

  // What the link's account holds now. Used is written down only once the payment into it was seen to land.
  useEffect(() => {
    if (link.used) return;
    let live = true;
    (chain === 'stellar' ? chains.act(link.account, () => heldIn(chain, link.url, link.account), false) : heldIn(chain, link.url, link.account)).then(
      (held) => {
        if (!live || held === 'locked') return;
        if (held === 'waiting') return setState('waiting');
        // A link's account that ever held money was paid; a Starknet one can be open before its payment lands.
        if (held === 'used' && (chain !== 'starknet' || link.paid)) {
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
      .act(link.account, () => takeBack(chain, link.account, link.url))
      .then(async (r) => {
        if (!live) return;
        if (r.state === 'back') {
          await chains.edit(link.account, (l) => linkUsed(l, link.url, 'taken')).catch(() => {});
          for (const m of r.moved) {
            const back: ChainMoveRecord = { v: 1, chain, tx: m.tx, kind: 'claim', back: true, asset: m.asset, amount: m.amount, got: m.amount, fee: m.fee, to: 'link', at: Date.now(), explorer: m.explorer, usd: null };
            await chains.remember(link.account, back).catch(() => {});
          }
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setState('taken');
          setStep('done');
          return;
        }
        setFails((n) => n + 1);
        setStep('idle');
        if (r.state === 'too_small') setProblem('There is less in it than Gloam’s fee to move it.');
        else if (r.state === 'gone') {
          setState('unknown');
          setProblem('The money has left this link. If this took it back, it shows in your balance in a moment.');
        } else {
          setState(r.state === 'used' ? 'claimed' : 'unpaid');
          setProblem(r.state === 'used' ? 'Someone claimed it first. There is nothing left in it.' : 'Nothing has arrived in it yet.');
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
