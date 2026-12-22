/**
 * "What was this for?" (lib/payReason, lib/payReasonStore, /api/pay-reason).
 * Run from app/: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-pay-reason.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.GLOAM_PARTNERS_STORE = "memory";
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;

// a browser, enough for lib/payReason: local storage, sendBeacon, held timers, a non-demo host
const store = new Map<string, string>();
let full = false;
const beacons: { url: string; body: string }[] = [];
const timers: { run: () => void; wait: number }[] = [];
const g = globalThis as Record<string, unknown>;
g.window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) throw new Error("no storage");
      store.set(k, v);
    },
  },
  location: { hostname: "www.gloam.trade", href: "https://www.gloam.trade/app/vault" },
  sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
};
Object.defineProperty(globalThis, "navigator", {
  value: { sendBeacon: (url: string, b: Blob) => (void b.text().then((body) => beacons.push({ url, body })), true) },
  configurable: true,
});
const realTimeout = globalThis.setTimeout;
const realNow = Date.now;
const settle = () => new Promise((r) => realTimeout(r, 10));

const { POST } = await import("../src/app/api/pay-reason/route");
const { readPayReasons } = await import("../src/lib/payReasonStore");
const p = await import("../src/lib/payReason");

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}
let ip = 1;
const post = (body: string, from = `203.0.113.${ip++}`) =>
  POST(new Request("https://www.gloam.trade/api/pay-reason", { method: "POST", body, headers: { "x-forwarded-for": from } }));

await test("the endpoint takes one known answer and a side, and nothing else", async () => {
  assert.equal((await post(JSON.stringify({ a: "person", env: "mainnet" }))).status, 204);
  assert.equal((await post(JSON.stringify({ a: "work", env: "testnet" }))).status, 204);
  for (const bad of [
    { a: "rent", env: "mainnet" },
    { a: "person" },
    { a: "person", env: "mainnet", amount: "25" },
    { a: "person", env: "mainnet", w: `0x${"1".repeat(40)}` },
    ["person"],
    null,
  ])
    assert.equal((await post(JSON.stringify(bad))).status, 400, JSON.stringify(bad));
  assert.equal((await post("not json")).status, 400);
  assert.equal((await post(JSON.stringify({ a: "person", env: "mainnet", pad: "x".repeat(200) }))).status, 413);
  const t = await readPayReasons();
  assert.deepEqual(t.mainnet, { person: 1, work: 0, own: 0, trade: 0, test: 0 });
  assert.deepEqual(t.testnet, { person: 0, work: 1, own: 0, trade: 0, test: 0 });
});

await test("one IP can't pad a total", async () => {
  const codes: number[] = [];
  for (let i = 0; i < 9; i++) codes.push((await post(JSON.stringify({ a: "trade", env: "mainnet" }), "198.51.100.7")).status);
  assert.equal(codes.filter((c) => c === 204).length, 6);
  assert.equal(codes.at(-1), 429);
  assert.equal((await readPayReasons()).mainnet.trade, 6);
});

let now = realNow();
Date.now = () => now;
globalThis.setTimeout = ((run: () => void, wait: number) => (timers.push({ run, wait }), timers.length)) as never;

await test("an answer waits 2 to 10 minutes, then goes out once as the answer and the side only", async () => {
  assert.equal(p.shouldAskPayReason(), true);
  p.sawPayReason();
  p.answerPayReason("own", false);
  await settle();
  assert.equal(beacons.length, 0, "nothing goes out with the payment");
  assert.equal(timers.length, 1);
  const { wait, run } = timers.shift()!;
  assert.ok(wait >= 2 * 60_000 && wait <= 10 * 60_000, `waits ${wait} ms`);
  now += wait;
  run();
  await settle();
  assert.deepEqual(beacons, [{ url: "/api/pay-reason", body: '{"a":"own","env":"mainnet"}' }]);
  p.resumePayReason();
  assert.equal(timers.length, 0, "nothing left to send");
});

await test("an answer left from an earlier visit goes out a little after the next one opens", async () => {
  beacons.length = 0;
  p.answerPayReason("test", true);
  // the tab closed: its timer is gone, the answer is still kept
  timers.length = 0;
  const fresh = await import(`../src/lib/payReason?again=${passed}`).catch(() => null);
  assert.ok(JSON.parse(store.get("gloam.payReason.v1")!).held, "kept until it is sent");
  if (fresh) {
    now += 60 * 60_000;
    fresh.resumePayReason();
    assert.equal(timers.length, 1);
    assert.ok(timers[0].wait >= 5_000 && timers[0].wait <= 30_000, `waits ${timers[0].wait} ms`);
    timers.shift()!.run();
    await settle();
    assert.deepEqual(beacons.map((b) => b.body), ['{"a":"test","env":"testnet"}']);
  }
});

await test("it asks rarely: a week after being left alone, a month after an answer or a no", () => {
  const day = 86_400_000;
  store.clear();
  p.sawPayReason();
  assert.equal(p.shouldAskPayReason(now + 6 * day), false);
  assert.equal(p.shouldAskPayReason(now + 8 * day), true);
  p.skipPayReason();
  assert.equal(JSON.parse(store.get("gloam.payReason.v1")!).held, null, "a no sends nothing");
  assert.equal(p.shouldAskPayReason(now + 29 * day), false);
  assert.equal(p.shouldAskPayReason(now + 31 * day), true);
  // a clock that was once far ahead doesn't silence it for good
  store.set("gloam.payReason.v1", JSON.stringify({ next: now + 400 * day, held: null }));
  assert.equal(p.shouldAskPayReason(now), true);
});

await test("a browser that can't remember being asked isn't asked", () => {
  store.clear();
  full = true;
  assert.equal(p.shouldAskPayReason(now), false);
  full = false;
});

await test("only finished private payments ask, and a claim link is saved first", () => {
  const src = (f: string) => readFileSync(new URL(`../src/components/app/${f}`, import.meta.url), "utf8");
  assert.match(src("MoveView.tsx"), /after=\{successTitle === "Paid privately" && !\(mustSaveCode && savedCode !== shareBlob\) \? <PayReasonAsk/);
  for (const f of ["SolanaVault.tsx", "StarknetVault.tsx"]) assert.match(src(f), /after=\{shown\?\.paid \? <PayReasonAsk/);
  assert.match(src("SolanaVault.tsx"), /paid: kind === "pay"/);
  assert.match(src("StarknetVault.tsx"), /paid: pay,/);
});

console.log(`\npay-reason: ${passed} passed`);
