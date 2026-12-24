/**
 * Claiming a Solana, Starknet or Stellar claim link (gloam.trade/c#sol=...,
 * c#sn=... or c#xlm=...) into that network's private account on this phone. What it was made
 * for is written in the link, so that shows at once, with the same status line
 * as every other claim link (components/ClaimHead). The chains engine reads the link's one-time account (what it holds, whether it was
 * paid), opens a link locked with a phrase (the phrase is used in the engine
 * only and never kept), and claims it: the link's account pays what it holds
 * into this account, through Gloam's relay. Free on Solana and Stellar; on
 * Starknet less Gloam's fee for the move. Nothing moves until the slide; sending happens
 * only with MONEY_SEND_LIVE on.
 */
import * as Haptics from 'expo-haptics';
import { useEffect, useMemo, useState } from 'react';
import { Linking, View } from 'react-native';

import { Button } from '@/components/Button';
import { ClaimHead } from '@/components/ClaimHead';
import { FreeInput } from '@/components/FreeInput';
import { Press } from '@/components/Press';
import { Seal } from '@/components/Sealing';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import type { ClaimShown } from '@/data/claimCopy';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { BIO_NAME } from '@/data/platform';
import { chains as engine } from '@/money/chains';
import { CHAIN_ASSETS, CHAIN_NETWORK, type ChainAsset } from '@/money/chains/assets';
import { claimLinkHead } from '@/money/chains/claimLinks';
import type { ChainMoveRecord } from '@/money/chains/moves';
import { useChains } from '@/money/chains/ChainsProvider';
import type { ChainKey } from '@/money/chains/keys';
import { unitsText } from '@/money/chains/rules';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

type Step = 'reading' | 'phrase' | 'opening' | 'show' | 'claiming' | 'checked' | 'done';
// reading, show and claiming are one screen: only its status line and its button change.

/** A link as the screen needs it, whichever network: locked, or what its one-time account holds now. */
type LinkInfo = {
  asset: ChainAsset;
  /** What the sender made it for (base units). */
  amount: bigint;
  locked: boolean;
  /** What it holds now of its token (null while locked). */
  holds: bigint | null;
  /** ready: money waits in it. empty: nothing has arrived. claimed: it held money and holds none now. */
  state: 'ready' | 'empty' | 'claimed' | null;
  /** Starknet: the link's one-time account (null while locked, on Solana, where the claim says it, and on Stellar, where nothing shows it). */
  from: string | null;
};
type Claimed = { amount: bigint; explorer: string | null };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function assetFor(chain: ChainKey, id: string | null): ChainAsset {
  return CHAIN_ASSETS[chain].find((a) => a.id === id) ?? CHAIN_ASSETS[chain][0]!;
}

