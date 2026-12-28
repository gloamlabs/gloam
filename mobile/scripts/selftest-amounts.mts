/**
 * How amounts are written (src/data/amounts.ts) and typed (components/Keypad typedOf's rule).
 *
 *  - thousands have commas, however the amount was made, and nothing is ever 6.26e+4
 *  - an amount is cut down, never rounded up, and dust says <0.01
 *  - an amount still being typed keeps its point and its zeros
 *
 * Run: npx tsx scripts/selftest-amounts.mts
 */
import assert from 'node:assert/strict';

const { asCash, coins, commas, cut, exact, ofCoin, two } = await import('../src/data/amounts');

let passed = 0;
const ok = (what: string) => {
  passed++;
  console.log(`ok ${what}`);
};

assert.deepEqual(['0', '7', '999', '1000', '20000', '1234567'].map(commas), ['0', '7', '999', '1,000', '20,000', '1,234,567']);
assert.deepEqual(['20000.', '20000.0', '1000.123456', '0.5', ''].map(commas), ['20,000.', '20,000.0', '1,000.123456', '0.5', '']);
assert.equal(commas('123456789012345678901.25'), '123,456,789,012,345,678,901.25', 'too big for a plain number, and still right');
ok('thousands have commas, also while typing');

const W = 10n ** 18n;
assert.deepEqual([two(62_620n * W, 18), two(1_234_567_899n, 6), two(1_999_999n, 6), two(0n, 6), two(9_999n, 6), two(10_000n, 6)], ['62,620', '1,234.56', '1.99', '0', '<0.01', '0.01']);
assert.deepEqual([cut(1_234_567_891_234n, 6, 6), cut(W / 3n, 18, 4), cut(5n, 18, 6), cut(1_500_000n, 6, 2)], ['1,234,567.891234', '0.3333', '0', '1.5']);
ok('cut down, never up, and dust says so');

assert.deepEqual([62_620.27, 6262, 1234.99, 999.94, 12.0512, 0.534912, 0.00000123456, 1e21].map(coins), ['62,620', '6,262', '1,234', '999.9', '12.05', '0.5349', '0.000001235', '1,000,000,000,000,000,000,000']);
assert.deepEqual([0, -1, NaN].map(coins), ['0', '0', '0']);
assert.ok([62_620.27, 1e9, 1e-7, 3.2e15].every((n) => !coins(n).includes('e')), 'never as 6.262e+4');
ok("a coin's amount is written out in full");

assert.deepEqual([ofCoin(15_840_700_000_000_000n, 18, 'ETH'), ofCoin(1_234_567_891n, 6, 'USDC'), ofCoin(261_185_883_687_240_891_072n, 18, 'GLOAM'), ofCoin(12_345n * W, 18, 'GLOAM'), ofCoin(1n, 18, 'ETH'), ofCoin(0n, 18, 'ETH')], ['0.01584', '1,234.56', '261.1', '12,345', '0.000000000000000001', '0']);
ok('cash to the cent, any other coin to four figures, so 0.0158 ETH never reads 0.01');

assert.deepEqual([exact(15_837_400_000_000_000n, 18, 'ETH'), exact(1_234_500_000n, 6, 'USDC'), exact(100n, 18, 'ETH'), exact(W, 18, 'GLOAM')], ['0.015837', '1,234.50', '0.0000000000000001', '1']);
assert.deepEqual([ofCoin(48_200_000n, 6, 'USDC'), ofCoin(48_000_000n, 6, 'USDC'), ofCoin(4_000n, 6, 'USDC'), ofCoin(48_200_000_000_000_000_000n, 18, 'GLOAM')], ['48.20', '48', '<0.01', '48.2']);
ok('what is about to be sent is written as typed, and money has both its cents or none');

assert.deepEqual([asCash(60_000_000n, 6), asCash(182_400_000n, 6), asCash(1_234_567_891n, 6), asCash(4_000n, 6), asCash(0n, 6)], ['$60', '$182.40', '$1,234.56', '<$0.01', '$0']);
ok('dollars keep both cents');

console.log(`${passed} passed`);
