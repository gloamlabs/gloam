/**
 * Claim-link and Add funds counts (lib/funnel, lib/funnelStore, /api/funnel).
 * Run from app/: ../mcp/node_modules/.bin/tsx scripts/selftest-funnel.mts
 */
import assert from "node:assert/strict";

process.env.GLOAM_PARTNERS_STORE = "memory";
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;

// a browser, enough for lib/funnel: local storage, sendBeacon, a non-demo host
const store = new Map<string, string>();
const beacons: string[] = [];
const g = globalThis as Record<string, unknown>;
g.window = {
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
  location: { hostname: "www.gloam.trade", href: "https://www.gloam.trade/app/vault" },
  sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
};
Object.defineProperty(globalThis, "navigator", {
  value: {
    sendBeacon: (_u: string, b: Blob) => {
      void b.text().then((t) => beacons.push(JSON.parse(t).e));
      return true;
    },
  },
  configurable: true,
});

const { POST } = await import("../src/app/api/funnel/route");
const { readFunnel, sumFunnel } = await import("../src/lib/funnelStore");
const f = await import("../src/lib/funnel");

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}
const post = (body: string) => POST(new Request("https://www.gloam.trade/api/funnel", { method: "POST", body, headers: { "x-forwarded-for": "203.0.113.9" } }));
const flush = () => new Promise((r) => setTimeout(r, 10));

await test("the endpoint takes one known event and nothing else", async () => {
  assert.equal((await post(JSON.stringify({ e: "link_created" }))).status, 204);
  assert.equal((await post(JSON.stringify({ e: "link_claimed" }))).status, 204);
  assert.equal((await post(JSON.stringify({ e: "page_view" }))).status, 400);
  assert.equal((await post("not json")).status, 400);
  assert.equal((await post(JSON.stringify({ e: "link_opened", pad: "x".repeat(300) }))).status, 413);
  const t = sumFunnel(await readFunnel(1));
  assert.deepEqual(t, { link_created: 1, link_opened: 0, link_claimed: 1, claimer_sent: 0, add_opened: 0, add_empty: 0, add_started: 0, add_done: 0 });
});

await test("only plain claim links count, and opening the same one twice counts once", async () => {
  beacons.length = 0;
  const code = "gloam1.eyJ2IjoxLCJzIjoiMHhhYmMifQ";
  f.countLinkOpened(code);
  f.countLinkOpened(code);
  f.countLinkOpened("gloam2t.sealedTicketForSomeone");
  f.countLinkOpened("gloamr1.someonesAddress");
  await flush();
  assert.deepEqual(beacons, ["link_opened"]);
  assert.ok(!JSON.stringify([...store.values()]).includes(code), "the code itself is never stored");
});

await test("a claimer's first own payment counts once, and only after a claim", async () => {
  beacons.length = 0;
  f.countSendAfterClaim();
  await flush();
  assert.deepEqual(beacons, [], "no claim yet");
  f.countLinkClaimed("gloam1e.lockedCodeHere");
  f.countSendAfterClaim();
  f.countSendAfterClaim();
  await flush();
  assert.deepEqual(beacons, ["link_claimed", "claimer_sent"]);
});

await test("an Add funds step counts once a day in this browser, mainnet and testnets apart", async () => {
  beacons.length = 0;
  const noon = Date.UTC(2026, 11, 23, 12);
  f.countAdd("add_opened", false, noon);
  f.countAdd("add_opened", false, noon + 60_000);
  f.countAdd("add_empty", false, noon);
  f.countAdd("add_opened", true, noon);
  await flush();
  assert.deepEqual(beacons, ["add_opened", "add_empty", "add_opened"]);
  // the next UTC day, as the server counts days
  f.countAdd("add_opened", false, Date.UTC(2026, 11, 24, 0, 1));
  await flush();
  assert.equal(beacons.length, 4);
  // what this browser keeps: the day and the steps, nothing about the wallet
  const kept = JSON.parse(store.get("gloam.funnel.v1")!) as { adds: unknown; claimed?: 1 };
  assert.deepEqual(kept.adds, { day: "2026-12-24", did: ["mainnet:add_opened"] });
  assert.equal(kept.claimed, 1, "the claim-link memory stays");
});

await test("another tab's count is seen, and a browser with no storage still counts once per page", async () => {
  beacons.length = 0;
  const day = Date.UTC(2026, 11, 25, 9);
  store.set("gloam.funnel.v1", JSON.stringify({ opened: [], adds: { day: "2026-12-25", did: ["mainnet:add_done"] } }));
  f.countAdd("add_done", false, day);
  await flush();
  assert.deepEqual(beacons, [], "counted in another tab already");
  const ls = (g.window as { localStorage: { setItem: unknown } }).localStorage;
  const keep = ls.setItem;
  ls.setItem = () => {
    throw new Error("no storage");
  };
  f.countAdd("add_started", false, day);
  f.countAdd("add_started", false, day);
  ls.setItem = keep;
  await flush();
  assert.deepEqual(beacons, ["add_started"]);
});

await test("the demo sends nothing", async () => {
  beacons.length = 0;
  const w = g.window as { location: { hostname: string }; sessionStorage: { getItem: (k: string) => string | null } };
  const [host, get] = [w.location.hostname, w.sessionStorage.getItem];
  w.location.hostname = "localhost";
  w.sessionStorage.getItem = (k) => (k === "gloam_demo" ? "1" : null);
  f.countAdd("add_opened", false, Date.UTC(2026, 11, 26, 9));
  f.countLinkCreated();
  await flush();
  assert.deepEqual(beacons, []);
  w.location.hostname = host;
  w.sessionStorage.getItem = get;
});

await test("the Add funds steps go to the store by side and never into the unsplit counts", async () => {
  assert.equal((await post(JSON.stringify({ e: "add_empty", env: "mainnet" }))).status, 204);
  assert.equal((await post(JSON.stringify({ e: "add_empty", env: "testnet" }))).status, 204);
  const [today] = await readFunnel(1);
  assert.equal(today!.mainnet.add_empty, 1);
  assert.equal(today!.testnet.add_empty, 1);
  assert.equal(today!.mixed.add_empty, 0);
});

console.log(`\nfunnel: ${passed} passed`);
