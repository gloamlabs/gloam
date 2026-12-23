/**
 * Self-test: the quiet look for new payments on Stellar (lib/stellarPrivate/quietCheck), on a clock
 * of its own.
 *
 *  - it waits longer each time nothing is new, up to a limit, and starts over when something is.
 *  - it stops while the tab is hidden or offline, and looks at once on coming back after a while.
 *  - it never runs twice at once, survives a failed read, and stops for good.
 *  - on screen it is quiet: no task, no spinner, and a read that found nothing changes nothing.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-stellar-quiet.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FIRST_MS, MOST_MS, SOON_MS, quietCheck } from "../src/lib/stellarPrivate/quietCheck";

let pass = 0;
const step = async (name: string, f: () => unknown) => { await f(); pass++; console.log("ok", name); };

function clock() {
  let now = 0, awake = true, n = 0;
  const due = new Map<number, { at: number; fn: () => void }>();
  let wake = () => {};
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  return {
    page: { now: () => now, awake: () => awake, onWake: (fn: () => void) => { wake = fn; return () => { wake = () => {}; }; },
      after: (ms: number, fn: () => void) => { const id = ++n; due.set(id, { at: now + ms, fn }); return () => void due.delete(id); } },
    async pass(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...due].filter(([, d]) => d.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        due.delete(next[0]);
        now = Math.max(now, next[1].at);
        next[1].fn();
        await settle();
      }
      now = end;
    },
    async awake(v: boolean) { awake = v; wake(); await settle(); },
    get now() { return now; },
    get waiting() { return due.size; },
  };
}

await step("it backs off, and starts over when something came", async () => {
  const c = clock(), at: number[] = [];
  let found = false;
  const stop = quietCheck({ soon: () => false, look: async () => { at.push(c.now); return found; } }, c.page);
  await c.pass(60 * 60_000);
  const gaps = at.map((t, i) => t - (at[i - 1] ?? 0));
  assert.equal(gaps[0], FIRST_MS);
  assert.ok(gaps.every((g, i) => i === 0 || g >= gaps[i - 1]!) && gaps.at(-1) === MOST_MS);
  assert.ok(at.length < 18, `${at.length} looks in an hour`);
  found = true;
  await c.pass(MOST_MS);
  found = false;
  const last = at.at(-1)!;
  await c.pass(FIRST_MS);
  assert.ok(at.at(-1)! - last === FIRST_MS || at.at(-2)! === last);
  stop();
  const n = at.length;
  await c.pass(60 * 60_000);
  assert.deepEqual([at.length, c.waiting], [n, 0]);
});

await step("hidden, it stops; back after a while, it looks at once", async () => {
  const c = clock(), at: number[] = [];
  quietCheck({ soon: () => false, look: async () => { at.push(c.now); return false; } }, c.page);
  await c.pass(10_000);
  await c.awake(false);
  await c.pass(3 * 60 * 60_000);
  assert.deepEqual([at.length, c.waiting], [0, 0]);
  await c.awake(true);
  await c.pass(0);
  assert.equal(at.length, 1);
  // A glance away and back doesn't make it look again.
  for (let i = 0; i < 5; i++) { await c.awake(false); await c.awake(true); }
  await c.pass(FIRST_MS - 1);
  assert.equal(at.length, 1);
  await c.pass(1);
  assert.equal(at.length, 2);
});

await step("an add on its way is looked for every few seconds", async () => {
  const c = clock(), at: number[] = [];
  quietCheck({ soon: () => true, look: async () => { at.push(c.now); return false; } }, c.page);
  await c.pass(SOON_MS * 5);
  assert.deepEqual(at, [1, 2, 3, 4, 5].map((n) => n * SOON_MS));
});

await step("never two at once, and a failed read is only a quiet one", async () => {
  const c = clock();
  let running = 0, most = 0, done = 0;
  let free = () => {};
  quietCheck({ soon: () => false, look: () => { running++; most = Math.max(most, running); return new Promise<boolean>((_, no) => { free = () => { running--; done++; no(new Error("offline")); }; }); } }, c.page);
  await c.pass(FIRST_MS);
  await c.awake(false); await c.awake(true);
  await c.pass(10 * 60_000);
  assert.deepEqual([running, most], [1, 1]);
  free();
  await c.awake(true);
  await c.pass(MOST_MS);
  assert.deepEqual([done, most, running], [1, 1, 1]);
});

await step("on screen it makes no wait and no change of its own", () => {
  const src = readFileSync(new URL("../src/components/app/StellarAccount.tsx", import.meta.url), "utf8");
  const quiet = src.slice(src.indexOf("stop = quietCheck({"), src.indexOf("[open, on, read, settleAdds, waitingAdd]"));
  assert.ok(quiet.length > 100);
  assert.match(quiet, /if \(busy\.current\) return false;/);
  assert.doesNotMatch(quiet, /setTask|run\(|setError\(\{/);
  assert.match(src, /setView\(\(was\) => \(was && sameStatement\(was, next\) \? was : next\)\)/);
});

console.log(`${pass} checks passed`);
