import * as Haptics from 'expo-haptics';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { Keypad, nextAmount, TypedAmount } from '@/components/Keypad';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { usePalette } from '@/theme';

/**
 * How much: the amount on the margin where the balance sits on Home, one line about it, the
 * choices that go with it, and the keys by the thumb. A key that can't be used shakes the amount.
 */
export function AmountPage({
  title,
  stepKey = 'amount',
  onClose,
  onBack,
  locked,
  typed,
  onType,
  places = 2,
  prefix = '$',
  line,
  wrong,
  onMax,
  label = 'Next',
  ready,
  onNext,
  waiting,
  children,
}: {
  title: string;
  stepKey?: string;
  onClose: () => void;
  onBack?: () => void;
  locked?: boolean;
  typed: string;
  onType: (typed: string) => void;
  places?: number;
  prefix?: string;
  line: ReactNode;
  /** The line says what is wrong. */
  wrong?: boolean;
  onMax?: () => void;
  label?: string;
  ready: boolean;
  onNext: () => void;
  /** Shown in place of the button while the network is asked. */
  waiting?: ReactNode;
  children?: ReactNode;
}) {
  const p = usePalette();
  const [shake, setShake] = useState(0);
  const refuse = () => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    setShake((s) => s + 1);
  };
  return (
    <Tray
      page
      title={title}
      stepKey={stepKey}
      onClose={onClose}
      onBack={onBack}
      locked={locked}
      footer={
        <View style={{ gap: 10 }}>
          <Keypad
            onKey={(k) => {
              if (locked) return;
              const n = nextAmount(typed, k, places);
              if (n === null) refuse();
              else onType(n);
            }}
          />
          {waiting ?? <Button label={label} large kind={ready ? 'primary' : 'secondary'} onPress={() => (ready ? onNext() : refuse())} />}
        </View>
      }>
      <View style={{ paddingTop: 22 }}>
        <TypedAmount value={typed} shakeKey={shake} prefix={prefix} left />
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 32 }}>
          {typeof line === 'string' ? (
            <T size={14} tone={wrong ? 'danger' : 'soft'} announce={wrong} style={{ flexShrink: 1 }}>
              {line}
            </T>
          ) : (
            (line ?? <View />)
          )}
          {onMax ? (
            <Press haptic="select" hitSlop={8} accessibilityLabel="Use the most you can" disabled={locked} onPress={onMax} style={{ paddingHorizontal: 14, height: 32, borderRadius: 16, justifyContent: 'center', backgroundColor: p.surface }}>
              <T size={13} weight="medium">
                Max
              </T>
            </Press>
          ) : null}
        </View>
        {children ? <View style={{ marginTop: 18, gap: 12 }}>{children}</View> : null}
      </View>
    </Tray>
  );
}
