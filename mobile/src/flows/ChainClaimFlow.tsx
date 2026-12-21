/**
 * Claiming a Solana or Starknet claim link (gloam.trade/c#sol=... or
 * c#sn=...) into that network's private account on this phone. The chains
 * engine reads the link's one-time account (what it holds, whether it was
 * paid), opens a link locked with a phrase (the phrase is used in the engine
 * only and never kept), and claims it: the link's account pays what it holds
 * into this account, through Gloam's relay. Free on Solana; on Starknet less
 * Gloam's fee for the move. Nothing moves until the slide; sending happens
 * only with MONEY_SEND_LIVE on.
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
import { chains as engine } from '@/money/chains';
import { CHAIN_ASSETS, CHAIN_NETWORK, type ChainAsset } from '@/money/chains/assets';
import type { ChainMoveRecord } from '@/money/chains/moves';
import { useChains } from '@/money/chains/ChainsProvider';
import type { ChainKey } from '@/money/chains/keys';
import { unitsText } from '@/money/chains/rules';
import { tokenLogo } from '@/money/tokenLogo';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

type Step = 'reading' | 'phrase' | 'opening' | 'show' | 'claiming' | 'checked' | 'done';

/** A link as the screen needs it, whichever network: locked, or what its one-time account holds now. */
type LinkInfo = {
  asset: ChainAsset;
  /** What the sender made it for (base units). */
  amount: bigint;
  locked: boolean;
  /** What it holds now of its token (null while locked). */
  holds: bigint | null;
  /** ready: money waits in it. unpaid: nothing has arrived. used: it held money and holds none now. */
  state: 'ready' | 'unpaid' | 'used' | null;
  /** Starknet: the link's one-time account (null while locked, and on Solana, where the claim says it). */
  from: string | null;
};
type Claimed = { amount: bigint; explorer: string | null };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const NOT_PAID = "Nothing has arrived in this link yet. If it was just sent, check again in a minute.";
const USED = 'This link was already claimed or taken back, so there is nothing left in it.';

function assetFor(chain: ChainKey, id: string | null): ChainAsset {
  return CHAIN_ASSETS[chain].find((a) => a.id === id) ?? CHAIN_ASSETS[chain][0]!;
}

async function readLink(chain: ChainKey, link: string): Promise<LinkInfo> {
  if (chain === 'solana') {
    const r = await engine.solana.readLink(link);
    const asset = assetFor('solana', r.asset);
    if (r.locked) return { asset, amount: BigInt(r.amount), locked: true, holds: null, state: null, from: null };
    const any = Object.values(r.unspent).some((v) => BigInt(v) > 0n);
    return { asset, amount: BigInt(r.amount), locked: false, holds: BigInt(r.unspent[asset.id] ?? '0'), state: any ? 'ready' : r.notes > 0 ? 'used' : 'unpaid', from: null };
  }
  const r = await engine.starknet.readLink(link);
  const asset = assetFor('starknet', r.asset);
  if (r.locked) return { asset, amount: BigInt(r.amount), locked: true, holds: null, state: null, from: null };
  const holds = BigInt(r.balance);
  return { asset, amount: BigInt(r.amount), locked: false, holds, state: holds > 0n ? 'ready' : r.open ? 'used' : 'unpaid', from: r.address };
}

