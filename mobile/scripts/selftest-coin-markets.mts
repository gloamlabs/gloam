/**
 * The Invest pages' prices (src/money/coinMarkets.ts, src/data/prices.ts).
 *
 *  - only what was really read is shown: a missing or broken figure is left out, never guessed
 *  - $GLOAM is in the list for everyone; coins that are only shown to their holders say so
 *  - the list asks for the same coins whoever asks, once a minute, and a failed read keeps the last
 *  - a day, a week, a month and a year each start and end on a real price, and the change is theirs
 *  - green is up, red is down, and what rounds to nothing is neither; the sign is always there
 *
 * Run: npx tsx scripts/selftest-coin-markets.mts   (add --live to read the real prices too)
 */
import './stub-images.mts';
import assert from 'node:assert/strict';

const { chartFrom, chartOf, heldWeek, markets, readChart, readMarkets, spread, weekLines, weekPoints, wentBy } = await import('../src/money/coinMarkets');
const { big, dollars, moved, movedBy, wayOf } = await import('../src/data/prices');

let passed = 0;
const ok = (what: string) => {
  passed++;
  console.log(`ok ${what}`);
};
const at = '2026-12-28T00:56:50.000Z';
const eth = { id: 'ethereum', current_price: 1500, price_change_percentage_24h: -2, high_24h: 1610, low_24h: 1490, market_cap: 192.6e9, total_volume: 5.85e9, ath: 4946.05, ath_date: '2025-08-24T11:21:03.000Z', last_updated: at, sparkline_in_7d: { price: [2000, null, 1600, 1500] } };
const gloam = { id: 'gloam', current_price: 0.320177, price_change_percentage_24h: 15.2, last_updated: at, sparkline_in_7d: { price: [0.2, 0.25, 0.32] } };

