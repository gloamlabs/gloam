import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BackHandler, PanResponder, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  FadeInRight,
  LinearTransition,
  makeMutable,
  runOnJS,
  SlideInDown,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type EntryAnimationsValues,
  type ExitAnimationsValues,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/Icon';
import { useKeyboardHeight } from '@/components/useKeyboardLift';
import { Press } from '@/components/Press';
import { useBarSpace, useTrayPresence, type FootWord } from '@/components/TabBar';
import { T } from '@/components/T';
import { ease, MARGIN, motion, usePalette } from '@/theme';

const morph = LinearTransition.duration(300).easing(ease);

/**
 * One tray handing over to the next (balance to cash out, a sent payment to its
 * receipt): the sheet should not drop and rise again. The tray that leaves
 * vanishes on the spot, the backdrop stays, and the new tray grows or shrinks
 * out of the old one's outline, so it reads as one sheet changing its content.
 */
const handing = makeMutable(0);
let handFrom = { height: 0, at: 0 };
let lastHeight = 0;

/** Call right before closing one tray and opening the next. */
export function handOff() {
  handFrom = { height: lastHeight, at: Date.now() };
  handing.set(1);
  setTimeout(() => handing.set(0), 500);
}

const fromHandOff = () => (Date.now() - handFrom.at < 500 ? handFrom.height : 0);

/**
 * How a tray leaves. On iOS and Android the backdrop fades and the tray slides
 * down, unless it is handing over. On the web a nested exit fails to clean up
 * and a lingering layer eats the next tap, so there it simply goes.
 */
const web = Platform.OS === 'web';
const slideOutEase = Easing.in(Easing.cubic);
const scrimOut = web
  ? undefined
  : () => {
      'worklet';
      const quickly = handing.value === 1;
      return { initialValues: { opacity: 1 }, animations: { opacity: withTiming(0, { duration: quickly ? 0 : 200, easing: ease }) } };
    };
const trayOut = web
  ? undefined
  : (v: ExitAnimationsValues) => {
      'worklet';
      if (handing.value === 1) return { initialValues: { opacity: 1 }, animations: { opacity: withTiming(0, { duration: 0 }) } };
      return { initialValues: { originY: v.currentOriginY }, animations: { originY: withTiming(v.windowHeight, { duration: 240, easing: slideOutEase }) } };
    };
/** A new step drifts in from the right as the tray resizes around it. */
const stepIn = FadeInRight.delay(60).duration(300).easing(Easing.out(Easing.cubic));
/** On a page nothing resizes first, so what is on it starts moving at once. */
const pageStepIn = FadeInRight.duration(280).easing(Easing.out(Easing.cubic));

/**
 * A tray: one step of one action, floating over home so you never lose your
 * place. Each step has its own height, and the tray grows or shrinks between
 * them, so a change of step is always visible.
 */
type TrayProps = {
  title?: string;
  stepKey: string;
  onClose: () => void;
  onBack?: () => void;
  children: ReactNode;
  /** Work in progress (signing in, sealing a payment): no close button, and the backdrop ignores taps. */
  locked?: boolean;
  /** An end step that its own button closes (Done): no header row, so one way out shows, not two. */
  bare?: boolean;
  /** A whole screen instead of a sheet: for what a person works through (Send, Cash, Earn), not a quick question. */
  page?: boolean;
  /** What to press, under the content. On a page it stays by the thumb. */
  footer?: ReactNode;
  /** A page whose foot is the app's own: back at the left, Receive and Send at the right, in place of a footer and of the × above. What they start takes the page's place (app/index). Handed words, those stand there instead (Buy, Sell). */
  base?: boolean | readonly FootWord[];
};

export function Tray(props: TrayProps) {
  return props.page ? <PageTray {...props} /> : <SheetTray {...props} />;
}

/** Pages mounted now. */
let pagesUp = 0;

/**
 * A page that opens while another is up takes its place: the next step of a flow, often built
 * from another component (amount, review, done). The old one goes on the spot and this one is
 * there at once, so only what is on the page moves.
 */
function takesOver(): boolean {
  if (pagesUp === 0) return false;
  handOff();
  return true;
}

