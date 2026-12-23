/**
 * MCP: Gloam on Stellar (src/stellar.ts). No network: the Stellar client is a fake built on the
 * real SDK module, with every call that would leave the machine replaced.
 *
 *  - the tools are registered, on the full server too, and say what is hidden, what is public, that
 *    a payment can be taken back until it is accepted, and that Stellar is not open yet
 *  - the agent's account is the one the SDK (and so the app) opens for that key; no answer carries
 *    the key
 *  - while Stellar is off every tool says "not_open" and nothing is sent, reserved or logged
 *  - spending limits: "stellar-mainnet" and "stellar-testnet" name Stellar's assets, by symbol with
 *    the network or by contract; without limits a spend is refused
 *  - a team is checked person by person: one refusal and nobody is paid, and together they count
 *    against the day
 *  - a payment that may have been sent keeps counting against the limits; one that surely wasn't doesn't
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { privateKeyToAccount } from "viem/accounts";

const real = await import("../../packages/sdk/src/stellar.js");
const stellar = await import("../src/stellar.js");
const policy = await import("../src/policy.js");
const { createGloamServer } = await import("../src/server.js");

type Env = Record<string, string | undefined>;
type Sdk = typeof real;

// A made-up key for this test (0x55 repeated); nothing is sent with it.
const KEY = `0x${"55".repeat(32)}`;
const open = (byte: string, index = 0) => real.openStellarAccount({ wallet: privateKeyToAccount(`0x${byte.repeat(32)}`), network: "testnet", index });
const [me, ann, bob, eve] = await Promise.all(["55", "61", "62", "63"].map((b) => open(b)));
const TX = "ab".repeat(32), G = "GBCKH55KYX52TNEETBZQ7Z4X35KQOSRXASJZTMU35VVT6HGSFFW72ZYE";

type Call = { fn: string; args: Record<string, unknown> };
function fakeSdk(calls: Call[], over: Partial<Sdk> = {}): Sdk {
  const sent = (fn: string, extra = {}) => async (_a: unknown, args: Record<string, unknown>) => {
    calls.push({ fn, args });
    return { txHash: TX, explorer: `https://stellar.expert/explorer/testnet/tx/${TX}`, movesBefore: 0, ...extra };
  };
  return {
    ...real,
    stellarRelayStatus: async () => ({ reachable: true, on: true, funded: true, relayer: G }),
    stellarBalance: async () => ({ balance: 125_000_000n, waiting: [{ id: "77", amount: 5_000_000n }] }),
    acceptStellarPayments: async (_a: unknown, args: Record<string, unknown> = {}) => {
      calls.push({ fn: "accept", args });
      return [{ id: "77", amount: 5_000_000n, txHash: TX }];
    },
    payStellarPrivately: sent("pay"),
    payStellarTeam: sent("team"),
    cashOutStellar: sent("cash", { fee: 50_000n }),
    ...over,
  } as Sdk;
}

async function connect(env: Env, sdk: Sdk) {
  const server = new McpServer({ name: "gloam-stellar-test", version: "0" });
  stellar.registerStellarTools(server, { env, text: (v) => ({ content: [{ type: "text", text: JSON.stringify(v, null, 2) }] }), errMsg: (e) => (e instanceof Error ? e.message : String(e)), sdk: async () => sdk });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const raw = (r.content as { text: string }[])[0]!.text;
    assert.ok(!raw.includes(KEY.slice(2)), "no answer carries the key");
    const v = JSON.parse(raw);
    assert.match(v.privacy, /can be taken back by its payer until the payee accepts it/, "every answer says it");
    return { ...v, isError: r.isError };
  };
  return { client, call };
}

const dir = mkdtempSync(join(tmpdir(), "gloam-stellar-test-"));
const keyEnv = (over: Env = {}): Env => ({ GLOAM_AGENT_ID: "st", GLOAM_SPEND_LOG: join(dir, `log-${Math.random().toString(36).slice(2)}.json`), GLOAM_AGENT_PRIVATE_KEY: KEY, GLOAM_STELLAR_NETWORK: "testnet", ...over });
const limits = (over: Env = {}) => keyEnv({ GLOAM_LIMIT_NETWORK: "stellar-testnet", GLOAM_LIMIT_ASSETS: "USDC", GLOAM_LIMIT_MAX_PER_PAYMENT: "5", GLOAM_LIMIT_MAX_PER_DAY: "12", GLOAM_LIMIT_RECIPIENTS: `${ann!.address},${bob!.address},${G}`, GLOAM_LIMIT_TOOLS: "pay", ...over });
const entries = (env: Env) => (existsSync(env.GLOAM_SPEND_LOG!) ? JSON.parse(readFileSync(env.GLOAM_SPEND_LOG!, "utf8")).entries : []) as { status: string; amount: string; network: string; symbol: string; hash?: string }[];
const pay = (who: { address: string }, amount: string) => ({ to: who.address, amount });

test("the Stellar tools are registered with honest descriptions", async () => {
  const { client } = await connect(keyEnv(), fakeSdk([]));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), [...stellar.STELLAR_TOOLS]);
  const about = (n: string) => tools.find((t) => t.name === n)!.description!;
  assert.match(about("gloam_stellar_info"), /not open on mainnet yet/);
  assert.match(about("gloam_stellar_pay"), /taken back until they accept/);
  assert.match(about("gloam_stellar_pay_team"), /all of them are paid or none is/);
  assert.match(about("gloam_stellar_pay_team"), /shows about how many people/);
  assert.match(about("gloam_stellar_cash_out"), /PUBLIC on chain: the destination and the amount/);
  assert.ok(!/anonymous|untraceable|audited|—|happy to/i.test(JSON.stringify(tools) + stellar.STELLAR_AGENT_PRIVACY));
});

test("the full server has them, and says Stellar is not open yet", async () => {
  const server = createGloamServer({ env: { GLOAM_SPEND_LOG: join(dir, "full.json") } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const names = (await client.listTools()).tools.map((t) => t.name);
  for (const n of stellar.STELLAR_TOOLS) assert.ok(names.includes(n), n);
  const read = async (name: string) => JSON.parse(((await client.callTool({ name, arguments: {} })).content as { text: string }[])[0]!.text);
  const info = await read("gloam_info");
  assert.match(info.networks.find((n: { key: string }) => n.key === "stellar-mainnet").status, /not open on Gloam yet/);
  assert.match(info.stellar, /not open on Gloam yet/);
  assert.match((await read("gloam_privacy_status")).stellar, /not open on Gloam yet/);
});

test("the agent key opens the account the SDK opens for it; settings are checked", async () => {
  const { call } = await connect(keyEnv(), fakeSdk([]));
  const info = await call("gloam_stellar_info");
  assert.deepEqual([info.status, info.agent.privateAddress], ["open", me!.address]);
  const b = await call("gloam_stellar_balance");
  assert.deepEqual([b.balance, b.waiting], ["12.5", [{ id: "77", amount: "0.5" }]]);
  assert.match(b.next, /gloam_stellar_accept/);
  const second = await (await connect(keyEnv({ GLOAM_STELLAR_ACCOUNT_INDEX: "1" }), fakeSdk([]))).call("gloam_stellar_info");
  assert.equal(second.agent.privateAddress, (await open("55", 1)).address);
  const none = await (await connect(keyEnv({ GLOAM_AGENT_PRIVATE_KEY: undefined }), fakeSdk([]))).call("gloam_stellar_balance");
  assert.match(none.error, /GLOAM_AGENT_PRIVATE_KEY/);
  assert.equal(stellar.stellarNetworkKey({}), "mainnet");
  assert.throws(() => stellar.stellarNetworkKey({ GLOAM_STELLAR_NETWORK: "main" }));
  assert.throws(() => stellar.stellarAccountIndex({ GLOAM_STELLAR_ACCOUNT_INDEX: "-1" }));
  assert.throws(() => stellar.stellarBaseUrl({ GLOAM_STELLAR_BASE_URL: "http://evil.example" }));
});

test("not open: every tool says so, and nothing is sent, reserved or logged", async () => {
  const calls: Call[] = [];
  const off = fakeSdk(calls, { stellarRelayStatus: async () => ({ reachable: true, on: false, funded: false, relayer: null }) });
  const args: [string, Record<string, unknown>][] = [["gloam_stellar_pay", pay(ann!, "1")], ["gloam_stellar_pay_team", { payments: [pay(ann!, "1")] }], ["gloam_stellar_cash_out", { to: G, amount: "1" }], ["gloam_stellar_accept", {}]];
  // On testnet with the relay off, and on mainnet, where there is no vault to open an account on.
  for (const env of [limits(), limits({ GLOAM_STELLAR_NETWORK: undefined, GLOAM_LIMIT_NETWORK: "stellar-mainnet" })]) {
    const { call } = await connect(env, off);
    assert.equal((await call("gloam_stellar_info")).status, "not_open");
    for (const [name, a] of args) assert.equal((await call(name, a)).status, "not_open", name);
    assert.deepEqual(entries(env), []);
  }
  assert.equal(calls.length, 0);
});

test("the limits name Stellar's assets, and a bare USDC keeps its old meaning", () => {
  const caps = { maxPerPayment: "10", maxPerDay: "50" }, usdc = real.STELLAR_ASSETS;
  for (const n of ["mainnet", "testnet"] as const) {
    const p = policy.resolveAgent("bot", { recipients: "any", assets: { USDC: { network: `stellar-${n}`, ...caps } } }, "test").assets[0]!;
    assert.deepEqual([p.address, p.chainId, p.maxPerPayment], [usdc[n][0]!.address, real.STELLAR_LIST_IDS[n], 100_000_000n]);
    assert.equal(policy.resolveAgent("bot", { recipients: "any", assets: { [usdc[n][0]!.address]: caps } }, "test").assets[0]!.chainId, real.STELLAR_LIST_IDS[n], "by contract");
  }
  assert.throws(() => policy.resolveAgent("bot", { recipients: "any", assets: { [real.STELLAR_ASSETS.testnet[0]!.address]: { network: "stellar-mainnet", ...caps } } }, "test"), /not one Gloam lists on Stellar/);
  assert.throws(() => policy.resolveAgent("bot", { recipients: "any", assets: { XLM: { network: "stellar-mainnet", ...caps } } }, "test"), /Unknown asset/);
  const bare = policy.resolveAgent("bot", { recipients: "any", assets: ["USDC"], ...caps }, "test").assets[0]!.chainId;
  assert.ok(!Object.values(real.STELLAR_LIST_IDS).includes(bare as never));
});

test("no limits, no spending", async () => {
  const calls: Call[] = [], { call } = await connect(keyEnv(), fakeSdk(calls));
  for (const [name, a] of [["gloam_stellar_pay", pay(ann!, "1")], ["gloam_stellar_pay_team", { payments: [pay(ann!, "1"), pay(bob!, "1")] }], ["gloam_stellar_cash_out", { to: G, amount: "1" }]] as const)
    assert.equal((await call(name, a)).code, "limits_unset", name);
  assert.equal(calls.length, 0);
  assert.equal((await call("gloam_stellar_accept")).status, "accepted", "accepting pays nobody, so it needs no limits");
});

test("one payment and a cash out: inside the caps they go, outside they are refused", async () => {
  const calls: Call[] = [], env = limits(), { call } = await connect(env, fakeSdk(calls));
  const paid = await call("gloam_stellar_pay", pay(ann!, "4"));
  assert.deepEqual([paid.status, paid.txHash, paid.paid], ["sent", TX, "4 USDC"]);
  assert.deepEqual(calls[0], { fn: "pay", args: { to: ann!.address, amount: 40_000_000n, asset: "USDC" } });
  assert.equal((await call("gloam_stellar_pay", pay(ann!, "5.0000001"))).code, "over_per_payment");
  assert.equal((await call("gloam_stellar_pay", pay(eve!, "1"))).code, "recipient_not_allowed");
  const cash = await call("gloam_stellar_cash_out", { to: G, amount: "1" });
  assert.deepEqual([cash.cashedOut, cash.fee, cash.arrives], ["1 USDC", "0.005 USDC", "0.995 USDC"]);
  for (const a of [pay({ address: ann!.address.slice(0, -1) }, "1"), pay(ann!, "0"), pay(ann!, "1.23456789")]) assert.equal((await call("gloam_stellar_pay", a)).isError, true);
  assert.equal((await call("gloam_stellar_cash_out", { to: ann!.address, amount: "1" })).isError, true, "a private address is not a cash-out destination");
  assert.equal(calls.length, 2, "nothing refused was sent");
  assert.deepEqual(entries(env).filter((e) => e.status === "sent").map((e) => [e.network, e.symbol, e.amount]), [["stellar-testnet", "USDC", "4"], ["stellar-testnet", "USDC", "1"]]);
});

test("a team is checked person by person, all or none", async () => {
  const calls: Call[] = [], env = limits(), { call } = await connect(env, fakeSdk(calls));
  const team = (...payments: { to: string; amount: string; name?: string }[]) => call("gloam_stellar_pay_team", { payments });
  const stranger = await team(pay(ann!, "1"), pay(eve!, "1"));
  assert.deepEqual([stranger.code, stranger.payment, stranger.next], ["recipient_not_allowed", 2, "Nobody was paid."]);
  assert.equal((await team(pay(ann!, "1"), pay(bob!, "6"))).code, "over_per_payment");
  assert.equal((await team(pay(ann!, "5"), pay(bob!, "5"), pay(ann!, "5"))).code, "over_daily", "together they are over the day");
  assert.match((await team(pay(ann!, "1"), { ...pay({ address: "gst1.no" }, "1"), name: "Bo" })).error, /Payment 2 \(Bo\)/);
  assert.equal(calls.length, 0);
  assert.ok(entries(env).every((e) => e.status !== "pending" && e.status !== "sent"), "what was reserved for the others is let go");
  const paid = await team({ ...pay(ann!, "5"), name: "Ann" }, pay(bob!, "5"));
  assert.deepEqual([paid.status, paid.people, paid.total, paid.payments[0].name], ["sent", 2, "10 USDC", "Ann"], "and the refusals above didn't use up the day");
  assert.deepEqual(calls.map((c) => c.fn), ["team"], "one transaction");
  assert.deepEqual(calls[0]!.args.payments, [{ to: ann!.address, amount: 50_000_000n }, { to: bob!.address, amount: 50_000_000n }], "names stay here");
  assert.equal(entries(env).filter((e) => e.status === "sent" && e.hash === TX).length, 2);
  assert.equal((await team(pay(ann!, "3"))).code, "over_daily");
});

test("maybe sent keeps counting against the day; surely not sent doesn't", async () => {
  const failing = (e: Error) => fakeSdk([], { payStellarTeam: async () => { throw e; } });
  const payments = [pay(ann!, "5"), pay(bob!, "5")];
  const lost = limits(), a = await connect(lost, failing(new real.StellarError("Gloam's relay didn't answer.", "unconfirmed", true)));
  const r = await a.call("gloam_stellar_pay_team", { payments });
  assert.equal(r.maybeSent, true);
  assert.match(r.next, /Read gloam_stellar_balance before sending again/);
  assert.deepEqual(entries(lost).map((e) => e.status), ["unconfirmed", "unconfirmed"]);
  assert.equal((await a.call("gloam_stellar_pay", pay(ann!, "3"))).code, "over_daily");
  const never = limits(), b = await connect(never, failing(new real.StellarError("Not enough.", "insufficient")));
  const n = await b.call("gloam_stellar_pay_team", { payments });
  assert.deepEqual([n.code, n.maybeSent, n.next], ["insufficient", false, "Nobody was paid."]);
  assert.equal((await b.call("gloam_stellar_pay", pay(ann!, "3"))).status, "sent");
});
