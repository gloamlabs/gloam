/**
 * A team from a file (src/money/payrollFile.ts): the payroll exports gloam.trade
 * is tested on read to the same people and amounts here, Excel files as Excel and
 * Google Sheets write them, copied cells, and everything that has to be left out
 * or refused with a reason. No network.
 *
 * Run: npx tsx scripts/selftest-payroll-file.mts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';

const req = createRequire(import.meta.url);
type Resolve = (id: string, parent: unknown, main?: boolean, options?: unknown) => string;
const mod = Module as unknown as { _resolveFilename: Resolve; _extensions: Record<string, (m: { exports: unknown }) => void> };
mod._extensions['.png'] = (m) => {
  m.exports = 1;
};
const plainResolve = mod._resolveFilename;
mod._resolveFilename = (id, parent, main, options) => {
  try {
    return plainResolve.call(Module, id, parent, main, options);
  } catch (e) {
    if (/^(viem|@noble|@gloamtrade)($|\/)/.test(id)) return req.resolve(id);
    throw e;
  }
};
globalThis.fetch = async () => {
  throw new Error('A selftest tried to use the network');
};

const { generateReceiveKey } = await import('@gloamtrade/sdk');
const { matchTeam, nameKey, readPayrollFile, readPayrollText, FILE_MAX_BYTES } = await import('../src/money/payrollFile');
type FileList = import('../src/money/payrollFile').FileList;
const web = await import('../../app/src/lib/payrollImport');

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (n: string) => new Uint8Array(readFileSync(path.join(here, '../../app/scripts/fixtures/payroll-import', n)));
let count = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  count++;
  console.log(`ok ${name}`);
}
const ok = (r: ReturnType<typeof readPayrollFile>): FileList => {
  if ('error' in r) assert.fail(r.error);
  return r;
};
const bad = (r: ReturnType<typeof readPayrollFile>) => ('error' in r ? r.error : assert.fail(`read ${JSON.stringify(r)}`));
const brief = (r: FileList) => r.rows.map((x) => [x.name, x.amount]);
const why = (r: FileList, who: string) => r.left.find((x) => x.name === who)?.why ?? '';
const TAG = (await generateReceiveKey()).tag;

/** An .xlsx, the parts of one that matter. `google`: strings inline and no refs, as lighter writers do. */
type V = string | number | { f: number } | null;
function xlsx(sheets: { name: string; state?: string; rows: V[][]; hide?: number[] }[], style: 'excel' | 'inline' | 'prefixed' = 'excel'): Uint8Array {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const p = style === 'prefixed' ? 'x:' : '';
  const strings: string[] = [];
  const col = (i: number) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26));
  const files: Record<string, Uint8Array> = {};
  sheets.forEach((s, k) => {
    const rows = s.rows
      .map((r, i) => {
        const cells = r
          .map((v, j) => {
            if (v === null) return '';
            const ref = style === 'inline' ? '' : ` r="${col(j)}${i + 1}"`;
            if (typeof v === 'number') return `<${p}c${ref} s="1"><${p}v>${v}</${p}v></${p}c>`;
            if (typeof v === 'object') return `<${p}c${ref}><${p}f>A1*2</${p}f><${p}v>${v.f}</${p}v></${p}c>`;
            if (style === 'inline') return `<${p}c t="inlineStr"><${p}is><${p}t>${esc(v)}</${p}t></${p}is></${p}c>`;
            strings.push(v);
            return `<${p}c${ref} t="s"><${p}v>${strings.length - 1}</${p}v></${p}c>`;
          })
          .join('');
        return `<${p}row r="${i + 1}"${s.hide?.includes(i) ? ' hidden="1"' : ''}>${cells}</${p}row>`;
      })
      .join('');
    files[`xl/worksheets/sheet${k + 1}.xml`] = strToU8(`<?xml version="1.0"?><${p}worksheet><${p}cols><${p}col min="1" max="1"/></${p}cols><${p}sheetData>${rows}</${p}sheetData></${p}worksheet>`);
  });
  // One string as two runs, with the reading aid a Japanese file carries.
  const si = (s: string) => (s.length > 3 ? `<${p}si><${p}r><${p}t>${esc(s.slice(0, 2))}</${p}t></${p}r><${p}r><${p}rPr><${p}b/></${p}rPr><${p}t xml:space="preserve">${esc(s.slice(2))}</${p}t></${p}r><${p}rPh sb="0" eb="1"><${p}t>XX</${p}t></${p}rPh></${p}si>` : `<${p}si><${p}t>${esc(s)}</${p}t></${p}si>`);
  files['xl/sharedStrings.xml'] = strToU8(`<${p}sst>${strings.map(si).join('')}</${p}sst>`);
  files['xl/workbook.xml'] = strToU8(`<${p}workbook><${p}sheets>${sheets.map((s, k) => `<${p}sheet name="${esc(s.name)}" sheetId="${k + 7}"${s.state ? ` state="${s.state}"` : ''} r:id="rId${k + 1}"/>`).join('')}</${p}sheets></${p}workbook>`);
  files['xl/_rels/workbook.xml.rels'] = strToU8(`<Relationships>${sheets.map((_, k) => `<Relationship Id="rId${k + 1}" Type="t" Target="${k % 2 ? '/xl/' : ''}worksheets/sheet${k + 1}.xml"/>`).join('')}</Relationships>`);
  files['[Content_Types].xml'] = strToU8('<Types/>');
  return zipSync(files);
}