async function readLink(chain: ChainKey, link: string, account?: string): Promise<LinkInfo> {
  if (chain === 'stellar') {
    const r = await engine.stellar.readLink(link, account);
    const asset = assetFor('stellar', r.asset);
    if (r.locked) return { asset, amount: BigInt(r.amount), locked: true, holds: null, state: null, from: null };
    const holds = BigInt(r.holds);
    return { asset, amount: BigInt(r.amount), locked: false, holds, state: holds > 0n ? 'ready' : r.used ? 'claimed' : 'empty', from: null };
  }
  if (chain === 'solana') {
    const r = await engine.solana.readLink(link);
    const asset = assetFor('solana', r.asset);
    if (r.locked) return { asset, amount: BigInt(r.amount), locked: true, holds: null, state: null, from: null };
    const any = Object.values(r.unspent).some((v) => BigInt(v) > 0n);
    return { asset, amount: BigInt(r.amount), locked: false, holds: BigInt(r.unspent[asset.id] ?? '0'), state: any ? 'ready' : r.notes > 0 ? 'claimed' : 'empty', from: null };
  }
  const r = await engine.starknet.readLink(link);
  const asset = assetFor('starknet', r.asset);
  if (r.locked) return { asset, amount: BigInt(r.amount), locked: true, holds: null, state: null, from: null };
  const holds = BigInt(r.balance);
  return { asset, amount: BigInt(r.amount), locked: false, holds, state: holds > 0n ? 'ready' : r.open ? 'claimed' : 'empty', from: r.address };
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
  // What the link says it was made for, there before its account is read. A locked one asks for its phrase first.
  const head = useMemo(() => claimLinkHead(link), [link]);
  const [step, setStep] = useState<Step>(head?.locked ? 'phrase' : 'reading');
  const [info, setInfo] = useState<LinkInfo | null>(null);
  const [phrase, setPhrase] = useState('');
  // Gloam's fee for the move: none on Solana or Stellar; on Starknet the relay's (null while it reads, or when it is paused).
  const [fee, setFee] = useState<bigint | null>(chain === 'starknet' ? null : 0n);
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);
  const [fails, setFails] = useState(0);
  const [claimed, setClaimed] = useState<Claimed | null>(null);

  const asset = info?.asset ?? assetFor(chain, head?.asset ?? null);
  const made = info?.amount ?? head?.amount ?? null;
  const tokens = (u: bigint) => `${unitsText(u, asset.decimals, asset.stable)} ${asset.symbol}`;

  // Read the link (again after it is opened with its phrase, or on Check again).
  useEffect(() => {
    if (step !== 'reading') return;
    let live = true;
    // On Stellar the open account has already read most of the vault, so the link is read with it.
    const by = chain === 'stellar' ? account?.id : undefined;
    (by ? chains.act(by, () => readLink(chain, link, by), false) : readLink(chain, link)).then(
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
    // read when it opens and on Check again, not each time the balances are read
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
    engine[chain].unlockLink(link, phrase).then(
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
    // The link's account turned out to hold nothing: the status line says which way.
    const nothing = (state: 'empty' | 'claimed') => {
      setInfo((i) => (i ? { ...i, state } : i));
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
        if (r.state === 'gone') return refused('The money has left this link. If this claim sent it, it shows in your balance in a moment.');
        return nothing(r.state === 'empty' ? 'empty' : 'claimed');
      }
      if (chain === 'stellar') {
        const r = await chains.act(account.id, () => engine.stellar.claimLink(account.id, link));
        if (!live) return;
        if (r.state === 'claimed') {
          // Landed without its transaction being known: the account's own history shows it.
          await keep(r.moved.flatMap((m) => (m.txHash ? [{ tx: m.txHash, asset: asset.id, got: BigInt(m.amount), fee: 0n, explorer: m.explorer }] : [])), 'link');
          return done({ amount: r.moved.reduce((s, m) => s + BigInt(m.amount), 0n), explorer: r.moved[0]?.explorer ?? null });
        }
        if (r.state === 'gone') return refused('The money has left this link. If this claim sent it, it shows in your balance in a moment.');
        return nothing(r.state === 'empty' ? 'empty' : 'claimed');
      }
      const r = await chains.act(account.id, () => engine.starknet.claimLink(account.id, link));
      if (!live) return;
      if (r.state === 'claimed') {
        await keep([{ tx: r.txHash, asset: asset.id, got: BigInt(r.amount), fee: BigInt(r.fee), explorer: r.explorer }], info?.from ?? 'link');
        return done({ amount: BigInt(r.amount), explorer: r.explorer });
      }
      if (r.state === 'too_small') return refused(`There is less in this link than Gloam’s fee to move it (${tokens(BigInt(r.fee))}).`);
      nothing(r.open ? 'claimed' : 'empty');
    };
    run().catch((e) => live && refused(message(e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const shown: ClaimShown = step === 'reading' ? 'checking' : step === 'phrase' || step === 'opening' ? 'locked' : (info?.state ?? 'unknown');
  const holds = info?.holds ?? 0n;
  const tooSmall = info?.state === 'ready' && fee !== null && fee > 0n && holds <= fee;
  const gets = info?.state === 'ready' && fee !== null && !tooSmall ? holds - fee : null;
  // The amount in a link is only what its maker wrote. Once its account is read, what really comes out of it.
  const comes = gets !== null && gets > 0n ? gets : made;
  const header = <ClaimHead state={shown} payment={comes === null ? null : { amount: tokens(comes), symbol: asset.symbol, network: net }} />;

  if (step === 'phrase' || step === 'opening') {
    const opening = step === 'opening';
    const open = () => {
      if (!phrase.trim() || opening) return;
      setProblem(null);
      setStep('opening');
    };
    return (
      <Tray title="Claim a link" stepKey="phrase" onClose={onClose} onBack={opening ? undefined : onBack} locked={opening}>
        {header}
        <View style={{ paddingTop: 18, gap: 14 }}>
          <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
            Ask the person who sent it for the phrase.
          </T>
          <View style={{ minHeight: 52, borderRadius: 16, backgroundColor: p.surface, paddingHorizontal: 16, justifyContent: 'center' }}>
            <FreeInput
              text={phrase}
              editable={!opening}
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
          <Button label={opening ? 'Opening' : 'Open the link'} busy={opening} kind={phrase.trim() ? 'primary' : 'secondary'} onPress={open} />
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

  // 'reading', 'show' and 'claiming'
  const claiming = step === 'claiming';
  const reading = step === 'reading';
  const nothing = !reading && (info?.state === 'claimed' || info?.state === 'empty');
  const noAccount = !account && !waitingForAccount;
  const ready = !reading && gets !== null && account !== null;

  // Under a link with nothing in it the status line already says why.
  const line: { text: string; tone: 'soft' | 'danger' } | null = nothing
    ? null
    : problem
      ? { text: problem, tone: 'danger' }
      : noAccount
        ? { text: `Add your ${net} account to this phone to claim it here, or open the link on gloam.trade.`, tone: 'soft' }
        : reading || !info
          ? null
          : tooSmall && fee !== null
            ? { text: `There is less in this link than Gloam’s fee to move it (${tokens(fee)}).`, tone: 'danger' }
            : denied > 0
              ? { text: `Not confirmed with ${BIO_NAME}. Slide again to try.`, tone: 'danger' }
              : gets !== null
                ? { text: fee ? `After Gloam’s fee of ${tokens(fee)}.` : 'Free. It moves into your private balance.', tone: 'soft' }
                : null;
  const again = () => {
    setProblem(null);
    setStep('reading');
  };

  return (
    <Tray title="Claim a link" stepKey="show" onClose={onClose} onBack={claiming ? undefined : onBack} locked={claiming}>
      {header}
      {line ? (
        <T size={line.tone === 'danger' ? 14 : 13} tone={line.tone} announce={line.tone === 'danger'} style={{ textAlign: 'center', marginTop: 14, paddingHorizontal: 12 }}>
          {line.text}
        </T>
      ) : null}
      <View style={{ marginTop: 20 }}>
        {!reading && (!info || info.state === 'empty') ? (
          <Button label={info ? 'Check again' : 'Try again'} kind="secondary" onPress={again} />
        ) : nothing || noAccount || tooSmall ? (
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
