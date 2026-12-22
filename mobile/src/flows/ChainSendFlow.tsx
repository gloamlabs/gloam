/**
 * Send or cash out from a Solana or Starknet private account on this phone.
 *
 * Amount and address, a review of exactly what goes where and what Gloam takes,
 * a slide to confirm, then the real result with its explorer link. Nothing here
 * says a payment went out until the network has it: a failure stays on the
 * review with its reason, and an answer lost after sending says to check the
 * balance before trying again, with no way to slide twice.
 *
 * What is sent comes from the chains engine (scripts/chains/entry.mjs), with
 * the same rules the review shows (src/money/chains/rules.ts): Solana's cash-out
 * fee as gloam.trade takes it, Starknet's relay fee from the relay itself.
 *
 * On Starknet a payment can also go as a claim link: a one-time private account
 * that whoever opens the link moves into their own. The link is written down
 * on this phone (sealed, ./moves) before anything is sent for it, so a closed
 * app never loses the money in it; it costs the amount and three of Gloam's
 * relay fees (the link's open, the payment into it, and the claimer's move).
 */
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useMemo, useState } from 'react';
import { Linking, TextInput, View } from 'react-native';

import { BIO_NAME } from '@/data/platform';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { LinkCopyShare } from '@/components/LinkCopyShare';
import { Skeleton } from '@/components/Loaders';
import { PasteButton } from '@/components/PasteButton';
import { PayReasonAsk } from '@/components/PayReasonAsk';
import { Press } from '@/components/Press';
import { Seal } from '@/components/Sealing';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { networkNamed } from '@/data/networks';
import { CHAIN_ASSETS, CHAIN_NETWORK, type ChainAsset } from '@/money/chains/assets';
import { useChains, type ChainAccount } from '@/money/chains/ChainsProvider';
import { chains as engine } from '@/money/chains';
import { linkPaid, linkUnsent, type ChainMoveRecord } from '@/money/chains/moves';
import { CASH_OUT_FEE_BPS, parseUnits, solanaAddressProblem, solanaCashOutSplit, starknetAddressProblem, unitsInput, unitsText } from '@/money/chains/rules';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

export type ChainSendMode = 'send' | 'cashout';

type Step = 'form' | 'review' | 'sending' | 'done' | 'unsure';
type Relay = { on: boolean; funded: boolean; fee: bigint | null };
type Result = {
  explorer: string | null;
  pending: boolean;
  firstPayment?: boolean;
  /** A claim link made: the link to share. */
  link?: string;
};

