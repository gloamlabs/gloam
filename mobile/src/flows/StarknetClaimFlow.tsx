/**
 * Claiming a Starknet claim link (gloam.trade/c#sn=...) into the Starknet
 * private account open on this phone. The chains engine reads the link's
 * one-time account (what it holds, whether it was paid), opens a link locked
 * with a phrase (the phrase is used in the engine only and never kept), and
 * claims it: the link's account pays everything it holds into this account,
 * less Gloam's fee for the move, through Gloam's relay. Nothing moves until
 * the slide; sending happens only with MONEY_SEND_LIVE on.
 */
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';

import { Button } from '@/components/Button';
import { FreeInput } from '@/components/FreeInput';
import { Waiting } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { Seal } from '@/components/Sealing';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { networkNamed } from '@/data/networks';
import { BIO_NAME } from '@/data/platform';
import { chains as engine, type StarknetLinkRead } from '@/money/chains';
import { CHAIN_ASSETS } from '@/money/chains/assets';
import { useChains } from '@/money/chains/ChainsProvider';
import { unitsText } from '@/money/chains/rules';
import { tokenLogo } from '@/money/tokenLogo';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

type Step = 'reading' | 'phrase' | 'opening' | 'show' | 'claiming' | 'checked' | 'done';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const STARKNET_LOGO = networkNamed('Starknet').logo;

