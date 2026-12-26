/**
 * The top of a claim link's screen: where the link stands in one short line,
 * then the payment itself. The amount and network come from the link, so they
 * are there while the network is still being asked.
 */
import { Image } from 'expo-image';
import { View } from 'react-native';

import { Skeleton } from '@/components/Loaders';
import { T } from '@/components/T';
import { CLAIM_HELP, CLAIM_TITLE, type ClaimShown } from '@/data/claimCopy';
import { networkNamed } from '@/data/networks';
import { tokenLogo } from '@/money/tokenLogo';
import { usePalette } from '@/theme';

export type ClaimPayment = { amount: string; symbol?: string; network: string; old?: boolean; note?: string };

export function ClaimHead({ state, payment }: { state: ClaimShown; payment: ClaimPayment | null }) {
  const p = usePalette();
  const logo = payment?.symbol ? tokenLogo(payment.symbol) : undefined;
  const live = state === 'ready' || state === 'unknown' || state === 'locked';
  return (
    <View style={{ alignItems: 'center', paddingTop: 18, gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: live ? p.seal : p.textFaint }} />
        <T size={14} tone="soft" announce>
          {CLAIM_TITLE[state]}
        </T>
      </View>
      {payment ? (
        <T size={34} weight="medium">
          {payment.amount}
        </T>
      ) : (
        <Skeleton width={150} height={54} radius={14} />
      )}
      {payment ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {logo ? <Image source={logo} style={{ width: 20, height: 20, borderRadius: 10 }} /> : null}
          <Image source={networkNamed(payment.network).logo} style={{ width: 20, height: 20, borderRadius: 6 }} />
          <T size={14} tone="soft">
            {`On ${payment.network}${payment.old ? ', old vault' : ''}`}
          </T>
        </View>
      ) : (
        <Skeleton width={96} height={20} radius={8} />
      )}
      {payment?.note ? (
        <T size={14} tone="soft" style={{ textAlign: 'center' }}>
          {`“${payment.note}”`}
        </T>
      ) : null}
      {CLAIM_HELP[state] ? (
        <T size={14} tone="soft" style={{ textAlign: 'center', marginTop: 6, paddingHorizontal: 12 }}>
          {CLAIM_HELP[state]}
        </T>
      ) : null}
    </View>
  );
}
