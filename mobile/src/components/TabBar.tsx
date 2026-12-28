import { router, usePathname } from 'expo-router';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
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

/**
 * Trays count themselves in and out, so the bar can step aside while one is up. A page
 * about the money itself (Cash) keeps a button at the foot, and hands over its way back.
 */
let open = 0;
let backs: Back[] = [];
/** One of the words on the black button at the foot of a page: Receive, Send, Buy, Sell. */
export type FootWord = { label: string; icon: IconName; go: () => void; off?: boolean };
/** `words`: the page's own, in place of Receive and Send. */
type Back = { go: () => void; words: readonly FootWord[] | null };
const listeners = new Set<() => void>();
function emit() {
  for (const l of listeners) l();
}
export function useTrayPresence(back?: () => void, words?: readonly FootWord[]) {
  const keeps = Boolean(back);
  const held = useRef<{ back?: () => void; words?: readonly FootWord[] }>({});
  useEffect(() => {
    held.current = { back, words };
  });
  // What they say. What they do is looked up when they are pressed, so a page drawn again doesn't redraw the bar.
  const said = words ? JSON.stringify(words.map((w) => [w.label, w.icon, Boolean(w.off)])) : null;
  useEffect(() => {
    const mine: Back = {
      go: () => held.current.back?.(),
      words: said ? (JSON.parse(said) as [string, IconName, boolean][]).map(([label, icon, off], i) => ({ label, icon, off, go: () => held.current.words?.[i]?.go() })) : null,
    };
    if (keeps) backs = [...backs, mine];
    else open += 1;
    emit();
    return () => {
      if (keeps) backs = backs.filter((b) => b !== mine);
      else open = Math.max(0, open - 1);
      emit();
    };
  }, [keeps, said]);
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const trayUp = () => open > 0;
const backNow = () => backs[backs.length - 1] ?? null;

/** Switches tab without stacking screens: each place is top level. */
export function goTab(href: Place) {
  router.replace(href);
}

/**
 * The foot of the app: the places on the left margin and a + on the right one, with
 * nothing around them. The + grows from the thumb into the menu and shrinks back. On a page
 * about the money itself (Cash, Invest, a coin) the places give way to a way back, and the +
 * widens into the two things money does there, in words: Receive and Send, or Buy and Sell.
 * `at` is for the preview screens, which stand at a route of their own.
 */
export function TabBar({ at }: { at?: Place }) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const { onboarded } = useSession();
  const hiddenByTray = useSyncExternalStore(subscribe, trayUp, trayUp);
  const back = useSyncExternalStore(subscribe, backNow, backNow);
  const onPage = back !== null;
  const actions = useActions();
  const [menu, setMenu] = useState(false);
  const here = at ?? path;
  const onTab = onboarded && TABS.some((t) => t.href === here);
  const show = onTab && !hiddenByTray;
  // A sheet came up, or the balance went out of reach: the menu has nothing to offer.
  if (menu && (!show || onPage || actions.length === 0)) setMenu(false);

  const shown = useSharedValue(show ? 1 : 0);
  useEffect(() => {
    shown.set(withTiming(show ? 1 : 0, motion));
  }, [show, shown]);
  const page = useSharedValue(onPage ? 1 : 0);
  useEffect(() => {
    page.set(withTiming(onPage ? 1 : 0, motion));
  }, [onPage, page]);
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
  const places = useAnimatedStyle(() => ({ opacity: 1 - page.value }));
  const way = useAnimatedStyle(() => ({ opacity: page.value, transform: [{ scale: 0.8 + page.value * 0.2 }] }));
  const veil = useAnimatedStyle(() => ({ opacity: grown.value * 0.78 }));

  if (!onTab) return null;

  const start = (a: Action) => {
    setMenu(false);
    askFor(a);
    if (here !== '/') goTab('/');
  };

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none" accessibilityViewIsModal={menu} onAccessibilityEscape={menu ? () => setMenu(false) : undefined}>
      {/* It leaves with the buttons: this stands above the sheets, and would wash out their last rows. */}
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, gone]}>
        <Fade height={foot + PLUS + 32} />
      </Animated.View>
      <Animated.View pointerEvents={show ? 'box-none' : 'none'} style={[StyleSheet.absoluteFill, rise]}>
        <Animated.View
          accessibilityRole="tablist"
          pointerEvents={onPage ? 'none' : 'auto'}
          accessibilityElementsHidden={menu || onPage}
          importantForAccessibility={menu || onPage ? 'no-hide-descendants' : 'auto'}
          style={[{ position: 'absolute', left: MARGIN - INSET - (REACH - ICON) / 2, bottom: foot, height: PLUS, flexDirection: 'row' }, places]}>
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
        </Animated.View>
        <Animated.View
          pointerEvents={onPage ? 'auto' : 'none'}
          accessibilityElementsHidden={!onPage}
          importantForAccessibility={onPage ? 'auto' : 'no-hide-descendants'}
          style={[{ position: 'absolute', left: MARGIN, bottom: foot }, way]}>
          <Press haptic="select" scaleTo={0.94} onPress={() => back?.go()} accessibilityLabel="Back" style={{ width: PLUS, height: PLUS, borderRadius: PLUS / 2, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ marginLeft: -2 }}>
              <Icon name="back" size={24} color={p.text} />
            </View>
          </Press>
        </Animated.View>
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
          page={page}
          onPage={onPage}
          words={back?.words ?? null}
          onPick={start}
        />
      </Animated.View>
    </View>
  );
}

