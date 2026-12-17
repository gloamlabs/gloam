import assert from 'node:assert/strict';
import { checkPaymentFailures } from '../src/dev/paymentFailures';

const data = new Map<string, string>([['unrelated', 'untouched']]);
const checks = await checkPaymentFailures({
  get: async key => data.get(key) ?? null,
  set: async (key, value) => { data.set(key, value); },
  remove: async key => { data.delete(key); },
});
assert.equal(checks.length, 8);
assert.deepEqual([...data], [['unrelated', 'untouched']], 'Fixture cleanup must leave unrelated storage alone');
for (const check of checks) console.log(`ok ${check}`);
console.log(`${checks.length} recovery fixture checks passed; isolated cleanup passed`);
