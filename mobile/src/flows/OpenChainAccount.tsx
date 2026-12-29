/**
 * Opening a private account on a chain that has accounts of its own (Solana, Starknet): with the
 * backup code someone saved, with Add this phone, or a new one. Where the backup can keep its code
 * (chains.backs), a new one is a single tap: the code goes in the backup, then the account opens.
 * Otherwise it starts from a code made on this phone, shown once, and nothing is opened or kept
 * until its last four characters are typed back, so an account never exists whose code was closed
 * unread. None is ever made without being asked for: someone who has one is pointed at it first.
 */
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { FreeInput } from '@/components/FreeInput';
import { Lead } from '@/components/Lead';
import { Pick, PickIcon } from '@/components/Picks';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { WorkPage } from '@/components/WorkPage';
import { networkNamed } from '@/data/networks';
import { CHAIN_NETWORK } from '@/money/chains/assets';
import { useChains } from '@/money/chains/ChainsProvider';
import { backupCodeFor, CODE_SECRET_BYTES, type ChainKey } from '@/money/chains/keys';
import { useMoney } from '@/money/MoneyProvider';
import { randomBytes } from '@/money/vault/random';
import { font, usePalette } from '@/theme';

type Step = 'choose' | 'code' | 'new' | 'check' | 'opening' | 'unsaved';

const freshCode = () => backupCodeFor(randomBytes(CODE_SECRET_BYTES));