await test('every payroll export the web is tested on reads to the same people and amounts', async () => {
  const { readdirSync } = await import('node:fs');
  const dir = path.join(here, '../../app/scripts/fixtures/payroll-import');
  let compared = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.csv'))) {
    const id = (['deel', 'gusto', 'rippling', 'remote', 'request'] as const).find((x) => f.startsWith(x));
    if (!id) continue;
    const text = web.decodeExportFile(fixture(f));
    assert.ok('text' in text);
    // A file that names no currency is dollars here, and said to be so: the web asks, and is told dollars.
    const theirs = web.readPayRun(text.text, web.presetFor(id), { payIn: 'USD', currency: 'USD' });
    assert.ok(!('error' in theirs), f);
    const mine = ok(readPayrollFile(fixture(f)));
    const wallets = theirs.rows.filter((r) => r.addressError).map((r) => r.name);
    const same = (a: string) => a.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
    assert.deepEqual(brief(mine), theirs.rows.filter((r) => !r.addressError).map((r) => [r.name, same(r.amount)]), f);
    for (const w of wallets) assert.match(why(mine, w), /public wallet/, `${f}: ${w}`);
    for (const r of mine.rows) assert.equal(r.to, theirs.rows.find((x) => x.name === r.name)!.address, `${f}: ${r.name}`);
    compared++;
  }
  assert.ok(compared >= 5, `${compared} files`);
});

const TEAM: V[][] = [
  ['Name', 'Amount', 'Paid to', 'Note'],
  ['Ada Obi', 1400, '@ada', 'December'],
  ['Zoë <R&D>', 1800.5, TAG, null],
  ['Kris', { f: 899.9999999999999 }, null, 'no message on a link'],
];

