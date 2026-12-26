import { View } from 'react-native';

import { Button } from '@/components/Button';
import { T } from '@/components/T';
import { CoinStacks } from '@/components/CoinStacks';
import { Faces } from '@/components/Tile';
import { Tray } from '@/components/Tray';
import { openPage } from '@/links/page';

/**
 * What Home's Earn, Invest and Payroll tiles open while the app can't do them itself.
 * Each says what it is for and what is true today: no rate, no date and no number that isn't real.
 */
const PAYROLL = 'https://www.gloam.trade/app/payroll';

export function EarnTray({ rate, onClose }: { /** What Aave pays now (money/earnRate). */ rate: string | null; onClose: () => void }) {
  return (
    <Tray title="Earn" stepKey="earn" onClose={onClose}>
      <View style={{ paddingTop: 22, gap: 20 }}>
        <CoinStacks height={64} />
        <T size={14} tone="soft">
          {rate ? `Dollars lent on Aave earn up to ${rate}% a year right now. The rate moves, and lending can lose money.` : 'Put part of your balance to work, and take it back when you need it. Rates move, and lending can lose money.'}
        </T>
        <T size={14} weight="medium">
          Earn isn’t open yet. None of your money is lent out.
        </T>
      </View>
    </Tray>
  );
}

export function InvestTray({ onClose, onAdd }: { onClose: () => void; onAdd?: () => void }) {
  return (
    <Tray title="Invest" stepKey="invest" onClose={onClose}>
      <View style={{ paddingTop: 12, gap: 20 }}>
        <T size={14} tone="soft">
          Coins with a price that moves, like ETH, kept in the same private balance. Add some and they show here. Buying them inside the app isn’t open yet.
        </T>
        {onAdd ? <Button label="Add coins" large onPress={onAdd} /> : null}
      </View>
    </Tray>
  );
}

export function PayrollTray({ onClose }: { onClose: () => void }) {
  return (
    <Tray title="Payroll" stepKey="payroll" onClose={onClose}>
      <View style={{ paddingTop: 22, gap: 20 }}>
        <Faces />
        <T size={14} tone="soft">
          Pay a whole team in one go. Each person gets a private payment, and nobody outside sees who was paid or how much. For now, payroll runs on gloam.trade.
        </T>
        <Button label="Open payroll" large external onPress={() => void openPage(PAYROLL)} />
      </View>
    </Tray>
  );
}
