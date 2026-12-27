/**
 * When a team is paid. Keys and proofs live on this phone, so nothing can pay
 * on a timer and nothing here pretends to: a payday comes, the app says so,
 * and the person slides to pay. The day rules are gloam.trade's
 * (app/src/lib/payrollSchedule, held to it by selftest-payday-calendar).
 *
 * Each payday paid covers one day of the calendar, the oldest not yet paid, so
 * a missed month stays in sight. Days are the phone's own, as YYYY-MM-DD.
 */
export type Cadence =
  /** 29 to 31 fall on the last day of a shorter month. */
  | { kind: 'monthly'; day: number }
  /** Every 14 days, counting from this payday. */
  | { kind: 'biweekly'; from: string }
  /** 0 is Sunday. */
  | { kind: 'weekly'; weekday: number };
export type PaydayCalendar = {
  cadence: Cadence;
  /** Nothing before this day is owed. */
  startsOn: string;
  /** The latest payday that was paid, or skipped. */
  paidThrough?: string;
  /** A notification on the morning of each. */
  remind: boolean;
};

const two = (n: number) => String(n).padStart(2, '0');
export const isoDay = (at: number | Date): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const parts = (day: string) => day.split('-').map(Number) as [number, number, number];
export const toDate = (day: string, hour = 0): Date => {
  const [y, m, d] = parts(day);
  return new Date(y, m - 1, d, hour);
};
export function addDays(day: string, n: number): string {
  const [y, m, d] = parts(day);
  return isoDay(new Date(y, m - 1, d + n));
}
/** b minus a, in whole days. Counted in UTC, so a clock change can't skew it. */
export function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = parts(a);
  const [by, bm, bd] = parts(b);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

/** The first payday on or after a day. */
export function paydayOnOrAfter(c: Cadence, day: string): string {
  if (c.kind === 'weekly') return addDays(day, (((c.weekday - toDate(day).getDay()) % 7) + 7) % 7);
  if (c.kind === 'biweekly') return day <= c.from ? c.from : addDays(c.from, Math.ceil(daysBetween(c.from, day) / 14) * 14);
  const [y, m] = parts(day);
  // Month m, 0-based, is the one after the day's own.
  const pick = (m0: number) => isoDay(new Date(y, m0, Math.min(Math.max(1, c.day), new Date(y, m0 + 1, 0).getDate())));
  const here = pick(m - 1);
  return here >= day ? here : pick(m);
}

/** The next paydays not yet paid, the oldest first. */
export function paydaysAhead(c: Pick<PaydayCalendar, 'cadence' | 'startsOn' | 'paidThrough'>, count: number): string[] {
  const after = c.paidThrough ? addDays(c.paidThrough, 1) : c.startsOn;
  const out: string[] = [];
  for (let from = after > c.startsOn ? after : c.startsOn; out.length < count; from = addDays(out[out.length - 1], 1)) out.push(paydayOnOrAfter(c.cadence, from));
  return out;
}

export type PaydayState = {
  /** The oldest payday not yet paid. */
  payday: string;
  /** Days since it: 0 on the day, below 0 while it is still to come. */
  late: number;
  /** Paydays owed up to today, this one with them. */
  owed: number;
};
export function paydayState(c: PaydayCalendar, today: string): PaydayState {
  const [payday] = paydaysAhead(c, 1);
  const late = daysBetween(payday, today);
  let owed = 0;
  for (let p = payday; p <= today && owed < 60; p = paydayOnOrAfter(c.cadence, addDays(p, 1))) owed++;
  return { payday, late, owed };
}

/** The calendar once a payday was paid or skipped. Never moves back. */
export const withPaid = (c: PaydayCalendar, payday: string): PaydayCalendar => (c.paidThrough && c.paidThrough >= payday ? c : { ...c, paidThrough: payday });

/** Whether two say the same days: every other Friday may be written down from any of its Fridays. */
export const sameDays = (a: Cadence, b: Cadence) => (a.kind === 'biweekly' && b.kind === 'biweekly' ? daysBetween(a.from, b.from) % 14 === 0 : JSON.stringify(a) === JSON.stringify(b));
/**
 * The calendar moved to other days. What was owed under the old days isn't owed
 * under these, and a day skipped ahead of time doesn't hold these back.
 */
export function moved(c: PaydayCalendar, cadence: Cadence, today: string): PaydayCalendar {
  const { paidThrough, ...rest } = c;
  return { ...rest, cadence, startsOn: today, ...(paidThrough && paidThrough <= today ? { paidThrough } : {}) };
}

/** The days before a payday when paying the team most likely means that payday. */
const EARLY = { monthly: 10, biweekly: 4, weekly: 2 } as const;
export const likelyFor = (c: PaydayCalendar, today: string) => paydayState(c, today).late >= -EARLY[c.cadence.kind];

/** When the phone should speak up: nine in the morning of the next paydays, those still ahead. */
export const REMIND_HOUR = 9;
export const reminders = (c: PaydayCalendar | null, now: number, count = 6): string[] => (c?.remind ? paydaysAhead(c, count + 60).filter((d) => toDate(d, REMIND_HOUR).getTime() > now).slice(0, count) : []);

// ------------------------------------------------------------------ words

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const weekdayName = (i: number) => WEEKDAYS[((i % 7) + 7) % 7];
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;

/** "Thu 28 January", with the year when it isn't this one. */
export function dayWords(day: string, today: string): string {
  const [y, m, d] = parts(day);
  return `${weekdayName(toDate(day).getDay()).slice(0, 3)} ${d} ${MONTHS[m - 1]}${day.slice(0, 4) === today.slice(0, 4) ? '' : ` ${y}`}`;
}
/** "28 January", where the weekday and the year are already said. */
export function dayShort(day: string): string {
  const [, m, d] = parts(day);
  return `${d} ${MONTHS[m - 1]}`;
}
/** How often, and on what: two short lines, or one. */
export function cadenceWords(c: Cadence): [string, string] {
  if (c.kind === 'weekly') return ['Every week', `on ${weekdayName(c.weekday)}`];
  if (c.kind === 'biweekly') return ['Every two weeks', `on ${weekdayName(toDate(c.from).getDay())}`];
  return ['Every month', c.day >= 31 ? 'on the last day' : `on the ${ordinal(c.day)}`];
}
export const cadenceShort = (c: Cadence) => (c.kind === 'weekly' ? `Every ${weekdayName(c.weekday)}` : c.kind === 'biweekly' ? `Every other ${weekdayName(toDate(c.from).getDay())}` : c.day >= 31 ? 'Last day of the month' : `Monthly, the ${ordinal(c.day)}`);

/** What Payroll says about the next payday, or null while it is more than a week away. */
export function dueWords(c: PaydayCalendar, today: string): string | null {
  const s = paydayState(c, today);
  if (s.owed > 1) return `${s.owed} paydays to pay`;
  if (s.late > 0) return `Payday was ${s.late === 1 ? 'yesterday' : dayWords(s.payday, today)}`;
  if (s.late === 0) return 'Payday is today';
  return s.late === -1 ? 'Payday is tomorrow' : s.late >= -7 ? `Payday in ${-s.late} days` : null;
}
/** The same for Home's tile, where there is room for two words, and only once it is close. */
export function dueShort(c: PaydayCalendar, today: string): string | null {
  const { late } = paydayState(c, today);
  return late > 0 ? 'Payday is due' : late === 0 ? 'Payday today' : late === -1 ? 'Payday tomorrow' : null;
}