await test('an Excel file, however it was written, and a CSV or copied cells of the same', () => {
  const want = [
    { line: 2, name: 'Ada Obi', to: '@ada', amount: '1400', note: 'December' },
    { line: 3, name: 'Zoë <R&D>', to: TAG, amount: '1800.5' },
    { line: 4, name: 'Kris', to: '', amount: '900' },
  ];
  for (const style of ['excel', 'inline', 'prefixed'] as const) {
    // A cell without a ref can't leave a gap, so that writer puts an empty string there.
    const rows = style === 'inline' ? TEAM.map((r) => r.map((v) => v ?? '')) : TEAM;
    const got = ok(readPayrollFile(xlsx([{ name: 'December', rows }], style)));
    assert.deepEqual(got.rows, want, style);
    assert.deepEqual(got.left, []);
    assert.equal(got.dollars, false, 'nothing in it says dollars');
  }
  const flat = (d: string) => TEAM.map((r) => r.map((v) => (v === null ? '' : typeof v === 'object' ? '900' : String(v))).join(d)).join('\r\n');
  assert.deepEqual(ok(readPayrollText(flat('\t'))).rows, want);
  assert.deepEqual(ok(readPayrollText(flat(','))).rows, want);
  assert.deepEqual(ok(readPayrollFile(new Uint8Array(Buffer.from(`\ufeff${flat(';')}`)))).rows, want.map((r) => (r.amount === '1800.5' ? r : r)));
  const wide = Buffer.from(flat('\t'), 'utf16le');
  assert.deepEqual(ok(readPayrollFile(new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), wide])))).rows, want, 'Excel’s Unicode text');
  assert.deepEqual(ok(readPayrollFile(new Uint8Array(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(wide).swap16()])))).rows, want, 'the other way round');
});

await test('the sheet with the list on it is found; hidden sheets are not read and hidden rows are left out', () => {
  const got = ok(
    readPayrollFile(
      xlsx([
        { name: 'Read me', rows: [['Payroll for December'], ['Made by finance']] },
        { name: 'Old', state: 'hidden', rows: [['Name', 'Amount'], ['Nobody', 5]] },
        { name: 'Pay', rows: [['Acme Ltd'], [], ['Name', 'Net pay (USD)', 'Gross pay'], ['Ada', 10, 20], ['Ben', 11, 22], ['Total', 21, 42]], hide: [4] },
      ]),
    ),
  );
  assert.deepEqual(brief(got), [['Ada', '10']]);
  assert.equal(why(got, 'Ben'), 'Hidden in the spreadsheet.');
  assert.equal(got.left.length, 1);
  assert.equal(got.dollars, true);
  // Someone left out says nothing about whether the rest are in dollars, nor about their wallets.
  const part = ok(readPayrollText('Name,Net pay (USD),Wallet\nAda,5,\nBen,,0x4c1D000000000000000000000000000000007e1a\nCy,-4,'));
  assert.deepEqual([part.rows.length, part.left.length, part.dollars, part.wallets], [1, 2, true, 0]);
  const gloam = ok(readPayrollText('Name,Net pay (USD),Gloam address\nAda,5,\nBen,6,0x4c1D000000000000000000000000000000007e1a'));
  assert.deepEqual([gloam.rows.length, gloam.left.length, gloam.dollars], [1, 1, true]);
});

await test('a list with no names on its columns, when it is plain which is which', () => {
  assert.deepEqual(ok(readPayrollText('Ada, @ada, 1400\nBen, , 900')).rows.map((r) => [r.name, r.to, r.amount]), [['Ada', '@ada', '1400'], ['Ben', '', '900']]);
  assert.deepEqual(ok(readPayrollText('1400\tAda')).rows.map((r) => [r.name, r.amount]), [['Ada', '1400']]);
  assert.deepEqual(ok(readPayrollText('@ada,5\n@ben,6')).rows.map((r) => [r.name, r.to]), [['@ada', '@ada'], ['@ben', '@ben']]);
  for (const t of ['1, Ada, 1400\n2, Ben, 900', 'Nom, Montant\nAda, 5', 'just words', 'Ada\nBen']) assert.match(bad(readPayrollText(t)), /which column is which/, t);
});

