/**
 * Claiming a @name with real money on (web Names card, lib/nameClaimRun): paid
 * from a private GLOAM balance on Robinhood Chain through the Gloam relay, so
 * nobody can see which wallet bought it. The name pays this account's Gloam
 * address; the wallet holds it.
 *
 * The check follows the name as it is typed (free, not blocked, the price for the
 * years). With too little private GLOAM it offers a swap into GLOAM. "Next" proves
 * the claim on this phone and dry-runs the registrar's call before the review.
 * Sending happens only with MONEY_SEND_LIVE on.
 */
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { formatUnits } from 'viem';

import { Button } from '@/components/Button';
import { FreeInput } from '@/components/FreeInput';
import { Icon } from '@/components/Icon';
import { KnobSeal } from '@/components/Loaders';
import { EndPage, FlatPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import { OthersSee } from '@/components/OthersSee';
import { ReviewPage } from '@/components/ReviewPage';
import { Segmented } from '@/components/Segmented';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { CheckedNotSent, NotConfirmed } from '@/components/NotConfirmed';
import { Tray } from '@/components/Tray';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { Avatar } from '@/flows/SendFlow';
import { notConfirmed } from '@/money/landing';
import { useMoney } from '@/money/MoneyProvider';
import { NAME_CLAIM_CHAIN_ID, cleanName, type NamePlan, type NameQuote, type NameResult } from '@/money/nameClaim';
import { feePercent } from '@/money/spend';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

type Step = 'pick' | 'checking' | 'review' | 'claiming' | 'checked' | 'unsure' | 'done';
type Years = '1' | '2' | '5';

/** A token amount, two decimals, cut down; dust shows as <0.01. */
function two(v: bigint, decimals: number): string {
  if (v > 0n && v * 100n < 10n ** BigInt(decimals)) return '<0.01';
  const [whole, frac = ''] = formatUnits(v, decimals).split('.');
  const cut = frac.slice(0, 2).replace(/0+$/, '');
  return cut ? `${whole}.${cut}` : whole;
}

export function NameFlow({ onClose, onSwap }: { onClose: () => void; onSwap?: () => void }) {
  const p = usePalette();
  const { prefs, hidden } = useSession();
  const { quoteName, planName, claimName, pots } = useMoney();
  const [step, setStep] = useState<Step>('pick');
  const [typed, setTyped] = useState('');
  const [years, setYears] = useState<Years>('1');
  const [got, setGot] = useState<{ key: string; quote: NameQuote | null; problem: string | null } | null>(null);
  const [gloamWei, setGloamWei] = useState<{ total: bigint; largest: bigint } | null>(null);
  const [plan, setPlan] = useState<NamePlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<NameResult | null>(null);
  const [denied, setDenied] = useState(0);
  // Bumped when a claim fails, so the slider comes back to the start.
  const [fails, setFails] = useState(0);

  // Spaces are left out of the name. The field is uncontrolled so fast typing never drops a letter.
  const name = cleanName(typed.replace(/\s/g, ''));
  const key = name.length >= 3 ? `${name}:${years}` : null;
  const answer = got && got.key === key ? got : null;
  const quote = answer?.quote ?? null;
  const checking = Boolean(key) && !answer;

  // What private GLOAM there is on Robinhood Chain, read once.
  useEffect(() => {
    if (!pots) return;
    let live = true;
    pots().then(
      (list) => {
        const g = list.find((x) => x.net.chainId === NAME_CLAIM_CHAIN_ID && x.token.symbol === 'GLOAM');
        if (live) setGloamWei({ total: g?.totalWei ?? 0n, largest: g?.largestWei ?? 0n });
      },
      () => live && setGloamWei({ total: 0n, largest: 0n }),
    );
    return () => {
      live = false;
    };
  }, [pots]);

  // The check follows the name, a moment after typing stops.
  useEffect(() => {
    if (step !== 'pick' || !quoteName || !key) return;
    let live = true;
    const t = setTimeout(() => {
      quoteName(name, Number(years)).then(
        (q) => live && setGot({ key, quote: q, problem: null }),
        (e) => live && setGot({ key, quote: null, problem: e instanceof Error ? e.message : String(e) }),
      );
    }, 450);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key, step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'checking' || !quote || !planName) return;
    let live = true;
    planName(quote).then(
      (made) => {
        if (!live) return;
        setPlan(made);
        setProblem(made.dryRun.ok ? null : (made.dryRun.detail ?? 'The network says this would fail.'));
        setStep('review');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setStep('pick');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'claiming' || !plan || !claimName) return;
    let live = true;
    claimName(plan).then(
      (r) => {
        if (!live) return;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setResult(r);
        setStep('done');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setFails((n) => n + 1);
        setStep(notConfirmed(e) ? 'unsure' : 'review');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  if (step === 'pick') {
    const short = quote && gloamWei ? quote.noteWei > gloamWei.largest : false;
    const ready = Boolean(quote) && !short && Boolean(planName);
    const next = () => {
      if (!ready) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        return;
      }
      setProblem(null);
      setStep('checking');
    };
    return (
      <Tray
        page
        title="Your @name"
        stepKey="pick"
        onClose={onClose}
        footer={short && onSwap ? <Button label="Swap into GLOAM" kind="secondary" large icon="exchange" onPress={onSwap} /> : <Button label="Next" large kind={ready ? 'primary' : 'secondary'} onPress={next} />}>
        <View style={{ paddingTop: 18, gap: 14 }}>
          <T size={28} weight="medium" tight>
            {'What should people\ncall you?'}
          </T>
          <T size={14} tone="soft" style={{ marginBottom: 6 }}>
            They pay you at your @name instead of a long address. Nobody sees which wallet bought it.
          </T>
          <View style={{ height: 56, borderRadius: 16, backgroundColor: p.surface, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 2 }}>
            <T size={20} tone="faint">
              @
            </T>
            <FreeInput
              text={typed}
              onChangeText={(v) => {
                setTyped(v);
                setProblem(null);
              }}
              placeholder="yourname"
              placeholderTextColor={p.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              maxLength={21}
              returnKeyType="next"
              onSubmitEditing={next}
              style={{ flex: 1, fontFamily: font.regular, fontSize: 20, color: p.text, paddingVertical: 12 }}
            />
            {checking ? <KnobSeal color={p.seal} /> : quote ? <Icon name="check" size={18} color={p.seal} /> : null}
          </View>
          <Segmented<Years>
            value={years}
            onChange={setYears}
            options={[
              { value: '1', label: '1 year' },
              { value: '2', label: '2 years' },
              { value: '5', label: '5 years' },
            ]}
          />
          <View style={{ minHeight: 40, justifyContent: 'center' }}>
            {answer?.problem ? (
              <T size={14} tone="danger" announce>
                {answer.problem}
              </T>
            ) : quote ? (
              <T size={14} tone="soft">
                {`@${quote.name} is available. ${two(quote.price, 18)} GLOAM for ${quote.years === 1 ? 'a year' : `${quote.years} years`}, plus the vault's ${feePercent(quote.feeBps)}.`}
              </T>
            ) : name.length > 0 && name.length < 3 ? (
              <T size={14} tone="faint">
                At least 3 letters or numbers.
              </T>
            ) : null}
            {short && quote ? (
              <T size={14} tone="danger" announce style={{ marginTop: 6 }}>
                {gloamWei && gloamWei.total >= quote.noteWei
                  ? 'Your private GLOAM is split across notes. Swap or move it into one first.'
                  : `You need ${two(quote.noteWei, 18)} private GLOAM on Robinhood Chain${gloamWei && !hidden ? `, and have ${two(gloamWei.total, 18)}` : ''}.${onSwap ? '' : ' Swap into it on gloam.trade, then come back.'}`}
              </T>
            ) : null}
            {problem ? (
              <T size={14} tone="danger" announce style={{ marginTop: 6 }}>
                {problem}
              </T>
            ) : null}
          </View>
        </View>
      </Tray>
    );
  }

  // Review opens at once on the quote, the slider locked with the seal turning while the claim is sealed.
  if ((step === 'checking' && quote) || ((step === 'review' || step === 'claiming') && plan)) {
    const view = step === 'checking' ? null : plan;
    const q = (view?.quote ?? quote) as NameQuote;
    return (
      <ReviewPage
        onClose={onClose}
        onBack={step === 'claiming' ? undefined : () => setStep('pick')}
        locked={step === 'claiming'}
        picture={<Avatar name={q.name} size={52} />}
        amount={`@${q.name}`}
        sub={q.years === 1 ? 'Yours for a year' : `Yours for ${q.years} years`}
        problem={problem}
        denied={denied}
        action={
          !view || view.dryRun.ok ? (
            <SlideToConfirm
              key={`${denied}-${fails}`}
              label="Slide to claim"
              sealing={!view}
              working={step === 'claiming' ? (view?.mode === 'split' ? 'Setting it aside, then claiming' : `Claiming @${q.name} privately`) : undefined}
              onDone={async () => {
                if (!plan) return;
                if (prefs.faceId && !(await confirmWithBiometrics(`Claim @${q.name}`))) {
                  setDenied((d) => d + 1);
                  return;
                }
                setProblem(null);
                setStep(MONEY_SEND_LIVE ? 'claiming' : 'checked');
              }}
            />
          ) : (
            <Button label="Back" kind="secondary" large onPress={() => setStep('pick')} />
          )
        }>
        <OthersSee front={`@${q.name}`} says="The name, and who holds it. Not which wallet paid for it." />
        <View>
          <Fact first label="Price" value={`${two(q.price, 18)} GLOAM`} />
          <Fact label="Fee" value={`${two(q.noteWei - q.price, 18)} GLOAM (${feePercent(q.feeBps)})`} />
          {view?.mode === 'split' ? (
            <T size={13} tone="soft">
              This sets the amount aside first, then claims. Two steps, about a minute.
            </T>
          ) : null}
        </View>
      </ReviewPage>
    );
  }

  if (step === 'checked' && plan) {
    return (
      <CheckedNotSent text={`The claim was proved on this phone and ${plan.net.name} accepted it in a dry run. Sending is off in this build, so @${plan.quote.name} is not claimed yet.`} onClose={onClose} />
    );
  }

  if (step === 'unsure') return <NotConfirmed text={problem} onClose={onClose} />;

  const claimed = plan?.quote.name ?? name;
  if (result?.refunded) return <FlatPage stepKey="done" title="Claim refunded" sub="The claim didn't go, so your GLOAM came back to your private balance, less 1% in fees." onClose={onClose} />;
  if (result?.unsure) return <FlatPage stepKey="done" title="Claim sent" sub={`The claim for @${claimed} landed. Your balance shows how it ended in a moment: the name, or your GLOAM back if it didn't go.`} onClose={onClose} />;
  return <EndPage front={<Avatar name={claimed} size={92} />} big title={`@${claimed}`} sub="It's yours. People can pay you at it now." onClose={onClose} />;
}
