/**
 * A team from a file: an Excel or CSV sheet, one a payroll app exports, or
 * rows copied out of a spreadsheet. Read here on the phone and sent nowhere;
 * nothing in this file can reach the network.
 *
 * The rules are the web's (app/src/lib/payrollImport.ts):
 *  - the NET pay, what a person takes home. Gross pay is recognised only so it
 *    is never taken for the amount.
 *  - dollars only, and nothing is converted: a row in another currency is left
 *    out with a line saying why. A file that names none is said to be dollars
 *    on the page, for the person to check.
 *  - names match exactly, never nearly: paying the wrong person is worse than
 *    a link.
 *  - no row is dropped without a word. Whoever isn't taken is in `left`.
 */
import { Buffer } from 'buffer';
import { strFromU8, unzipSync } from 'fflate';

import { newPersonId, payeeKey, payToProblem, placeOf, weiOf, type Place } from './payroll';
import type { PayrollPerson } from './payrollBook';

/** Past this it isn't a list of people. Refused before it is read. */
export const FILE_MAX_BYTES = 5_000_000;
/** What the parts read out of an Excel file may come to once unpacked. */
const UNPACKED_MAX = 24_000_000;
const ROWS_MAX = 5_000;

export type FileRow = { line: number; name: string; to: string; amount: string; note?: string; /** Their name is in the file more than once. */ twice?: true };
export type FileLeft = { line: number; name: string; why: string };
export type FileList = {
  rows: FileRow[];
  left: FileLeft[];
  /** The file says its amounts are dollars. False: nothing in it names a currency. */
  dollars: boolean;
  /** People with only a public wallet in the file. It isn't used: they get a link. */
  wallets: number;
};
export type ReadList = FileList | { error: string };

/** One cell: its words, and its number when the file holds it as one. */
type Cell = { t: string; n?: number };
type Rec = { line: number; cells: Cell[]; hidden?: boolean };

const NO_COLUMNS = 'Couldn’t tell which column is which. Name them in the first row: Name, Amount, Paid to.';

// ---------------------------------------------------------------- the file

const starts = (b: Uint8Array, ...head: number[]) => head.every((x, i) => b[i] === x);

/** `too`: where else a team can be paid from, so an address there is somewhere to pay someone. Without it, it is a public wallet like any other. */
export function readPayrollFile(bytes: Uint8Array, too: readonly Place[] = []): ReadList {
  if (!bytes.length) return { error: 'That file is empty.' };
  if (bytes.length > FILE_MAX_BYTES) return { error: 'That file is too big to be a list of people.' };
  if (starts(bytes, 0x50, 0x4b, 0x03, 0x04)) return readWorkbook(bytes, too);
  if (starts(bytes, 0xd0, 0xcf, 0x11, 0xe0)) return { error: 'This is an older Excel file, or one with a password. Save it as .xlsx or CSV without one, then choose it again.' };
  if (starts(bytes, 0x25, 0x50, 0x44, 0x46)) return { error: 'This is a PDF. Choose the Excel or CSV version.' };
  let text: string;
  if (starts(bytes, 0xff, 0xfe)) text = Buffer.from(bytes.subarray(2)).toString('utf16le');
  else if (starts(bytes, 0xfe, 0xff)) {
    const turned = Buffer.from(bytes.subarray(2, bytes.length - (bytes.length % 2)));
    text = turned.swap16().toString('utf16le');
  } else text = Buffer.from(bytes).toString('utf8');
  if (text.includes('\u0000')) return { error: 'That isn’t a list the app can read. Choose an Excel or CSV file.' };
  return readPayrollText(text, too);
}

/** Rows as text: a CSV file, or cells copied from a spreadsheet (those come with tabs between them). */
export function readPayrollText(text: string, too: readonly Place[] = []): ReadList {
  const { records, delimiter, error } = csvRecords(text);
  if (error) return { error };
  return readRecords(records, delimiter, too);
}

const DELIMITERS = ['\t', ',', ';'] as const;

function outsideQuotes(line: string, d: string): number {
  let n = 0;
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === d) n++;
  }
  return n;
}

