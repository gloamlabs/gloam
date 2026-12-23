import { useState, type ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import Animated, { FadeOut, LinearTransition } from 'react-native-reanimated';

import { useAuth } from '@/auth/Auth';
import { Icon } from '@/components/Icon';
import { NamePayee, timesUsed } from '@/components/Payees';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { Face } from '@/flows/SendFlow';
import { useChains } from '@/money/chains/ChainsProvider';
import { oftenTo, PAYEE_KINDS, PAYEE_LABEL, type OftenPayee } from '@/money/payees';
import { personLabel, usePeople, useSentTo } from '@/people';
import { ease, usePalette } from '@/theme';

/** The people and wallet addresses you saved, each with a way to remove them, and the addresses used most, to give a name. */
export function PeopleTray({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const { saved, remove, wallets, removeWallet } = usePeople();
  const sent = useSentTo();
  const { accounts } = useChains();
  const { address } = useAuth();
  const [naming, setNaming] = useState<OftenPayee | null>(null);
  const own = [...accounts.map((a) => a.address), ...(address ? [address] : [])];
  const often = PAYEE_KINDS.flatMap((k) => oftenTo(k, sent, { own, saved: wallets }, 4)).sort((a, b) => b.count - a.count || b.at - a.at).slice(0, 8);
  const none = saved.length + wallets.length + often.length === 0;

  if (naming) {
    return (
      <Tray title="Save this address" stepKey="name" onClose={onClose} onBack={() => setNaming(null)}>
        <View style={{ paddingTop: 12, gap: 12 }}>
          <T size={14} tone="soft">
            {PAYEE_LABEL[naming.kind]}
          </T>
          <T size={14}>{naming.to}</T>
          <NamePayee kind={naming.kind} to={naming.to} onSaved={() => setNaming(null)} />
        </View>
      </Tray>
    );
  }
  return (
    <Tray title="People" stepKey="people" onClose={onClose}>
      {none ? (
        <T size={14} tone="soft" style={{ paddingTop: 10, paddingBottom: 6 }}>
          After you pay someone or cash out, save them from the done screen to use them again in one tap.
        </T>
      ) : (
        <ScrollView style={{ maxHeight: 460, marginTop: 6 }} showsVerticalScrollIndicator={false}>
          {saved.map((to) => (
            <PersonRow key={to} face={<Face to={to} size={40} />} title={personLabel(to)} action={<RemoveButton label={`Remove ${personLabel(to)}`} onPress={() => remove(to)} />} />
          ))}
          {wallets.map((w) => (
            <PersonRow
              key={`${w.kind}:${w.to}`}
              face={<Face to={w.to} size={40} />}
              title={w.name}
              sub={`${personLabel(w.to)} · ${PAYEE_LABEL[w.kind]}`}
              action={<RemoveButton label={`Remove ${w.name}`} onPress={() => void removeWallet(w.kind, w.to).catch(() => {})} />}
            />
          ))}
          {often.length ? (
            <T size={12} weight="medium" tone="faint" style={{ marginTop: saved.length + wallets.length ? 18 : 6, marginBottom: 4 }}>
              Used most
            </T>
          ) : null}
          {often.map((o) => (
            <PersonRow
              key={`${o.kind}:${o.to}`}
              face={<Face to={o.to} size={40} />}
              title={personLabel(o.to)}
              sub={`${timesUsed(o.count)} · ${PAYEE_LABEL[o.kind]}`}
              action={
                <Press haptic="select" onPress={() => setNaming(o)} accessibilityLabel={`Save ${personLabel(o.to)}`} style={{ height: 36, paddingHorizontal: 14, borderRadius: 18, justifyContent: 'center', backgroundColor: p.surface }}>
                  <T size={14} weight="medium">
                    Save
                  </T>
                </Press>
              }
            />
          ))}
        </ScrollView>
      )}
    </Tray>
  );
}

function PersonRow({ face, title, sub, action }: { face: ReactNode; title: string; sub?: string; action: ReactNode }) {
  return (
    <Animated.View exiting={FadeOut.duration(180)} layout={LinearTransition.duration(260).easing(ease)} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10 }}>
      {face}
      <View style={{ flex: 1, gap: 2 }}>
        <T size={16} numberOfLines={1}>
          {title}
        </T>
        {sub ? (
          <T size={13} tone="soft" numberOfLines={1}>
            {sub}
          </T>
        ) : null}
      </View>
      {action}
    </Animated.View>
  );
}

function RemoveButton({ label, onPress }: { label: string; onPress: () => void }) {
  const p = usePalette();
  return (
    <Press haptic="select" hitSlop={6} onPress={onPress} accessibilityLabel={label} style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name="close" size={16} color={p.textSoft} />
    </Press>
  );
}
