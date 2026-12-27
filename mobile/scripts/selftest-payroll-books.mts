/**
 * A payday for the books (src/money/payrollBooks.ts): the QuickBooks and Xero
 * files are gloam.trade's to the byte over many made-up paydays, both sides of
 * an entry always agree, only what really went out is in it, and nothing in a
 * file runs as a formula or tells where anyone is paid. No network.
 *
 * Run: npx tsx scripts/selftest-payroll-books.mts
 */
import assert from 'node:assert/strict';

const { headOf, paydayTitle, wentOut, createPayrollBook } = await import('../src/money/payrollBook');
type Payroll = import('../src/money/payrollBook').Payroll;
type PayrollRow = import('../src/money/payrollBook').PayrollRow;
const B = await import('../src/money/payrollBooks');
const web = await import('../../app/src/lib/accountingExport');

let count = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  count++;
  console.log(`ok ${name}`);
}
/** The same numbers every run. */
let seed = 20261227;
const rnd = (n: number) => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return seed % n;
};
const hex = () => Array.from({ length: 32 }, () => '0123456789abcdef'[rnd(16)]).join('');
const AT = Date.parse('2026-12-26T18:20:00Z');
const row = (name: string, amountWei: bigint, state: PayrollRow['state'] = 'paid', more: Partial<PayrollRow> = {}): PayrollRow => ({ id: hex(), person: hex(), name, to: '@someone', amountWei: amountWei.toString(), state, runId: hex(), ...(state === 'paid' ? { paidAt: AT } : {}), ...more });
const payday = (rows: PayrollRow[], more: Partial<Payroll> = {}): Payroll => ({ v: 1, id: hex(), createdAt: AT - 60_000, chainId: 8453, pool: '0xpool', asset: '0xasset', symbol: 'USDC', decimals: 6, rows, order: rows.map((r) => r.id), status: 'done', ...more });
/** The same payday as the site keeps one. */
const asWeb = (p: Payroll) =>
  ({
    id: p.id,
    title: p.approval?.title ?? paydayTitle(p.createdAt),
    createdAt: p.createdAt,
    rows: p.rows.map((r) => ({ id: r.id, name: r.name, to: r.to, amount: wentOut(r).toString(), status: wentOut(r) > 0n ? 'paid' : 'skipped', sentAt: r.paidAt })),
  }) as unknown as Parameters<typeof web.journalForRun>[0];
const cents = (s: string) => BigInt(s.replace('.', ''));
const NAMES = ['Ada', 'Chidiebéré Okafor', '=SUM(A1:A9)', 'O"Neil, Sam', '-1+2', '  two   spaces ', '', '@ada', 'Line\nbreak', '李雷', '+234 Tunde', 'Zoë'];
const NAMES_OF = (o: { expense: string; asset: string }) => o;
const ACCOUNTS = [NAMES_OF({ expense: 'Payroll Expenses', asset: 'USDC (Gloam)' }), NAMES_OF({ expense: '=Wages, net', asset: 'Assets:"Digital" dollars' }), NAMES_OF({ expense: '477', asset: 'USDC' })];

