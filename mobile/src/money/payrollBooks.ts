/**
 * A finished payday for the books: a journal entry QuickBooks Online or Xero
 * imports from a file, or a plain list. The two files are gloam.trade's to the
 * byte (app/src/lib/accountingExport, held to it by selftest-payroll-books):
 * the reasons for their columns are written down there.
 *
 * One entry per payday: the wages account up, the account that holds the
 * dollars down by the same. It never holds a Gloam address, a claim link, a
 * note or a transaction. Only what really went out is in it, which includes
 * what someone got before they were left out. Made on the phone; nothing here
 * sends anything.
 */
import { paydayTitle, wentOut, type Payroll } from './payrollBook';

export type BooksProduct = 'quickbooks' | 'xero';
export type BooksDetail = 'total' | 'person';
/** How the file writes dates: 12/31/2026, 31/12/2026 or 2026-12-31. */
export type DateStyle = 'mdy' | 'dmy' | 'ymd';

export type JournalLine = { account: string; side: 'debit' | 'credit'; /** Two decimals and a dot: "1234.50". */ amount: string; description: string };
export type Journal = { ref: string; /** YYYY-MM-DD, the day the last person was paid. */ date: string; narration: string; lines: JournalLine[]; people: number };

/** QuickBooks keeps a Journal No. to 21 characters. */
const REF_MAX = 21;
const NARRATION_MAX = 255;
const DESCRIPTION_MAX = 4000;
export const ACCOUNT_MAX = 100;

const two = (n: number) => String(n).padStart(2, '0');
function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
/** The day it was paid: its last payment's, else the day it was made. */
export const paidAt = (p: Payroll) => {
  const at = p.rows.filter((r) => r.state === 'paid' && r.paidAt).map((r) => r.paidAt!);
  return at.length ? Math.max(...at) : p.createdAt;
};

/** Raw units to whole cents, half up. */
function toCents(raw: bigint, decimals: number): bigint {
  if (decimals <= 2) return raw * 10n ** BigInt(2 - decimals);
  const unit = 10n ** BigInt(decimals - 2);
  return (raw % unit) * 2n >= unit ? raw / unit + 1n : raw / unit;
}
function centsText(cents: bigint): string {
  const s = cents.toString().padStart(3, '0');
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
}
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
/** Text that can't start a spreadsheet formula. */
const plainLead = (s: string) => oneLine(s).replace(/^[=+\-@\s]+/, '');

const titleOf = (p: Payroll) => p.approval?.title ?? paydayTitle(p.createdAt);

/** The payday as one balanced entry, or why it can't be. */
export function journalOf(p: Payroll, opts: { detail: BooksDetail; expense: string; asset: string }): Journal | { error: string } {
  const paid = p.rows.map((r) => ({ name: r.name, raw: wentOut(r) })).filter((r) => r.raw > 0n);
  if (!paid.length) return { error: 'Nobody was paid in this one.' };
  const expense = plainLead(opts.expense).slice(0, ACCOUNT_MAX);
  const asset = plainLead(opts.asset).slice(0, ACCOUNT_MAX);
  if (!expense || !asset) return { error: 'Name both accounts.' };
  if (expense.toLowerCase() === asset.toLowerCase()) return { error: 'The two accounts have to be different.' };
  // The total is the payday's own, rounded once.
  const total = toCents(paid.reduce((s, r) => s + r.raw, 0n), p.decimals);
  if (total === 0n) return { error: 'This one paid less than a cent.' };
  let people = paid.length;
  const narrate = () => clip(`${plainLead(titleOf(p)) || 'Payroll'}: net pay, ${people} ${people === 1 ? 'person' : 'people'}, paid in ${p.symbol} with Gloam`, NARRATION_MAX);
  const lines: JournalLine[] = [];
  if (opts.detail === 'person') {
    // Each line is rounded on its own. What they miss or overshoot the total by goes on the last line, or on the
    // largest when the last can't take it, so both sides always agree. Someone whose line comes to nothing has none.
    const cents = paid.map((r) => toCents(r.raw, p.decimals));
    const largest = () => cents.reduce((m, c, i) => (c > cents[m] || (c === cents[m] && paid[i].raw > paid[m].raw) ? i : m), 0);
    let rest = total - cents.reduce((a, b) => a + b, 0n);
    while (rest !== 0n) {
      let at = cents.length - 1;
      while (at > 0 && cents[at] === 0n) at--;
      if (cents[at] === 0n || cents[at] + rest <= 0n) at = largest();
      if (cents[at] + rest > 0n) {
        cents[at] += rest;
        rest = 0n;
      } else {
        rest += cents[at];
        cents[at] = 0n;
      }
    }
    paid.forEach((r, i) => {
      if (cents[i] > 0n) lines.push({ account: expense, side: 'debit', amount: centsText(cents[i]), description: clip(`Net pay, ${oneLine(r.name) || 'unnamed'}`, DESCRIPTION_MAX) });
    });
    people = lines.length;
  } else lines.push({ account: expense, side: 'debit', amount: centsText(total), description: narrate() });
  const narration = narrate();
  lines.push({ account: asset, side: 'credit', amount: centsText(total), description: narration });
  return { ref: `GLOAM-${p.id}`.slice(0, REF_MAX), date: localDay(paidAt(p)), narration, lines, people };
}

