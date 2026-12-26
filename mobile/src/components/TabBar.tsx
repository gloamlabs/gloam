import { router, usePathname } from 'expo-router';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { BackHandler, Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { ACTION_LABEL, askFor, useActions, type Action } from '@/actions';
import { Icon, type IconName } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { useSession } from '@/session';
import { ease, MARGIN, motion, usePalette } from '@/theme';

/** The three places. They start on the left margin; the + ends on the right one. */
const TABS: { href: '/' | '/history' | '/settings'; icon: IconName; label: string }[] = [
  { href: '/', icon: 'homeSolid', label: 'Home' },
  { href: '/history', icon: 'clockSolid', label: 'Activity' },
  { href: '/settings', icon: 'personSolid', label: 'You' },
];
type Place = (typeof TABS)[number]['href'];

/** The + is this wide, and everything at the foot is centred on it. */
const PLUS = 58;
const ICON = 27;
/** Each place's touch area: the icon and half the gap on either side. */
const REACH = 58;
/** The solid icons are drawn a little inside their grid; this puts the first one's edge on the margin. */
const INSET = 4;

/** The open menu: a sheet this far from the screen's sides, its rows this tall. */
const SHEET_SIDE = 12;
const ROW = 62;

/** Sits clear of the home indicator on iPhone and the gesture line on Android. */
const barBottom = (inset: number) => (Platform.OS === 'android' ? inset + 14 : inset > 0 ? inset + 10 : 20);

/** Room to leave under scrolling content so the last row clears the base buttons. */
export function useBarSpace() {
  const insets = useSafeAreaInsets();
  return barBottom(insets.bottom) + PLUS + 32;
}

/** Trays count themselves in and out, so the bar can step aside while one is up. */
let open = 0;
const listeners = new Set<() => void>();
function emit() {
  for (const l of listeners) l();
}
export function useTrayPresence() {
  useEffect(() => {
    open += 1;
    emit();
    return () => {
      open = Math.max(0, open - 1);
      emit();
    };
  }, []);
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const trayUp = () => open > 0;

/** Switches tab without stacking screens: each place is top level. */
export function goTab(href: Place) {
  router.replace(href);
}

/**
 * The foot of the app: the places on the left margin and a + on the right one, with
 * nothing around them. The + grows from the thumb into the menu and shrinks back.
 * `at` is for the preview screens, which stand at a route of their own.
 */
export function TabBar({ at }: { at?: Place }) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const { onboarded } = useSession();
  const hiddenByTray = useSyncExternalStore(subscribe, trayUp, trayUp);
  const actions = useActions();
  const [menu, setMenu] = useState(false);
  const here = at ?? path;
  const onTab = onboarded && TABS.some((t) => t.href === here);
  const show = onTab && !hiddenByTray;
  // A sheet came up, or the balance went out of reach: the menu has nothing to offer.
  if (menu && (!show || actions.length === 0)) setMenu(false);

  const shown = useSharedValue(show ? 1 : 0);
  useEffect(() => {
    shown.set(withTiming(show ? 1 : 0, motion));
  }, [show, shown]);
  const grown = useSharedValue(0);
  useEffect(() => {
    grown.set(withTiming(menu ? 1 : 0, { duration: menu ? 420 : 260, easing: ease }));
  }, [menu, grown]);

  // Android's back button closes the menu before it leaves the app.
  useEffect(() => {
    if (!menu) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setMenu(false);
      return true;
    });
    return () => sub.remove();
  }, [menu]);

  const foot = barBottom(insets.bottom);
  const rise = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ translateY: (1 - shown.value) * 24 }] }));
  const gone = useAnimatedStyle(() => ({ opacity: shown.value }));
  const veil = useAnimatedStyle(() => ({ opacity: grown.value * 0.78 }));

  if (!onTab) return null;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none" accessibilityViewIsModal={menu} onAccessibilityEscape={menu ? () => setMenu(false) : undefined}>
      {/* It leaves with the buttons: this stands above the sheets, and would wash out their last rows. */}
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, gone]}>
        <Fade height={foot + PLUS + 32} />
      </Animated.View>
      <Animated.View pointerEvents={show ? 'box-none' : 'none'} style={[StyleSheet.absoluteFill, rise]}>
        <View
          accessibilityRole="tablist"
          accessibilityElementsHidden={menu}
          importantForAccessibility={menu ? 'no-hide-descendants' : 'auto'}
          style={{ position: 'absolute', left: MARGIN - INSET - (REACH - ICON) / 2, bottom: foot, height: PLUS, flexDirection: 'row' }}>
          {TABS.map((t) => {
            const active = t.href === here;
            return (
              <Press
                key={t.href}
                haptic="select"
                scaleTo={0.9}
                accessibilityRole="tab"
                accessibilityLabel={t.label}
                accessibilityState={{ selected: active }}
                onPress={() => (active ? null : goTab(t.href))}
                style={{ width: REACH, height: PLUS, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name={t.icon} size={ICON} color={active ? p.ink : p.off} />
              </Press>
            );
          })}
        </View>
        <Animated.View pointerEvents={menu ? 'auto' : 'none'} style={[StyleSheet.absoluteFill, { backgroundColor: p.bg }, veil]}>
          {/* Tapping away is for sight; a screen reader has the close button and the escape gesture. */}
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setMenu(false)} accessible={false} importantForAccessibility="no" />
        </Animated.View>
        <Menu
          open={menu}
          grown={grown}
          foot={foot}
          actions={actions}
          onToggle={() => setMenu(!menu)}
          onPick={(a) => {
            setMenu(false);
            askFor(a);
            if (here !== '/') goTab('/');
          }}
        />
      </Animated.View>
    </View>
  );
}