await test("QuickBooks and Xero files are gloam.trade's to the byte, over 600 made-up paydays", () => {
  let files = 0;
  for (let i = 0; i < 600; i++) {
    const decimals = [6, 18, 6, 2][i % 4];
    const tiny = i % 5 === 0;
    const rows = Array.from({ length: 1 + rnd(i % 7 === 0 ? 60 : 6) }, () => {
      const raw = tiny ? BigInt(1 + rnd(20_000)) * 10n ** BigInt(Math.max(0, decimals - 6)) : BigInt(1 + rnd(9_000_000)) * 10n ** BigInt(Math.max(0, decimals - 3)) + BigInt(rnd(1000));
      const k = rnd(10);
      return row(NAMES[rnd(NAMES.length)], raw, k === 0 ? 'left' : 'paid', k === 0 && rnd(2) ? { doneWei: (raw / 2n).toString() } : k === 1 ? { paidAt: AT + rnd(5) * 86_400_000 } : {});
    });
    const p = payday(rows, { decimals, symbol: decimals === 18 ? 'USDT' : 'USDC', ...(i % 3 === 0 ? { approval: { title: ['Payday, 26 December 2026', '=December', 'x'.repeat(400)][i % 9 === 0 ? 2 : i % 2], salt: '0x', askedAt: AT } } : {}) });
    for (const detail of ['total', 'person'] as const) {
      const acc = ACCOUNTS[i % ACCOUNTS.length];
      const mine = B.journalOf(p, { detail, ...acc });
      const theirs = web.journalForRun(asWeb(p), { symbol: p.symbol, decimals, fiat: 'USD', detail, ...acc });
      assert.equal('error' in mine, 'error' in theirs, `payday ${i}: ${JSON.stringify(mine)} / ${JSON.stringify(theirs)}`);
      if ('error' in mine || 'error' in theirs) continue;
      for (const style of ['mdy', 'dmy', 'ymd'] as const) {
        assert.equal(B.quickBooksCsv(mine, style), web.quickBooksCsv(theirs, style), `payday ${i}`);
        assert.equal(B.xeroCsv(mine, style, '=Tax Exempt'), web.xeroCsv(theirs, style, '=Tax Exempt'), `payday ${i}`);
        files += 2;
      }
      const side = (k: string) => mine.lines.filter((l) => l.side === k).reduce((s, l) => s + cents(l.amount), 0n);
      assert.equal(side('debit'), side('credit'), `payday ${i} is balanced`);
      assert.ok(mine.lines.every((l) => cents(l.amount) > 0n));
    }
  }
  assert.ok(files > 6000, `${files} files compared`);
});

await test('only what went out: left out before anything landed is not in it, a part that landed is', () => {
  const p = payday([row('Ada', 1_400_000_000n), row('Ben', 900_000_000n, 'left'), row('Kris', 500_000_000n, 'left', { doneWei: '120500000' })], { status: 'ended' });
  const j = B.journalOf(p, { detail: 'person', expense: 'W', asset: 'A' });
  assert.ok(!('error' in j));
  assert.deepEqual(j.lines.map((l) => [l.description.replace(/^Payday.*/, 'all'), l.side, l.amount]), [['Net pay, Ada', 'debit', '1400.00'], ['Net pay, Kris', 'debit', '120.50'], ['all', 'credit', '1520.50']]);
  assert.equal(headOf(p).totalWei, '1520500000', 'and past paydays say the same total');
  assert.match(B.listCsv(p, 'Base'), /Kris,.*,120\.50,/);
  assert.ok(!B.listCsv(p, 'Base').includes('Ben'));
  assert.deepEqual(B.journalOf(payday([row('Ben', 9n, 'left')], { status: 'ended' }), { detail: 'total', expense: 'W', asset: 'A' }), { error: 'Nobody was paid in this one.' });
});

await test('a payday still going keeps its whole total', () => {
  const p = payday([row('Ada', 5n), row('Ben', 7n, 'waiting'), row('Kris', 9n, 'left')], { status: 'paused' });
  assert.equal(headOf(p).totalWei, '12');
});

await test("the entry never holds an address, a tag, a link's money or a payment's id", () => {
  const p = payday([row('Ada', 3_000_000n, 'paid', { to: 'gloamr3.secretaddress', tag: 'gloamr3.secrettag', note: 'secret note' }), row('Kris', 2_000_000n, 'paid', { to: '' })]);
  for (const detail of ['total', 'person'] as const) {
    const j = B.journalOf(p, { detail, expense: 'W', asset: 'A' });
    assert.ok(!('error' in j));
    const text = B.quickBooksCsv(j, 'ymd') + B.xeroCsv(j, 'ymd', 'T');
    assert.ok(!/secret|gloamr3|0xpool|0xasset/.test(text));
    for (const r of p.rows) assert.ok(!text.includes(r.runId) && !text.includes(r.id));
    assert.equal(text.includes('Ada'), detail === 'person', 'names only when asked for');
  }
});