/** The one the most lines split on: a report's title lines don't split at all. */
function delimiterOf(text: string): string {
  const lines = text
    .split(/\r\n|\n|\r/)
    .filter((l) => l.trim())
    .slice(0, 30);
  let best = ',';
  let top = 0;
  for (const d of DELIMITERS) {
    const counts = lines.map((l) => outsideQuotes(l, d)).filter((c) => c > 0);
    const score = counts.length * 1000 + counts.reduce((s, c) => s + c, 0);
    if (score > top) {
      best = d;
      top = score;
    }
  }
  return best;
}

/** RFC 4180: a quoted cell may hold the delimiter, doubled quotes and line breaks. */
function csvRecords(raw: string): { records: Rec[]; delimiter: string; error: string | null } {
  const src = raw.replace(/^\ufeff/, '');
  const delimiter = delimiterOf(src);
  const records: Rec[] = [];
  let cells: Cell[] = [];
  let cur = '';
  let quoted = false;
  let fresh = true;
  let line = 1;
  let from = 1;
  const endCell = () => {
    cells.push({ t: cur.trim() });
    cur = '';
    fresh = true;
  };
  const endRecord = () => {
    endCell();
    if (cells.some((c) => c.t)) records.push({ line: from, cells });
    cells = [];
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === '\n' || (ch === '\r' && src[i + 1] !== '\n')) line++;
        cur += ch === '\r' ? '' : ch;
      }
    } else if (ch === '"' && fresh && !cur.trim()) {
      quoted = true;
      cur = '';
      fresh = false;
    } else if (ch === delimiter) endCell();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRecord();
      line++;
      from = line;
    } else {
      cur += ch;
      if (ch.trim()) fresh = false;
    }
  }
  if (quoted) return { records, delimiter, error: `The quote that opens on line ${from} never closes. Save the file again, then choose it.` };
  endRecord();
  return { records, delimiter, error: null };
}

// ---------------------------------------------------------------- Excel

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const words = (xml: string) =>
  xml
    .replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (all, e: string) => {
      if (e[0] !== '#') return ENTITY[e] ?? all;
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/_x000[dD]_/g, '');

