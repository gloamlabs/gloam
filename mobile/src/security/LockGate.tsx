import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform, View } from 'react-native';

import { Button } from '@/components/Button';
import { GlassCover } from '@/components/GlassCover';
import { useSession, type Prefs } from '@/session';
import { confirmWithBiometrics } from './biometrics';
import { prompting } from './prompting';

const AFTER: Record<Prefs['autoLock'], number> = { now: 0, '1m': 60_000, '5m': 300_000 };

/** The splash picture fades over this long, into the same glass drawn live; only then does the glass move. */
const SPLASH_FADE = 140;
SplashScreen.setOptions({ duration: SPLASH_FADE, fade: true });

/**
 * The app opens behind glass, the splash's own. With Face ID on it stays shut until your
 * face passes, and shuts again after the chosen time in the background; without it, it
 * lifts as soon as the app is there. It also stands in for the app in the app switcher.
 */
export function LockGate({ children }: { children: ReactNode }) {
  const { onboarded, prefs } = useSession();
  const guard = Platform.OS !== 'web' && onboarded && prefs.faceId;
  // A cold start with Face ID on opens locked.
  const [locked, setLocked] = useState(guard);
  // Signed out (or Face ID turned off), the lock goes: the next sign-in, maybe another account, starts open.
  const [wasGuard, setWasGuard] = useState(guard);
  if (guard !== wasGuard) {
    setWasGuard(guard);
    if (!guard) setLocked(false);
  }
  const [asking, setAsking] = useState(false);
  // Nothing private shows in the app switcher, on any screen.
  const [covered, setCovered] = useState(false);
  const away = useRef<number | null>(null);
  const after = AFTER[prefs.autoLock];
  // The browser preview has no splash to carry on from.
  const [opening, setOpening] = useState(Platform.OS !== 'web');
  useEffect(() => {
    SplashScreen.hideAsync();
    const t = setTimeout(() => setOpening(false), SPLASH_FADE + 40);
    return () => clearTimeout(t);
  }, []);
  const shut = opening || covered || (guard && locked);
  // Shut, it is there in the same frame; lifted, it stays until it has gone.
  const [glass, setGlass] = useState(shut);
  // The full lift is for opening the app; coming back from a glance away is quicker.
  const [brief, setBrief] = useState(false);
  if (shut && !glass) {
    setGlass(true);
    setBrief(true);
  }
  if (brief && guard && locked) setBrief(false);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const sub = AppState.addEventListener('change', (state) => setCovered(state === 'background' || (state === 'inactive' && !prompting())));
    return () => sub.remove();
  }, []);

  // Lock again when the app comes back after long enough away.
  useEffect(() => {
    if (!guard) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') away.current = Date.now();
      if (state === 'active' && away.current !== null) {
        if (Date.now() - away.current >= after) setLocked(true);
        away.current = null;
      }
    });
    return () => sub.remove();
  }, [guard, after]);

  const unlock = async () => {
    if (asking) return;
    setAsking(true);
    const ok = await confirmWithBiometrics('Open Gloam');
    setAsking(false);
    if (ok) setLocked(false);
  };

  // Ask straight away when the lock shows, so most people never tap anything.
  useEffect(() => {
    if (!locked || !guard) return;
    const t = setTimeout(unlock, 250);
    return () => clearTimeout(t);
  }, [locked, guard]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1 }} accessibilityElementsHidden={shut} importantForAccessibility={shut ? 'no-hide-descendants' : 'auto'}>
        {children}
      </View>
      {glass ? (
        <GlassCover lift={!shut} brief={brief} label={guard && locked ? 'Gloam is locked' : undefined} onGone={() => setGlass(false)}>
          {guard && locked ? <Button label={asking ? 'Checking' : 'Unlock'} large busy={asking} onPress={unlock} /> : null}
        </GlassCover>
      ) : null}
    </View>
  );
}