export function OpenChainAccount({
  only,
  why,
  onOpened,
  onAddPhone,
  onClose,
  onBack,
}: {
  /** The one chain to open; left out, the page asks which. */
  only?: ChainKey;
  /** What it is needed for, when something else led here. */
  why?: string;
  onOpened: () => void;
  onAddPhone?: () => void;
  onClose: () => void;
  onBack?: () => void;
}) {
  const p = usePalette();
  const chains = useChains();
  const [step, setStep] = useState<Step>('choose');
  const [chain, setChain] = useState<ChainKey>(only ?? chains.open[0] ?? 'solana');
  const [code, setCode] = useState('');
  const [made, setMade] = useState('');
  const [typed, setTyped] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const name = CHAIN_NETWORK[chain];
  const kept = chains.backs.includes(chain);
  // Until the backup has been read it may hold an account already, so a second one isn't offered.
  const { status } = useMoney();
  const reading = status === 'opening' || status === 'error';

  const go = (to: Step) => {
    setProblem(null);
    setStep(to);
  };

  const open = async (text: string) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await chains.addCode(chain, text);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onOpened();
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      setProblem(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  /** One tap: its code goes in the backup, then it opens. */
  const start = async () => {
    if (busy) return;
    setBusy(true);
    go('opening');
    try {
      await chains.openNew(chain);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onOpened();
    } catch {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      setBusy(false);
      go('unsaved');
    }
  };
  const byHand = () => {
    if (!made) setMade(freshCode());
    setTyped('');
    go('new');
  };

  const which =
    !only && chains.open.length > 1 ? (
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 20 }}>
        {chains.open.map((c) => (
          <Press
            key={c}
            haptic="select"
            disabled={busy}
            onPress={() => {
              setChain(c);
              setProblem(null);
            }}
            accessibilityRole="button"
            accessibilityState={{ selected: chain === c }}
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 44, borderRadius: 14, backgroundColor: chain === c ? p.surface : 'transparent', borderWidth: 1, borderColor: chain === c ? p.surface : p.line }}>
            <Image source={networkNamed(CHAIN_NETWORK[c]).logo} style={{ width: 20, height: 20, borderRadius: 6 }} />
            <T size={14} weight={chain === c ? 'medium' : 'regular'}>
              {CHAIN_NETWORK[c]}
            </T>
          </Press>
        ))}
      </View>
    ) : null;

  const wrong = problem ? (
    <T size={14} tone="danger" announce>
      {problem}
    </T>
  ) : null;

  if (step === 'choose') {
    return (
      <Tray page title={only ? name : 'Open an account'} stepKey="open-choose" onClose={onClose} onBack={onBack}>
        <T size={28} weight="medium" tight style={{ marginTop: 18 }}>
          {'Have you had\none before?'}
        </T>
        <T size={14} tone="soft" style={{ marginTop: 6 }}>
          {why ?? `Gloam keeps a private account of its own on ${only ? name : 'these networks'}.`}
        </T>
        {which}
        <View style={{ marginTop: 14 }}>
          <Pick first picture={<PickIcon name="key" size={44} on={p.surface} />} title="Yes, I have its code" sub="32 characters, from when you made it" spoken="Yes, I have its code" onPress={() => go('code')} />
          {onAddPhone ? <Pick first picture={<PickIcon name="phone" size={44} on={p.surface} />} title="Yes, on gloam.trade" sub="Add this phone, and it comes along" spoken="Yes, on gloam.trade. Add this phone" onPress={onAddPhone} /> : null}
          <Pick
            first
            picture={<PickIcon name="plus" size={44} on={p.surface} />}
            title="No, start one"
            sub={reading ? 'Once your backup has opened' : kept ? 'One tap, and your backup keeps it' : 'It takes a minute'}
            spoken={reading ? 'No, start one. Once your backup has opened' : 'No, start one'}
            onPress={reading ? undefined : () => (kept ? void start() : byHand())}
          />
        </View>
      </Tray>
    );
  }

  if (step === 'opening') return <WorkPage stepKey="open-opening" label={`Opening your ${name} account`} note="Its code goes in your backup first." onClose={onClose} />;

  if (step === 'unsaved') {
    return (
      <Tray page title={name} stepKey="open-unsaved" onClose={onClose} onBack={() => go('choose')} footer={<Button label="Try again" large onPress={() => void start()} />}>
        <Lead title={"Your account\ndidn't open"} sub="Its code couldn't be saved in your backup just now." />
        <Pick first picture={<PickIcon name="key" size={44} on={p.surface} />} title="Save its code yourself" sub="32 characters to keep somewhere safe" spoken="Save its code yourself" onPress={byHand} />
      </Tray>
    );
  }

  if (step === 'code') {
    return (
      <Tray page title="Backup code" stepKey="open-code" onClose={onClose} onBack={busy ? undefined : () => go('choose')} locked={busy} footer={<Button label={busy ? 'Opening' : 'Open it'} large busy={busy} off={!code.trim()} onPress={() => void open(code)} />}>
        <Lead title={'Open it with\nyour code'} sub={`The 32 characters shown when you made your ${name} account. They stay on this phone${kept ? ' and in your backup' : ''}.`} />
        <View style={{ gap: 14 }}>
          {which}
          <View style={{ minHeight: 56, borderRadius: 16, backgroundColor: p.surface, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 10 }}>
            <FreeInput
              maxFontSizeMultiplier={1.4}
              text={code}
              editable={!busy}
              onChangeText={(v) => {
                setCode(v.toUpperCase());
                setProblem(null);
              }}
              placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
              placeholderTextColor={p.textFaint}
              autoCapitalize="characters"
              autoCorrect={false}
              autoComplete="off"
              importantForAutofill="no"
              spellCheck={false}
              multiline
              returnKeyType="done"
              blurOnSubmit
              onSubmitEditing={() => void open(code)}
              accessibilityLabel={`${name} backup code`}
              style={{ fontFamily: font.regular, fontSize: 16, letterSpacing: 0.5, color: p.text }}
            />
          </View>
          {wrong}
        </View>
      </Tray>
    );
  }

  const groups = made.split('-');
  if (step === 'new') {
    return (
      <Tray
        page
        title={`New on ${name}`}
        stepKey="open-new"
        onClose={onClose}
        onBack={() => go('choose')}
        footer={
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button
              label={copied ? 'Copied' : 'Copy'}
              kind="secondary"
              large
              flex
              onPress={async () => {
                await Clipboard.setStringAsync(made);
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
            />
            <Button label="I saved it" large flex onPress={() => go('check')} />
          </View>
        }>
        <Lead title={'Save this code\nfirst'} sub="It is the only way back into this account on another phone. Gloam never sees it, so nobody can send it to you again." />
        <View accessible accessibilityLabel={`Your code: ${groups.map((g) => g.split('').join(' ')).join(', ')}`} style={{ borderRadius: 20, backgroundColor: p.surface, paddingVertical: 10, paddingHorizontal: 20 }}>
          {[0, 1, 2, 3].map((row) => (
            <View key={row} style={{ flexDirection: 'row', minHeight: 48, alignItems: 'center', borderTopWidth: row ? 1 : 0, borderTopColor: p.line }}>
              {[row * 2, row * 2 + 1].map((i) => (
                <View key={i} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                  <T size={13} tone="soft">
                    {i + 1}
                  </T>
                  <T size={20} weight="medium" style={{ letterSpacing: 1.5 }}>
                    {groups[i]}
                  </T>
                </View>
              ))}
            </View>
          ))}
        </View>
      </Tray>
    );
  }

  const last = groups[7] ?? '';
  const matches = typed.trim().toUpperCase() === last;
  const finish = () => {
    if (!matches) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      setProblem("That isn't the last group. Look at the code you saved.");
      return;
    }
    void open(made);
  };
  return (
    <Tray page title={`New on ${name}`} stepKey="open-check" onClose={onClose} onBack={busy ? undefined : () => go('new')} locked={busy} footer={<Button label={busy ? 'Opening' : 'Open the account'} large busy={busy} off={typed.trim().length < 4} onPress={finish} />}>
      <Lead title={'Type its last\nfour characters'} sub="Group 8, from where you saved it." />
      <View style={{ gap: 14 }}>
        <View style={{ height: 64, borderRadius: 16, backgroundColor: p.surface, justifyContent: 'center', paddingHorizontal: 16 }}>
          <FreeInput
            maxFontSizeMultiplier={1.3}
            autoFocus
            text={typed}
            editable={!busy}
            maxLength={4}
            onChangeText={(v) => {
              setTyped(v.toUpperCase());
              setProblem(null);
            }}
            autoCapitalize="characters"
            autoCorrect={false}
            autoComplete="off"
            importantForAutofill="no"
            spellCheck={false}
            returnKeyType="done"
            onSubmitEditing={finish}
            accessibilityLabel="The last four characters of your code"
            style={{ fontFamily: font.medium, fontSize: 24, letterSpacing: 4, color: p.text }}
          />
        </View>
        {wrong}
      </View>
    </Tray>
  );
}
