import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { payReason } from '@/lib/payReason';
import { PAY_REASONS, type PayReason } from '@/lib/payReasonCore';
import { useMoney } from '@/money/MoneyProvider';
import { usePalette } from '@/theme';

/**
 * "What was this for?" under a finished private payment (lib/payReasonCore).
 * One tap answers it. Mount it only once the payment is done; it decides
 * itself whether it is time to ask. In a preview it shows and does nothing.
 */
export function PayReasonAsk() {
  const p = usePalette();
  const { preview } = useMoney();
  const [state, setState] = useState<'ask' | 'thanks' | 'gone'>(() => (preview || payReason.due() ? 'ask' : 'gone'));
  const asking = state === 'ask' && !preview;
  useEffect(() => {
    if (asking) payReason.saw();
  }, [asking]);
  if (state === 'gone') return null;
  const pick = (a: PayReason) => {
    if (!preview) payReason.answer(a);
    setState('thanks');
  };
  return (
    <View style={{ marginTop: 22, paddingTop: 18, borderTopWidth: 1, borderTopColor: p.line, alignItems: 'center', gap: 12 }}>
      {state === 'thanks' ? (
        <T size={14} tone="soft" announce>
          Thanks. That helps.
        </T>
      ) : (
        <>
          <T size={14} weight="medium">
            What was this for?
          </T>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
            {PAY_REASONS.map(([id, label]) => (
              <Press key={id} haptic="select" onPress={() => pick(id)} style={{ height: 40, paddingHorizontal: 14, borderRadius: 20, justifyContent: 'center', backgroundColor: p.surface }}>
                <T size={14}>{label}</T>
              </Press>
            ))}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <T size={12} tone="faint">
              Optional. We only count the answer.
            </T>
            <Press
              haptic="none"
              hitSlop={12}
              onPress={() => {
                if (!preview) payReason.skip();
                setState('gone');
              }}>
              <T size={12} weight="medium" tone="soft">
                No thanks
              </T>
            </Press>
          </View>
        </>
      )}
    </View>
  );
}
