import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { AccountBookSync } from '@/AccountBookSync';
import { PhoneProvider } from '@/components/PhoneLink';
import { ActivityProvider } from '@/activity';
import { AuthProvider } from '@/auth/Auth';
import { AuthSync } from '@/auth/AuthSync';
import { TabBar } from '@/components/TabBar';
import { payReason } from '@/lib/payReason';
import { MoneyProvider } from '@/money/MoneyProvider';
import { ChainsHost } from '@/money/chains/ChainsHost';
import { BringInProvider } from '@/money/chains/BringInProvider';
import { FarBuyProvider } from '@/money/FarBuyProvider';
import { ChainsProvider } from '@/money/chains/ChainsProvider';
import { ProverHost } from '@/money/prover/ProverHost';
import { usePaydayTap } from '@/notify/usePaydayTap';
import { PayrollProvider } from '@/payroll';
import { PeopleProvider } from '@/people';
import { LockGate } from '@/security/LockGate';
import { SessionProvider } from '@/session';
import { fontFiles, ThemeProvider, usePalette, useTheme } from '@/theme';

// The splash stays until fonts, theme and the saved session are all back; LockGate then takes over from it.
SplashScreen.preventAutoHideAsync();

function Shell() {
  const p = usePalette();
  const { scheme } = useTheme();
  usePaydayTap();
  useEffect(() => {
    void payReason.start();
  }, []);
  return (
    <>
      <AuthSync />
      <AccountBookSync />
      <AccountBookSync />
      {/* The stack owns the status bar on iOS (view-controller based), so its style is set here, from the app's appearance. */}
      <Stack screenOptions={{ headerShown: false, animation: 'fade', contentStyle: { backgroundColor: p.bg }, statusBarStyle: scheme === 'dark' ? 'light' : 'dark' }} />
      <TabBar />
      <ProverHost />
      <ChainsHost />
    </>
  );
}

export default function RootLayout() {
  const [loaded] = useFonts(fontFiles);

  if (!loaded) return null;

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <AuthProvider>
          <SessionProvider>
            <MoneyProvider>
              <ChainsProvider>
              <BringInProvider><FarBuyProvider><PhoneProvider><ActivityProvider>
                <PayrollProvider><PeopleProvider>
                  <LockGate>
                    <Shell />
                  </LockGate>
                </PeopleProvider></PayrollProvider>
              </ActivityProvider></PhoneProvider></FarBuyProvider></BringInProvider>
              </ChainsProvider>
            </MoneyProvider>
          </SessionProvider>
        </AuthProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