const short = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
/** When this phone saw a move land (called from the slide's handler, never while drawing). */
const landedAt = () => Date.now();
const percent = (bps: number) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : bps % 10 === 0 ? 1 : 2)}%`;

export function ChainSendFlow({ account, mode, onClose }: { account: ChainAccount; mode: ChainSendMode; onClose: () => void }) {
  const p = usePalette();
  const chains = useChains();
  const { prefs, hidden } = useSession();
  const net = CHAIN_NETWORK[account.chain];
  const solana = account.chain === 'solana';
  const held = useMemo(() => CHAIN_ASSETS[account.chain].filter((x) => (account.balances[x.id] ?? 0n) > 0n), [account]);
  const [assetId, setAssetId] = useState(held[0]?.id ?? CHAIN_ASSETS[account.chain][0].id);
  const asset: ChainAsset = CHAIN_ASSETS[account.chain].find((x) => x.id === assetId) ?? CHAIN_ASSETS[account.chain][0];
  const balance = account.balances[asset.id] ?? 0n;
  const [amount, setAmount] = useState('');
  const [to, setTo] = useState('');
  const [step, setStep] = useState<Step>('form');
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [firstPayment, setFirstPayment] = useState(false);
  const [denied, setDenied] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  // Send as a claim link instead of to an account.
  const [asLink, setAsLink] = useState(false);
  const linkable = mode === 'send';
  const link = linkable && asLink;

  // Starknet: Gloam's relay sends every move and takes its fee from the private balance.
  const [relay, setRelay] = useState<Relay | null>(null);
  useEffect(() => {
    if (solana) return;
    let live = true;
    chains
      .act(account.id, () => engine.starknet.relay(account.id), false)
      .then((r) => {
        if (!live) return;
        const raw = r.fees[asset.id];
        setRelay({
          on: r.on,
          funded: r.funded,
          fee: raw == null ? null : BigInt(raw),
        });
      })
      .catch(() => live && setRelay({ on: false, funded: false, fee: null }));
    return () => {
      live = false;
    };
    // the relay is read once per sheet; the asset list on Starknet is USDC only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.id, solana]);

  const fee = solana ? 0n : (relay?.fee ?? 0n);
  // A Starknet link pays three of Gloam's fees: its open, the payment into it, and the claimer's move. Solana's are free.
  const fees = link ? 3n * fee : fee;
  const spendable = balance > fees ? balance - fees : 0n;
  const value = parseUnits(amount, asset.decimals);
  const toText = to.trim();
  const addressProblem = toText ? (solana ? solanaAddressProblem(toText, account.address) : starknetAddressProblem(toText, account.address)) : null;
  const split = solana && mode === 'cashout' && value ? solanaCashOutSplit(value, toText) : null;

  const stop: string | null =
    !solana && !relay
      ? 'Checking Gloam’s relay'
      : !solana && (!relay?.on || !relay.funded || relay.fee === null)
        ? 'Paused for a moment. Try again shortly.'
        : !amount.trim()
          ? 'Enter an amount'
          : value === null || value === 0n
            ? 'Enter an amount'
            : value > spendable
              ? fees > 0n
                ? `More than you hold, with Gloam’s ${link ? 'fees' : 'fee'} of ${unitsText(fees, asset.decimals, asset.stable)} ${asset.symbol}`
                : 'More than you hold'
              : link
                ? null
                : !toText
                ? mode === 'send'
                  ? 'Enter a private account'
                  : 'Enter an address'
                : addressProblem;

  const toReview = async () => {
    if (stop || checking) {
      if (stop) setProblem(stop);
      return;
    }
    setProblem(null);
    if (!solana && mode === 'send' && !link) {
      // Whether they can be paid privately yet, before anything is proven.
      setChecking(true);
      try {
        const got = await chains.act(account.id, () => engine.starknet.payee(account.id, toText, asset.id), false);
        if (got.state === 'closed') {
          setProblem('That address has no private account on Starknet yet, so it can’t be paid privately.');
          return;
        }
        setFirstPayment(got.state === 'first');
      } catch (e) {
        setProblem(e instanceof Error ? e.message : String(e));
        return;
      } finally {
        setChecking(false);
      }
    }
    setStep('review');
  };

  const send = async () => {
    if (!value || stop) return;
    if (prefs.faceId && !(await confirmWithBiometrics(link ? 'Confirm the link' : mode === 'send' ? 'Confirm the payment' : 'Confirm the cash out'))) {
      setDenied((d) => d + 1);
      return;
    }
    setProblem(null);
    setStep('sending');
    if (link) return void (solana ? sendSolanaLink(value) : sendLink(value));
    try {
      let r: Result;
      let kept: ChainMoveRecord;
      const base = { v: 1 as const, chain: account.chain, kind: mode === 'send' ? ('out' as const) : ('cashout' as const), asset: asset.id, to: toText, usd: null };
      if (solana) {
        if (mode === 'send') {
          const got = await chains.act(account.id, () => engine.solana.pay(account.id, toText, asset.id, value));
          r = { explorer: got.explorer, pending: got.state !== 'landed' };
          kept = { ...base, tx: got.signature, amount: value.toString(), got: value.toString(), fee: '0', at: landedAt(), explorer: got.explorer, ...(r.pending ? { pending: { blockhash: got.blockhash } } : {}) };
        } else {
          const got = await chains.act(account.id, () => engine.solana.cashOut(account.id, toText, asset.id, value));
          r = { explorer: got.explorer, pending: got.state !== 'landed' };
          // What left the private balance: what reached the address, and the fee if it went out.
          const out = BigInt(got.out);
          const taken = BigInt(got.fee);
          kept = { ...base, tx: got.signature, amount: (out + taken).toString(), got: out.toString(), fee: taken.toString(), at: landedAt(), explorer: got.explorer, ...(r.pending ? { pending: { blockhash: got.blockhash } } : {}) };
        }
      } else {
        const got = await chains.act(account.id, () =>
          mode === 'send'
            ? engine.starknet.pay(account.id, toText, asset.id, value, relay?.fee ?? undefined)
            : engine.starknet.cashOut(account.id, toText, asset.id, value, relay?.fee ?? undefined),
        );
        r = {
          explorer: got.explorer,
          pending: false,
          firstPayment: got.firstPayment,
        };
        kept = { ...base, tx: got.txHash, amount: value.toString(), got: value.toString(), fee: BigInt(got.fee).toString(), at: landedAt(), explorer: got.explorer, ...(got.firstPayment ? { first: true } : {}) };
      }
      // Written down for Activity; a write that fails never turns a sent move into an error.
      await chains.remember(account.id, kept).catch(() => {});
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setResult(r);
      setStep('done');
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      const message = e instanceof Error ? e.message : String(e);
      setProblem(message);
      // An answer lost after the send: it may still land, so no second slide.
      setStep(/may still go through/i.test(message) ? 'unsure' : 'review');
    }
  };

  /**
   * A Starknet claim link: the engine hands the link over before anything is
   * sent, it is sealed away here, and only then is it paid. A link this phone
   * could not keep is never paid.
   */
  const sendLink = async (v: bigint) => {
    try {
      const started = await chains.act(account.id, () => engine.starknet.linkStart(account.id, v, relay?.fee ?? undefined), false);
      const kept: ChainMoveRecord = {
        v: 1,
        chain: 'starknet',
        tx: started.address,
        kind: 'link',
        asset: asset.id,
        amount: v.toString(),
        got: v.toString(),
        fee: (3n * fee).toString(),
        to: started.address,
        at: landedAt(),
        explorer: null,
        usd: null,
        link: started.url,
      };
      try {
        await chains.remember(account.id, kept);
      } catch {
        await engine.starknet.linkStop(started.pending).catch(() => {});
        throw new Error('This phone couldn’t keep the link, so nothing was sent.');
      }
      const made = await chains.act(account.id, () => engine.starknet.linkGo(account.id, started.pending));
      const paid = { tx: made.txHash, fee: (BigInt(made.cost) - v).toString(), explorer: made.explorer, at: landedAt() };
      await chains.edit(account.id, (l) => linkPaid(l, started.address, paid)).catch(() => {});
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setResult({ explorer: made.explorer, pending: false, link: made.url });
      setStep('done');
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      const message = e instanceof Error ? e.message : String(e);
      setProblem(message);
      setStep(/may still go through/i.test(message) ? 'unsure' : 'review');
    }
  };

  /** The same on Solana: made, sealed away here, then paid. One that surely never went out leaves the list again. */
  const sendSolanaLink = async (v: bigint) => {
    try {
      const made = await chains.act(account.id, () => engine.solana.linkStart(account.id, asset.id, v), false);
      const kept: ChainMoveRecord = {
        v: 1,
        chain: 'solana',
        tx: made.address,
        kind: 'link',
        asset: asset.id,
        amount: v.toString(),
        got: v.toString(),
        fee: '0',
        to: made.address,
        at: landedAt(),
        explorer: null,
        usd: null,
        link: made.url,
      };
      try {
        await chains.remember(account.id, kept);
      } catch {
        throw new Error('This phone couldn’t keep the link, so nothing was sent.');
      }
      const got = await chains.act(account.id, () => engine.solana.linkGo(account.id, made.url));
      if (got.state === 'not_sent') {
        await chains.edit(account.id, (l) => linkUnsent(l, made.address)).catch(() => {});
        throw new Error(got.message);
      }
      const pending = got.state !== 'landed';
      const paid = { tx: got.signature, fee: '0', explorer: got.explorer, at: landedAt(), ...(pending ? { pending: { blockhash: got.blockhash } } : {}) };
      await chains.edit(account.id, (l) => linkPaid(l, made.address, paid)).catch(() => {});
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setResult({ explorer: got.explorer, pending, link: made.url });
      setStep('done');
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      const message = e instanceof Error ? e.message : String(e);
      setProblem(message);
      setStep(/may still go through/i.test(message) ? 'unsure' : 'review');
    }
  };

  const logo = networkNamed(net).logo;
  const shown = value ? `${unitsText(value, asset.decimals, asset.stable)} ${asset.symbol}` : `0 ${asset.symbol}`;
  const title = mode === 'send' ? 'Send' : 'Cash out';

  if (step === 'done' && result) {
    return (
      <Tray bare stepKey="done" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 12 }}>
          <Seal done size={76} />
          <T size={14} tone="soft">
            {result.link && !result.pending ? 'Link ready' : result.pending ? 'Sent, confirming' : 'Sent'}
          </T>
          <T size={44} weight="light">
            {hidden ? '••••' : shown}
          </T>
          <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
            {result.link
              ? 'Anyone with the link can claim it. Take it back from its receipt while nobody has.'
              : mode === 'send'
                ? `To ${short(toText)}, privately`
                : split && split.fee > 0n
                  ? `To ${short(toText)}, after the fee`
                  : `To ${short(toText)}`}
          </T>
          {result.pending ? (
            <T size={13} tone="faint" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
              {net} hasn’t confirmed it yet. The balance updates when it does.
            </T>
          ) : null}
        </View>
        {mode === 'send' && !result.link && !result.pending ? <PayReasonAsk /> : null}
        <View style={{ marginTop: 20, gap: 10 }}>
          {result.link ? <LinkCopyShare link={result.link} /> : null}
          {result.explorer && !result.link ? <Button label="View on the explorer" kind="secondary" icon="external" onPress={() => void Linking.openURL(result.explorer!)} /> : null}
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  if (step === 'unsure') {
    return (
      <Tray bare stepKey="unsure" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 10 }}>
          <T size={20} weight="bold">
            Not confirmed yet
          </T>
          <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }} announce>
            {problem ?? 'It may still go through. Check the balance before sending again.'}
          </T>
        </View>
        <View style={{ marginTop: 20 }}>
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  if (step === 'review' || step === 'sending') {
    const rows: [string, string][] = [['Network', net]];
    if (link && solana) {
      rows.push(['They get', shown]);
      rows.push(['Fee', 'Free']);
    } else if (link) {
      rows.push(['They get', shown]);
      rows.push(['Fees', `${unitsText(fees, asset.decimals, asset.stable)} ${asset.symbol}`]);
      rows.push(['You pay', `${unitsText((value ?? 0n) + fees, asset.decimals, asset.stable)} ${asset.symbol}`]);
    } else if (mode === 'send') {
      rows.push(['Fee', fee > 0n ? `${unitsText(fee, asset.decimals, asset.stable)} ${asset.symbol}` : 'Free']);
    } else if (split) {
      rows.push(['Fee', split.fee > 0n ? `${unitsText(split.fee, asset.decimals, asset.stable)} ${asset.symbol} (${percent(CASH_OUT_FEE_BPS)})` : 'No fee']);
      rows.push(['They get', `${unitsText(split.out, asset.decimals, asset.stable)} ${asset.symbol}`]);
    } else {
      rows.push(['Fee', fee > 0n ? `${unitsText(fee, asset.decimals, asset.stable)} ${asset.symbol}` : 'No fee']);
      rows.push(['They get', shown]);
    }
    return (
      <Tray title="Review" stepKey="review" onClose={onClose} onBack={step === 'sending' ? undefined : () => setStep('form')} locked={step === 'sending'}>
        <View style={{ paddingTop: 22, alignItems: 'center' }}>
          <T size={44} weight="light">
            {shown}
          </T>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              marginTop: 8,
            }}>
            <Image source={logo} style={{ width: 20, height: 20, borderRadius: 10 }} />
            <T size={16} tone="soft">
              {link ? 'as a claim link' : `to ${short(toText)}`}
            </T>
          </View>
        </View>
        <View
          style={{
            marginTop: 22,
            borderRadius: 20,
            backgroundColor: p.surface,
            paddingHorizontal: 16,
          }}>
          {mode === 'cashout' ? (
            <View
              style={{
                paddingVertical: 12,
                gap: 5,
                borderBottomWidth: 1,
                borderBottomColor: p.line,
              }}>
              <T size={13} tone="soft">
                Destination address
              </T>
              <T size={14}>{toText}</T>
            </View>
          ) : null}
          {rows.map(([label, v], i) => (
            <Line key={label} label={label} value={v} last={i === rows.length - 1} />
          ))}
        </View>
        <T
          size={13}
          tone="soft"
          style={{
            textAlign: 'center',
            marginVertical: 16,
            paddingHorizontal: 12,
          }}>
          {link && solana
            ? 'Anyone with the link can claim it. Your private account and the link’s one-time account show on chain. The amount and token do not.'
            : link
            ? 'Anyone with the link can claim it. Paying it shows the link’s one-time account on chain, never yours.'
            : mode === 'cashout'
            ? solana
              ? 'Your private account, the address and the amount are public.'
              : 'The amount and address are public. Which private account it came from is not.'
            : solana
              ? 'Both private accounts show on chain. The amount and token do not.'
              : firstPayment
                ? 'A first payment to them shows their private account on chain. The amount does not.'
                : 'Only you and they can see this payment.'}
        </T>
        {problem ? (
          <T size={14} tone="danger" announce style={{ textAlign: 'center', marginBottom: 10 }}>
            {problem}
          </T>
        ) : denied > 0 ? (
          <T size={14} tone="danger" announce key={denied} style={{ textAlign: 'center', marginBottom: 10 }}>
            {`Not confirmed with ${BIO_NAME}. Slide again to try.`}
          </T>
        ) : null}
        <SlideToConfirm
          key={`${denied}-${problem ?? ''}`}
          label={link ? 'Slide to make the link' : mode === 'send' ? 'Slide to send' : 'Slide to cash out'}
          working={step === 'sending' ? (link ? 'Making the link' : mode === 'send' ? 'Sending privately' : 'Cashing out') : undefined}
          onDone={() => void send()}
        />
      </Tray>
    );
  }

  return (
    <Tray title={title} stepKey="form" onClose={onClose} locked={checking}>
      <View style={{ paddingTop: 6, gap: 16 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Image source={logo} style={{ width: 20, height: 20, borderRadius: 6 }} />
          <T size={14} tone="soft">
            From {net} · {short(account.address)}
          </T>
        </View>

        {held.length > 1 ? (
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            {held.map((x) => (
              <Press
                key={x.id}
                haptic="select"
                onPress={() => {
                  setAssetId(x.id);
                  setAmount('');
                  setProblem(null);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: x.id === asset.id }}
                style={{
                  paddingHorizontal: 14,
                  height: 36,
                  borderRadius: 18,
                  justifyContent: 'center',
                  backgroundColor: x.id === asset.id ? p.surface : 'transparent',
                  borderWidth: 1,
                  borderColor: x.id === asset.id ? p.surface : p.line,
                }}>
                <T size={14} weight={x.id === asset.id ? 'medium' : 'regular'}>
                  {x.symbol}
                </T>
              </Press>
            ))}
          </View>
        ) : null}

        <View style={{ alignItems: 'center', paddingVertical: 6 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
            <TextInput
              maxFontSizeMultiplier={1.2}
              value={amount}
              onChangeText={(v) => {
                setAmount(v.replace(',', '.'));
                setProblem(null);
              }}
              placeholder="0"
              placeholderTextColor={p.textFaint}
              keyboardType="decimal-pad"
              autoFocus
              accessibilityLabel={`Amount in ${asset.symbol}`}
              style={{
                fontFamily: font.light,
                fontSize: 44,
                color: p.text,
                minWidth: 40,
                textAlign: 'center',
              }}
            />
            <T size={20} tone="soft">
              {asset.symbol}
            </T>
          </View>
          <Press
            haptic="select"
            onPress={() => {
              setAmount(unitsInput(spendable, asset.decimals));
              setProblem(null);
            }}
            accessibilityRole="button"
            accessibilityLabel={`Use the most you can ${mode === 'send' ? 'send' : 'cash out'}`}
            style={{ marginTop: 6, paddingHorizontal: 12, paddingVertical: 6 }}>
            <T size={13} tone="soft">
              {hidden ? '•••• ' : `${unitsText(balance, asset.decimals, asset.stable)} ${asset.symbol} private · `}
              <T size={13} weight="medium">
                Max
              </T>
            </T>
          </Press>
        </View>

        {link ? null : (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            minHeight: 56,
            borderRadius: 16,
            backgroundColor: p.surface,
            paddingLeft: 16,
            paddingRight: 8,
            paddingVertical: 8,
          }}>
          <TextInput
            maxFontSizeMultiplier={1.4}
            value={to}
            onChangeText={(v) => {
              setTo(v);
              setProblem(null);
            }}
            placeholder={mode === 'send' ? `${net} private account` : `${net} address`}
            placeholderTextColor={p.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            importantForAutofill="no"
            spellCheck={false}
            accessibilityLabel={mode === 'send' ? `${net} private account to pay` : `${net} address to cash out to`}
            style={{
              flex: 1,
              fontFamily: font.regular,
              fontSize: 15,
              color: p.text,
            }}
          />
          {!to ? (
            <PasteButton
              onText={(t) => {
                setTo(t);
                setProblem(null);
              }}
            />
          ) : null}
        </View>
        )}
        {link ? null : toText && addressProblem ? (
          <T size={13} tone="danger" style={{ marginTop: -8, paddingHorizontal: 4 }}>
            {addressProblem}
          </T>
        ) : (
          <T size={13} tone="faint" style={{ marginTop: -8, paddingHorizontal: 4 }}>
            {mode === 'send'
              ? solana
                ? 'Another Gloam private account on Solana.'
                : 'Another Gloam private account on Starknet.'
              : solana
                ? 'Any Solana wallet address.'
                : 'Any Starknet address, not an Ethereum or Base one.'}
          </T>
        )}

        {linkable ? (
          <Press
            haptic="select"
            onPress={() => {
              setAsLink((x) => !x);
              setProblem(null);
            }}
            accessibilityRole="switch"
            accessibilityState={{ checked: asLink }}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 14,
              padding: 16,
              borderRadius: 20,
              backgroundColor: p.surface,
              borderWidth: 1.5,
              borderColor: asLink ? p.ink : 'transparent',
            }}>
            <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="link" size={20} color={p.text} />
            </View>
            <View style={{ flex: 1 }}>
              <T size={16} weight="medium">
                Send as a link
              </T>
              <T size={14} tone="soft">
                Anyone can claim it, no app needed
              </T>
            </View>
          </Press>
        ) : null}

        {!solana && !relay ? <Skeleton width="58%" height={13} radius={6} /> : null}
        {problem ? (
          <T size={14} tone="danger" announce>
            {problem}
          </T>
        ) : null}
        <Button label={checking ? 'Checking' : 'Review'} busy={checking} onPress={() => void toReview()} />
      </View>
    </Tray>
  );
}

function Line({ label, value, last }: { label: string; value: string; last?: boolean }) {
  const p = usePalette();
  return (
    <View
      style={{
        flexDirection: 'row',
        justifyContent: 'space-between',
        gap: 12,
        paddingVertical: 14,
        borderBottomWidth: last ? 0 : 1,
        borderBottomColor: p.line,
      }}>
      <T size={14} tone="soft">
        {label}
      </T>
      <T size={14} style={{ flexShrink: 1, textAlign: 'right' }}>
        {value}
      </T>
    </View>
  );
}
