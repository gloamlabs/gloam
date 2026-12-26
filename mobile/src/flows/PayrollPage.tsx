import { View } from 'react-native';

import { Button } from '@/components/Button';
import { PayList, type Payee } from '@/components/PayList';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { avatars } from '@/data/avatars';
import { openPage } from '@/links/page';

/** A made-up team, said to be one on the page. The faces are the app's own drawings. */
export const SAMPLE_TEAM: Payee[] = [
  { face: avatars.yomi, name: 'Yomi', job: 'Design', pay: 1400 },
  { face: avatars.robin, name: 'Robin', job: 'Engineering', pay: 1800 },
  { face: avatars.kris, name: 'Kris', job: 'Support', pay: 900 },
  { face: avatars.romeo, name: 'Romeo', job: 'Growth', pay: 1100 },
];

/**
 * Payroll, from both sides: the list you see, and the glass everyone else does. Runs are made
 * on gloam.trade for now, so the button goes there; this page shows how one looks.
 */
export function PayrollPage({ onClose }: { onClose: () => void }) {
  return (
    <Tray
      page
      title="Payroll"
      stepKey="payroll"
      onClose={onClose}
      footer={
        <View style={{ gap: 14 }}>
          <T size={13} tone="soft" style={{ textAlign: 'center' }}>
            An example team. For now, payroll runs on gloam.trade.
          </T>
          <Button label="Open payroll" large external onPress={() => void openPage('https://www.gloam.trade/app/payroll')} />
        </View>
      }>
      <PayList title="Friday, 4 people" team={SAMPLE_TEAM} note="Paid in one go, each person privately. Someone else can approve it first." />
    </Tray>
  );
}
