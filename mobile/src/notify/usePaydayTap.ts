import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

import { askFor } from '@/actions';
import { OPENS_PAYROLL } from '@/notify';

/** A payday reminder that was tapped opens Payroll, once Home is there and the balance is open. */
function usePhoneTap() {
  const last = Notifications.useLastNotificationResponse();
  const wanted = last?.notification.request.content.data?.open === OPENS_PAYROLL ? last.notification.request.identifier : null;
  useEffect(() => {
    if (!wanted) return;
    askFor('payroll');
    router.navigate('/');
    // Taken: the next start of the app is not another tap.
    void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
  }, [wanted]);
}
export const usePaydayTap = Platform.OS === 'web' ? () => {} : usePhoneTap;
