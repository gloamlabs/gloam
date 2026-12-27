/**
 * Taking back a claim link nobody has used, from its receipt: one look, one
 * slide, and the money is in the private balance again. Sending it happens only
 * with MONEY_SEND_LIVE on.
 *
 * A link from a Gloam vault is moved whole to a fresh note only this account
 * knows, so its proof is made first: the page comes up at once, its slider
 * locked while that runs. A link from an account of its own (Solana, Starknet,
 * Stellar) is claimed back into the account that made it, through Gloam's relay.
 */
import * as Haptics from 'expo-haptics';
import { useEffect, useState, type ReactNode } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { EndPage, FlatPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import { CheckedNotSent, NotConfirmed } from '@/components/NotConfirmed';
import { OthersSee } from '@/components/OthersSee';
import { ReviewPage } from '@/components/ReviewPage';
import { SlideToConfirm } from '@/components/Slide';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { chains as engine } from '@/money/chains';
import { CHAIN_ASSETS, CHAIN_NETWORK } from '@/money/chains/assets';
import { useChains } from '@/money/chains/ChainsProvider';
import type { ChainKey } from '@/money/chains/keys';
import { linkUsed, type ChainMoveRecord } from '@/money/chains/moves';
import { unitsText } from '@/money/chains/rules';
import { notConfirmed } from '@/money/landing';
import { useMoney } from '@/money/MoneyProvider';
import type { SecurePlan, SentLink } from '@/money/spend';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';

/** How the receipt shows this payment: its amount (or dots) and its picture. */
export type TakeLook = { amount: string; picture: ReactNode; front: ReactNode };
type Phase = 'checking' | 'ready' | 'taking' | 'stopped' | 'checked' | 'unsure' | 'done' | 'gone';
type Pages = { look: TakeLook; onClose: () => void; onBack: () => void };

const words = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Page({
  look,
  onClose,
  onBack,
  network,
  fee,
  others,
  phase,
  problem,
  tries,
  amount,
  onTake,
}: Pages & { network: string; fee: string; /** What a stranger gets from it (data/whatShows). */ others: { front?: string; says: string }; phase: Phase; problem: string | null; /** Goes up when it fails, so the slider comes back to the start. */ tries: number; /** What came back, once it has. */ amount?: string; onTake: () => void }) {
  const { prefs } = useSession();
  const [denied, setDenied] = useState(0);
  if (phase === 'done') return <EndPage front={look.front} big title={amount ?? look.amount} sub="Back in your private balance" onClose={onClose} />;
  if (phase === 'gone') return <FlatPage title={'Nothing to\ntake back'} sub={problem ?? undefined} onClose={onClose} />;
  if (phase === 'unsure') return <NotConfirmed text={problem} onClose={onClose} />;
  if (phase === 'checked') return <CheckedNotSent text="Sending is off in this build, so the link still holds the money." onClose={onClose} />;
  return (
    <ReviewPage
      title="Take it back"
      stepKey="take-back"
      onClose={onClose}
      onBack={onBack}
      locked={phase === 'taking'}
      picture={look.picture}
      amount={look.amount}
      sub="From a claim link nobody has used"
      problem={problem}
      denied={denied}
      action={
        phase === 'stopped' ? (
          <Button label="Back" kind="secondary" large onPress={onBack} />
        ) : (
          <SlideToConfirm
            key={`${denied}-${tries}`}
            label="Slide to take it back"
            sealing={phase === 'checking'}
            working={phase === 'taking' ? 'Taking it back' : undefined}
            onDone={async () => {
              if (prefs.faceId && !(await confirmWithBiometrics('Take back this link'))) {
                setDenied((d) => d + 1);
                return;
              }
              setDenied(0);
              onTake();
            }}
          />
        )
      }>
      <OthersSee front={others.front} says={others.says} />
      <View>
        <Fact first label="Goes to" value={`Your private balance on ${network}`} />
        <Fact label="Gloam fee" value={fee} />
        <Fact label="The link" value="Stops working" />
      </View>
    </ReviewPage>
  );
}

/** A link from a Gloam vault. */
export function VaultTakeBack({ link, ...page }: Pages & { link: SentLink }) {
  const { planTakeBack, claim } = useMoney();
  const [phase, setPhase] = useState<Phase>('checking');
  const [plan, setPlan] = useState<SecurePlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (phase !== 'checking' || !planTakeBack) return;
    let live = true;
    planTakeBack(link).then(
      (made) => {
        if (!live) return;
        setPlan(made);
        setProblem(made.dryRun.ok ? null : (made.dryRun.detail ?? `${link.net.name} says this wouldn't go through.`));
        setPhase(made.dryRun.ok ? 'ready' : 'stopped');
      },
      (e) => {
        if (!live) return;
        setProblem(words(e));
        setPhase('stopped');
      },
    );
    return () => {
      live = false;
    };
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (phase !== 'taking' || !plan || !claim) return;
    let live = true;
    claim(plan).then(
      () => {
        if (!live) return;
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setPhase('done');
      },
      (e) => {
        if (!live) return;
        setProblem(words(e));
        setTries((n) => n + 1);
        // It may be on its way back already: nothing to slide again.
        setPhase(notConfirmed(e) ? 'unsure' : 'ready');
      },
    );
    return () => {
      live = false;
    };
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Page
      {...page}
      network={link.net.name}
      fee="Free"
      others={{ says: 'That money moved. Not that it was you, or how much.' }}
      phase={phase}
      problem={problem}
      tries={tries}
      onTake={() => {
        setProblem(null);
        setPhase(MONEY_SEND_LIVE ? 'taking' : 'checked');
      }}
    />
  );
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

const OTHERS: Record<ChainKey, { front?: string; says: string }> = {
  solana: { front: 'Your private account', says: "Your private account and the link's one-time account. Not the coin or the amount." },
  starknet: { front: 'Your private account', says: 'Your private account. Not that the link was yours, or how much.' },
  stellar: { says: 'That a payment was made. Not that it was you, or how much.' },
};

const GONE = {
  used: 'Someone claimed it first. There is nothing left in it.',
  empty: 'Nothing has arrived in it yet.',
  gone: 'The money has left this link. If this took it back, it shows in your balance in a moment.',
} as const;

/** A link from an account of its own (Solana, Starknet, Stellar). */
export function ChainTakeBack({ chain, account, url, ...page }: Pages & { chain: ChainKey; account: string; url: string }) {
  const chains = useChains();
  const { hidden } = useSession();
  const [phase, setPhase] = useState<Phase>('ready');
  const [problem, setProblem] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [amount, setAmount] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (phase !== 'taking') return;
    let live = true;
    chains
      .act(account, () => takeBack(chain, account, url))
      .then(async (r) => {
        if (r.state === 'back') {
          await chains.edit(account, (l) => linkUsed(l, url, 'taken')).catch(() => {});
          for (const m of r.moved) {
            const back: ChainMoveRecord = { v: 1, chain, tx: m.tx, kind: 'claim', back: true, asset: m.asset, amount: m.amount, got: m.amount, fee: m.fee, to: 'link', at: Date.now(), explorer: m.explorer, usd: null };
            await chains.remember(account, back).catch(() => {});
          }
          if (!live) return;
          const [one] = r.moved;
          const asset = one && CHAIN_ASSETS[chain].find((x) => x.id === one.asset);
          // One coin came back: what it was, after any fee. Otherwise the amount the receipt has.
          if (one && asset && r.moved.length === 1 && !hidden) setAmount(`${unitsText(BigInt(one.amount), asset.decimals, asset.stable)} ${asset.symbol}`);
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setPhase('done');
          return;
        }
        if (r.state === 'used') await chains.edit(account, (l) => linkUsed(l, url, 'claimed')).catch(() => {});
        if (!live) return;
        setTries((n) => n + 1);
        if (r.state === 'too_small') {
          setProblem('There is less in it than Gloam’s fee to move it.');
          setPhase('stopped');
        } else {
          setProblem(GONE[r.state]);
          setPhase('gone');
        }
      })
      .catch((e) => {
        if (!live) return;
        // A second try is safe: a link can be claimed once.
        setTries((n) => n + 1);
        setProblem(words(e));
        setPhase('ready');
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  return (
    <Page
      {...page}
      network={CHAIN_NETWORK[chain]}
      // On Starknet the link was paid with the fee to move it in it.
      fee={chain === 'starknet' ? 'Paid when you made it' : 'Free'}
      others={OTHERS[chain]}
      phase={phase}
      problem={problem}
      tries={tries}
      amount={amount}
      onTake={() => {
        setProblem(null);
        setPhase(MONEY_SEND_LIVE ? 'taking' : 'checked');
      }}
    />
  );
}
