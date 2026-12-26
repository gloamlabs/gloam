import { Image } from 'expo-image';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { spokenAmount } from '@/components/Amount';
import { Icon } from '@/components/Icon';
import { Skeleton } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { avatars } from '@/data/avatars';
import { usd } from '@/data/mock';
import { usePalette } from '@/theme';

/** Pictures on a tile are this big. */
const PICTURE = 28;
/** A tile is never shorter than this; it grows to share what the screen has left. */
const TILE_H = 112;
const GAP = 10;

/** Pictures side by side, each over the one before it, parted by a ring of the tile's own colour. */
function Overlap({ children, radius }: { children: ReactNode[]; radius: number }) {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row', height: PICTURE }}>
      {children.map((c, i) => (
        <View key={i} style={{ margin: -2, marginLeft: i === 0 ? -2 : -9, padding: 2, height: PICTURE + 4, borderRadius: radius + 2, backgroundColor: p.surface }}>
          {c}
        </View>
      ))}
    </View>
  );
}

/** Real logos. Never an icon in a box. */
export function Pictures({ list, back }: { list: readonly number[]; /** Stands behind a picture that is see-through. */ back?: string }) {
  const radius = PICTURE / 2;
  return (
    <Overlap radius={radius}>
      {list.map((source, i) => (
        <Image key={i} source={source} style={{ width: PICTURE, height: PICTURE, borderRadius: radius, backgroundColor: back }} />
      ))}
    </Overlap>
  );
}

/** A team, as the app draws one. Nobody's real face, so no name ever stands beside them. */
export function Faces() {
  const p = usePalette();
  return <Pictures list={TEAM} back={p.line} />;
}

const TEAM = [avatars.yomi, avatars.robin, avatars.kris, avatars.romeo].flatMap((f) => f ?? []);
/** Two by two, sharing the height the screen has left. One under the other when the phone's text is large. */
export function Tiles({ stack, children }: { stack: boolean; children: [ReactNode, ReactNode, ReactNode, ReactNode] }) {
  const [a, b, c, d] = children;
  if (stack) return <View style={{ gap: GAP, marginTop: 12 }}>{children}</View>;
  return (
    <View style={{ flexGrow: 1, maxHeight: 2 * 200 + GAP, gap: GAP, marginTop: 12 }}>
      <View style={{ flexGrow: 1, flexDirection: 'row', gap: GAP }}>
        {a}
        {b}
      </View>
      <View style={{ flexGrow: 1, flexDirection: 'row', gap: GAP }}>
        {c}
        {d}
      </View>
    </View>
  );
}

/** Plain corners: the smooth kind bends a shape this size all the way round, and it looks inflated. */
const RADIUS = 20;
const frame = { flex: 1, minHeight: TILE_H, borderRadius: RADIUS } as const;

/** Where a tile will be, while the balance opens. */
export function TileSoon() {
  return (
    <View style={[frame, { overflow: 'hidden' }]}>
      <Skeleton width="100%" height={0} radius={RADIUS} style={{ flex: 1 }} />
    </View>
  );
}

/** One part of your money, or one choice: a picture, what it is, and what it says now. `usd` is an amount, and hides with the rest. */
export function Tile({ picture, label, onPress, hint, ...says }: { picture: ReactNode; label: string; onPress: () => void; hint?: string } & ({ value: string } | { usd: number; sealed: boolean })) {
  const p = usePalette();
  const spoken = 'usd' in says ? spokenAmount(says.usd, says.sealed) : says.value;
  const { whole, cents } = 'usd' in says ? usd(says.usd) : { whole: '', cents: '' };
  return (
    <Press haptic="select" scaleTo={0.98} onPress={onPress} accessibilityLabel={`${label}, ${spoken}`} accessibilityHint={hint} style={[frame, { backgroundColor: p.surface, padding: 18, justifyContent: 'space-between', gap: 8 }]}>
      <View style={{ alignItems: 'flex-start' }}>{picture}</View>
      <View style={{ gap: 1 }}>
        <T size={13} weight="medium" tone="soft" numberOfLines={1}>
          {label}
        </T>
        {'usd' in says && says.sealed ? (
          <T size={18} weight="medium" tone="soft" numberOfLines={1} style={{ letterSpacing: -0.3 }}>
            Hidden
          </T>
        ) : (
          <T size={18} weight="medium" tnum={false} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={{ letterSpacing: -0.3 }}>
            {'usd' in says ? `$${whole}` : says.value}
            {'usd' in says ? (
              <T size={18} weight="medium" tnum={false} style={{ letterSpacing: -0.3, color: p.off }}>
                .{cents}
              </T>
            ) : null}
          </T>
        )}
      </View>
    </Press>
  );
}

/** Something Home has to say, one plain sentence and what it leads to. */
export function Notice({ title, sub, onPress, announce }: { title: string; sub?: string; onPress: () => void; /** Read out when it appears. */ announce?: boolean }) {
  const p = usePalette();
  return (
    <Press
      haptic="select"
      scaleTo={0.985}
      onPress={onPress}
      accessibilityLabel={sub ? `${title}. ${sub}` : title}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 16, paddingLeft: 18, paddingRight: 16, borderRadius: 20, backgroundColor: p.surface }}>
      <View style={{ flex: 1, gap: 1 }}>
        <T size={15} weight="medium" announce={announce}>
          {title}
        </T>
        {sub ? (
          <T size={13} tone="soft">
            {sub}
          </T>
        ) : null}
      </View>
      <Icon name="chevron" size={17} color={p.textSoft} />
    </Press>
  );
}

/** A way to begin, in a list of them: a line of its own, set apart by a hair. */
export function Way({ title, sub, onPress, first }: { title: string; sub?: string; onPress: () => void; first?: boolean }) {
  const p = usePalette();
  return (
    <Press
      haptic="select"
      scaleTo={0.985}
      onPress={onPress}
      accessibilityLabel={sub ? `${title}. ${sub}` : title}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 56, paddingVertical: 15, borderTopWidth: first ? 0 : 1, borderTopColor: p.line }}>
      <View style={{ flex: 1, gap: 1 }}>
        <T size={15} weight="medium">
          {title}
        </T>
        {sub ? (
          <T size={13} tone="soft">
            {sub}
          </T>
        ) : null}
      </View>
      <Icon name="chevron" size={17} color={p.textSoft} />
    </Press>
  );
}
