import AsyncStorage from '@react-native-async-storage/async-storage';

import { createPayReason } from '@/lib/payReasonCore';
import { GLOAM_ORIGIN } from '@/money/config';
import { timedFetch } from '@/money/timedFetch';

const KEY = 'gloam.payReason';

/** "What was this for?" on this phone (./payReasonCore). A development build never sends an answer. */
export const payReason = createPayReason({
  read: () => AsyncStorage.getItem(KEY),
  write: (v) => AsyncStorage.setItem(KEY, v),
  post: (body) => {
    if (__DEV__) return;
    timedFetch(`${GLOAM_ORIGIN}/api/pay-reason`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit', body }).catch(() => {});
  },
});
