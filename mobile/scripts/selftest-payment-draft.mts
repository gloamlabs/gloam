import assert from 'node:assert/strict';
import { generateReceiveKey } from '@gloamtrade/sdk';
import { paymentReview, savedReview } from '../src/money/device/lab/draft';

const { tag } = await generateReceiveKey({ postQuantum: true });
const review = (amount: string) => paymentReview(tag, amount, '7123456');
assert.deepEqual(review('7,123456'), { recipient: tag, units: '7123456' });
assert.equal(review('.000001').units, '1');
assert.equal(review('0.10').units, '100000');
assert.equal(review('1').units, '1000000');
assert.ok(Object.isFrozen(review('1.')));
for (const amount of ['.', '', '0', '0.0000001', '-1', '1e-6', '1,2.3', '7.123457', '+1', '1 000', '10']) {
  assert.throws(() => review(amount));
}
for (const to of ['', '@name', 'gloamr3.' + 'a'.repeat(28), 'gloamr2.' + 'A'.repeat(1666), tag + 'x']) {
  assert.throws(() => paymentReview(to, '1', '1000000'));
}
assert.throws(() => savedReview({ id: 'missing', units: '100000' }));
assert.deepEqual(savedReview({ id: 'original', recipient: tag, units: '100000' }), {
  runId: 'original',
  recipient: tag,
  units: '100000',
});
console.log('Passed native recipient, precision, availability and saved payment checks.');
