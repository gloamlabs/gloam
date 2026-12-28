import { createContext, createElement, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Appearance as RNAppearance, useColorScheme } from 'react-native';
import { Easing } from 'react-native-reanimated';

import { load, save } from '@/storage';

/**
 * Gloam mobile tokens. Monochrome ink and paper with cool greys; green is
 * the one tint and means "sealed" (private, done, safe). Its one other use is a
 * price: `up` green and `danger` red say which way it went.
 */
const light = {
  bg: '#FFFFFF',
  ink: '#0B0C0E',
  text: '#0B0C0E',
  textSoft: '#5F636A',
  textFaint: '#9A9EA5',
  surface: '#F4F5F6',
  surfaceRaised: '#FFFFFF',
  line: '#E6E8EB',
  /** The balance's thin lines, before today's. */
  bar: '#CFD4D4',
  /** A figure's cents, and a base button for a place you aren't in: 3:1 on the background, no lighter. */
  off: '#8F949B',
  scrim: 'rgba(11,12,14,0.28)',
  onInk: '#FFFFFF',
  seal: '#2C774F',
  sealSoft: '#E6F2EA',
  sealText: '#1F5A3B',
  danger: '#B4372D',
  up: '#2C774F',
};

const dark: typeof light = {
  bg: '#0B0C0E',
  ink: '#F4F5F6',
  text: '#F4F5F6',
  textSoft: '#A3A7AE',
  textFaint: '#6B6F76',
  surface: '#16181B',
  surfaceRaised: '#1B1D21',
  line: '#26292E',
  bar: '#3A3F41',
  off: '#7D828A',
  scrim: 'rgba(0,0,0,0.55)',
  onInk: '#0B0C0E',
  seal: '#4FA174',
  sealSoft: '#15271D',
  sealText: '#8FC9A7',
  danger: '#E0675C',
  up: '#6BBB90',
};

export type Palette = typeof light;
/** Both at once, for the page where you choose between them. */
export const PALETTES = { light, dark };
export type Appearance = 'system' | 'light' | 'dark';

type ThemeState = { appearance: Appearance; setAppearance: (a: Appearance) => void; scheme: 'light' | 'dark' };

const ThemeContext = createContext<ThemeState>({ appearance: 'system', setAppearance: () => {}, scheme: 'light' });

/** Holds the person's appearance choice: follow the phone, or always light, or always dark. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme() === 'dark' ? 'dark' : 'light';
  const [appearance, setAppearance] = useState<Appearance>('system');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    load<Appearance>('gloam.appearance').then((a) => {
      if (a === 'light' || a === 'dark' || a === 'system') setAppearance(a);
      setReady(true);
    });
  }, []);

  // The window follows the choice too, so the status bar, keyboard and system sheets match the app, not the phone.
  useEffect(() => {
    // The web preview's Appearance has no setter; there is no window chrome to match there.
    if (ready && typeof RNAppearance.setColorScheme === 'function') RNAppearance.setColorScheme(appearance === 'system' ? 'unspecified' : appearance);
  }, [ready, appearance]);

  const value = useMemo(
    () => ({
      appearance,
      setAppearance: (a: Appearance) => {
        setAppearance(a);
        save('gloam.appearance', a);
      },
      scheme: appearance === 'system' ? system : appearance,
    }),
    [appearance, system],
  );
  // Wait for the saved choice so a dark-mode person never sees a white flash.
  if (!ready) return null;
  return createElement(ThemeContext.Provider, { value }, children);
}

export function useTheme() {
  return useContext(ThemeContext);
}

export function usePalette(): Palette {
  return useContext(ThemeContext).scheme === 'dark' ? dark : light;
}

/**
 * Type. One face, and few sizes, so a screen reads at a glance:
 * 46 the balance, 28 to 32 a title, 15 to 16 medium what a thing is or says,
 * 13 medium its label, 13 to 14 regular a sentence. Nothing big is ever thin:
 * size and colour make the order, not hairline weights.
 */
export const font = {
  regular: 'Aeonik-Regular',
  medium: 'Aeonik-Medium',
  bold: 'Aeonik-Bold',
};

export const fontFiles = {
  [font.regular]: require('../assets/fonts/Aeonik-Regular.ttf'),
  [font.medium]: require('../assets/fonts/Aeonik-Medium.ttf'),
  [font.bold]: require('../assets/fonts/Aeonik-Bold.ttf'),
};

/** One margin: everything on a screen starts on it and ends on it. */
export const MARGIN = 22;

/**
 * One curve for everything that moves, so the whole app has one feel: it
 * starts quick and settles softly, and never overshoots or bounces.
 */
export const ease = Easing.bezier(0.22, 1, 0.36, 1);
export const motion = { duration: 300, easing: ease };
export const quick = { duration: 160, easing: ease };
