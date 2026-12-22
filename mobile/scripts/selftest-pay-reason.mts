/**
 * "What was this for?" on the phone (src/lib/payReasonCore.ts): what leaves,
 * when, and how rarely it asks. Run: npx tsx scripts/selftest-pay-reason.mts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { ASK_AGAIN_MS, createPayReason, DELAY_MAX_MS, DELAY_MIN_MS, IGNORED_MS, PAY_REASONS } from '../src/lib/payReasonCore';

function phone(disk: { v: string | null }, t0 = 1_800_000_000_000) {
  const s = { t: t0, posts: [] as string[], timers: [] as { run: () => void; ms: number }[], failWrite: false, failRead: false };
  const make = () =>
    createPayReason({
      read: async () => {
        if (s.failRead) throw new Error('unreadable');
        return disk.v;
      },
      write: async (v) => {
        if (s.failWrite) throw new Error('full');
        disk.v = v;
      },
      post: (b) => void s.posts.push(b),
      now: () => s.t,
      random: () => 0.5,
      later: (run, ms) => void s.timers.push({ run, ms }),
    });
  const tick = async () => {
    const [x] = s.timers.splice(0, 1);
    s.t += x!.ms;
    x!.run();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { s, make, tick };
}

let passed = 0;
const test = async (name: string, fn: () => Promise<void>) => {
  await fn();
  passed++;
  console.log(`ok ${name}`);
};

await test('asks only once its memory is read, never when it cannot be', async () => {
  const { s, make } = phone({ v: null });
  const p = make();
  assert.equal(p.due(), false);
  await p.start();
  assert.equal(p.due(), true);
  s.failRead = true;
  const q = make();
  await q.start();
  assert.equal(q.due(), false);
});

await test('an answer leaves minutes later, as the answer and mainnet alone, once', async () => {
  const { s, make, tick } = phone({ v: null });
  const p = make();
  await p.start();
  p.saw();
  p.answer('work');
  assert.deepEqual(s.posts, []);
  assert.equal(s.timers.length, 1);
  assert.ok(s.timers[0]!.ms >= DELAY_MIN_MS && s.timers[0]!.ms <= DELAY_MAX_MS);
  await tick();
  assert.deepEqual(s.posts, ['{"a":"work","env":"mainnet"}']);
  assert.equal(s.timers.length, 0);
  assert.equal(p.due(), false);
});

await test('an app closed before it went out sends it next time, not as it opens', async () => {
  const disk = { v: null as string | null };
  const { s, make, tick } = phone(disk);
  const p = make();
  await p.start();
  p.answer('person');
  s.timers.length = 0;
  s.t += 3 * 86_400_000;
  const again = make();
  await again.start();
  assert.ok(s.timers[0]!.ms >= 5_000 && s.timers[0]!.ms <= 30_000);
  await tick();
  assert.equal(s.posts.length, 1);
  const third = make();
  await third.start();
  assert.equal(s.timers.length, 0);
});

await test("an answer the phone can't forget isn't sent, so it never counts twice", async () => {
  const { s, make, tick } = phone({ v: null });
  const p = make();
  await p.start();
  p.answer('own');
  s.failWrite = true;
  await tick();
  assert.deepEqual(s.posts, []);
});

await test('left alone it waits a week; a no thanks or an answer, 30 days', async () => {
  for (const [act, wait] of [['saw', IGNORED_MS], ['skip', ASK_AGAIN_MS], ['answer', ASK_AGAIN_MS]] as const) {
    const { s, make } = phone({ v: null });
    const p = make();
    await p.start();
    if (act === 'answer') p.answer('test');
    else p[act]();
    s.t += wait - 1;
    assert.equal(p.due(), false, act);
    s.t += 1;
    assert.equal(p.due(), true, act);
    if (act !== 'answer') assert.equal(s.timers.length, 0);
  }
});

await test('odd saved data and a clock set back do not silence it for good', async () => {
  for (const v of ['nonsense', '{"next":"x"}', '[]']) {
    const { make } = phone({ v });
    const p = make();
    await p.start();
    assert.equal(p.due(), true, v);
  }
  const { s, make } = phone({ v: JSON.stringify({ next: 1_800_000_000_000 + 2 * ASK_AGAIN_MS, held: { a: 'rent', due: 1 } }) });
  const p = make();
  await p.start();
  assert.equal(p.due(), true);
  assert.equal(s.timers.length, 0, 'an answer not on the list is dropped');
});

await test("a preview, and a development build, never send one", async () => {
  const ask = readFileSync(new URL('../src/components/PayReasonAsk.tsx', import.meta.url), 'utf8');
  for (const m of ask.match(/payReason\.(answer|skip)\(/g) ?? []) assert.ok(ask.includes(`if (!preview) ${m}`), m);
  assert.match(readFileSync(new URL('../src/lib/payReason.ts', import.meta.url), 'utf8'), /if \(__DEV__\) return;/);
  assert.match(readFileSync(new URL('../src/money/MoneyProvider.tsx', import.meta.url), 'utf8'), /status: 'ready', preview: true/);
});

await test('the answers are the ones gloam.trade counts', async () => {
  assert.deepEqual(PAY_REASONS.map(([id]) => id), ['person', 'work', 'own', 'trade', 'test']);
});

console.log(`pay reason: ${passed} passed`);
