import type { ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { Button } from '@/components/Button';
import { DoneGlass } from '@/components/DoneGlass';
import { Icon, type IconName } from '@/components/Icon';
import { Lines } from '@/components/Lines';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { usePalette } from '@/theme';

const FLAT = Array.from({ length: 36 }, () => 2);
const none = () => false;

type EndProps = {
  stepKey?: string;
  title: string;
  /** Large, for an amount. A sentence stays at title size. */
  big?: boolean;
  sub?: ReactNode;
  onClose: () => void;
  /** In place of the one Done button. */
  footer?: ReactNode;
  children?: ReactNode;
};

/** An icon on a disc, to stand in front of the glass where there is no face or coin to show. */
export function EndIcon({ name }: { name: IconName }) {
  const p = usePalette();
  return (
    <View style={{ width: 88, height: 88, borderRadius: 44, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={name} size={34} color={p.text} />
    </View>
  );
}

function Words({ title, big, sub }: Pick<EndProps, 'title' | 'big' | 'sub'>) {
  return (
    <View style={{ marginTop: 22, gap: 6 }}>
      <T size={big ? 42 : 28} weight="medium" tight tnum={false} adjustsFontSizeToFit={big} numberOfLines={big ? 1 : 3}>
        {title}
      </T>
      {typeof sub === 'string' ? (
        <T size={15} tone="soft" announce>
          {sub}
        </T>
      ) : (
        sub
      )}
    </View>
  );
}

/** The end of something that went through: the glass closed over it, who or what it was in front, and one way out. */
export function EndPage({ stepKey = 'done', front, glass, landed, title, big, sub, onClose, footer, children }: EndProps & { front?: ReactNode; /** How tall the glass is, where something under it has to be in sight too. */ glass?: number; /** Gives the success tap. Leave it off where the flow already did. */ landed?: boolean }) {
  return (
    <Tray page bare stepKey={stepKey} onClose={onClose} footer={footer ?? <Button label="Done" large onPress={onClose} />}>
      <DoneGlass landed={landed} height={glass}>{front}</DoneGlass>
      <Words title={title} big={big} sub={sub} />
      {children}
    </Tray>
  );
}

/** The end of something that did not go through, or that nobody can confirm yet: the lines lie flat, and nothing is closed over. */
export function FlatPage({ stepKey = 'flat', title, big, sub, onClose, footer, children }: EndProps) {
  const { height } = useWindowDimensions();
  return (
    <Tray page bare stepKey={stepKey} onClose={onClose} footer={footer ?? <Button label="Done" large onPress={onClose} />}>
      <View style={{ height: Math.round(Math.min(300, height * 0.3)), justifyContent: 'flex-end' }}>
        <Lines heights={FLAT} lit={none} height={40} />
      </View>
      <Words title={title} big={big} sub={sub} />
      {children}
    </Tray>
  );
}