await test('the plain list: exact amounts, no formulas, accents kept, claim links named and never shown', () => {
  const p = payday([row('=HYPERLINK("x")', 1_400_505_001n), row('Chidiebéré', 1_000_000n, 'paid', { to: '' }), row('A, "B"', 7n)]);
  const lines = B.listCsv(p, 'Robinhood Chain').split('\r\n');
  assert.equal(lines[0], '\uFEFFName,Paid to,Amount,Coin,Network,Date');
  assert.match(lines[1], /^"'=HYPERLINK\(""x""\)",'@someone,1400\.505001,USDC,Robinhood Chain,2026-12-2\d$/);
  assert.match(lines[2], /^Chidiebéré,Claim link,1\.00,/);
  assert.match(lines[3], /^"A, ""B""",'@someone,0\.000007,/);
  assert.match(B.listCsv(payday([row('Ada', 1_250_000_000_000_000_000n)], { decimals: 18 }), 'BNB Chain'), /,1\.25,/);
});

await test('file names say what and when, with nobody in them', () => {
  const p = payday([row('Ada', 5_000_000n)], { createdAt: new Date(2026, 11, 26, 12).getTime() });
  assert.equal(B.booksFileName(p, 'quickbooks'), 'payday-26-december-2026-quickbooks.csv');
  assert.equal(B.booksFileName(p, 'list'), 'payday-26-december-2026-list.csv');
});

await test("the accounts: QuickBooks' and Xero's own at first, then what was typed, per coin, as the site reads them", () => {
  assert.deepEqual(B.readBooksSettings(null, 'USDG'), web.readBooksSettings(null, 'USD', 'USDG'));
  const mine = { ...B.readBooksSettings(null, 'USDC'), detail: 'person' as const, dateStyle: 'dmy' as const, quickbooks: { expense: 'Wages', asset: 'Till' } };
  const raw = B.writeBooksSettings(null, 'USDC', mine);
  assert.equal(raw, web.writeBooksSettings(null, 'USDC', mine));
  assert.deepEqual(B.readBooksSettings(raw, 'USDC'), mine);
  assert.equal(B.readBooksSettings(raw, 'USDG').quickbooks.asset, 'USDG (Gloam)');
  assert.equal(B.readBooksSettings(raw, 'USDG').quickbooks.expense, 'Wages');
  for (const bad of ['', '{', 'null', '[]', '{"assets":3,"detail":"x"}']) assert.deepEqual(B.readBooksSettings(bad, 'USDC'), B.readBooksSettings(null, 'USDC'));
});

await test('they are kept sealed with the team, and the team, paydays and approvers stay as they are', async () => {
  const held = new Map<string, string>();
  let key: Uint8Array | null = null;
  const book = createPayrollBook(
    '0xAbC',
    { get: async () => key, set: async (k: Uint8Array) => void (key = k), clear: async () => void (key = null) } as never,
    { get: async (k: string) => held.get(k) ?? null, set: async (k: string, v: string) => void held.set(k, v), remove: async (k: string) => void held.delete(k) } as never,
  );
  const team = { people: [{ id: 'a', name: 'Ada', to: '@ada', amount: '5' }] };
  await book.saveTeam(team);
  const p = payday([row('Ada', 5_000_000n)]);
  await book.put(p);
  await book.saveApprovers(() => [{ kind: 'name', name: 'ben', holder: '0x00000000000000000000000000000000000000be' }]);
  const before = await book.read();
  assert.equal(before.books, null);
  await book.saveBooks((raw) => B.writeBooksSettings(raw, 'USDC', { ...B.readBooksSettings(raw, 'USDC'), quickbooks: { expense: 'Secret Wages', asset: 'Till' } }));
  const after = await book.read();
  assert.deepEqual({ ...after, books: null }, before);
  assert.equal(B.readBooksSettings(after.books, 'USDC').quickbooks.expense, 'Secret Wages');
  await book.saveTeam({ people: [] });
  await book.put({ ...p, status: 'ended' });
  assert.equal((await book.read()).books, after.books, 'a later change to the team or a payday keeps them');
  assert.ok(![...held.values()].some((v) => Buffer.from(v, 'base64').includes('Secret Wages')), 'nothing readable at rest');
});

console.log(`${count} passed`);
