import type { ReactNode } from 'react';
import { View } from 'react-native';

import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { BIO_NAME } from '@/data/platform';

/**
 * The last look before money moves: what it is for, how much, what others will see
 * (children), and the slide by the thumb with anything that went wrong right above it.
 */
export function ReviewPage({
  title = 'Review',
  stepKey = 'review',
  onClose,
  onBack,
  locked,
  picture,
  amount,
  sub,
  problem,
  denied = 0,
  action,
  children,
}: {
  title?: string;
  stepKey?: string;
  onClose: () => void;
  onBack?: () => void;
  locked?: boolean;
  picture: ReactNode;
  amount: string;
  sub?: string;
  problem?: string | null;
  /** How many times Face ID said no: the line comes back each time. */
  denied?: number;
  action: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Tray
      page
      title={title}
      stepKey={stepKey}
      onClose={onClose}
      onBack={onBack}
      locked={locked}
      footer={
        <View style={{ gap: 12 }}>
          {problem ? (
            <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
              {problem}
            </T>
          ) : denied > 0 ? (
            <T size={14} tone="danger" announce key={denied} style={{ textAlign: 'center' }}>
              {`Not confirmed with ${BIO_NAME}. Slide again to try.`}
            </T>
          ) : null}
          {action}
        </View>
      }>
      <View style={{ paddingTop: 18 }}>
        <View style={{ flexDirection: 'row' }}>{picture}</View>
        <T size={46} weight="medium" tight tnum={false} adjustsFontSizeToFit numberOfLines={1} style={{ marginTop: 14, marginLeft: -2, letterSpacing: -1.2 }}>
          {amount}
        </T>
        {sub ? (
          <T size={14} tone="soft" style={{ marginTop: 4 }}>
            {sub}
          </T>
        ) : null}
        <View style={{ marginTop: 26, gap: 16 }}>{children}</View>
      </View>
    </Tray>
  );
}
