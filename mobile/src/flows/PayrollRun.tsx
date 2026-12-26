import { View } from 'react-native';

import { Button } from '@/components/Button';
import { Fact } from '@/components/Facts';
import { PayList, type Payee } from '@/components/PayList';
import { Press } from '@/components/Press';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';

/*
 * DESIGN ONLY. Payroll runs on gloam.trade; these two pages are how a run would be approved
 * and looked back on from the phone. Only app/dev-flows opens them, with a made-up team.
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

/** After it: who has theirs, whose link is still closed, and the two things a business does next. */
export function PayrollPaid({
  team,
  unopened,
  onShare,
  onExport,
  onProve,
  onClose,
}: {
  team: readonly Payee[];
  /** Names whose claim link nobody has opened. */
  unopened: readonly string[];
  onShare: (name: string) => void;
  onExport: () => void;
  onProve: () => void;
  onClose: () => void;
}) {
  const closed = (x: Payee) => unopened.includes(x.name);
  return (
    <Tray page title="Payroll" stepKey="paid" onClose={onClose} footer={<Button label="Done" large onPress={onClose} />}>
      <PayList
        title={`Paid, all ${team.length} people`}
        team={team}
        sub={(x) => (closed(x) ? 'Link not opened yet' : 'Paid')}
        right={(x) =>
          closed(x) ? (
            <Press haptic="select" onPress={() => onShare(x.name)} accessibilityLabel={`Share the link for ${x.name}`} style={{ minHeight: 44, justifyContent: 'center' }}>
              <T size={15} weight="medium">
                Share link
              </T>
            </Press>
          ) : undefined
        }
      />
      <View style={{ marginTop: 10 }}>
        <Fact label="For your accountant" value="Export" onPress={onExport} />
        <Fact label="Prove the total" value="Make a proof" onPress={onProve} />
      </View>
    </Tray>
  );
}