/** The same step as a whole screen: close at the left, the name in the middle, what to press at the bottom. */
function PageTray({ title, stepKey, onClose, onBack, children, locked, bare, footer, base }: TrayProps) {
  useTrayPresence(base ? (onBack ?? onClose) : undefined, typeof base === 'object' ? base : undefined);
  const barSpace = useBarSpace();
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const { height: screen } = useWindowDimensions();
  const [over] = useState(takesOver);
  const [from] = useState(fromHandOff);
  useEffect(() => {
    pagesUp += 1;
    return () => {
      pagesUp -= 1;
    };
  }, []);
  useEffect(() => {
    // What a sheet opened from here grows out of.
    lastHeight = screen - insets.top;
  }, [screen, insets.top]);
  const back = useRef<() => void>(() => {});
  useEffect(() => {
    back.current = locked ? () => {} : (onBack ?? onClose);
  });
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      back.current();
      return true;
    });
    return () => sub.remove();
  }, []);
  return (
    // Not modal with the app's button at its foot: that stands outside the page, and VoiceOver has to reach it. The screen behind hides itself then.
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none" accessibilityViewIsModal={!base} onAccessibilityEscape={locked ? undefined : onClose}>
      <Animated.View entering={over ? undefined : from ? FadeIn.duration(web ? 200 : 160) : SlideInDown.duration(380).easing(ease)} exiting={trayOut} style={[StyleSheet.absoluteFill, { backgroundColor: p.bg, paddingTop: insets.top + 4 }]}>
        <View style={{ height: 44, justifyContent: 'center' }}>
          {bare ? null : (
            <>
              <Animated.View key={`t-${stepKey}`} entering={FadeIn.duration(220)} style={{ position: 'absolute', left: 64, right: 64, alignItems: 'center' }}>
                <T size={16} weight="medium" numberOfLines={1} accessibilityRole="header">
                  {title ?? ''}
                </T>
              </Animated.View>
              {locked || base ? null : (
                <Press onPress={onBack ?? onClose} haptic="select" accessibilityLabel={onBack ? 'Back' : 'Close'} style={{ width: 44, height: 44, marginLeft: MARGIN - (onBack ? 8 : 6), justifyContent: 'center' }}>
                  <Icon name={onBack ? 'back' : 'close'} size={24} color={p.text} />
                </Press>
              )}
            </>
          )}
        </View>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, paddingHorizontal: MARGIN, paddingBottom: base ? barSpace : 16 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} alwaysBounceVertical={false}>
          <Animated.View key={stepKey} entering={pageStepIn} style={{ flexGrow: 1 }}>
            {children}
          </Animated.View>
        </ScrollView>
        {base ? null : <Animated.View key={`f-${stepKey}`} entering={FadeIn.duration(220)} style={{ paddingHorizontal: MARGIN, paddingTop: footer ? 8 : 0, paddingBottom: keyboard > 0 ? keyboard + 10 : Math.max(insets.bottom, 14) + 6 }}>
          {footer}
        </Animated.View>}
      </Animated.View>
    </View>
  );
}