const WAYS: { action: 'receive' | 'send'; icon: IconName }[] = [
  { action: 'receive', icon: 'down' },
  { action: 'send', icon: 'up' },
];

/** The + and the menu are one black shape: a circle on the margin that grows up and to the left until it is a sheet, or only to the left until it holds two words. */
function Menu({ open: up, grown, page, onPage, words: own, foot, actions, onToggle, onPick }: { open: boolean; grown: SharedValue<number>; /** 1 on a page that has the words instead of the +. */ page: SharedValue<number>; onPage: boolean; /** The page's own words. */ words: readonly FootWord[] | null; foot: number; actions: Action[]; onToggle: () => void; onPick: (a: Action) => void }) {
  const p = usePalette();
  const { width, height } = useWindowDimensions();
  const off = actions.length === 0;
  // The last list it had stays while it closes, so nothing jumps on the way down.
  const [list, setList] = useState(actions);
  if (!off && list.join() !== actions.join()) setList(actions);
  const wide = width - SHEET_SIDE * 2;
  const tall = Math.min(list.length * ROW + 26 + PLUS + 12, height - 120);

  const now: readonly FootWord[] = own ?? WAYS.map((w) => ({ label: ACTION_LABEL[w.action], icon: w.icon, off, go: () => onPick(w.action) }));
  // The page's words stay while it closes, as the list does.
  const [last, setLast] = useState(now);
  if (onPage && last !== now && (own ? last !== own : last.some((w, i) => w.label !== now[i]?.label || w.off !== now[i]?.off) || last.length !== now.length)) setLast(now);
  const ways = onPage ? now : last;

  // As wide as its words turn out to be, at the phone's own text size.
  const words = useSharedValue(PLUS);
  const shape = useAnimatedStyle(() => ({
    width: interpolate(grown.value, [0, 1], [PLUS + (words.value - PLUS) * page.value, wide]),
    height: interpolate(grown.value, [0, 1], [PLUS, tall]),
    right: interpolate(grown.value, [0, 1], [MARGIN, SHEET_SIDE]),
    bottom: interpolate(grown.value, [0, 1], [foot, foot - 12]),
    borderRadius: interpolate(grown.value, [0, 1], [PLUS / 2, 44]),
  }));
  // The + never moves on the screen: as the shape grows past it, it keeps its distance from the corner, and turns into the ×.
  const said = useAnimatedStyle(() => ({ opacity: interpolate(page.value, [0.4, 1], [0, 1], 'clamp') }));
  const plus = useAnimatedStyle(() => ({
    opacity: interpolate(page.value, [0, 0.4], [1, 0], 'clamp'),
    right: interpolate(grown.value, [0, 1], [0, MARGIN - SHEET_SIDE]),
    bottom: interpolate(grown.value, [0, 1], [0, 12]),
    transform: [{ rotate: `${grown.value * 45}deg` }],
  }));

  return (
    <Animated.View style={[{ position: 'absolute', backgroundColor: p.ink, overflow: 'hidden' }, shape]}>
      <View
        pointerEvents={up ? 'auto' : 'none'}
        accessibilityElementsHidden={!up}
        importantForAccessibility={up ? 'auto' : 'no-hide-descendants'}
        style={{ position: 'absolute', left: 0, bottom: PLUS + 12, width: wide }}>
        {list.map((a, i) => (
          <Row key={a} label={ACTION_LABEL[a]} grown={grown} after={list.length - 1 - i} onPress={() => onPick(a)} />
        ))}
      </View>
      <Animated.View
        pointerEvents={onPage ? 'auto' : 'none'}
        accessibilityElementsHidden={!onPage}
        importantForAccessibility={onPage ? 'auto' : 'no-hide-descendants'}
        onLayout={(e) => {
          const to = e.nativeEvent.layout.width;
          words.set(page.get() > 0.5 ? withTiming(to, motion) : to);
        }}
        style={[{ position: 'absolute', right: 0, bottom: 0, height: PLUS, flexDirection: 'row', paddingHorizontal: 8 }, said]}>
        {ways.map((w) => (
          <Press key={w.label} scaleTo={0.95} disabled={w.off} onPress={w.go} accessibilityLabel={w.label} accessibilityState={{ disabled: Boolean(w.off) }} style={{ height: PLUS, paddingHorizontal: 14, justifyContent: 'center' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, opacity: w.off ? 0.45 : 1 }}>
              <Icon name={w.icon} size={17} color={p.onInk} />
              <T size={15} weight="medium" tone="onInk" numberOfLines={1}>
                {w.label}
              </T>
            </View>
          </Press>
        ))}
      </Animated.View>
      <Animated.View pointerEvents={onPage ? 'none' : 'auto'} accessibilityElementsHidden={onPage} importantForAccessibility={onPage ? 'no-hide-descendants' : 'auto'} style={[{ position: 'absolute' }, plus]}>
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