await test('gross pay is never paid; an unclear amount, currency or address is left out with the reason', () => {
  assert.match(bad(readPayrollText('Name,Gross pay\nAda,5')), /gross pay but no net pay/);
  const got = ok(
    readPayrollText(
      ['Name,Amount,Currency,Gloam address,Status', 'Ada,100,USD,@ada,', 'Ben,€100,,@ben,', 'Cleo,100,NGN,@cleo,', 'Dee,ten,USD,@dee,', 'Eve,-5,USD,@eve,', 'Fay,0.00,USD,@fay,', 'Gil,100,USD,0x4c1D000000000000000000000000000000007e1a,', 'Hal,100,USD,12 Main Street,', 'Ivy,,USD,@ivy,', ',100,USD,@who,', 'Jo,100,USD,@jo,Paid', 'Kay,100,USD,@kay,Unpaid', 'Lee,100,USD,@lee,Cancelled', 'Mo,1.2345678,USD,@mo,', 'Total,900,USD,,'].join('\n'),
    ),
  );
  assert.deepEqual(brief(got), [['Ada', '100'], ['Kay', '100']]);
  const reasons: Record<string, RegExp> = { Ben: /In EUR/, Cleo: /In NGN.*nothing is converted/, Dee: /Couldn’t read the amount “ten”/, Eve: /below zero/, Fay: /amount is 0/, Gil: /public wallet/, Hal: /“12 Main Street” isn’t/, Ivy: /No amount/, 'Line 11': /No name/, Jo: /paid already/, Lee: /Cancelled/, Mo: /Couldn’t read/ };
  for (const [who, re] of Object.entries(reasons)) assert.match(why(got, who), re, who);
  assert.equal(got.left.length, Object.keys(reasons).length, 'the total is no person');
});

await test('a street address is not taken for a Gloam address, and a public wallet is never paid', () => {
  const street = ok(readPayrollText('Name,Address,Amount\nAda,12 Main Street,5\nBen,4 High Road,6'));
  assert.deepEqual(street.rows.map((r) => [r.name, r.to]), [['Ada', ''], ['Ben', '']]);
  const wallet = ok(readPayrollText('Name,Wallet,Amount\nAda,@ada,5\nBen,0x4c1D000000000000000000000000000000007e1a,6'));
  assert.deepEqual(wallet.rows.map((r) => [r.name, r.to]), [['Ada', '@ada'], ['Ben', '']], 'a link instead');
  assert.equal(wallet.wallets, 1);
  assert.equal(street.wallets, 0);
});

await test('number styles: the file’s own, never guessed when it mixes them', () => {
  const eu = ok(readPayrollText('Name;Amount\nAda;1.250,50\nBen;1.250\nCy;3,5'));
  assert.deepEqual(brief(eu), [['Ada', '1250.5'], ['Ben', '1250'], ['Cy', '3.5']]);
  const us = ok(readPayrollText('Name,Amount\nAda,"1,250.50"\nBen,"1,250"\nCy,"$3.5"\nDi,USDC 7\nEd,8 USD'));
  assert.deepEqual(brief(us), [['Ada', '1250.5'], ['Ben', '1250'], ['Cy', '3.5'], ['Di', '7'], ['Ed', '8']]);
  assert.match(bad(readPayrollText('Name\tAmount\nAda\t1,250.00\nBen\t1.250,00')), /written two ways/);
  const shifted = ok(readPayrollText('Name,Amount\nAda,1,250.00\nBen,5'));
  assert.deepEqual(brief(shifted), [['Ben', '5']]);
  assert.match(why(shifted, 'Ada'), /needs quotes/);
});