export function ChainClaimFlow({ chain, link: start, onClose, onBack }: { chain: ChainKey; link: string; onClose: () => void; onBack?: () => void }) {
  const p = usePalette();
  const { prefs } = useSession();
  const chains = useChains();
  const net = CHAIN_NETWORK[chain];
  // The account it moves into: the first account on this network open on this phone.
  const account = chains.accounts.find((a) => a.chain === chain && a.address) ?? null;
  const waitingForAccount = !account && chains.known > 0 && (chains.status === 'idle' || chains.status === 'reading');

  const [link, setLink] = useState(start);
  const [step, setStep] = useState<Step>('reading');
  const [info, setInfo] = useState<LinkInfo | null>(null);
  const [phrase, setPhrase] = useState('');
  // Gloam's fee for the move: none on Solana; on Starknet the relay's (null while it reads, or when it is paused).
  const [fee, setFee] = useState<bigint | null>(chain === 'solana' ? 0n : null);
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);
  const [fails, setFails] = useState(0);
  const [claimed, setClaimed] = useState<Claimed | null>(null);

  const asset = info?.asset ?? CHAIN_ASSETS[chain][0]!;
  const tokens = (u: bigint) => `${unitsText(u, asset.decimals, asset.stable)} ${asset.symbol}`;

  // Read the link (again after it is opened with its phrase, or on Check again).
  useEffect(() => {
    if (step !== 'reading') return;
    let live = true;
    readLink(chain, link).then(
      (got) => {
        if (!live) return;
        setInfo(got);
        setStep(got.locked ? 'phrase' : 'show');
      },
      (e) => {
        if (!live) return;
        setProblem(message(e));
        setStep('show');
      },
    );
    return () => {
      live = false;
    };
  }, [step, link, chain]);

  // Starknet: Gloam's relay fee for the move, read once the account is open here.
  useEffect(() => {
    if (chain !== 'starknet' || !account) return;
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
  }, [account?.id, chain]);

  // Opening a locked link with its phrase (scrypt in the engine: a few seconds).
  useEffect(() => {
    if (step !== 'opening') return;
    let live = true;
    (chain === 'solana' ? engine.solana.unlockLink(link, phrase) : engine.starknet.unlockLink(link, phrase)).then(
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
    // Written down for Activity ("Claimed a link"); a write that fails never turns a claim into an error.
    const keep = (rows: { tx: string; asset: string; got: bigint; fee: bigint; explorer: string | null }[], from: string) =>
      Promise.all(
        rows.map((x) => {
          const r: ChainMoveRecord = { v: 1, chain, tx: x.tx, kind: 'claim', asset: x.asset, amount: x.got.toString(), got: x.got.toString(), fee: x.fee.toString(), to: from, at: Date.now(), explorer: x.explorer, usd: null };
          return chains.remember(account.id, r).catch(() => {});
        }),
      );
    const done = (c: Claimed) => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setClaimed(c);
      setStep('done');
    };
    const refused = (why: string) => {
      setProblem(why);
      setFails((n) => n + 1);
      setStep('show');
    };
    const run = async () => {
      if (chain === 'solana') {
        const r = await chains.act(account.id, () => engine.solana.claimLink(account.id, link));
        if (!live) return;
        if (r.state === 'claimed') {
          await keep(r.moved.map((m) => ({ tx: m.signature, asset: m.asset, got: BigInt(m.amount), fee: 0n, explorer: m.explorer ?? null })), r.from);
          const mine = r.moved.find((m) => m.asset === asset.id) ?? r.moved[0]!;
          return done({ amount: BigInt(mine.amount), explorer: mine.explorer ?? null });
        }
        return refused(
          r.state === 'empty' ? NOT_PAID : r.state === 'gone' ? 'The money has left this link. If this claim sent it, it shows in your balance in a moment.' : USED,
        );
      }
      const r = await chains.act(account.id, () => engine.starknet.claimLink(account.id, link));
      if (!live) return;
      if (r.state === 'claimed') {
        await keep([{ tx: r.txHash, asset: asset.id, got: BigInt(r.amount), fee: BigInt(r.fee), explorer: r.explorer }], info?.from ?? 'link');
        return done({ amount: BigInt(r.amount), explorer: r.explorer });
      }
      refused(r.state === 'too_small' ? `There is less in this link than Gloam’s fee to move it (${tokens(BigInt(r.fee))}).` : r.open ? USED : NOT_PAID);
    };
    run().catch((e) => live && refused(message(e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const logo = tokenLogo(asset.symbol);
  const header = info ? (
    <View style={{ alignItems: 'center', paddingTop: 18, gap: 8 }}>
      <T size={40} weight="light">
        {tokens(info.amount)}
      </T>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {logo ? <Image source={logo} style={{ width: 20, height: 20, borderRadius: 10 }} /> : null}
        <Image source={networkNamed(net).logo} style={{ width: 20, height: 20, borderRadius: 6 }} />
        <T size={14} tone="soft">
          {`On ${net}`}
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
    const explorer = claimed.explorer;
    return (
      <Tray bare stepKey="done" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 12 }}>
          <Seal done size={76} />
          <T size={20} weight="bold">
            Claimed
          </T>
          <T size={14} tone="soft" style={{ textAlign: 'center' }}>
            {`${tokens(claimed.amount)} is in your private balance on ${net}.`}
          </T>
          {explorer ? (
            <Press haptic="select" onPress={() => void Linking.openURL(explorer)} accessibilityRole="link" style={{ paddingVertical: 6, paddingHorizontal: 12 }}>
              <T size={13} tone="soft">
                View the transaction
              </T>
            </Press>
          ) : null}
        </View>
        <View style={{ marginTop: 12 }}>
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  // 'show' and 'claiming'
  const claiming = step === 'claiming';
  const holds = info?.holds ?? 0n;
  const noAccount = !account && !waitingForAccount;
  const tooSmall = info?.state === 'ready' && fee !== null && fee > 0n && holds <= fee;
  const gets = info?.state === 'ready' && fee !== null && !tooSmall ? holds - fee : null;
  const ready = gets !== null && account !== null;

  const line: { text: string; tone: 'soft' | 'danger' } | null = problem
    ? { text: problem, tone: 'danger' }
    : !info
      ? null
      : info.state === 'unpaid'
        ? { text: NOT_PAID, tone: 'soft' }
        : info.state === 'used'
          ? { text: USED, tone: 'danger' }
          : noAccount
            ? { text: `Add your ${net} account to this phone to claim it here, or open the link on gloam.trade.`, tone: 'soft' }
            : tooSmall && fee !== null
              ? { text: `There is less in this link than Gloam’s fee to move it (${tokens(fee)}).`, tone: 'danger' }
              : denied > 0
                ? { text: `Not confirmed with ${BIO_NAME}. Slide again to try.`, tone: 'danger' }
                : gets !== null
                  ? { text: fee ? `You get ${tokens(gets)}. Gloam’s fee is ${tokens(fee)}.` : `Free. ${tokens(gets)} moves into your private balance.`, tone: 'soft' }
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
        {!info || info.state === 'unpaid' ? (
          <Button
            label={info ? 'Check again' : 'Try again'}
            kind="secondary"
            onPress={() => {
              setProblem(null);
              setStep('reading');
            }}
          />
        ) : info.state === 'used' || noAccount || tooSmall ? (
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
