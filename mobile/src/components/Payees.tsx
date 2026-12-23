/**
 * Wallet addresses to send to again (money/payees): one row of them under the
 * address field, saved ones first by name, then the ones used most; and saving
 * one with a name.
 */
import * as Haptics from 'expo-haptics';
import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';

import { FreeInput } from '@/components/FreeInput';
import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { MAX_NAME, lookAlike, oftenTo, samePayee, type PayeeKind } from '@/money/payees';
import { personLabel, usePeople, useSentTo } from '@/people';
import { font, usePalette } from '@/theme';

export const timesUsed = (n: number) => (n === 1 ? 'Used once' : `Used ${n} times`);

/** The addresses of one kind to offer. `own`: this account's own address, never offered. */
export function usePayees(kind: PayeeKind, own?: string | null) {
  const { wallets } = usePeople();
  const sent = useSentTo();
  return useMemo(() => {
    const saved = wallets.filter((w) => w.kind === kind);
    const used = sent.filter((s) => s.kind === kind);
    return {
      saved,
      often: oftenTo(kind, used, { own: own ? [own] : [], saved: wallets }),
      nameOf: (to: string) => saved.find((s) => samePayee(kind, s.to, to))?.name ?? null,
      usedBefore: (to: string) => used.some((s) => samePayee(kind, s.to, to)),
      /** "It looks like Ledger, but it's a different address." Null when it doesn't. */
      alike: (to: string) => {
        const near = lookAlike(kind, to, [...saved, ...used]);
        if (!near) return null;
        const name = saved.find((s) => samePayee(kind, s.to, near))?.name;
        return `This looks like ${name ?? 'an address you used'}, but it is a different one. Check every character.`;
      },
    };
  }, [kind, own, wallets, sent]);
}

export function PayeePicks({ payees, disabled, onPick }: { payees: Pick<ReturnType<typeof usePayees>, 'saved' | 'often'>; disabled?: boolean; onPick: (to: string) => void }) {
  const p = usePalette();
  const list = [
    ...payees.saved.map((s) => ({ to: s.to, top: s.name, under: personLabel(s.to), label: `${s.name}, ${personLabel(s.to)}` })),
    ...payees.often.map((o) => ({ to: o.to, top: personLabel(o.to), under: timesUsed(o.count), label: `${personLabel(o.to)}, ${timesUsed(o.count).toLowerCase()}` })),
  ];
  if (list.length === 0) return null;
  return (
    // Taps land with the keyboard up: the first one picks, rather than only closing it.
    <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
      {list.map((x) => (
        <Press
          key={x.to}
          haptic="select"
          disabled={disabled}
          onPress={() => onPick(x.to)}
          accessibilityLabel={x.label}
          style={{ minHeight: 52, maxWidth: 180, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, justifyContent: 'center', gap: 2, backgroundColor: p.surface }}>
          <T size={14} weight="medium" numberOfLines={1}>
            {x.top}
          </T>
          <T size={12} tone="soft" numberOfLines={1}>
            {x.under}
          </T>
        </Press>
      ))}
    </ScrollView>
  );
}

/** The name field and its Save, for one address. */
export function NamePayee({ kind, to, onSaved }: { kind: PayeeKind; to: string; onSaved?: () => void }) {
  const p = usePalette();
  const { saveWallet } = usePeople();
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = () => {
    if (busy) return;
    setBusy(true);
    saveWallet(kind, to, name).then(
      () => {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        onSaved?.();
      },
      (e) => {
        setBusy(false);
        setProblem(e instanceof Error ? e.message : 'It could not be saved on this phone.');
      },
    );
  };
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, borderRadius: 16, backgroundColor: p.surface, paddingLeft: 16, paddingRight: 8 }}>
        <FreeInput
          text=""
          autoFocus
          maxLength={MAX_NAME}
          onChangeText={(v) => {
            setName(v);
            setProblem(null);
          }}
          onSubmitEditing={save}
          returnKeyType="done"
          submitBehavior="submit"
          placeholder={`Name for ${personLabel(to)}`}
          placeholderTextColor={p.textFaint}
          autoCapitalize="words"
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
          accessibilityLabel={`Name for ${personLabel(to)}`}
          style={{ flex: 1, fontFamily: font.regular, fontSize: 16, color: p.text }}
        />
        <Press haptic="select" disabled={busy} onPress={save} accessibilityLabel="Save the name" style={{ height: 36, paddingHorizontal: 14, borderRadius: 18, justifyContent: 'center', backgroundColor: p.ink }}>
          <T size={14} weight="medium" style={{ color: p.onInk }}>
            Save
          </T>
        </Press>
      </View>
      {problem ? (
        <T size={13} tone="danger" announce style={{ paddingHorizontal: 4 }}>
          {problem}
        </T>
      ) : null}
    </View>
  );
}

/** "Save this address" on a finished send, or what it is saved as. */
export function SavePayee({ kind, to }: { kind: PayeeKind; to: string }) {
  const p = usePalette();
  const { wallets } = usePeople();
  const [open, setOpen] = useState(false);
  const name = wallets.find((w) => w.kind === kind && samePayee(kind, w.to, to))?.name ?? null;
  // Only said once it was saved here; an address already saved needs no line.
  const [had] = useState(name !== null);
  if (had) return null;
  if (name === null && open) return <NamePayee kind={kind} to={to} />;
  return (
    <Press
      haptic="select"
      disabled={name !== null}
      onPress={() => setOpen(true)}
      style={{ alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 12 }}>
      <Icon name={name !== null ? 'check' : 'plus'} size={16} color={p.textSoft} />
      <T size={14} weight="medium" tone="soft" announce={name !== null}>
        {name !== null ? `Saved as ${name}` : 'Save this address'}
      </T>
    </Press>
  );
}
