import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { Platform } from 'react-native';

import { REMIND_HOUR, toDate } from '@/money/paydayCalendar';
import { whilePrompting } from '@/security/prompting';

// While the app is open, an arrival still shows as a banner, quietly.
if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
  });
}

const ANDROID = Platform.OS === 'android';
const MONEY = 'money';
const PAYDAYS = 'paydays';

/**
 * Android lists an app's notifications by kind, each with its own switch, and from
 * Android 13 asks for permission only once there is one. Naming a kind again changes nothing.
 */
async function nameKinds() {
  if (!ANDROID) return;
  const importance = AndroidImportance.DEFAULT;
  // A phone that won't take them still shows what comes, under a name of its own.
  await Notifications.setNotificationChannelAsync(MONEY, { name: 'Money arriving', importance }).catch(() => null);
  await Notifications.setNotificationChannelAsync(PAYDAYS, { name: 'Payday reminders', importance }).catch(() => null);
}

/** Whether the phone lets Gloam notify, without asking. */
export async function notificationsAllowed(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    return (await Notifications.getPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

/** Asks once; true when the phone lets Gloam notify. The web preview never notifies. */
export async function allowNotifications(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    await nameKinds();
    const now = await Notifications.getPermissionsAsync();
    if (now.granted) return true;
    if (!now.canAskAgain) return false;
    const asked = await whilePrompting(() => Notifications.requestPermissionsAsync());
    return asked.granted;
  } catch {
    return false;
  }
}

/**
 * Money arrived. Never says how much, and never who sent it by name: a lock
 * screen is seen by whoever holds the phone.
 */
export async function notifyArrived() {
  if (!(await notificationsAllowed())) return;
  await nameKinds();
  await Notifications.scheduleNotificationAsync({
    content: { title: 'Money arrived', body: "It's in your private balance." },
    trigger: ANDROID ? { channelId: MONEY } : null,
  }).catch(() => {});
}

/** What a payday reminder carries, so the tap on it lands on Payroll (./usePaydayTap). */
export const OPENS_PAYROLL = 'payroll';
const PAYDAY = 'gloam-payday:';
let turn: Promise<void> = Promise.resolve();

/**
 * Sets the phone's payday reminders to exactly these days (YYYY-MM-DD), at nine
 * in the morning, and takes back any other. Never who is on the team or what
 * they earn: a lock screen is seen by whoever holds the phone.
 */
export function remindPaydays(days: readonly string[]): Promise<void> {
  if (Platform.OS === 'web') return Promise.resolve();
  turn = turn
    .then(async () => {
      const set = (await Notifications.getAllScheduledNotificationsAsync()).map((n) => n.identifier).filter((id) => id.startsWith(PAYDAY));
      for (const id of set) if (!days.includes(id.slice(PAYDAY.length))) await Notifications.cancelScheduledNotificationAsync(id);
      if (!days.length || !(await notificationsAllowed())) return;
      await nameKinds();
      // Under the same name it takes the place of the one before, at the hour as it is where the phone is now.
      for (const day of days)
        await Notifications.scheduleNotificationAsync({
          identifier: PAYDAY + day,
          content: { title: 'It’s payday', body: 'Open Gloam to pay your team.', data: { open: OPENS_PAYROLL } },
          trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: toDate(day, REMIND_HOUR), ...(ANDROID ? { channelId: PAYDAYS } : {}) },
        });
    })
    .catch(() => undefined);
  return turn;
}
