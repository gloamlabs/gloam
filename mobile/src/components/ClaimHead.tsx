/**
 * A claim link's page: the glass with the payment behind it until the link has said what it
 * holds, then the amount in front, and where the link stands in one short line. The amount
 * and network come from the link, so they are there while the network is still being asked.
 */
import { Image } from 'expo-image';
import { useWindowDimensions, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { paneOn } from '@/components/DoneGlass';
import { Skeleton } from '@/components/Loaders';
import { RibGlass } from '@/components/RibGlass';
import { T } from '@/components/T';
import { CLAIM_HELP, CLAIM_TITLE, type ClaimShown } from '@/data/claimCopy';
import { networkNamed } from '@/data/networks';
import { tokenLogo } from '@/money/tokenLogo';
import { ease, MARGIN } from '@/theme';

export type ClaimPayment = { amount: string; symbol?: string; network: string; old?: boolean; note?: string };

export function ClaimHead({ state, payment, short }: { state: ClaimShown; payment: ClaimPayment | null; /** Leaves room for a keyboard under it. */ short?: boolean }) {
  const { width, height } = useWindowDimensions();
  const logo = payment?.symbol ? tokenLogo(payment.symbol) : undefined;
  const w = width - MARGIN * 2;
  const h = short ? 150 : Math.round(paneOn(height) * 0.86);
  return (
    <View style={{ paddingTop: 8 }}>
      <View style={{ height: h }}>
        <RibGlass width={w} height={h} corner={28} />
        {payment ? (
          <Animated.View entering={FadeInDown.delay(420).duration(360).easing(ease)} style={{ position: 'absolute', left: 16, right: 16, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
            <T size={short ? 38 : 52} weight="medium" tone={state === 'claimed' || state === 'empty' ? 'soft' : undefined} tight tnum={false} adjustsFontSizeToFit numberOfLines={1}>
              {payment.amount}
            </T>
          </Animated.View>
        ) : null}
      </View>
      <T size={28} weight="medium" tight announce style={{ marginTop: 22 }}>
        {CLAIM_TITLE[state]}
      </T>
      {payment ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
          {logo ? <Image source={logo} style={{ width: 20, height: 20, borderRadius: 10 }} /> : null}
          <Image source={networkNamed(payment.network).logo} style={{ width: 20, height: 20, borderRadius: 6 }} />
          <T size={14} tone="soft">
            {`On ${payment.network}${payment.old ? ', old vault' : ''}`}
          </T>
        </View>
      ) : (
        <Skeleton width={120} height={18} radius={8} style={{ marginTop: 10 }} />
      )}
      {payment?.note ? (
        <T size={14} style={{ marginTop: 12 }}>
          {`“${payment.note}”`}
        </T>
      ) : null}
      {CLAIM_HELP[state] ? (
        <T size={14} tone="soft" style={{ marginTop: 10 }}>
          {CLAIM_HELP[state]}
        </T>
      ) : null}
    </View>
  );
}