{
  const [e, g, k] = readMarkets([gloam, { id: 'kinetiq', current_price: 0.1, high_24h: 'x', ath: 3, ath_date: 'never' }, eth, { id: 'solana', current_price: 0 }, { id: 'unknown', current_price: 9 }]);
  assert.deepEqual([e!.symbol, e!.usd, e!.day, e!.week, e!.high, e!.low, e!.top!.usd, e!.at], ['ETH', 1500, -0.02, [2000, 1600, 1500], 1610, 1490, 4946.05, Date.parse(at)]);
  assert.deepEqual([g!.symbol, g!.held], ['GLOAM', undefined], 'in the list for everyone');
  assert.deepEqual(k, { symbol: 'KNTQ', name: 'Kinetiq', id: 'kinetiq', usd: 0.1, day: null, week: [], at: null, held: true }, 'what is broken is left out');
  assert.deepEqual([readMarkets(null), readMarkets({}), readMarkets([null])], [[], [], []]);
  ok('only what was read is kept, and $GLOAM is in the list');

  assert.deepEqual(weekPoints(e!).map((p) => (Date.parse(at) - p.at) / 3_600_000), [2, 1, 0], 'an hour apart, up to the price now');
  assert.deepEqual(chartFrom(e!, 'week', weekPoints(e!)), { state: 'ready', points: weekPoints(e!), change: 1500 / 2000 - 1 });
  const year = Array.from({ length: 366 }, (_, i) => ({ at: i + 1, usd: 1000 + i }));
  const [m, y, d] = [chartFrom(e!, 'month', year), chartFrom(e!, 'year', year), chartFrom(e!, 'day', year)];
  assert.ok(m.state === 'ready' && y.state === 'ready' && d.state === 'ready');
  assert.deepEqual([m.points.length, m.points[0]!.usd, m.change], [31, 1335, 1500 / 1335 - 1]);
  assert.deepEqual([y.points.length, y.change, d.change], [366, 0.5, -0.02]);
  assert.deepEqual([chartFrom(e!, 'year', []).state, chartFrom(e!, 'day', year.slice(0, 1)).state], ['none', 'none']);
  assert.deepEqual(readChart({ prices: [[1, 2], [3, null], 'x', [5, 6]] }), [{ at: 1, usd: 2 }, { at: 5, usd: 6 }]);
  assert.deepEqual([readChart(null), readChart({}), readChart({ prices: 1 })], [[], [], []]);
  const lines = spread(year, 36);
  assert.deepEqual([lines.length, lines[0], lines[35]], [36, year[0], year[365]]);
  assert.ok(lines.every((p) => year.includes(p)), 'every line is a real price');
  const tall = weekLines(year.map((p) => p.usd), 36, 100);
  assert.ok(Math.abs(tall[0]! - 28) < 1e-9 && Math.abs(tall[35]! - 100) < 1e-9);
  assert.deepEqual(spread([], 36), []);
  ok('each span starts and ends on a real price, with its own change');

  assert.deepEqual(heldWeek([{ symbol: 'ETH', usd: 150 }], [e!])!.map(Math.round), [200, 160, 150]);
  assert.ok(Math.abs(wentBy(heldWeek([{ symbol: 'ETH', usd: 150 }], [e!]))! + 0.25) < 1e-9);
  assert.deepEqual([heldWeek([{ symbol: 'ETH', usd: 1 }, { symbol: 'KNTQ', usd: 1 }], [e!, k!]), heldWeek([], [e!]), wentBy(null), wentBy([1])], [null, null, null, null], 'one without past prices leaves the total without a line');
  ok('what is held adds up, or says nothing');
}
{
  assert.deepEqual([0.02, -0.02, 0.0004, -0.0004, 0, null].map(wayOf), ['up', 'down', 'soft', 'soft', 'soft', 'soft']);
  assert.deepEqual([0.1523, -0.0186, 0.0004, null].map(moved), ['+15.2%', '−1.9%', '0.0%', '']);
  assert.deepEqual([movedBy(1500, 0.5), movedBy(1500, -0.25), movedBy(0.32, 0.6), movedBy(0.321, -0.009), movedBy(1500, 0.0002)], ['+$500.00', '−$500.00', '+$0.120', '−$0.003', '+$0.30']);
  assert.deepEqual([1574.29, 0.320177, 0, 1].map(dollars), ['$1,574.29', '$0.320', '$0.00', '$1.00']);
  assert.deepEqual([192.6e9, 5.85e9, 160_089, 3041.7, 12, 1.5e12].map(big), ['$192.6B', '$5.8B', '$160.1K', '$3.0K', '$12.00', '$1.5T']);
  ok('up is green, down is red, nothing is neither, and the sign is always there');
}
{
  const real = globalThis.fetch;
  const asked: string[] = [];
  let answer: unknown = [eth, gloam];
  let status = 200;
  let now = Date.now();
  const clock = Date.now;
  Date.now = () => now;
  globalThis.fetch = (async (u: string) => {
    asked.push(String(u));
    if (status === 0) throw new Error('offline');
    return { ok: status === 200, json: async () => (String(u).includes('token-marks') ? { marks: { '0x5ded55d1b995088658fd9cd7c4df7d7005a8d877': 0.5 } } : answer) };
  }) as unknown as typeof fetch;
  try {
    const [a, b] = await Promise.all([markets(), markets()]);
    assert.equal(a, b);
    const lists = () => asked.filter((u) => u.includes('/coins/markets')).length;
    assert.equal(lists(), 1, 'two pages at once ask once');
    assert.deepEqual(a.map((m) => [m.symbol, m.usd, !!m.held]), [['ETH', 1500, false], ['GLOAM', 0.320177, false], ['CLOAK', 0.5, true]]);
    now += 59_000;
    await markets();
    assert.equal(lists(), 1);
    now += 2_000;
    answer = [{ ...eth, current_price: 1510 }];
    assert.equal((await markets())[0]!.usd, 1510, 'read again after a minute');
    for (const bad of [429, 0]) {
      now += 61_000;
      status = bad;
      assert.equal((await markets())[0]!.usd, 1510, 'a failed read keeps the last');
    }
    assert.equal(lists(), 4);
    assert.deepEqual(await chartOf('ethereum', 'year'), []);
    status = 200;
    answer = { prices: [[1, 10], [2, 20]] };
    asked.length = 0;
    assert.deepEqual([await chartOf('ethereum', 'year'), await chartOf('ethereum', 'month')], [[{ at: 1, usd: 10 }, { at: 2, usd: 20 }], [{ at: 1, usd: 10 }, { at: 2, usd: 20 }]]);
    assert.equal(asked.length, 1, 'a month comes with the year');
  } finally {
    globalThis.fetch = real;
    Date.now = clock;
  }
  ok('read once a minute, for the same coins whoever asks, and a failed read keeps the last');
}
if (process.argv.includes('--live')) {
  const r = await fetch('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=ethereum,binancecoin,solana,hyperliquid,zcash,gloam,kinetiq&sparkline=true&price_change_percentage=24h');
  for (const m of readMarkets(await r.json())) console.log(m.symbol, dollars(m.usd), moved(m.day), `${m.week.length} hours`, m.worth ? big(m.worth) : '-', new Date(m.at ?? 0).toISOString());
}
console.log(`${passed} passed`);