type Tag = { attrs: string; body: string };
/** Every <name> in the XML, whatever prefix its writer gave it. None of the ones read here sit inside another of the same name. */
function* tags(xml: string, name: string): Generator<Tag> {
  const re = new RegExp(`<(?:\\w+:)?${name}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, 'g');
  for (let m = re.exec(xml); m; m = re.exec(xml)) yield { attrs: m[1] ?? '', body: m[2] ?? '' };
}
const attr = (attrs: string, name: string) => {
  const m = new RegExp(`(?:^|\\s)(?:\\w+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs);
  return m ? words(m[1] ?? m[2] ?? '') : null;
};
/** The words in a shared or inline string: its runs joined, without the reading aids Japanese files carry. */
const textIn = (xml: string) => {
  let out = '';
  for (const t of tags(xml.replace(/<(?:\w+:)?rPh[\s\S]*?<\/(?:\w+:)?rPh>/g, ''), 't')) out += words(t.body);
  return out;
};
const columnOf = (ref: string | null) => {
  const m = /^([A-Z]{1,3})\d+$/.exec(ref ?? '');
  return m ? [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : null;
};

function sheetRecords(xml: string, shared: string[]): Rec[] {
  const out: Rec[] = [];
  let at = 0;
  for (const row of tags(xml, 'row')) {
    at = Number(attr(row.attrs, 'r')) || at + 1;
    const cells: Cell[] = [];
    let col = -1;
    for (const c of tags(row.body, 'c')) {
      col = columnOf(attr(c.attrs, 'r')) ?? col + 1;
      if (col > 400) continue;
      const kind = attr(c.attrs, 't');
      const [v] = tags(c.body, 'v');
      const raw = v ? words(v.body).trim() : '';
      let cell: Cell;
      if (kind === 'inlineStr') cell = { t: textIn(c.body).trim() };
      else if (kind === 's') cell = { t: (shared[Number(raw)] ?? '').trim() };
      else if (kind === 'str' || kind === 'e' || kind === 'b' || kind === 'd') cell = { t: raw };
      else cell = raw && Number.isFinite(Number(raw)) ? { t: raw, n: Number(raw) } : { t: raw };
      while (cells.length < col) cells.push({ t: '' });
      cells[col] = cell;
    }
    if (cells.some((c) => c.t)) out.push({ line: at, cells, ...(/^(1|true)$/.test(attr(row.attrs, 'hidden') ?? '') ? { hidden: true } : {}) });
    if (out.length > ROWS_MAX) break;
  }
  return out;
}

const OTHER_ZIP = 'This isn’t an Excel or CSV file. In Numbers or Sheets, export it as Excel or CSV, then choose that.';

function readWorkbook(bytes: Uint8Array, too: readonly Place[]): ReadList {
  let size = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (f) => {
        if (!/^xl\/(workbook\.xml|sharedStrings\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/i.test(f.name)) return false;
        size += f.originalSize;
        if (size > UNPACKED_MAX) throw new Error('too big');
        return true;
      },
    });
  } catch (e) {
    return { error: e instanceof Error && e.message === 'too big' ? 'That file is too big to be a list of people.' : 'That file is damaged. Save it again, then choose it.' };
  }
  const part = (name: string) => {
    const key = Object.keys(files).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? strFromU8(files[key]) : null;
  };
  const book = part('xl/workbook.xml');
  if (!book) return { error: OTHER_ZIP };
  const targets = new Map<string, string>();
  for (const r of tags(part('xl/_rels/workbook.xml.rels') ?? '', 'Relationship')) {
    const id = attr(r.attrs, 'Id');
    const target = attr(r.attrs, 'Target');
    if (id && target) targets.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target}`);
  }
  const shared: string[] = [];
  for (const si of tags(part('xl/sharedStrings.xml') ?? '', 'si')) shared.push(textIn(si.body));
  let failed: ReadList | null = null;
  // The first sheet with a list on it: a file often opens on notes or a summary.
  for (const s of tags(book, 'sheet')) {
    const state = attr(s.attrs, 'state');
    if (state && state !== 'visible') continue;
    // The attribute is r:id; `id` alone would also match sheetId's neighbour in some writers.
    const id = /\s\w+:id\s*=\s*["']([^"']+)["']/.exec(s.attrs)?.[1];
    const xml = id ? part(targets.get(id) ?? '') : null;
    if (!xml) continue;
    const got = readRecords(sheetRecords(xml, shared), ',', too);
    if (!('error' in got) && got.rows.length) return got;
    failed = !failed || 'error' in failed ? got : failed;
  }
  return failed ?? { error: 'That file has no sheet with a list on it.' };
}

// ---------------------------------------------------------------- columns

const FIRST = ['first name', 'legal first name', 'employee first name', 'given name'];
const LAST = ['last name', 'legal last name', 'employee last name', 'family name', 'surname'];
const NAME = ['full name', 'employee name', 'worker name', 'contractor name', 'recipient name', 'payee name', 'beneficiary name', 'contact name', 'contactname', 'seller name', 'legal name', 'display name', 'name', 'employee', 'worker', 'contractor', 'team member', 'member', 'person', 'payee', 'beneficiary', 'supplier', 'vendor', 'recipient'];
const NET = ['net pay', 'net salary', 'net amount', 'net', 'take home pay', 'take home', 'payment amount', 'amount to pay', 'invoice amount', 'amount due', 'total amount', 'unitamount', 'line amount', 'lineamount', 'amount', 'pay', 'payout', 'salary', 'wage', 'wages', 'usdc', 'usdt', 'usdg', 'usd', 'payment', 'total'];
const GROSS = ['gross pay', 'gross salary', 'gross amount', 'gross earnings', 'gross wages', 'gross', 'base salary', 'total cost', 'total employer cost', 'total payroll cost'];
const CURRENCY = ['billing currency', 'invoice currency', 'pay currency', 'payment currency', 'salary currency', 'denomination', 'currency', 'currency code'];
const STATUS = ['status', 'payment status'];
const NOTE = ['note', 'notes', 'memo', 'message', 'reference', 'description'];
/** Only ever a Gloam address: something else there is a mistake to point out. */
const GLOAM = ['gloam address', 'gloam', 'gloam name', 'gloam id', 'gloam tag', 'paid to', 'pay to'];
/** May as well hold a street, a bank or a public wallet: only a Gloam address or @name in it counts. */
const PLACE = ['address', 'solana address', 'solana wallet', 'solana', 'starknet address', 'starknet wallet', 'starknet', 'wallet address', 'wallet', 'recipient address', 'recipient', 'send to', 'to', 'handle', 'username', 'account'];

const DOLLARS = new Set(['USD', 'USDC', 'USDC.E', 'USDT', 'USDT0', 'USDG', 'PYUSD', 'PATHUSD', 'OUSD']);

/** A header as compared: lowercase, single spaces, no "*", "_" or "-", and without the currency written after it. */
const headerKey = (h: string) =>
  h
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[*_\-:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?<=\S) (usdc?|usdt|usdg|eurc?|gbp|ngn|rwf|kes|cad|aud|inr)$/, '');

/** The currency a header names: "Net pay (EUR)", "Amount USD". */
function headerCurrency(h: string): string {
  const inside = /\(\s*([A-Za-z0-9.]{3,7})\s*\)/.exec(h)?.[1] ?? /\S\s+([A-Za-z]{3,4})$/.exec(h.trim())?.[1] ?? (DOLLARS.has(h.trim().toUpperCase()) ? h.trim() : '');
  const code = inside.toUpperCase();
  return /^(USD|EUR|GBP|NGN|RWF|KES|CAD|AUD|INR|JPY|CHF|ZAR|GHS|BRL|SGD|EURC)$/.test(code) || DOLLARS.has(code) ? code : '';
}

const isWallet = (t: string, too: readonly Place[]) => /^0x[0-9a-fA-F]{40}$/.test(t.trim()) || ((place) => place !== null && !too.includes(place))(placeOf(t));
const payable = (t: string, too: readonly Place[]) => Boolean(t.trim()) && payToProblem(t, { too }) === null;

type Columns = { name: number; first: number; last: number; net: number; gross: number; currency: number; status: number; note: number; to: number; /** That column is only ever a Gloam address. */ gloam: boolean };

function columnsOf(head: Cell[], body: Rec[], too: readonly Place[]): Columns {
  const keys = head.map((c) => headerKey(c.t));
  /** The first of `names` this file has, whose cells hold what is asked of them. */
  const find = (names: string[], holds?: (c: Cell) => boolean) => {
    for (const n of names)
      for (let i = 0; i < keys.length; i++) if (keys[i] === n && (!holds || body.some((r) => r.cells[i]?.t && holds(r.cells[i])))) return i;
    return -1;
  };
  const isMoney = (c: Cell) => {
    const m = money(c);
    return m !== null && !('error' in m);
  };
  const gloam = find(GLOAM);
  const place = find(PLACE, (c) => payable(c.t, too));
  return {
    name: find(NAME),
    first: find(FIRST),
    last: find(LAST),
    net: find(NET, isMoney),
    gross: find(GROSS),
    currency: find(CURRENCY),
    status: find(STATUS),
    note: find(NOTE),
    to: gloam >= 0 ? gloam : place >= 0 ? place : find(PLACE, (c) => isWallet(c.t, too)),
    gloam: gloam >= 0,
  };
}
const named = (c: Columns) => c.name >= 0 || (c.first >= 0 && c.last >= 0);

/** A list with no names on its columns: one of words, one of amounts, and maybe one of addresses. Null when that isn't plain. */
function bareColumns(records: Rec[], too: readonly Place[]): Columns | null {
  const width = Math.max(...records.map((r) => r.cells.length));
  let net = -1;
  let to = -1;
  let name = -1;
  for (let i = 0; i < width; i++) {
    const filled = records.map((r) => r.cells[i]).filter((c): c is Cell => Boolean(c?.t));
    if (!filled.length) continue;
    if (filled.every((c) => { const m = money(c); return m !== null && !('error' in m); })) {
      if (net >= 0) return null;
      net = i;
    } else if (filled.every((c) => payable(c.t, too) || isWallet(c.t, too))) {
      if (to >= 0) return null;
      to = i;
    } else if (name < 0) name = i;
  }
  if (net < 0) return null;
  // "@ada, 1400": the name is where they are paid.
  if (name < 0) name = to;
  return name < 0 ? null : { name, first: -1, last: -1, net, gross: -1, currency: -1, status: -1, note: -1, to, gloam: true };
}

// ---------------------------------------------------------------- money

const SYMBOLS: [string, string][] = [['US$', 'USD'], ['€', 'EUR'], ['£', 'GBP'], ['¥', 'JPY'], ['₦', 'NGN'], ['₹', 'INR'], ['$', '$']];
type Money = { digits: string; negative: boolean; symbol: string; exact?: true };

/** An amount's digits, its sign and any currency written on it. Null for an empty cell. */
function money(c: Cell | undefined): Money | { error: string } | null {
  if (!c?.t) return null;
  // A number in the file: to the cent, which is what the sheet shows for a worked-out one.
  if (c.n !== undefined) return Math.abs(c.n) >= 1e12 ? { error: c.t } : { digits: Math.abs(c.n).toFixed(2), negative: c.n < 0, symbol: '', exact: true };
  let s = c.t.replace(/[\s\u00a0\u202f']/g, '');
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  const minus = () => {
    if (/^[-\u2212]/.test(s)) s = s.slice(1);
    else if (/[-\u2212]$/.test(s)) s = s.slice(0, -1);
    else return;
    negative = true;
  };
  minus();
  let symbol = '';
  const code = /^([A-Za-z]{3,7})(?=[\d.,])/.exec(s) ?? /(?:[\d.,])([A-Za-z]{3,7})$/.exec(s);
  if (code) {
    symbol = code[1].toUpperCase();
    s = s.startsWith(code[1]) ? s.slice(code[1].length) : s.slice(0, -code[1].length);
  }
  for (const [sym, means] of SYMBOLS) {
    if (s.startsWith(sym) || s.endsWith(sym)) {
      symbol = symbol || means;
      s = s.startsWith(sym) ? s.slice(sym.length) : s.slice(0, -sym.length);
      break;
    }
  }
  minus();
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return { error: c.t };
  return { digits: s, negative, symbol };
}

type Mark = '.' | ',';
/** The decimal mark an amount shows by itself. Null when it could be either (1,250 or 1.250). */
function markOf(digits: string): Mark | null {
  const dot = digits.lastIndexOf('.');
  const comma = digits.lastIndexOf(',');
  if (dot >= 0 && comma >= 0) return dot > comma ? '.' : ',';
  const at = Math.max(dot, comma);
  if (at < 0) return null;
  const ch = digits[at] as Mark;
  // Two of one kind can only be thousands, so the other is the decimal mark.
  if (digits.indexOf(ch) !== at) return ch === ',' ? '.' : ',';
  return digits.length - at - 1 === 3 ? null : ch;
}
/** The amount as a plain decimal, or null when it doesn't read that way. */
function plain(digits: string, mark: Mark): string | null {
  const thousands = mark === '.' ? ',' : '.';
  const [whole, frac, more] = digits.split(mark);
  if (more !== undefined || (frac !== undefined && !/^\d{0,6}$/.test(frac))) return null;
  if (whole.includes(thousands) ? !new RegExp(`^\\d{1,3}(\\${thousands}\\d{3})+$`).test(whole) : !/^\d+$/.test(whole)) return null;
  const w = whole.split(thousands).join('').replace(/^0+(?=\d)/, '');
  const f = (frac ?? '').replace(/0+$/, '');
  return f ? `${w}.${f}` : w;
}
/** In millionths, for adding up. */
const units = (v: string) => {
  const [w, f = ''] = v.split('.');
  return BigInt(w + f.padEnd(6, '0'));
};

function currencyCode(raw: string): string {
  const s = raw.trim().toUpperCase();
  if (/^(US\s*DOLLARS?|DOLLARS?)$/.test(s)) return 'USD';
  if (/^EUROS?$/.test(s)) return 'EUR';
  for (const [sym, code] of SYMBOLS) if (s === sym) return code === '$' ? 'USD' : code;
  return s.slice(0, 8);
}

// ---------------------------------------------------------------- the list

/** Words as shown: no control or direction characters, which can hide or turn round what follows. */
const clean = (s: string, max: number) =>
  s
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();

/** A name as compared: accents, case, marks and "Last, First" aside. */
export function nameKey(name: string): string {
  const turned = /^([^,]+),\s*([^,]+)$/.exec(name.trim());
  return (turned ? `${turned[2]} ${turned[1]}` : name)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\s.,'’"()\-_]+/g, ' ')
    .trim();
}

const TOTALS = /^(grand\s+)?(sub\s*-?\s*)?totals?\b|^sum\b|^company\s+totals?\b|^all\s+(employees|people|workers)\b/i;
const short = (s: string) => (s.length > 24 ? `${s.slice(0, 10)}…${s.slice(-4)}` : s);

function readRecords(records: Rec[], delimiter: string, too: readonly Place[]): ReadList {
  if (!records.length) return { error: 'There is nothing in it.' };
  if (records.length > ROWS_MAX) return { error: 'That is too long to be a list of people.' };
  let at = -1;
  let cols: Columns | null = null;
  let gross = false;
  // Reports often open with title lines, so the names of the columns may be some way down.
  for (let i = 0; i < Math.min(records.length - 1, 25); i++) {
    const c = columnsOf(records[i].cells, records.slice(i + 1), too);
    if (!named(c)) continue;
    if (c.net >= 0) {
      at = i;
      cols = c;
      break;
    }
    if (c.gross >= 0) gross = true;
  }
  if (!cols && gross) return { error: 'This file has gross pay but no net pay. People are paid what they take home, so add a column called Net pay.' };
  cols ??= bareColumns(records, too);
  if (!cols) return { error: NO_COLUMNS };
  const c = cols;
  const head = at >= 0 ? records[at].cells : null;
  const body = records.slice(at + 1);
  const cell = (r: Rec, i: number) => (i >= 0 ? (r.cells[i]?.t ?? '') : '');

  // The decimal mark is the file's: from the amounts that show it, for the ones that don't.
  const marks = new Set<Mark>();
  for (const r of body) {
    const m = money(r.cells[c.net]);
    const mark = m && !('error' in m) && !m.exact ? markOf(m.digits) : null;
    if (mark) marks.add(mark);
  }
  if (marks.size > 1) return { error: 'The amounts are written two ways (1,250.00 and 1.250,00). Make them one, then choose the file again.' };
  const mark = [...marks][0] ?? (delimiter === ';' ? ',' : '.');
  const headCurrency = head ? headerCurrency(head[c.net]?.t ?? '') : '';

  const rows: FileRow[] = [];
  const left: FileLeft[] = [];
  let said = 0;
  let wallets = 0;
  let above = 0n;
  let counted = 0;
  for (const r of body) {
    const name = clean(c.name >= 0 ? cell(r, c.name) : `${cell(r, c.first)} ${cell(r, c.last)}`, 60);
    const skip = (why: string) => left.push({ line: r.line, name: name || `Line ${r.line}`, why });
    if (TOTALS.test(name) || (!name && r.cells.some((x) => TOTALS.test(x.t)))) continue;
    if (r.hidden) {
      if (name) skip('Hidden in the spreadsheet.');
      continue;
    }
    if (head && r.cells.findLastIndex((x) => x.t) >= head.length) {
      skip('More cells than the first row has. An amount like 1,250.00 needs quotes around it in a CSV.');
      continue;
    }
    const m = money(r.cells[c.net]);
    if (!m) {
      if (name) skip('No amount.');
      continue;
    }
    const value = 'error' in m ? null : plain(m.digits, m.exact ? '.' : mark);
    if ('error' in m || value === null) {
      skip(`Couldn’t read the amount “${short(cell(r, c.net))}”.`);
      continue;
    }
    if (!name) {
      // The total of a report that doesn't say it is one.
      if (counted > 1 && units(value) === above) continue;
      skip('No name.');
      continue;
    }
    if (m.negative) {
      skip('The amount is below zero.');
      continue;
    }
    above += units(value);
    counted++;
    if (weiOf(value, 6) === null) {
      skip(units(value) === 0n ? 'The amount is 0.' : `Couldn’t read the amount “${short(cell(r, c.net))}”.`);
      continue;
    }
    const status = cell(r, c.status);
    if (/^(paid|settled|completed?)$/i.test(status)) {
      skip('The file says they are paid already.');
      continue;
    }
    if (/cancel|reject|declin|void/i.test(status)) {
      skip(`The file says “${short(status)}”.`);
      continue;
    }
    const column = currencyCode(cell(r, c.currency));
    const own = m.symbol && m.symbol !== '$' ? currencyCode(m.symbol) : '';
    const code = own || column || headCurrency;
    const other = [own, column, code].find((x) => x && !DOLLARS.has(x));
    if (other) {
      skip(`In ${other}. A payday is paid in dollars, and nothing is converted.`);
      continue;
    }
    let to = cell(r, c.to).trim();
    // A column that is only sometimes one: whatever else is in it says nothing about where to pay.
    const unused = !c.gloam && isWallet(to, too);
    if (!c.gloam && !payable(to, too)) to = '';
    if (!to && c.to < 0 && payable(name, too)) to = name;
    const wrong = to ? payToProblem(to, { too }) : null;
    if (wrong) {
      skip(isWallet(to, too) ? `${short(to)} is a public wallet. Put their @name or Gloam address, or nothing for a link.` : `“${short(to)}” isn’t an @name or Gloam address.`);
      continue;
    }
    const note = to ? clean(cell(r, c.note), 120) : '';
    // Counted for the people who are taken only: the page speaks of them.
    if (code || m.symbol === '$') said++;
    if (unused) wallets++;
    rows.push({ line: r.line, name, to, amount: value, ...(note ? { note } : {}) });
  }
  if (!rows.length && !left.length) return { error: 'There is nobody in it to pay.' };
  const seen = new Map<string, number>();
  for (const r of rows) seen.set(nameKey(r.name), (seen.get(nameKey(r.name)) ?? 0) + 1);
  return { rows: rows.map((r) => ((seen.get(nameKey(r.name)) ?? 0) > 1 ? { ...r, twice: true } : r)), left, dollars: rows.length > 0 && said === rows.length, wallets };
}

// ---------------------------------------------------------------- onto the team

export type Matched = { person: PayrollPerson; /** What they got before, when that changes. */ was?: string; isNew: boolean; twice: boolean };

/**
 * The file's people as team members. Someone already on the team, by the same
 * address or the same exact name, stays the same person: their amount changes,
 * and an address the file leaves empty is kept. `others` are on the team and
 * not in the file.
 */
export function matchTeam(rows: readonly FileRow[], team: readonly PayrollPerson[]): { people: Matched[]; others: PayrollPerson[] } {
  const free = [...team];
  const take = (test: (p: PayrollPerson) => boolean) => {
    const hits = free.filter(test);
    // Two of one name on the team: which is meant can't be told, so neither.
    return hits.length === 1 ? free.splice(free.indexOf(hits[0]), 1)[0] : null;
  };
  // Addresses first: one is worth more than a name.
  const by = new Map<FileRow, PayrollPerson>();
  for (const r of rows) {
    const hit = r.to ? take((p) => payeeKey(p.to) === payeeKey(r.to)) : null;
    if (hit) by.set(r, hit);
  }
  for (const r of rows) {
    if (by.has(r) || r.twice) continue;
    const hit = take((p) => nameKey(p.name) === nameKey(r.name));
    if (hit) by.set(r, hit);
  }
  const people = rows.map((r): Matched => {
    const old = by.get(r);
    const to = r.to || old?.to || '';
    // Nothing can be said along with a link, or with a payment on Solana or Starknet.
    const note = to && !placeOf(to) ? (r.note ?? old?.note) : undefined;
    const changed = old && weiOf(old.amount, 6) !== weiOf(r.amount, 6);
    return { person: { id: old?.id ?? newPersonId(), name: r.name, to, amount: r.amount, ...(note ? { note } : {}) }, ...(changed ? { was: old.amount } : {}), isNew: !old, twice: Boolean(r.twice) };
  });
  return { people, others: free };
}