await test('files that aren’t lists are refused in words', () => {
  assert.match(bad(readPayrollFile(new Uint8Array())), /empty/);
  assert.match(bad(readPayrollFile(new Uint8Array(FILE_MAX_BYTES + 1))), /too big/);
  assert.match(bad(readPayrollFile(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1]))), /older Excel/);
  assert.match(bad(readPayrollFile(strToU8('%PDF-1.7'))), /PDF/);
  assert.match(bad(readPayrollFile(zipSync({ 'Index/Document.iwa': strToU8('x') }))), /export it as Excel or CSV/);
  assert.match(bad(readPayrollFile(xlsx([{ name: 'A', rows: [['Name', 'Amount'], ['Ada', 5]] }]).slice(0, 200))), /damaged/);
  assert.match(bad(readPayrollFile(new Uint8Array([0x50, 0x4b, 3, 4, 1, 2]))), /damaged/);
  assert.match(bad(readPayrollFile(new Uint8Array([1, 0, 2, 0, 3]))), /can read/);
  assert.match(bad(readPayrollText('Name,Amount\n"Ada,5')), /never closes/);
  // A small file that unpacks to far more than a list ever is.
  assert.match(bad(readPayrollFile(zipSync({ 'xl/workbook.xml': strToU8('<workbook/>'), 'xl/worksheets/sheet1.xml': new Uint8Array(30_000_000) }))), /too big/);
  assert.match(bad(readPayrollText(`Name,Amount\n${'a,1\n'.repeat(6000)}`)), /too long/);
});

await test('names that hide something are cleaned, and one name twice is said', () => {
  const got = ok(readPayrollText('Name,Amount\nA\u202eda\u200b  Obi,5\nada obi,6\nBen,7'));
  assert.equal(got.rows[0].name, 'A da Obi');
  const two = ok(readPayrollText('Name,Amount\n"Obi, Ada",5\nAda Obi,6\nBen,7'));
  assert.deepEqual(two.rows.map((r) => Boolean(r.twice)), [true, true, false]);
  assert.equal(nameKey('Obi, Ádá'), nameKey('ada obi'));
});

await test('onto the team: the same person stays the same, their address is kept, and nobody is matched by a near name', () => {
  const team = [
    { id: 'a', name: 'Ada Obi', to: '@ada', amount: '1300', note: 'pay' },
    { id: 'b', name: 'Ben', to: TAG, amount: '900' },
    { id: 'c', name: 'Cleo', to: '', amount: '5' },
    { id: 'd', name: 'Sam', to: '@sam1', amount: '5' },
    { id: 'e', name: 'Sam', to: '@sam2', amount: '5' },
  ];
  const { rows } = ok(readPayrollText(`Name,Amount,Paid to\nÁda OBI,1400,\nBenjamin,900.00,${TAG}\nCleo,5,@cleo\nSam,6,\nAdam,1,`));
  const { people, others } = matchTeam(rows, team);
  assert.deepEqual(people.map((m) => [m.person.id.length > 1 ? 'new' : m.person.id, m.person.to === TAG ? 'tag' : m.person.to, m.person.amount, m.was ?? null]), [
    ['a', '@ada', '1400', '1300'],
    ['b', 'tag', '900', null],
    ['c', '@cleo', '5', null],
    ['new', '', '6', null],
    ['new', '', '1', null],
  ]);
  assert.equal(people[0].person.note, 'pay');
  assert.deepEqual(others.map((o) => o.id), ['d', 'e'], 'two Sams: neither is guessed at');
  const twice = matchTeam(ok(readPayrollText('Name,Amount\nAda Obi,1\nAda Obi,2')).rows, team);
  assert.ok(twice.people.every((m) => m.isNew && m.twice), 'one name twice in the file is nobody’s for sure');
  assert.equal(new Set(matchTeam(rows, []).people.map((m) => m.person.id)).size, rows.length);
});

await test('two hundred people read in a moment', () => {
  const rows: V[][] = [['Name', 'Amount', 'Paid to'], ...Array.from({ length: 200 }, (_, i): V[] => [`Person ${i}`, 1000 + i, TAG])];
  const t = Date.now();
  assert.equal(ok(readPayrollFile(xlsx([{ name: 'P', rows }]))).rows.length, 200);
  assert.ok(Date.now() - t < 1500);
});

console.log(`payroll file: ${count} checks passed`);
