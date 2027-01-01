import { Image } from 'expo-image';
import { useState, type ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';

import { Amount } from '@/components/Amount';
import { Press } from '@/components/Press';
import { RibGlass } from '@/components/RibGlass';
import { T } from '@/components/T';
import { WordTabs } from '@/components/WordTabs';
import { usd } from '@/data/mock';
import { Avatar } from '@/flows/SendFlow';
import { ease, MARGIN, usePalette } from '@/theme';

export type Payee = { id?: string; /** A picture. Without one, their letter. */ face?: number; name: string; job: string; pay: number };

const ROW = 64;
/** Past this the glass goes on saying the same thing, and a very tall one is more than a phone will draw. */
const GLASS_ROWS = 10;
/** A longer list opens on its first ten, so what is under it stays in reach. */
const FOLD = 12;
/** The glass over the amounts alone, where who is paid can be seen. */
const AMOUNTS = 124;
const VIEWS = [
  { value: 'you', label: 'You see' },
  { value: 'others', label: 'Others see' },
] as const;

export const dollars = (v: number) => {
  const { whole, cents } = usd(v);
  return `$${whole}.${cents}`;
};

/** An amount in a coin of its own, to as many places as it needs. */
export const amountIn = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });

/** Their picture, their name and one thing about them. A button only where pressing it does something. */
function Who({ x, sub, pay, onPress, hint }: { x: Payee; sub: string; pay: string | null; onPress?: (x: Payee) => void; hint?: string }) {
  const p = usePalette();
  const style = { flex: 1, height: ROW, flexDirection: 'row', alignItems: 'center', gap: 14 } as const;
  const said = [x.name, sub, pay].filter(Boolean).join(', ');
  const inside = (
    <>
      {x.face ? <Image source={x.face} style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.line }} /> : <Avatar name={x.name} size={40} />}
      <View style={{ flex: 1 }}>
        <T size={15} weight="medium" numberOfLines={1}>
          {x.name}
        </T>
        <T size={13} tone="soft" numberOfLines={1}>
          {sub}
        </T>
      </View>
    </>
  );
  if (!onPress)
    return (
      <View accessible accessibilityLabel={said} style={style}>
        {inside}
      </View>
    );
  return (
    <Press haptic="select" scaleTo={0.985} onPress={() => onPress(x)} accessibilityLabel={said} accessibilityHint={hint} style={style}>
      {inside}
    </Press>
  );
}

