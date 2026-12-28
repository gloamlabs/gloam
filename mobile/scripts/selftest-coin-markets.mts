/**
 * The Invest pages' prices (src/money/coinMarkets.ts, src/data/prices.ts).
 *
 *  - only what was really read is shown: a missing or broken figure is left out, never guessed
 *  - $GLOAM is in the list for everyone; coins that are only shown to their holders say so
 *  - the list asks for the same coins whoever asks, once a minute, and a failed read keeps the last
 *  - candles are real opens, highs, lows and closes, up to the price now, and a week shows before its own are read
 *  - green is up, red is down, and what rounds to nothing is neither; the sign is always there
 *
 * Run: npx tsx scripts/selftest-coin-markets.mts   (add --live to read the real prices too)
 */
import './stub-images.mts';
import assert from 'node:assert/strict';

const { candlesOf, chartFrom, markets, readCandles, readMarkets, spread, ways, weekCandles, weekLines, wentBy } = await import('../src/money/coinMarkets');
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

  const H = 3_600_000;
  const now = Date.parse(at);
  const hours = weekCandles({ at: now, week: [10, 12, 9, 11, 14, 13, 13, 15, 16] });
  assert.deepEqual(hours, [
    { at: now - 8 * H, open: 10, high: 10, low: 10, close: 10 },
    { at: now - 4 * H, open: 10, high: 14, low: 9, close: 14 },
    { at: now, open: 14, high: 16, low: 13, close: 16 },
  ], 'four hours to a candle, each opening where the last one closed, up to the price now');
  assert.deepEqual([weekCandles({ at: null, week: [] }), weekCandles({ at: now, week: Array.from({ length: 168 }, () => 1) }).length], [[], 42]);
  assert.deepEqual(readCandles([[1, 5, 6, 4, 5.5], [2, 5, null, 4, 5], 'x', [3, 5, 5, 5, 6], [4, 1]]), [{ at: 1, open: 5, high: 6, low: 4, close: 5.5 }, { at: 3, open: 5, high: 6, low: 5, close: 6 }]);
  assert.deepEqual([readCandles(null), readCandles({}), readCandles({ status: { error_code: 429 } })], [[], [], []]);

  const day = Date.UTC(2026, 10, 28);
  const month = Array.from({ length: 180 }, (_, i) => ({ at: day + (i + 1) * 4 * H, open: 1000 + i, high: 1003 + i, low: 998 + i, close: 1001 + i }));
  const m = chartFrom({ usd: 1500, day: -0.02, week: [], at: month[179]!.at + H }, 'month', month);
  assert.ok(m.state === 'ready');
  assert.equal(m.candles.length, 31, 'a candle a day, and today so far');
  assert.deepEqual(m.candles[0], { at: day + 24 * H, open: 1000, high: 1008, low: 998, close: 1006 }, 'the one that closes at midnight is still that day');
  assert.deepEqual(m.candles[30], { at: month[179]!.at + H, open: 1180, high: 1500, low: 1180, close: 1500 }, 'the last one ends at the price now');
  assert.deepEqual([m.change, m.since], [0.5, null]);
  const same = chartFrom({ usd: 1500, day: null, week: [], at: null }, 'month', month);
  assert.ok(same.state === 'ready' && same.candles.length === 30 && same.candles[29]!.close === 1180, 'a price of no known time adds no candle');
  const year = Array.from({ length: 92 }, (_, i) => ({ at: day + i * 96 * H, open: 100, high: 100 + i, low: 90, close: 100 }));
  const y = chartFrom({ usd: 150, day: null, week: [], at: null }, 'year', year);
  assert.ok(y.state === 'ready' && y.candles.length === 46 && y.candles[45]!.high === 191 && y.since === null);
  const young = chartFrom({ usd: 150, day: null, week: [], at: null }, 'year', year.slice(0, 17));
  assert.ok(young.state === 'ready' && young.candles.length === 17 && young.since === day, 'a young coin says since when');
  const d = chartFrom({ usd: 150, day: -0.02, week: [], at: null }, 'day', year.slice(0, 48));
  const w = chartFrom({ usd: 1500, day: -0.02, week: [2000, 1600, 1500], at: null }, 'week', year.slice(0, 3));
  assert.ok(d.state === 'ready' && w.state === 'ready');
  assert.deepEqual([d.change, w.change], [-0.02, -0.25], "a day's and a week's change are the list's own");
  assert.deepEqual([chartFrom(e!, 'year', []).state, chartFrom({ ...e!, at: null }, 'day', year.slice(0, 1)).state], ['none', 'none']);
  const lines = spread(year, 36);
  assert.deepEqual([lines.length, lines[0], lines[35]], [36, year[0], year[91]]);
  assert.ok(lines.every((p) => year.includes(p)), 'every line is a real price');
  const tall = weekLines(year.map((_, i) => 100 + i), 36, 100);
  assert.ok(Math.abs(tall[0]! - 28) < 1e-9 && Math.abs(tall[35]! - 100) < 1e-9);
  assert.deepEqual([spread([], 36), ways([5, 6, 4, 4], 4), ways([5, 3], 2)], [[], [1, 1, -1, 1], [-1, -1]]);
  ok('candles are real prices, up to the price now, and each line says which way it went');

  assert.ok(Math.abs(wentBy([200, 160, 150], 150)! + 0.25) < 1e-9);
  assert.deepEqual([wentBy(null, 1), wentBy([1], 1)], [null, null]);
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
    assert.deepEqual(await candlesOf('ethereum', 'year'), [], 'offline');
    status = 200;
    answer = [[1, 10, 20, 5, 15]];
    asked.length = 0;
    const one = [{ at: 1, open: 10, high: 20, low: 5, close: 15 }];
    assert.deepEqual([await candlesOf('ethereum', 'year'), await candlesOf('ethereum', 'year'), await candlesOf('ethereum', 'day')], [one, one, one]);
    assert.deepEqual(asked.map((u) => u.split('days=')[1]), ['365', '1'], 'kept, and asked once for each span');
    now += 3_600_001;
    status = 429;
    assert.deepEqual(await candlesOf('ethereum', 'year'), one, 'refused, so the last ones stay');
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
{
  // The last prices are kept on the phone: a page opens on them, says how old they are, and lets go of them after a day.
  const real = globalThis.fetch;
  const clock = Date.now;
  let now = clock();
  let up = false;
  Date.now = () => now;
  globalThis.fetch = (async (u: string) => ({ ok: up, json: async () => (String(u).includes('token-marks') ? { marks: {} } : [eth, gloam]) })) as unknown as typeof fetch;
  // The module again, with nothing remembered: as the app is when it is opened.
  const { createRequire } = await import('node:module');
  const need = createRequire(import.meta.url);
  const fresh = (): typeof import('../src/money/coinMarkets') => {
    delete need.cache[need.resolve('../src/money/coinMarkets.ts')];
    return need('../src/money/coinMarkets.ts');
  };
  const kept = new Map<string, string>();
  const shelf = { get: async () => kept.get('m') ?? null, set: async (t: string) => void kept.set('m', t) };
  try {
    const one = fresh();
    assert.deepEqual(await one.keepMarkets(shelf), []);
    assert.deepEqual(await one.markets(), [], 'busy from the start: nothing, not a guess');
    up = true;
    const read = await one.markets();
    assert.ok(read.length >= 2 && read.every((m) => !m.stale));
    assert.ok(kept.has('m'));
    up = false;
    const two = fresh();
    const shown = await two.keepMarkets(shelf);
    assert.deepEqual(shown, read, 'the next time opens on them');
    now += 16 * 60_000;
    const old = await two.markets();
    assert.ok(old.length === read.length && old.every((m) => m.stale && m.at !== null), 'old prices say so');
    now += 24 * 3_600_000;
    assert.deepEqual(await two.markets(), [], 'a day old is not a price');
    assert.deepEqual(await fresh().keepMarkets(shelf), []);
    for (const junk of ['{', '[]', '{"at":1,"list":[{}]}', `{"at":${now + 9e9},"list":[]}`]) {
      kept.set('m', junk);
      assert.deepEqual(await fresh().keepMarkets(shelf), []);
    }
    ok('the last prices are kept for the next time, and say when they were from');
  } finally {
    globalThis.fetch = real;
    Date.now = clock;
  }
}
console.log(`${passed} passed`);
