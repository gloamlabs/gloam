/**
 * What the phone is told and when (src/notify), against stand-ins for the phone:
 *  - on Android both kinds are named before the phone is asked, since Android 13
 *    shows no question until there is one, and every notification is filed under its kind
 *  - on iPhone nothing is named and no kind is sent
 *  - neither says an amount or a name
 */
import assert from 'node:assert/strict';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

type Load = (id: string, parent: unknown, isMain: boolean) => unknown;
const mod = Module as unknown as { _load: Load; _resolveFilename: (id: string, ...rest: unknown[]) => string };
const SRC = fileURLToPath(new URL('../src/', import.meta.url));

type Sent = { identifier?: string; content: { title: string; body: string; data?: object }; trigger: { channelId?: string; type?: string; date?: Date } | null };
const phone = { os: 'android', log: [] as string[], kinds: new Map<string, { name: string; importance: number }>(), sent: [] as Sent[], granted: false, broken: false };
const native = {
  AndroidImportance: { DEFAULT: 5 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
  setNotificationHandler: () => {},
  setNotificationChannelAsync: async (id: string, kind: { name: string; importance: number }) => {
    phone.log.push(`kind ${id}`);
    if (phone.broken) throw new Error('no kinds');
    phone.kinds.set(id, kind);
  },
  getPermissionsAsync: async () => ({ granted: phone.granted, canAskAgain: true }),
  requestPermissionsAsync: async () => {
    phone.log.push('asked');
    // Android 13 and later: no question is shown while the app has no kind.
    phone.granted = phone.os === 'ios' || phone.kinds.size > 0;
    return { granted: phone.granted };
  },
  getAllScheduledNotificationsAsync: async () => [],
  cancelScheduledNotificationAsync: async () => {},
  scheduleNotificationAsync: async (n: Sent) => void phone.sent.push(n),
};
const load = mod._load;
mod._load = (id, parent, isMain) => {
  if (id === 'react-native') return { Platform: { get OS() { return phone.os; } } };
  if (id === 'expo-notifications') return native;
  return load.call(Module, id.startsWith('@/') ? SRC + id.slice(2) : id, parent, isMain);
};

/** The app opened on this phone. */
async function open(os: 'android' | 'ios', more: Partial<typeof phone> = {}) {
  Object.assign(phone, { os, log: [], kinds: new Map(), sent: [], granted: false, broken: false }, more);
  const file = `${SRC}notify/index.ts`;
  delete (Module as unknown as { _cache: Record<string, unknown> })._cache[file];
  return mod._load(file, null, false) as typeof import('../src/notify');
}
let checks = 0;
const ok = (c: unknown, m: string) => {
  assert.ok(c, m);
  checks++;
};

{
  const n = await open('android');
  ok(await n.allowNotifications(), 'the question is shown, and answered yes');
  ok(phone.log.join() === 'kind money,kind paydays,asked', `both kinds come first (${phone.log.join()})`);
  ok([...phone.kinds.values()].map((k) => k.name).join() === 'Money arriving,Payday reminders', 'each with a name people can read');
  await n.notifyArrived();
  await n.remindPaydays(['2027-01-25', '2027-02-25']);
  ok(phone.sent.length === 3, 'one arrival and two paydays');
  ok(phone.sent.every((s) => s.trigger?.channelId && phone.kinds.has(s.trigger.channelId)), 'each is filed under a kind that exists');
  ok(phone.sent[0]!.trigger!.channelId === 'money' && phone.sent[1]!.trigger!.channelId === 'paydays', 'and under its own');
  ok(phone.sent[1]!.trigger!.type === 'date' && phone.sent[1]!.trigger!.date!.getHours() === 9, 'a payday still rings at nine');
  ok(phone.sent.every((s) => !/\d|@|0x/.test(s.content.title + s.content.body)), 'no amount and no name');
}
{
  // Allowed long ago, by a build that named no kinds.
  const n = await open('android', { granted: true });
  await n.notifyArrived();
  ok(phone.kinds.has('money') && phone.sent.length === 1, 'the kinds are named before the first one goes out');
}
{
  const n = await open('android', { granted: true, broken: true });
  await n.notifyArrived();
  await n.remindPaydays(['2027-01-25']);
  ok(phone.sent.length === 2, 'a phone that will not take a kind is still told');
}
{
  const n = await open('ios');
  ok(await n.allowNotifications(), 'the iPhone asks');
  await n.notifyArrived();
  await n.remindPaydays(['2027-01-25']);
  ok(phone.kinds.size === 0 && phone.log.join() === 'asked', 'with no kinds to name');
  ok(phone.sent[0]!.trigger === null && !('channelId' in phone.sent[1]!.trigger!), 'and none sent');
}
console.log(`selftest-notify: ${checks} checks passed`);
