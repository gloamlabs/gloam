/**
 * A proof of funds with real money on (web Prove > Funds): that this account held
 * at least an amount of one coin on one network, for one named reader, for a set
 * time. Made on this phone and shared as a gloam.trade/verify link anyone can check
 * without an account. It never shows the balance, the notes or who.
 */
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { Share, TextInput, View } from 'react-native';
import { formatUnits, parseUnits } from 'viem';

import { Button } from '@/components/Button';
import { EndIcon, EndPage } from '@/components/EndPage';
import { Lead } from '@/components/Lead';
import { SkeletonRows, Waiting } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { Segmented } from '@/components/Segmented';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { networkNamed } from '@/data/networks';
import { useMoney } from '@/money/MoneyProvider';
import type { FundsProofOut } from '@/money/proofs';
import type { Pot } from '@/money/spend';
import { tokenLogo } from '@/money/tokenLogo';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

type Days = '1' | '7' | '30';

/** A token amount, two decimals, cut down; dust shows as <0.01. */
function two(v: bigint, decimals: number): string {
  if (v > 0n && v * 100n < 10n ** BigInt(decimals)) return '<0.01';
  const [whole, frac = ''] = formatUnits(v, decimals).split('.');
  const cut = frac.slice(0, 2).replace(/0+$/, '');
  return cut ? `${whole}.${cut}` : whole;
}

export function ProveFundsFlow({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const { pots: readPots, proveFunds } = useMoney();
  const { hidden } = useSession();
  const [pots, setPots] = useState<Pot[] | null>(null);
  const [at, setAt] = useState(0);
  const [typed, setTyped] = useState('');
  const [label, setLabel] = useState('');
  const [days, setDays] = useState<Days>('7');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [made, setMade] = useState<FundsProofOut | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!readPots) return;
    let live = true;
    readPots().then(
      (list) => live && setPots(list.filter((x) => x.totalWei > 0n)),
      () => live && setPots([]),
    );
    return () => {
      live = false;
    };
  }, [readPots]);

  const pot = pots?.[at] ?? null;

  if (made) {
    const share = made.url ?? made.text;
    return (
      <EndPage
        stepKey="made"
        front={<EndIcon name="check" />}
        title="Proof ready"
        sub={`For ${made.verifier}. Anyone with it can check it at gloam.trade/verify.${made.url ? '' : ' It is too long for a link: copy it and paste it there.'}`}
        onClose={onClose}
        footer={
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button
                label={copied ? 'Copied' : 'Copy'}
                kind="secondary"
                large
                flex
                onPress={async () => {
                  await Clipboard.setStringAsync(share);
                  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                  setCopied(true);
                }}
              />
              <Button label="Share" large flex onPress={() => Share.share({ message: share }).catch(() => {})} />
            </View>
            <Button label="Done" kind="quiet" onPress={onClose} />
          </View>
        }
      />
    );
  }

  if (!pots || !pot) {
    return (
      <Tray page title="Prove your balance" stepKey="loading" onClose={onClose}>
        {!pots ? (
          <View style={{ paddingTop: 24 }}>
            <SkeletonRows count={3} />
          </View>
        ) : (
          <Lead title={'Nothing private\nto prove yet'} sub="Add money, then come back." />
        )}
      </Tray>
    );
  }

  const logo = tokenLogo(pot.token.symbol);
  const amount = (() => {
    try {
      // A comma-decimal phone (DE, FR, BR) types "12,5": one comma and no dot is the decimal point; otherwise commas group thousands.
      const t = /^\d*,\d*$/.test(typed) ? typed.replace(',', '.') : typed.replace(/,/g, '');
      return t ? parseUnits(t, pot.token.decimals) : 0n;
    } catch {
      return -1n;
    }
  })();

  const make = async () => {
    if (!proveFunds) return;
    if (amount <= 0n) {
      setProblem('Enter the amount to prove.');
      return;
    }
    if (!label.trim()) {
      setProblem('Say who this proof is for.');
      return;
    }
    setProblem(null);
    setBusy(true);
    try {
      const expiresAt = Math.floor(Date.now() / 1000) + Number(days) * 24 * 3600;
      const out = await proveFunds({ chainId: pot.net.chainId, symbol: pot.token.symbol, thresholdWei: amount, verifier: label, expiresAt });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setMade(out);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Tray
      page
      title="Prove your balance"
      stepKey="form"
      onClose={onClose}
      locked={busy}
      footer={
        <View style={{ gap: 12 }}>
          {problem ? (
            <T size={14} tone="danger" announce>
              {problem}
            </T>
          ) : null}
          {busy ? <Waiting inline label="Making the proof on this phone" /> : <Button label="Make the proof" large kind={amount > 0n && label.trim() ? 'primary' : 'secondary'} onPress={make} />}
        </View>
      }>
      <Lead title={'You have at least\nthis much'} sub="They learn that, the date and the network. Not your balance, or anything else." />
      <View style={{ gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Press
            haptic="select"
            disabled={pots.length < 2 || busy}
            onPress={() => setAt((i) => (i + 1) % pots.length)}
            accessibilityLabel={`${pot.token.symbol} on ${pot.net.name}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 4, paddingRight: 10, height: 56, borderRadius: 18, backgroundColor: p.surface }}>
            <View>
              {logo ? <Image source={logo} style={{ width: 26, height: 26, borderRadius: 13 }} /> : <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: p.line }} />}
              <Image source={networkNamed(pot.net.name).logo} style={{ position: 'absolute', right: -3, bottom: -3, width: 12, height: 12, borderRadius: 4, borderWidth: 1, borderColor: p.surface }} />
            </View>
            <T size={14} weight="medium">
              {pot.token.symbol}
            </T>
          </Press>
          <View style={{ flex: 1, height: 56, borderRadius: 18, backgroundColor: p.surface, justifyContent: 'center', paddingHorizontal: 16 }}>
            <TextInput
              maxFontSizeMultiplier={1.5}
              value={typed}
              editable={!busy}
              onChangeText={(v) => {
                setTyped(v.replace(/[^0-9.,]/g, ''));
                setProblem(null);
              }}
              placeholder="At least"
              placeholderTextColor={p.textFaint}
              keyboardType="decimal-pad"
              style={{ fontFamily: font.regular, fontSize: 16, color: p.text }}
            />
          </View>
        </View>
        <T size={13} tone="soft">
          {hidden ? `On ${pot.net.name}` : `Up to ${two(pot.totalWei, pot.token.decimals)} ${pot.token.symbol} on ${pot.net.name}`}
        </T>
        <View style={{ height: 56, borderRadius: 18, backgroundColor: p.surface, justifyContent: 'center', paddingHorizontal: 16 }}>
          <TextInput
            maxFontSizeMultiplier={1.5}
            value={label}
            editable={!busy}
            onChangeText={(v) => {
              setLabel(v);
              setProblem(null);
            }}
            placeholder="Who is this for? e.g. Acme Bank"
            placeholderTextColor={p.textFaint}
            maxLength={64}
            returnKeyType="done"
            onSubmitEditing={() => void make()}
            style={{ fontFamily: font.regular, fontSize: 16, color: p.text }}
          />
        </View>
        <T size={13} tone="soft" style={{ marginBottom: -4 }}>
          Valid for
        </T>
        <Segmented<Days>
          value={days}
          onChange={setDays}
          options={[
            { value: '1', label: '1 day' },
            { value: '7', label: '7 days' },
            { value: '30', label: '30 days' },
          ]}
        />
        <T size={13} tone="soft">
          A snapshot, not a live balance.
        </T>
      </View>
    </Tray>
  );
}