export function StarknetClaimFlow({ link: start, onClose, onBack }: { link: string; onClose: () => void; onBack?: () => void }) {
  const p = usePalette();
  const { prefs } = useSession();
  const chains = useChains();
  // The account it moves into: the first Starknet account open on this phone.
  const account = chains.accounts.find((a) => a.chain === 'starknet' && a.address) ?? null;
  const waitingForAccount = !account && chains.known > 0 && (chains.status === 'idle' || chains.status === 'reading');

  const [link, setLink] = useState(start);
  const [step, setStep] = useState<Step>('reading');
  const [read, setRead] = useState<StarknetLinkRead | null>(null);
  const [phrase, setPhrase] = useState('');
  const [fee, setFee] = useState<bigint | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);
  const [fails, setFails] = useState(0);
  const [claimed, setClaimed] = useState<{ amount: bigint; explorer: string } | null>(null);

  const asset = CHAIN_ASSETS.starknet.find((a) => a.id === (read?.asset ?? 'usdc')) ?? CHAIN_ASSETS.starknet[0];
  const tokens = (u: bigint) => `${unitsText(u, asset.decimals, asset.stable)} ${asset.symbol}`;

  // Read the link (again after it is opened with its phrase, or on Check again).
  useEffect(() => {
    if (step !== 'reading') return;
    let live = true;
    engine.starknet.readLink(link).then(
      (got) => {
        if (!live) return;
        setRead(got);
        setStep(got.locked ? 'phrase' : 'show');
      },
      (e) => {
        if (!live) return;
        setProblem(message(e));
        setRead(null);
        setStep('show');
      },
    );
    return () => {
      live = false;
    };
  }, [step, link]);

  // Gloam's relay fee for the move, read once the account is open here.
  useEffect(() => {
    if (!account) return;
    let live = true;
    chains
      .act(account.id, () => engine.starknet.relay(account.id), false)
      .then((r) => {
        if (!live) return;
        const raw = r.fees[asset.id];
        setFee(r.on && r.funded && raw != null ? BigInt(raw) : null);
      })
      .catch(() => live && setFee(null));
    return () => {
      live = false;
    };
    // once per account; Starknet lists USDC only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account?.id]);

  // Opening a locked link with its phrase (scrypt in the engine: a few seconds).
  useEffect(() => {
    if (step !== 'opening') return;
    let live = true;
    engine.starknet.unlockLink(link, phrase).then(
      (opened) => {
        if (!live) return;
        setPhrase('');
        setLink(opened);
        setStep('reading');
      },
      (e) => {
        if (!live) return;
        setProblem(message(e));
        setStep('phrase');
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  useEffect(() => {
    if (step !== 'claiming' || !account) return;
    let live = true;
    chains.act(account.id, () => engine.starknet.claimLink(account.id, link)).then(
      (r) => {
        if (!live) return;
        if (r.state === 'claimed') {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setClaimed({ amount: BigInt(r.amount), explorer: r.explorer });
          setStep('done');
          return;
        }
        setProblem(
          r.state === 'too_small'
            ? `There is less in this link than Gloam’s fee to move it (${tokens(BigInt(r.fee))}).`
            : r.open
              ? 'This link was already claimed or taken back, so there is nothing left in it.'
              : "This link hasn't been paid yet. Try again in a minute.",
        );
        setFails((n) => n + 1);
        setStep('show');
      },
      (e) => {
        if (!live) return;
        setProblem(message(e));
        setFails((n) => n + 1);
        setStep('show');
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const header = read ? (
    <View style={{ alignItems: 'center', paddingTop: 18, gap: 8 }}>
      <T size={40} weight="light">
        {tokens(BigInt(read.amount))}
      </T>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {tokenLogo(asset.symbol) ? <Image source={tokenLogo(asset.symbol)} style={{ width: 20, height: 20, borderRadius: 10 }} /> : null}
        <Image source={STARKNET_LOGO} style={{ width: 20, height: 20, borderRadius: 6 }} />
        <T size={14} tone="soft">
          On Starknet
        </T>
      </View>
    </View>
  ) : null;

  if (step === 'reading' || step === 'opening') {
    return (
      <Tray title="Claim a link" stepKey="reading" onClose={onClose} onBack={onBack} locked={step === 'opening'}>
        {header}
        <View style={{ paddingTop: 18 }}>
          <Waiting inline label={step === 'opening' ? 'Opening the link' : 'Checking the link'} />
        </View>
      </Tray>
    );
  }

  if (step === 'phrase') {
    const open = () => {
      if (!phrase.trim()) return;
      setProblem(null);
      setStep('opening');
    };
    return (
      <Tray title="Claim a link" stepKey="phrase" onClose={onClose} onBack={onBack}>
        {header}
        <View style={{ paddingTop: 18, gap: 14 }}>
          <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
            This link is locked with a phrase. Ask the person who sent it.
          </T>
          <View style={{ minHeight: 52, borderRadius: 16, backgroundColor: p.surface, paddingHorizontal: 16, justifyContent: 'center' }}>
            <FreeInput
              text={phrase}
              onChangeText={(v) => {
                setPhrase(v);
                setProblem(null);
              }}
              placeholder="Phrase"
              placeholderTextColor={p.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              returnKeyType="go"
              onSubmitEditing={open}
              accessibilityLabel="The link's phrase"
              style={{ fontFamily: font.regular, fontSize: 16, color: p.text, paddingVertical: 14 }}
            />
          </View>
          {problem ? (
            <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
              {problem}
            </T>
          ) : null}
          <Button label="Open the link" kind={phrase.trim() ? 'primary' : 'secondary'} onPress={open} />
        </View>
      </Tray>
    );
  }

  if (step === 'checked') {
    return (
      <Tray bare stepKey="checked" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 10 }}>
          <T size={20} weight="bold">
            Not sent
          </T>
          <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
            Sending is off in this build, so the link still holds the money.
          </T>
        </View>
        <View style={{ marginTop: 18 }}>
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  if (step === 'done' && claimed) {
    return (
      <Tray bare stepKey="done" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 12 }}>
          <Seal done size={76} />
          <T size={20} weight="bold">
            Claimed
          </T>
          <T size={14} tone="soft" style={{ textAlign: 'center' }}>
            {`${tokens(claimed.amount)} is in your private balance on Starknet.`}
          </T>
          <Press haptic="select" onPress={() => void Linking.openURL(claimed.explorer)} accessibilityRole="link" style={{ paddingVertical: 6, paddingHorizontal: 12 }}>
            <T size={13} tone="soft">
              View on Voyager
            </T>
          </Press>
        </View>
        <View style={{ marginTop: 12 }}>
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  // 'show' and 'claiming'
  const claiming = step === 'claiming';
  const unlocked = read && !read.locked ? read : null;
  const balance = unlocked ? BigInt(unlocked.balance) : 0n;
  const notPaid = unlocked !== null && balance === 0n && !unlocked.open;
  const empty = unlocked !== null && balance === 0n && unlocked.open;
  const tooSmall = unlocked !== null && balance > 0n && fee !== null && balance <= fee;
  const noAccount = !account && !waitingForAccount;
  const ready = unlocked !== null && balance > 0n && !tooSmall && account !== null && fee !== null;

  const line: { text: string; tone: 'soft' | 'danger' } | null = problem
    ? { text: problem, tone: 'danger' }
    : !read
      ? null
      : notPaid
        ? { text: "This link hasn't been paid yet. Try again in a minute.", tone: 'soft' }
        : empty
          ? { text: 'This link was already claimed or taken back, so there is nothing left in it.', tone: 'danger' }
          : noAccount
            ? { text: 'Add your Starknet account to this phone to claim it here, or open the link on gloam.trade.', tone: 'soft' }
            : tooSmall && fee !== null
              ? { text: `There is less in this link than Gloam’s fee to move it (${tokens(fee)}).`, tone: 'danger' }
              : denied > 0
                ? { text: `Not confirmed with ${BIO_NAME}. Slide again to try.`, tone: 'danger' }
                : ready
                  ? { text: `You get ${tokens(balance - fee!)}. Gloam’s fee is ${tokens(fee!)}.`, tone: 'soft' }
                  : null;

  return (
    <Tray title="Claim a link" stepKey="show" onClose={onClose} onBack={claiming ? undefined : onBack} locked={claiming}>
      {header}
      {line ? (
        <T size={line.tone === 'danger' ? 14 : 13} tone={line.tone} announce={line.tone === 'danger'} style={{ textAlign: 'center', marginTop: 14, paddingHorizontal: 12 }}>
          {line.text}
        </T>
      ) : null}
      <View style={{ marginTop: 20 }}>
        {!read || notPaid ? (
          <Button
            label={read ? 'Check again' : 'Try again'}
            kind="secondary"
            onPress={() => {
              setProblem(null);
              setStep('reading');
            }}
          />
        ) : empty || noAccount || tooSmall ? (
          <Button label="Done" kind="secondary" onPress={onClose} />
        ) : (
          <SlideToConfirm
            key={`${denied}-${fails}`}
            label="Slide to claim"
            sealing={!ready}
            working={claiming ? 'Claiming privately' : undefined}
            onDone={async () => {
              if (!ready) return;
              if (prefs.faceId && !(await confirmWithBiometrics('Confirm this claim'))) {
                setDenied((d) => d + 1);
                return;
              }
              setProblem(null);
              setDenied(0);
              setStep(MONEY_SEND_LIVE ? 'claiming' : 'checked');
            }}
          />
        )}
      </View>
    </Tray>
  );
}
