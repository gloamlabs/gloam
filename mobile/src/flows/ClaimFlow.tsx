/**
 * Claiming a link someone sent (gloam.trade/c#...) into this account, with real
 * money on. The phone reads the link, checks the vault (landed, not claimed),
 * proves moving all of it to a fresh note only this account knows, and
 * dry-runs that, before the slide. Sending happens only with MONEY_SEND_LIVE on.
 *
 * Optimistic: opening a link is asking to claim it, so the proof starts as soon
 * as the link reads as claimable. The slider is there at once, locked with the
 * seal turning, and unlocks when the proof is back. Nothing moves until the
 * slide. A proof older than FRESH_MS is made again inside the claim, and one
 * that failed is never sent twice.
 */
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { formatUnits } from 'viem';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { OnTheWebNotice } from '@/components/OnTheWebNotice';
import { FreeInput } from '@/components/FreeInput';
import { Waiting } from '@/components/Loaders';
import { PasteButton } from '@/components/PasteButton';
import { Press } from '@/components/Press';
import { CAN_SCAN, ScanView } from '@/components/Scan';
import { Seal } from '@/components/Sealing';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { networkNamed } from '@/data/networks';
import { BIO_NAME } from '@/data/platform';
import { claimLinkIn } from '@/money/chains/claimLinks';
import { useMoney } from '@/money/MoneyProvider';
import { readScanned } from '@/money/scanned';
import type { ClaimInfo, SecurePlan } from '@/money/spend';
import { tokenLogo } from '@/money/tokenLogo';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

import { ChainClaimFlow } from './ChainClaimFlow';

