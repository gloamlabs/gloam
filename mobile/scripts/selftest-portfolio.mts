/**
 * The Invest pages' figures (src/money/portfolio): worth over time, what prices did, what was
 * paid, and the split. Offline, with made-up amounts whose answers can be done by hand.
 *
 *   npx tsx scripts/selftest-portfolio.mts
 */
import assert from 'node:assert/strict';

import './stub-images.mts';

const { MONEY_NETWORKS } = await import('../src/money/config');
const { costOf, pricesOver, sharesOf, tradesOf, worthOver } = await import('../src/money/portfolio');

let passed = 0;
const ok = (name: string) => {
  passed++;
  console.log(`ok ${name}`);
};
const close = (a: number | null | undefined, b: number, why?: string) => assert.ok(a !== null && a !== undefined && Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(b)), `${why ?? ''} ${a} is not ${b}`);

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-28T12:00:00Z');
const base = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
const usdc = base.stables.find((t) => t.symbol === 'USDC')!;
const eth = base.priced.find((t) => t.symbol === 'ETH')!;
const E = 10n ** 18n;
const point = (days: number, units: number, symbol = 'ETH') => ({ at: NOW - days * DAY, usd: units * 2000, network: 'Base', symbol, units });
const trade = (days: number, units: number, usd: number) => ({ at: NOW - days * DAY, symbol: 'ETH', network: 'Base', units, usd });
const held = (units: number | null, usd: number, symbol = 'ETH') => ({ symbol, units, usd });

{
  const note = (id: string, swapped: object, extra: object = {}) => ({ id, chainId: 8453, pool: base.pool, asset: usdc.address, amountWei: '1', commitment: '0x1', secret: '0x', createdAt: NOW, status: 'recovered', swapped, ...extra }) as never;
  const list = tradesOf([
    note('swap-1', { fromAsset: usdc.address, fromWei: '25000000', toAsset: eth.address, toWei: String(E / 100n) }),
    note('swap-2', { fromAsset: eth.address, fromWei: String(E / 200n), toAsset: usdc.address, toWei: '13000000' }),
    note('swap-3', { fromAsset: usdc.address, fromWei: '25000000', toAsset: eth.address, toWei: '24850000', refunded: true }),
    note('sw-4', { fromAsset: usdc.address, fromWei: '25000000', toAsset: eth.address, toWei: '1' }),
    note('swap-5', { fromAsset: usdc.address, fromWei: '25000000', toAsset: base.stables.find((t) => t.symbol !== 'USDC')!.address, toWei: '24900000' }),
    note('swap-6', { fromAsset: usdc.address, fromWei: 'x', toAsset: eth.address, toWei: '1' }),
  ]);
  assert.deepEqual(list.map((t) => [t.symbol, t.units, t.usd]), [['ETH', 0.01, 25], ['ETH', -0.005, 13]]);
  ok('a buy and a sale are trades; a refund, cash into cash and a broken record are not');
}

const flat = [{ at: NOW - 8 * DAY, usd: 2000 }, { at: NOW, usd: 2000 }];
{
  // One ETH held for months, 2000 then 2200: the price made 200, a tenth.
  const w = worthOver([held(1, 2200)], [point(100, 1)], new Map([['ETH', [{ at: NOW - 8 * DAY, usd: 2000 }, { at: NOW, usd: 2200 }]]]), 'week', NOW, 36);
  assert.equal(w.line.length, 36);
  close(w.line[0], 2000);
  close(w.line[35], 2200);
  close(w.gain, 200);
  close(w.change, 0.1);
  assert.deepEqual([w.asNow, w.flat], [[], []]);
  ok('held through a price change: the change is the gain');
}
{
  // Adding money is not a gain.
  const w = worthOver([held(3, 6000)], [point(100, 1), point(3, 2)], new Map([['ETH', flat]]), 'week', NOW, 36);
  close(w.line[0], 2000);
  close(w.line[35], 6000);
  assert.ok(Math.abs(w.gain) < 1e-9 && w.change === 0, 'nothing gained');
  const out = worthOver([held(1, 2000)], [point(100, 3), point(2, -2)], new Map([['ETH', flat]]), 'week', NOW, 36);
  close(out.line[0], 6000);
  assert.ok(Math.abs(out.gain) < 1e-9, 'nothing lost');
  assert.ok(w.ways.every((x) => x === 0) && out.ways.every((x) => x === 0), 'nor the colour');
  // A buy the vault's clock puts a little after now.
  const fresh = worthOver([held(1, 2000)], [{ ...point(0, 1), at: NOW + 40_000 }], new Map([['ETH', flat]]), 'week', NOW, 36);
  assert.ok(Math.abs(fresh.gain) < 1e-9 && fresh.ways[35] === 0 && fresh.line[34] === 0 && fresh.line[35] === 2000, 'just bought');
  ok('money added or taken out moves the line and never the gain, even seconds ago');
}
{
  // A payment spends 1 and keeps 0.4 at the same moment: 0.6 left, and the line never dips to nothing.
  const w = worthOver([held(0.4, 800)], [point(100, 1), point(2, -1), point(2, 0.4)], new Map([['ETH', flat]]), 'week', NOW, 36);
  assert.ok(w.line.every((v) => v >= 799.99) && Math.abs(w.gain) < 1e-9);
  close(w.change, 0);
  ok('change from a payment is one step, not two');
}
{
  // Bought inside the week at 2000, now 2400.
  const p = [{ at: NOW - 8 * DAY, usd: 1000 }, { at: NOW - 4 * DAY, usd: 2000 }, { at: NOW, usd: 2400 }];
  const w = worthOver([held(1, 2400)], [point(3, 1)], new Map([['ETH', p]]), 'week', NOW, 36);
  close(w.line[0], 0);
  close(w.gain, 400, 'only since it was held');
  assert.ok(w.ways.slice(0, 20).every((x) => x === 0) && w.ways[35] === 1);
  close(w.change, 0.2);
  ok('what the price did before you held it is not yours');
}
{
  // Sold all of it this week, after a rise.
  const p = [{ at: NOW - 8 * DAY, usd: 1000 }, { at: NOW - 4 * DAY, usd: 1500 }, { at: NOW, usd: 9000 }];
  const w = worthOver([], [point(100, 1), point(3, -1)], new Map([['ETH', p]]), 'week', NOW, 36);
  close(w.line[0], 1000);
  close(w.line[35], 0);
  close(w.gain, 500);
  ok('sold since: counts until it was sold, and not after');
}
{
  const w = worthOver([held(2, 200, 'SOL'), held(5, 50, 'CLOAK'), held(null, 70, 'ZEC')], [], new Map([['SOL', [{ at: NOW - 8 * DAY, usd: 80 }, { at: NOW, usd: 100 }]], ['ZEC', flat]]), 'week', NOW, 36);
  assert.deepEqual([w.asNow, w.flat], [['SOL'], ['CLOAK', 'ZEC']]);
  close(w.line[0], 160 + 50 + 70);
  close(w.line[35], 320);
  close(w.gain, 40);
  // A past that doesn't add up to what is held is not used.
  const odd = worthOver([held(2, 4000)], [point(3, 1)], new Map([['ETH', flat]]), 'week', NOW, 36);
  assert.deepEqual(odd.asNow, ['ETH']);
  close(odd.line[0], 4000);
  assert.equal(worthOver([], [], new Map(), 'week', NOW, 36).change, null);
  ok('a coin whose past, price or amount is not known is named, never guessed');
}
{
  const m = { usd: 12, at: NOW - 60_000, week: Array.from({ length: 168 }, (_, i) => i + 1) };
  const p = pricesOver(m, 'week', null, NOW);
  assert.ok(p.length === 169 && p[0]!.usd === 1 && p[168]!.usd === 12 && p[168]!.at === NOW && p.every((x, i) => !i || x.at >= p[i - 1]!.at));
  assert.deepEqual(pricesOver(m, 'month', null, NOW), []);
  assert.deepEqual(pricesOver(m, 'month', [{ at: NOW - DAY, open: 5, high: 9, low: 4, close: 7 }], NOW).map((x) => x.usd), [5, 7, 12]);
  ok('prices end with the one now, and none are made up');
}