function SheetTray({ title, stepKey, onClose, onBack, children, locked, bare, footer }: TrayProps) {
  useTrayPresence();
  const p = usePalette();
  const insets = useSafeAreaInsets();
  // Above the keyboard when it is up; the layout transition below carries the tray there.
  const keyboard = useKeyboardHeight();
  const bottom = keyboard > 0 ? keyboard + 10 : Math.max(insets.bottom, 10);
  // Never taller than the screen above it: on a small phone with the keyboard up, the step scrolls inside.
  const { height: screen } = useWindowDimensions();
  const room = Math.max(160, screen - insets.top - 12 - bottom - 20 - 22 - 36);
  const [content, setContent] = useState(0);
  // Drag down to close, like any sheet: off while work runs, while typing, and when the step scrolls.
  const dragY = useSharedValue(0);
  const canDrag = useSharedValue(false);
  const gone = useSharedValue(screen);
  const [dragged, setDragged] = useState(false);
  useEffect(() => {
    canDrag.set(!locked && keyboard === 0 && content <= room);
    gone.set(screen);
  }, [locked, keyboard, content, room, screen, canDrag, gone]);
  useEffect(() => {
    if (dragged) onClose();
  }, [dragged]); // eslint-disable-line react-hooks/exhaustive-deps
  // Android's back button does what the corner button does, and nothing while work runs, so
  // it never leaves the app with a tray open. Held once per tray: the newest tray answers first.
  const back = useRef<() => void>(() => {});
  useEffect(() => {
    back.current = locked ? () => {} : (onBack ?? onClose);
  });
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      back.current();
      return true;
    });
    return () => sub.remove();
  }, []);
  const [pan] = useState(() =>
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => canDrag.get() && g.dy > 8 && Math.abs(g.dy) > Math.abs(g.dx) * 1.5,
      onPanResponderMove: (_, g) => dragY.set(g.dy > 0 ? g.dy : g.dy / 5),
      onPanResponderRelease: (_, g) => {
        if (g.dy > 110 || (g.dy > 30 && g.vy > 0.8)) {
          dragY.set(withTiming(gone.get(), { duration: 200, easing: slideOutEase }, (done) => done && runOnJS(setDragged)(true)));
        } else dragY.set(withTiming(0, motion));
      },
      onPanResponderTerminate: () => dragY.set(withTiming(0, motion)),
    }),
  );
  const dragStyle = useAnimatedStyle(() => ({ transform: [{ translateY: dragY.value }] }));
  // Opened by another tray: keep the backdrop as it is and grow out of the old sheet.
  const [from] = useState(fromHandOff);
  const trayIn = (() => {
    if (!from) return SlideInDown.duration(340).easing(ease);
    if (web) return FadeIn.duration(200).easing(ease);
    return (v: EntryAnimationsValues) => {
      'worklet';
      return {
        initialValues: { originY: v.targetOriginY + v.targetHeight - from, height: from },
        animations: { originY: withTiming(v.targetOriginY, motion), height: withTiming(v.targetHeight, motion) },
      };
    };
  })();
  return (
    // Modal for VoiceOver: the screen behind is skipped, and the two-finger scrub closes it like the X does.
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none" accessibilityViewIsModal onAccessibilityEscape={locked ? undefined : onClose}>
      <Animated.View entering={from ? undefined : FadeIn.duration(200)} exiting={scrimOut} style={[StyleSheet.absoluteFill, { backgroundColor: p.scrim }]}>
        {/* Tap outside to close is for sight; screen readers use the X, so this isn't a second "Close". */}
        <Pressable style={StyleSheet.absoluteFill} onPress={locked ? undefined : onClose} accessible={false} importantForAccessibility="no" disabled={locked} />
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, dragStyle]} pointerEvents="box-none">
      <Animated.View
        {...pan.panHandlers}
        entering={trayIn}
        exiting={trayOut}
        layout={morph}
        onLayout={(e) => {
          lastHeight = e.nativeEvent.layout.height;
        }}
        style={{
          position: 'absolute',
          left: 10,
          right: 10,
          bottom,
          borderRadius: 34,
          backgroundColor: p.surfaceRaised,
          paddingHorizontal: 22,
          paddingTop: 20,
          paddingBottom: 22,
          overflow: 'hidden',
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: p.line,
        }}>
        {bare ? null : (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 36 }}>
          <Animated.View key={`t-${stepKey}`} entering={FadeIn.duration(220)}>
            <T size={18} weight="medium" tight>
              {title ?? ''}
            </T>
          </Animated.View>
          {locked ? <View style={{ width: 36, height: 36 }} /> : (
          <Press
            onPress={onBack ?? onClose}
            haptic="select"
            hitSlop={8}
            accessibilityLabel={onBack ? 'Back' : 'Close'}
            style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={onBack ? 'back' : 'close'} size={18} color={p.textSoft} />
          </Press>
          )}
        </View>
        )}
        <ScrollView
          // Drawn past its edge while it doesn't scroll, so a glow behind a check isn't cut flat at the top.
          style={{ flexGrow: 0, maxHeight: room, overflow: content > room ? 'hidden' : 'visible' }}
          scrollEnabled={content > room}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          onContentSizeChange={(_, h) => setContent(h)}>
          <Animated.View key={stepKey} entering={stepIn}>
            {children}
            {footer ? <View style={{ marginTop: 18 }}>{footer}</View> : null}
          </Animated.View>
        </ScrollView>
      </Animated.View>
      </Animated.View>
    </View>
  );
}
