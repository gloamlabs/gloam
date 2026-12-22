/**
 * People next to agents: who sends private moves through Gloam's relays (lib/relayClients).
 * Run from app/: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-relay-clients.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.GLOAM_PARTNERS_STORE = "memory";
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;

const { countRelayMove, countSentMove, readRelayClients, relayClientOf } = await import("../src/lib/relayClients");

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}
const from = (headers: Record<string, string>, partner = false) =>
  relayClientOf(new Request("https://www.gloam.trade/api/relay", { method: "POST", headers }), partner);

await test("the Gloam app, on the web and on a phone, is people", () => {
  assert.equal(from({ origin: "https://www.gloam.trade" }), "app");
  assert.equal(from({ origin: "https://gloam.trade" }), "app");
  assert.equal(from({ "sec-fetch-site": "same-origin" }), "app");
  assert.equal(from({ "x-gloam-client": "phone" }), "app");
  // a preview deployment talking to itself
  assert.equal(from({ origin: "https://preview.example.app", host: "preview.example.app" }), "app");
});

await test("another site, a partner's key or a partner's link is a partner app", () => {
  assert.equal(from({ origin: "https://app.example" }), "partner");
  assert.equal(from({ origin: "https://www.gloam.trade.evil.example" }), "partner");
  assert.equal(from({ "sec-fetch-site": "cross-site" }), "partner");
  assert.equal(from({ origin: "https://www.gloam.trade" }, true), "partner");
  assert.equal(from({ "user-agent": "node" }, true), "partner");
});

await test("no page behind it is an agent or a script", () => {
  assert.equal(from({}), "agent");
  assert.equal(from({ "user-agent": "node" }), "agent");
  assert.equal(from({ "x-gloam-client": "something" }), "agent");
});

await test("totals are kept by month and side, and add up over 12 months", async () => {
  const now = Date.UTC(2027, 0, 31, 23);
  await countRelayMove("agent", "pay", false, now);
  await countRelayMove("agent", "pay", false, now);
  await countRelayMove("app", "cashout", false, now);
  await countRelayMove("agent", "pay", false, Date.UTC(2026, 11, 22));
  await countRelayMove("agent", "pay", false, Date.UTC(2026, 0, 31));
  await countRelayMove("partner", "swap", true, now);
  const t = await readRelayClients(now);
  assert.equal(t.mainnet.month.agent.pay, 2);
  assert.equal(t.mainnet.year.agent.pay, 3, "January 2026 is out of the 12 months");
  assert.equal(t.mainnet.year.app.cashout, 1);
  assert.equal(t.mainnet.year.partner.swap, 0);
  assert.equal(t.testnet.month.partner.swap, 1);
});

await test("counting never throws into a send", async () => {
  // outside a request next/server's after() throws; a relay must not see it
  assert.doesNotThrow(() => countSentMove("app", "pay", false));
  delete process.env.GLOAM_PARTNERS_STORE;
  (process.env as Record<string, string>).NODE_ENV = "production";
  await countRelayMove("app", "pay", false);
});

await test("every relay counts only through the guarded helper, once the move is sent", () => {
  const route = (p: string) => readFileSync(new URL(`../src/app/api/${p}/route.ts`, import.meta.url), "utf8");
  for (const p of ["relay", "v1/relay", "solana/relay", "starknet/relay"]) {
    const src = route(p);
    assert.match(src, /countSentMove\(/, p);
    assert.ok(!src.includes("countRelayMove"), p);
  }
  const main = route("relay");
  assert.ok(main.indexOf('countMove("pay")') > main.indexOf("hash = await relayTransfer("));
  assert.ok(main.indexOf('countMove("cashout")') > main.indexOf("hash = await relayUnshield("));
  const sol = route("solana/relay");
  assert.ok(sol.indexOf("countSentMove(") > sol.indexOf("if (!out.accepted)"));
  const stark = route("starknet/relay");
  assert.ok(stark.indexOf("countSentMove(") > stark.indexOf("if (!out.ok)"));
});

console.log(`\nrelay-clients: ${passed} passed`);