type Step = 'paste' | 'scan' | 'reading' | 'show' | 'claiming' | 'checked' | 'done';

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
 * Solana (#sol=) or Starknet (#sn=) link, opened or pasted, is claimed by
 * ChainClaimFlow into that network's account on this phone; a vault link here.
 */
export function ClaimFlow({ onClose, start }: { onClose: () => void; start?: string }) {
  const [chainLink, setChainLink] = useState<string | null>(start && claimLinkIn(start) ? start : null);
  const found = chainLink ? claimLinkIn(chainLink) : null;
  if (chainLink && found) return <ChainClaimFlow chain={found.chain} link={chainLink} onClose={onClose} onBack={() => setChainLink(null)} />;
  return <VaultClaimFlow onClose={onClose} start={start && !claimLinkIn(start) ? start : undefined} onChainLink={setChainLink} />;
}

function VaultClaimFlow({ onClose, start, onChainLink }: { onClose: () => void; start?: string; onChainLink: (link: string) => void }) {
  const p = usePalette();
  const { prefs } = useSession();
  const { readClaim, planClaim, claim, status } = useMoney();
  // Opened from a link before the balance is in: it waits on 'reading' and goes on once it opens.
  const [step, setStep] = useState<Step>(start ? 'reading' : 'paste');
  // A balance that can't open here (no backup, or a read that failed) would leave the tray waiting for good.
  const cantOpen = status === 'nobackup' || status === 'error';
  const [text, setText] = useState(start ?? '');
  // Bumped when Paste puts text in, so the field mounts again holding it.
  const [pasted, setPasted] = useState(0);
  const [info, setInfo] = useState<ClaimInfo | null>(null);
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
    if (step !== 'reading' || !readClaim) return;
    let live = true;
    readClaim(text).then(
      (got) => {
        if (!live) return;
        // A new link: the last one's proof is of no use to it.
        setInfo(got);
        setPlan(null);
        setFailed(false);
        setStep('show');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setStep('paste');
      },
    );
    return () => {
      live = false;
    };
  }, [step, Boolean(readClaim)]); // eslint-disable-line react-hooks/exhaustive-deps

  const claimable = step === 'show' && info?.state === 'ready' && info.onPhone && Boolean(planClaim);
  const needsPlan = claimable && !plan && !failed;
  useEffect(() => {
    if (!needsPlan || !info || !planClaim) return;
    let live = true;
    planClaim(info).then(
      (made) => {
        if (!live) return;
        setPlan(made);
        setPlanAt(stamp());
        if (!made.dryRun.ok) {
          setProblem(made.dryRun.detail ?? 'The network says this would fail.');
          setFailed(true);
        }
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
    if (step !== 'claiming' || !plan || !claim || !info || !planClaim) return;
    let live = true;
    (async () => {
      // A proof left waiting too long is made again here, behind the same slide.
      let use = plan;
      if (stale(planAt)) {
        use = await planClaim(info);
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
        setStep('show');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  if (step === 'scan') {
    // A claim link read by the camera goes straight to checking it.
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
      if (claimLinkIn(s.text)) {
        setStep('paste');
        onChainLink(s.text);
        return;
      }
      setStep('reading');
    };
    return (
      <Tray title="Scan a claim link" stepKey="scan" onClose={onClose} onBack={() => setStep('paste')}>
        <ScanView hint="The QR code of a Gloam claim link." onCode={took} />
      </Tray>
    );
  }

  if (step === 'paste' || step === 'reading') {
    // Waiting on a balance that can't open here: say so and let them close, instead of waiting for good.
    const stuck = step === 'reading' && !readClaim && cantOpen;
    const reading = step === 'reading' && !stuck;
    const shown = stuck ? NOT_OPEN : problem;
    const next = () => {
      if (!text.trim()) return;
      setProblem(null);
      if (claimLinkIn(text)) {
        onChainLink(text.trim());
        return;
      }
      setStep('reading');
    };
    return (
      <Tray title="Claim a link" stepKey="paste" onClose={onClose} locked={reading && Boolean(readClaim)}>
        <View style={{ paddingTop: 14, gap: 14 }}>
          <T size={14} tone="soft">
            Paste a Gloam claim link someone sent you. The money moves into your private balance.
          </T>
          <View style={{ minHeight: 52, borderRadius: 16, backgroundColor: p.surface, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 10 }}>
            <FreeInput
              key={pasted}
              text={text}
              editable={!reading}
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
            {!text.trim() && !reading && CAN_SCAN ? (
              <Press haptic="select" hitSlop={8} onPress={() => setStep('scan')} accessibilityLabel="Scan a claim link" style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="scan" size={18} color={p.text} />
              </Press>
            ) : null}
          </View>
          {shown ? (
            <T size={14} tone="danger" announce>
              {shown}
            </T>
          ) : null}
          {reading ? (
            <Waiting inline label={readClaim ? 'Checking the link' : 'Opening your private balance'} />
          ) : (
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <PasteButton
                look="button"
                onText={(got) => {
                  setText(got);
                  setPasted((n) => n + 1);
                  setProblem(null);
                }}
              />
              {/* Wrapped so both halves split evenly: a flex Button's padding would make it the wider one. */}
              <View style={{ flex: 1 }}>
                <Button label="Next" kind={text.trim() ? 'primary' : 'secondary'} onPress={next} />
              </View>
            </View>
          )}
        </View>
      </Tray>
    );
  }

  if (!info) return null;
  const sym = info.token?.symbol ?? 'tokens';
  const amountText = info.token ? `${two(info.amountWei, info.token.decimals)} ${sym}` : 'A payment';
  const logo = info.token ? tokenLogo(info.token.symbol) : undefined;

  const header = (
    <View style={{ alignItems: 'center', paddingTop: 18, gap: 8 }}>
      <T size={40} weight="light">
        {amountText}
      </T>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {logo ? <Image source={logo} style={{ width: 20, height: 20, borderRadius: 10 }} /> : null}
        <Image source={networkNamed(info.net.name).logo} style={{ width: 20, height: 20, borderRadius: 6 }} />
        <T size={14} tone="soft">
          {info.net.vault === 'old' ? `On ${info.net.name}, old vault` : `On ${info.net.name}`}
        </T>
      </View>
      {info.note ? (
        <T size={14} tone="soft" style={{ textAlign: 'center' }}>
          {`“${info.note}”`}
        </T>
      ) : null}
    </View>
  );

  // A link whose claim the phone can't prove (none today): it is claimed on gloam.trade.
  if (step === 'show' && info.state === 'ready' && !info.onPhone) {
    return (
      <Tray title="Claim a link" stepKey="web" onClose={onClose} onBack={() => setStep('paste')}>
        {header}
        <OnTheWebNotice title="Claim it on gloam.trade" sub="Open the link on gloam.trade to claim it." />
      </Tray>
    );
  }

  if (step === 'show' || step === 'claiming') {
    const blocked = info.state !== 'ready';
    const claiming = step === 'claiming';
    return (
      <Tray title="Claim a link" stepKey="show" onClose={onClose} onBack={claiming ? undefined : () => setStep('paste')} locked={claiming}>
        {header}
        {info.state === 'claimed' ? (
          <T size={14} tone="danger" announce style={{ textAlign: 'center', marginTop: 14 }}>
            This link was already claimed, so there is nothing left in it.
          </T>
        ) : info.state === 'pending' ? (
          <T size={14} tone="soft" style={{ textAlign: 'center', marginTop: 14 }}>
            {"This payment hasn't landed yet. Try again in a minute."}
          </T>
        ) : problem ? (
          <T size={14} tone="danger" announce style={{ textAlign: 'center', marginTop: 14 }}>
            {problem}
          </T>
        ) : denied > 0 ? (
          <T size={14} tone="danger" announce key={denied} style={{ textAlign: 'center', marginTop: 14 }}>
            {`Not confirmed with ${BIO_NAME}. Slide again to try.`}
          </T>
        ) : (
          <T size={13} tone="soft" style={{ textAlign: 'center', marginTop: 14, paddingHorizontal: 12 }}>
            Free. It moves to a note only you can spend.
          </T>
        )}
        <View style={{ marginTop: 20 }}>
          {blocked ? (
            <Button label={info.state === 'pending' ? 'Check again' : 'Done'} kind="secondary" onPress={() => (info.state === 'pending' ? setStep('reading') : onClose())} />
          ) : failed ? (
            <Button
              label="Try again"
              kind="secondary"
              onPress={() => {
                setProblem(null);
                setPlan(null);
                setFailed(false);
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
            {`The proof was made on this phone and ${info.net.name} accepted it in a dry run. Sending is off in this build, so the link still holds the money.`}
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