{
  // Bought 0.01 for $20 and 0.01 for $30: 0.02 for $50. At 3000 that is $60.
  const track = [point(5, 0.01), point(2, 0.01)];
  const { cost, sold } = costOf('ETH', held(0.02, 60), 3000, track, [trade(5, 0.01, 20), trade(2, 0.01, 30)]);
  close(cost!.paid, 50);
  close(cost!.now, 60);
  close(cost!.gain, 10);
  assert.ok(cost!.other === 0 && sold === null);
  ok('two buys: what they cost together, and the gain since');
}
{
  // Then half is sold for $40: it cost $25, so $15 made; the rest cost $25.
  const track = [point(5, 0.01), point(4, 0.01), point(1, -0.01)];
  const { cost, sold } = costOf('ETH', held(0.01, 30), 3000, track, [trade(5, 0.01, 20), trade(4, 0.01, 30), trade(1, -0.01, 40)]);
  close(sold, 15);
  close(cost!.paid, 25);
  close(cost!.gain, 5);
  ok('a sale takes its share of the cost');
}
{
  // 0.01 bought for $20, 0.03 came from a friend. Then 0.02 is sent away: half of each goes.
  const track = [point(6, 0.01), point(5, 0.03), point(3, -0.04), point(3, 0.02)];
  const { cost } = costOf('ETH', held(0.02, 60), 3000, track, [trade(6, 0.01, 20)]);
  close(cost!.units, 0.005);
  close(cost!.paid, 10);
  close(cost!.other, 0.015);
  close(cost!.gain, 5);
  ok('coins that came another way have no price paid, and are counted apart');
}
{
  assert.equal(costOf('ETH', held(0.03, 90), 3000, [point(5, 0.01)], [trade(5, 0.01, 20)]).cost, null, 'doesn’t add up');
  assert.equal(costOf('ETH', held(0.01, 30), 3000, [point(5, 0.01)], []).cost, null, 'nothing bought here');
  assert.equal(costOf('ETH', held(null, 30), 3000, [point(5, 0.01)], [trade(5, 0.01, 20)]).cost, null, 'amount not known');
  const gone = costOf('ETH', undefined, 3000, [point(5, 0.01), point(1, -0.01)], [trade(5, 0.01, 20), trade(1, -0.01, 14)]);
  assert.equal(gone.cost, null);
  close(gone.sold, -6);
  ok('nothing is said when it can’t be known, and a sale at a loss says so');
}
{
  assert.deepEqual(sharesOf([held(1, 1, 'A'), held(1, 1, 'B'), held(1, 1, 'C')]).map((x) => x.percent), [34, 33, 33]);
  assert.deepEqual(sharesOf([held(1, 1, 'A'), held(1, 999, 'B')]), [{ symbol: 'B', percent: 100 }, { symbol: 'A', percent: 0 }]);
  assert.deepEqual([sharesOf([]), sharesOf([held(1, 0)])], [[], []]);
  ok('the split adds up to 100');
}

console.log(`${passed} passed`);