/** A payday from both sides: the total and the list you see, and the glass everyone else does. */
export function PayList({
  title,
  team,
  note,
  sub,
  right,
  unit,
  total: said,
  under,
  sealed,
  others,
  othersNote,
  onPress,
  can,
  hint,
}: {
  title: string;
  team: readonly Payee[];
  /** Under the list, on your side. */
  note?: string;
  /** Under a name, instead of the job. */
  sub?: (x: Payee) => string;
  /** In place of a person's pay. */
  right?: (x: Payee) => ReactNode;
  /** The coin, when it isn't a dollar: amounts are then in it, without the $. */
  unit?: string;
  /** In place of everyone's pay added up. */
  total?: number;
  /** Between the total and the names. */
  under?: ReactNode;
  /** Amounts are hidden on Home: this opens on what others see. */
  sealed?: boolean;
  /** Where others see who is paid, and only the amounts are hidden (Solana, Starknet): what they see of each, whose account shows when not everyone's does, whether that is only the most there can be, and the line under it. */
  others?: { who: (x: Payee) => string; shown?: (x: Payee) => boolean; upTo?: boolean; note: string };
  /** Under the glass, where something of it shows after all. */
  othersNote?: string;
  onPress?: (x: Payee) => void;
  /** Who can be pressed, when not everyone can. */
  can?: (x: Payee) => boolean;
  hint?: string;
}) {
  const width = useWindowDimensions().width - MARGIN * 2;
  const [view, setView] = useState<'you' | 'others'>(sealed ? 'others' : 'you');
  const mine = view === 'you';
  const seen = others?.shown ? team.filter(others.shown).length : team.length;
  const glass = Math.min(team.length, GLASS_ROWS);
  const [open, setOpen] = useState(false);
  const folded = !open && team.length > FOLD;
  const shown = folded ? team.slice(0, 10) : team;
  const pays = (v: number) => (unit ? `${amountIn(v)} ${unit}` : dollars(v));
  const total = said ?? team.reduce((t, x) => t + x.pay, 0);
  return (
    <View style={{ paddingTop: 18 }}>
      <T size={13} weight="medium" tone="soft">
        {title}
      </T>
      <View style={{ height: 54, justifyContent: 'center', marginTop: 4, marginLeft: mine ? -2 : 0 }}>
        {mine && unit ? (
          <T size={42} weight="medium" tight numberOfLines={1} adjustsFontSizeToFit>
            {pays(total)}
          </T>
        ) : mine ? (
          <Amount value={total} size={42} />
        ) : (
          <Animated.View entering={FadeIn.duration(260)}>
            <T size={42} weight="medium" tight tnum={false} numberOfLines={1} adjustsFontSizeToFit>
              {others ? (seen ? `${others.upTo ? 'Up to ' : ''}${seen} ${seen === 1 ? 'account' : 'accounts'}` : 'No accounts') : `${team.length} payments`}
            </T>
          </Animated.View>
        )}
      </View>
      {under}
      <View style={{ marginTop: 6 }}>
        <WordTabs options={VIEWS} value={view} onChange={setView} />
      </View>
      <View style={{ marginTop: 8, height: ROW * (mine ? shown.length : glass) }}>
        {mine ? (
          shown.map((x, i) => (
            <Animated.View key={x.id ?? x.name} entering={FadeInDown.delay(Math.min(i, 10) * 40).duration(260).easing(ease)} style={{ height: ROW, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              <Who x={x} sub={sub?.(x) ?? x.job} pay={right?.(x) ? null : pays(x.pay)} onPress={can && !can(x) ? undefined : onPress} hint={hint} />
              {right?.(x) ?? (
                <T size={15} weight="medium" accessible={false} importantForAccessibility="no">
                  {pays(x.pay)}
                </T>
              )}
            </Animated.View>
          ))
        ) : others ? (
          <View style={{ flexDirection: 'row' }}>
            <View style={{ flex: 1 }}>
              {team.slice(0, glass).map((x) => (
                <View key={x.id ?? x.name} style={{ height: ROW, justifyContent: 'center' }}>
                  <T size={15} weight="medium" tnum={false}>
                    {others.who(x)}
                  </T>
                </View>
              ))}
            </View>
            <RibGlass width={AMOUNTS} height={ROW * glass} size={22} delay={0} shapes={team.slice(0, glass).map((_, i) => ({ text: '$0,000', x: 'end' as const, y: ROW * i + ROW / 2 + 8 }))} />
          </View>
        ) : (
          <RibGlass
            width={width}
            height={ROW * glass}
            size={22}
            delay={0}
            shapes={team.slice(0, glass).flatMap((_, i) => [
              { text: '000000', x: 14, y: ROW * i + ROW / 2 + 8 },
              { text: '$0,000', x: 'end' as const, y: ROW * i + ROW / 2 + 8 },
            ])}
          />
        )}
      </View>
      {mine && folded ? (
        <Press haptic="select" onPress={() => setOpen(true)} accessibilityLabel={`Show all ${team.length} people`} style={{ minHeight: 48, justifyContent: 'center' }}>
          <T size={15} weight="medium">
            {`Show all ${team.length}`}
          </T>
        </Press>
      ) : null}
      {mine && !note ? null : (
        <T size={13} tone="soft" style={{ marginTop: 14 }}>
          {mine ? note : (others?.note ?? othersNote ?? 'No names, no amounts, and nothing that says who paid.')}
        </T>
      )}
    </View>
  );
}
