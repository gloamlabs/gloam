/**
 * Claiming a link someone sent (gloam.trade/c#...) into this account, with real
 * money on. The link itself says how much and on which network, so that shows at
 * once; the line above it then says whether it can be claimed, in the same words
 * as gloam.trade. The phone proves moving all of it to a fresh note only this
 * account knows, and dry-runs that, before the slide. Sending happens only with
 * MONEY_SEND_LIVE on.
 *
 * Optimistic: opening a link is asking to claim it, so the proof starts as soon
 * as the link reads as claimable. The slider is there at once, locked with the
 * seal turning, and unlocks when the proof is back. Nothing moves until the
 * slide. A proof older than FRESH_MS is made again inside the claim, and one
 * that failed is never sent twice.
 */
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { formatUnits } from 'viem';

import { Button } from '@/components/Button';
import { ClaimHead } from '@/components/ClaimHead';
import { Icon } from '@/components/Icon';
import { OnTheWebNotice } from '@/components/OnTheWebNotice';
import { FreeInput } from '@/components/FreeInput';
import { PasteButton } from '@/components/PasteButton';
import { Press } from '@/components/Press';
import { CAN_SCAN, ScanView } from '@/components/Scan';
import { Seal } from '@/components/Sealing';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { NotConfirmed } from '@/components/NotConfirmed';
import { Tray } from '@/components/Tray';
import type { ClaimShown } from '@/data/claimCopy';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { BIO_NAME } from '@/data/platform';
import { claimLinkIn } from '@/money/chains/claimLinks';
import { notConfirmed } from '@/money/landing';
import { useMoney } from '@/money/MoneyProvider';
import { readScanned } from '@/money/scanned';
import type { ClaimState, OpenedLink, SecurePlan } from '@/money/spend';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

import { ChainClaimFlow } from './ChainClaimFlow';

type Step = 'paste' | 'scan' | 'show' | 'claiming' | 'checked' | 'unsure' | 'done';

const FRESH_MS = 45_000;
// Clock reads kept out of the component body.
const stamp = () => Date.now();
const stale = (at: number) => Date.now() - at > FRESH_MS;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A token amount, two decimals, cut down; dust shows as <0.01. */
function two(v: bigint, decimals: number): string {
  if (v > 0n && v * 100n < 10n ** BigInt(decimals)) return '<0.01';
  const [whole, frac = ''] = formatUnits(v, decimals).split('.');
  const cut = frac.slice(0, 2).replace(/0+$/, '');
  return cut ? `${whole}.${cut}` : whole;
}

const NOT_OPEN = "Claiming needs your private balance, and it isn't open on this phone yet.";

/**
 * `start`: a claim link the app was opened with; the flow opens reading it. A
 * Solana (#sol=), Starknet (#sn=) or Stellar (#xlm=) link, opened or pasted, is claimed by
 * ChainClaimFlow into that network's account on this phone; a vault link here.
 */
export function ClaimFlow({ onClose, start }: { onClose: () => void; start?: string }) {
  const [chainLink, setChainLink] = useState<string | null>(start && claimLinkIn(start) ? start : null);
  const found = chainLink ? claimLinkIn(chainLink) : null;
  if (chainLink && found) return <ChainClaimFlow chain={found.chain} link={chainLink} onClose={onClose} onBack={chainLink === start ? undefined : () => setChainLink(null)} />;
  return <VaultClaimFlow onClose={onClose} start={start && !claimLinkIn(start) ? start : undefined} onChainLink={setChainLink} />;
}