// ------------------------------------------------------------------ files

/** Anything that could run as a formula reads as text. */
function cell(v: string): string {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const file = (rows: string[][]) => rows.map((r) => r.join(',')).join('\r\n') + '\r\n';

export function formatDay(day: string, style: DateStyle): string {
  const [y, m, d] = day.split('-');
  return style === 'mdy' ? `${m}/${d}/${y}` : style === 'dmy' ? `${d}/${m}/${y}` : day;
}

export const quickBooksCsv = (j: Journal, style: DateStyle) =>
  file([
    ['Journal No.', 'Journal Date', 'Account Name', 'Debits', 'Credits', 'Description', 'Name'],
    ...j.lines.map((l) => [cell(j.ref), cell(formatDay(j.date, style)), cell(l.account), l.side === 'debit' ? l.amount : '', l.side === 'credit' ? l.amount : '', cell(l.description), '']),
  ]);

export const xeroCsv = (j: Journal, style: DateStyle, taxRate: string) =>
  file([
    ['*Narration', '*Date', 'Description', '*AccountCode', '*TaxRate', '*Amount', 'TrackingName1', 'TrackingOption1', 'TrackingName2', 'TrackingOption2'],
    ...j.lines.map((l) => [cell(j.narration), cell(formatDay(j.date, style)), cell(l.description), cell(l.account), cell(plainLead(taxRate)), l.side === 'debit' ? l.amount : `-${l.amount}`, '', '', '', '']),
  ]);

/** All of an amount, never rounded, with at least two decimals. */
function exact(raw: bigint, decimals: number): string {
  const s = raw.toString().padStart(decimals + 1, '0');
  return `${s.slice(0, s.length - decimals)}.${s.slice(s.length - decimals).replace(/0+$/, '').padEnd(2, '0')}`;
}
/** Who got what, for a spreadsheet. The mark in front makes Excel read names as they are written. */
export const listCsv = (p: Payroll, network: string) =>
  `\uFEFF${file([
    ['Name', 'Paid to', 'Amount', 'Coin', 'Network', 'Date'],
    ...p.rows.filter((r) => wentOut(r) > 0n).map((r) => [cell(oneLine(r.name)), cell(r.to || 'Claim link'), exact(wentOut(r), p.decimals), cell(p.symbol), cell(network), localDay(r.paidAt ?? p.createdAt)]),
  ])}`;

export const booksFileName = (p: Payroll, what: BooksProduct | 'list') =>
  `${oneLine(titleOf(p)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'payroll'}-${what}.csv`;

// ------------------------------------------------------------------ settings

export type BooksSettings = { detail: BooksDetail; dateStyle: DateStyle; quickbooks: { expense: string; asset: string }; xero: { expense: string; asset: string; taxRate: string } };
type Saved = {
  detail?: BooksDetail;
  dateStyle?: DateStyle;
  quickbooks?: { expense?: string };
  xero?: { expense?: string; taxRate?: string };
  /** The dollars' account, per coin: USDC and USDG may sit in two. */
  assets?: Record<string, { quickbooks?: string; xero?: string }>;
};
const kept = (raw: string | null): Saved => {
  try {
    const s = raw ? (JSON.parse(raw) as Saved) : {};
    return s && typeof s === 'object' ? s : {};
  } catch {
    return {};
  }
};
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.slice(0, ACCOUNT_MAX) : undefined);

/** What was picked last time, over QuickBooks' and Xero's own names for these accounts. */
export function readBooksSettings(raw: string | null, symbol: string): BooksSettings {
  const s = kept(raw);
  const a = s.assets?.[symbol] ?? {};
  return {
    detail: s.detail === 'person' ? 'person' : 'total',
    dateStyle: s.dateStyle === 'dmy' || s.dateStyle === 'ymd' ? s.dateStyle : 'mdy',
    quickbooks: { expense: text(s.quickbooks?.expense) ?? 'Payroll Expenses', asset: text(a.quickbooks) ?? `${symbol} (Gloam)` },
    xero: { expense: text(s.xero?.expense) ?? '477', asset: text(a.xero) ?? (symbol.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'STABLE'), taxRate: text(s.xero?.taxRate) ?? 'Tax Exempt' },
  };
}
export function writeBooksSettings(raw: string | null, symbol: string, next: BooksSettings): string {
  const assets = { ...(kept(raw).assets ?? {}), [symbol]: { quickbooks: next.quickbooks.asset, xero: next.xero.asset } };
  const out: Saved = { detail: next.detail, dateStyle: next.dateStyle, quickbooks: { expense: next.quickbooks.expense }, xero: { expense: next.xero.expense, taxRate: next.xero.taxRate }, assets: Object.fromEntries(Object.entries(assets).slice(-20)) };
  return JSON.stringify(out);
}