/** The + and the menu are one black shape: a circle on the margin that grows up and to the left until it is a sheet. */
function Menu({ open: up, grown, foot, actions, onToggle, onPick }: { open: boolean; grown: SharedValue<number>; foot: number; actions: Action[]; onToggle: () => void; onPick: (a: Action) => void }) {
  const p = usePalette();
  const { width, height } = useWindowDimensions();
  const off = actions.length === 0;
  // The last list it had stays while it closes, so nothing jumps on the way down.
  const [list, setList] = useState(actions);
  if (!off && list.join() !== actions.join()) setList(actions);
  const wide = width - SHEET_SIDE * 2;
  const tall = Math.min(list.length * ROW + 26 + PLUS + 12, height - 120);

  const shape = useAnimatedStyle(() => ({
    width: interpolate(grown.value, [0, 1], [PLUS, wide]),
    height: interpolate(grown.value, [0, 1], [PLUS, tall]),
    right: interpolate(grown.value, [0, 1], [MARGIN, SHEET_SIDE]),
    bottom: interpolate(grown.value, [0, 1], [foot, foot - 12]),
    borderRadius: interpolate(grown.value, [0, 1], [PLUS / 2, 44]),
  }));
  // The + never moves on the screen: as the shape grows past it, it keeps its distance from the corner, and turns into the ×.
  const plus = useAnimatedStyle(() => ({
    right: interpolate(grown.value, [0, 1], [0, MARGIN - SHEET_SIDE]),
    bottom: interpolate(grown.value, [0, 1], [0, 12]),
    transform: [{ rotate: `${grown.value * 45}deg` }],
  }));

  return (
    <Animated.View style={[{ position: 'absolute', backgroundColor: p.ink, overflow: 'hidden', borderCurve: 'continuous' }, shape]}>
      <View
        pointerEvents={up ? 'auto' : 'none'}
        accessibilityElementsHidden={!up}
        importantForAccessibility={up ? 'auto' : 'no-hide-descendants'}
        style={{ position: 'absolute', left: 0, bottom: PLUS + 12, width: wide }}>
        {list.map((a, i) => (
          <Row key={a} label={ACTION_LABEL[a]} grown={grown} after={list.length - 1 - i} onPress={() => onPick(a)} />
        ))}
      </View>
      <Animated.View style={[{ position: 'absolute' }, plus]}>
        <Press
          onPress={onToggle}
          disabled={off}
          scaleTo={0.92}
          accessibilityLabel={up ? 'Close' : 'Send, receive and more'}
          accessibilityState={{ expanded: up, disabled: off }}
          style={{ width: PLUS, height: PLUS, alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ opacity: off ? 0.4 : 1 }}>
            <Icon name="plus" size={26} color={p.onInk} />
          </View>
        </Press>
      </Animated.View>
    </Animated.View>
  );
}

/** One thing to do, in big light type. They arrive from the thumb upwards. */
function Row({ label, grown, after, onPress }: { label: string; grown: SharedValue<number>; after: number; onPress: () => void }) {
  const from = 0.3 + after * 0.07;
  const arrive = useAnimatedStyle(() => {
    const t = Math.min(1, Math.max(0, (grown.value - from) / 0.35));
    return { opacity: t, transform: [{ translateY: (1 - t) * 14 }] };
  });
  return (
    <Animated.View style={arrive}>
      <Press haptic="select" scaleTo={0.98} onPress={onPress} accessibilityLabel={label} style={{ height: ROW, justifyContent: 'center', paddingHorizontal: 28 }}>
        <T size={26} weight="medium" tone="onInk" tight numberOfLines={1}>
          {label}
        </T>
      </Press>
    </Animated.View>
  );
}

/** What scrolls goes out of sight under the base buttons instead of running behind them. */
function Fade({ height }: { height: number }) {
  const p = usePalette();
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height }}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="foot" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={p.bg} stopOpacity={0} />
            <Stop offset="0.2" stopColor={p.bg} stopOpacity={0.55} />
            <Stop offset="0.4" stopColor={p.bg} stopOpacity={1} />
            <Stop offset="1" stopColor={p.bg} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#foot)" />
      </Svg>
    </View>
  );
}
