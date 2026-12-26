import type { ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { paneOn } from '@/components/DoneGlass';
import { Waiting } from '@/components/Loaders';
import { RibGlass } from '@/components/RibGlass';
import { Tray } from '@/components/Tray';
import { MARGIN } from '@/theme';

/** Work this phone does behind the glass (sealing a backup, opening a wallet), and what it is doing, in one line. */
export function WorkPage({ stepKey = 'working', onClose, children, ...waiting }: { stepKey?: string; onClose: () => void; children?: ReactNode } & Omit<Parameters<typeof Waiting>[0], 'inline'>) {
  const { width, height } = useWindowDimensions();
  const h = paneOn(height);
  return (
    <Tray page title="" stepKey={stepKey} onClose={onClose} locked>
      <View style={{ height: h, marginTop: 4, marginBottom: 22 }}>
        <RibGlass width={width - MARGIN * 2} height={h} corner={28} />
      </View>
      <Waiting {...waiting} />
      {children}
    </Tray>
  );
}