function VaultClaimFlow({ onClose, start, onChainLink }: { onClose: () => void; start?: string; onChainLink: (link: string) => void }) {
  const p = usePalette();
  const { prefs } = useSession();
  const { openClaim, claimState, planClaim, claim, status } = useMoney();
  // A link that opened the app shows its payment from the start; a pasted one once it reads as a link.
  const [step, setStep] = useState<Step>(start ? 'show' : 'paste');
  // A balance that can't open here (no backup, or a read that failed) would keep the slider locked for good.
  const cantOpen = !planClaim && (status === 'nobackup' || status === 'error');
  const [text, setText] = useState(start ?? '');
  // Bumped when Paste puts text in, so the field mounts again holding it.
  const [pasted, setPasted] = useState(0);
  // The link being read on the phone (its payment, network and note).
  const [opening, setOpening] = useState(Boolean(start));
  const [link, setLink] = useState<OpenedLink | null>(null);
  // Where it stands in the vault: null while it is being asked.
  const [state, setState] = useState<ClaimState | null>(null);
  const [plan, setPlan] = useState<SecurePlan | null>(null);
  const [planAt, setPlanAt] = useState(0);
  // The proof couldn't be made, or the dry run says it would fail: Try again instead of the slider.
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);
  // Bumped when a claim fails, so the slider comes back to the start.
  const [fails, setFails] = useState(0);

  useEffect(() => {
    if (!opening || !openClaim) return;
    let live = true;
    openClaim(text).then(
      (got) => {
        if (!live) return;
        // A new link: what was known of the last one is of no use to it.
        setLink(got);
        setState(null);
        setPlan(null);
        setFailed(false);
        setOpening(false);
        setStep('show');
      },
      (e) => {
        if (!live) return;
        setProblem(message(e));
        setOpening(false);
        setStep('paste');
      },
    );
    return () => {
      live = false;
    };
  }, [opening, Boolean(openClaim)]); // eslint-disable-line react-hooks/exhaustive-deps

  const asking = step === 'show' && link !== null && state === null;
  useEffect(() => {
    if (!asking || !link || !claimState) return;
    let live = true;
    claimState(link).then(
      (got) => live && setState(got),
      () => live && setState('unknown'),
    );
    return () => {
      live = false;
    };
  }, [asking, link, claimState]);

  // One that couldn't be read is still tried: the dry run answers what the read couldn't.
  const claimable = step === 'show' && (state === 'ready' || state === 'unknown') && Boolean(link?.onPhone) && Boolean(planClaim);
  const needsPlan = claimable && !plan && !failed;
  useEffect(() => {
    if (!needsPlan || !link || !state || !planClaim) return;
    let live = true;
    planClaim({ ...link, state }).then(
      (made) => {
        if (!live) return;
        setPlan(made);
        setPlanAt(stamp());
        if (made.dryRun.ok) {
          setState('ready');
          return;
        }
        setProblem(made.dryRun.detail ?? 'The network says this would fail.');
        setFailed(true);
      },
      (e) => {
        if (!live) return;
        setProblem(message(e));
        setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [needsPlan, tries]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'claiming' || !plan || !claim || !link || !planClaim) return;
    let live = true;
    (async () => {
      // A proof left waiting too long is made again here, behind the same slide.
      let use = plan;
      if (stale(planAt)) {
        use = await planClaim({ ...link, state: 'ready' });
        if (!use.dryRun.ok) throw new Error(use.dryRun.detail ?? 'The network says this would fail.');
      }
      await claim(use);
    })().then(
      () => {
        if (!live) return;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setStep('done');
      },
      (e) => {
        if (!live) return;
        // Never the same proof twice: drop it, and a new one starts on the claim screen.
        setProblem(message(e));
        setPlan(null);
        setFails((n) => n + 1);
        setStep(notConfirmed(e) ? 'unsure' : 'show');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  if (step === 'unsure') return <NotConfirmed text={problem} onClose={onClose} />;

  if (step === 'scan') {
    // A claim link read by the camera goes straight to its payment.
    const took = (got: string) => {
      const s = readScanned(got);
      if (s.kind !== 'claim') {
        setProblem(s.kind === 'request' ? "That's a payment request. Pay it from Send." : "That code isn't a claim link.");
        setStep('paste');
        return;
      }
      setText(s.text);
      setPasted((n) => n + 1);
      setProblem(null);
      setStep('paste');
      if (claimLinkIn(s.text)) onChainLink(s.text);
      else setOpening(true);
    };
    return (
      <Tray title="Scan a claim link" stepKey="scan" onClose={onClose} onBack={() => setStep('paste')}>
        <ScanView hint="The QR code of a Gloam claim link." onCode={took} />
      </Tray>
    );
  }

  if (step === 'paste') {
    const next = () => {
      if (!text.trim() || opening) return;
      setProblem(null);
      if (claimLinkIn(text)) {
        onChainLink(text.trim());
        return;
      }
      setOpening(true);
    };
    return (
      <Tray title="Claim a link" stepKey="paste" onClose={onClose}>
        <View style={{ paddingTop: 14, gap: 14 }}>
          <T size={14} tone="soft">
            Paste a Gloam claim link someone sent you. The money moves into your private balance.
          </T>
          <View style={{ minHeight: 52, borderRadius: 16, backgroundColor: p.surface, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 10 }}>
            <FreeInput
              key={pasted}
              text={text}
              editable={!opening}
              onChangeText={(v) => {
                setText(v);
                setProblem(null);
              }}
              placeholder="gloam.trade/c#…"
              placeholderTextColor={p.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              keyboardType="url"
              returnKeyType="next"
              onSubmitEditing={next}
              style={{ flex: 1, fontFamily: font.regular, fontSize: 16, color: p.text, paddingVertical: 14 }}
            />
            {!text.trim() && CAN_SCAN ? (
              <Press haptic="select" hitSlop={8} onPress={() => setStep('scan')} accessibilityLabel="Scan a claim link" style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="scan" size={18} color={p.text} />
              </Press>
            ) : null}
          </View>
          {problem ? (
            <T size={14} tone="danger" announce>
              {problem}
            </T>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <PasteButton
              look="button"
              onText={(got) => {
                setText(got);
                setPasted((n) => n + 1);
                setProblem(null);
                // Pasting a link is asking for it: no second tap.
                if (readScanned(got).kind !== 'claim') return;
                if (claimLinkIn(got)) onChainLink(got.trim());
                else setOpening(true);
              }}
            />
            {/* Wrapped so both halves split evenly: a flex Button's padding would make it the wider one. */}
            <View style={{ flex: 1 }}>
              <Button label="Next" kind={text.trim() ? 'primary' : 'secondary'} busy={opening} onPress={next} />
            </View>
          </View>
        </View>
      </Tray>
    );
  }

  const sym = link?.token?.symbol;
  const amountText = !link ? '' : link.token ? `${two(link.amountWei, link.token.decimals)} ${sym}` : 'A payment';
  const shown: ClaimShown = state ?? 'checking';
  const header = (
    <ClaimHead
      state={shown}
      payment={link ? { amount: amountText, network: link.net.name, old: link.net.vault === 'old', ...(sym ? { symbol: sym } : {}), ...(link.note ? { note: link.note } : {}) } : null}
    />
  );

  // A link whose claim the phone can't prove (none today): it is claimed on gloam.trade.
  if (step === 'show' && link && !link.onPhone && (state === 'ready' || state === 'unknown')) {
    return (
      <Tray title="Claim a link" stepKey="web" onClose={onClose} onBack={() => setStep('paste')}>
        {header}
        <OnTheWebNotice title="Claim it on gloam.trade" sub="Open the link on gloam.trade to claim it." />
      </Tray>
    );
  }

  if (step === 'show' || step === 'claiming') {
    const claiming = step === 'claiming';
    const nothing = state === 'claimed' || state === 'empty';
    const line: { text: string; tone: 'soft' | 'danger' } | null = nothing
      ? null
      : cantOpen
        ? { text: NOT_OPEN, tone: 'danger' }
        : problem
          ? { text: problem, tone: 'danger' }
          : denied > 0
            ? { text: `Not confirmed with ${BIO_NAME}. Slide again to try.`, tone: 'danger' }
            : { text: 'Free. It moves into your private balance.', tone: 'soft' };
    return (
      <Tray title="Claim a link" stepKey="show" onClose={onClose} onBack={claiming || start ? undefined : () => setStep('paste')} locked={claiming}>
        {header}
        {line ? (
          <T
            key={line.tone === 'danger' ? `d${denied}` : 'free'}
            size={line.tone === 'danger' ? 14 : 13}
            tone={line.tone}
            announce={line.tone === 'danger'}
            style={{ textAlign: 'center', marginTop: 14, paddingHorizontal: 12 }}>
            {line.text}
          </T>
        ) : null}
        <View style={{ marginTop: 20 }}>
          {state === 'empty' ? (
            <Button label="Check again" kind="secondary" onPress={() => setState(null)} />
          ) : state === 'claimed' || cantOpen ? (
            <Button label="Done" kind="secondary" onPress={onClose} />
          ) : failed ? (
            <Button
              label="Try again"
              kind="secondary"
              onPress={() => {
                // It may have been claimed meanwhile, so the vault is asked again first.
                setProblem(null);
                setPlan(null);
                setFailed(false);
                setState(null);
                setTries((n) => n + 1);
              }}
            />
          ) : (
            <SlideToConfirm
              key={`${denied}-${fails}`}
              label="Slide to claim"
              sealing={!plan}
              working={claiming ? 'Claiming privately' : undefined}
              onDone={async () => {
                if (!plan) return;
                if (prefs.faceId && !(await confirmWithBiometrics('Confirm this claim'))) {
                  setDenied((d) => d + 1);
                  return;
                }
                setProblem(null);
                setStep(MONEY_SEND_LIVE ? 'claiming' : 'checked');
              }}
            />
          )}
        </View>
      </Tray>
    );
  }

  if (step === 'checked') {
    return (
      <Tray bare stepKey="checked" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 10 }}>
          <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="check" size={28} color={p.text} />
          </View>
          <T size={20} weight="bold">
            Checked, not sent
          </T>
          <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
            {`The proof was made on this phone and ${link?.net.name ?? 'the network'} accepted it in a dry run. Sending is off in this build, so the link still holds the money.`}
          </T>
        </View>
        <View style={{ marginTop: 18 }}>
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  return (
    <Tray bare stepKey="done" onClose={onClose}>
      <View style={{ alignItems: 'center', paddingTop: 18, gap: 12 }}>
        <Seal done size={76} />
        <T size={20} weight="bold">
          Claimed
        </T>
        <T size={14} tone="soft">
          {`${amountText} is in your private balance.`}
        </T>
      </View>
      <View style={{ marginTop: 18 }}>
        <Button label="Done" onPress={onClose} />
      </View>
    </Tray>
  );
}
