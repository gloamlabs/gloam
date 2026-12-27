import { View } from 'react-native';

import { Button } from '@/components/Button';
import { PayList, type Payee } from '@/components/PayList';
import { SlideToConfirm } from '@/components/Slide';
import { Tray } from '@/components/Tray';

/*
 * DESIGN ONLY. A payday someone else set up, for this person to approve: on gloam.trade today,
 * not on the phone. Only app/dev-flows opens this page, with a made-up team.
 */

/** Someone else set the run up. Nothing is paid until this person slides. */
export function PayrollApprove({ by, team, paying, onApprove, onSendBack, onClose }: { by: string; team: readonly Payee[]; paying?: boolean; onApprove: () => void; onSendBack: () => void; onClose: () => void }) {
  return (
    <Tray
      page
      title="Payroll"
      stepKey="approve"
      onClose={onClose}
      locked={paying}
      footer={
        <View style={{ gap: 8 }}>
          {paying ? null : <Button label="Send it back" kind="quiet" onPress={onSendBack} />}
          <SlideToConfirm label="Slide to approve" working={paying ? 'Paying privately' : undefined} onDone={onApprove} />
        </View>
      }>
      <PayList title={`Set up by ${by}, ${team.length} people`} team={team} note="Nothing is paid until you approve. If the list changes, it comes back to you." />
    </Tray>
  );
}
