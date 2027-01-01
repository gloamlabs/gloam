/**
 * Self-test: the owner is told on Telegram about a relay low on gas or out of it
 * (lib/status/gasWarning), and a cash out to another network says so when the
 * bridge is switched off (lib/relayQuote relayChainOff).
 *
 *  - the checks' own verdicts carry the gas: low, out, fine, and nothing when it can't be read
 *  - said once, not every 5 minutes; "out" again every 6 hours; "back on" once after it
 *  - a message Telegram did not take is tried again on the next run
 *  - testnets and parts that aren't relays say nothing
 *
 * Uses the in-process store; nothing reaches any host.
 * Run from app/: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-relay-gas-warning.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { fileURLToPath } from "node:url";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};
process.env.GLOAM_PARTNERS_STORE = "memory";
process.env.NEXT_PUBLIC_MAINNET_ENABLED ??= "1";

const checks = await import("../src/lib/status/checks");
const { LOW_EVERY_MS, OUT_EVERY_MS, gasNews, gasText, warnRelayGas } = await import("../src/lib/status/gasWarning");
const { relayChainOff } = await import("../src/lib/relayQuote");
const nets = await import("../src/lib/networks");
type Part = import("../src/lib/status/model").PartCheck;

const WALLET = "0x1111111111111111111111111111111111111111";
const ETH = 10n ** 18n;
const on = { chainId: 4663, enabled: true, lowBalance: false, relayer: WALLET };
const gas = (eth: number) => ({ left: BigInt(Math.round(eth * 1e6)) * (ETH / 1_000_000n), reserve: ETH / 1000n, decimals: 18, symbol: "ETH" });
const judge = (network: object, g: ReturnType<typeof gas> | null) => checks.judgeRelayNet({ api: { ms: 50, network: network as never }, gas: g, spendPct: null });

// ---- the verdicts
assert.deepEqual(judge(on, gas(0.05)).gas, { state: "ok", left: "0.05 ETH", sends: 100, address: WALLET });
assert.deepEqual(judge(on, gas(0.006)).gas, { state: "low", left: "0.006 ETH", sends: 12, address: WALLET });
assert.equal(judge({ ...on, enabled: false, lowBalance: true }, gas(0.0005)).gas?.state, "out");
assert.equal(judge({ ...on, enabled: false, lowBalance: true }, null).gas?.left, null, "out is known from the relay alone");
assert.equal(judge(on, null).gas, undefined, "a balance that can't be read says nothing");
assert.equal(checks.judgeRelayNet({ api: null, gas: null, spendPct: null }).gas, undefined);
const sol = (o: object, lamports: bigint | null) => checks.judgeSolanaRelay({ api: { ms: 9, on: true, funded: true, ...o }, lamports, relayer: "So1" });
assert.equal(sol({}, 10n ** 12n).gas?.state, "ok");
assert.equal(sol({ funded: false }, 1n).gas?.state, "out");
assert.equal(sol({ funded: false }, 10n ** 12n).gas, undefined, "funded, but it could not read its balance: a top-up won't help");
assert.equal(sol({}, null).gas, undefined);
const stark = (o: object, strk: bigint) => checks.judgeStarknetRelay({ api: { ms: 9, on: true, funded: true, moves: "on", ...o } as never, strk, relayer: "0x2" }, 20n * ETH);
assert.deepEqual(stark({}, 50n * ETH).gas, { state: "low", left: "50 STRK", sends: null, address: "0x2" });
assert.equal(stark({ funded: false }, 12n * ETH).gas?.state, "out");

// ---- when something is said
const T = 1_798_800_000_000;
assert.equal(gasNews("ok", null, T), null);
assert.equal(gasNews("low", null, T), "low");
assert.equal(gasNews("low", { state: "low", at: T }, T + LOW_EVERY_MS - 1), null);
assert.equal(gasNews("low", { state: "low", at: T }, T + LOW_EVERY_MS), "low");
assert.equal(gasNews("out", { state: "low", at: T }, T + 1), "out", "running out is said at once");
assert.equal(gasNews("out", { state: "out", at: T }, T + OUT_EVERY_MS - 1), null);
assert.equal(gasNews("out", { state: "out", at: T }, T + OUT_EVERY_MS), "out");
assert.equal(gasNews("ok", { state: "out", at: T }, T + 1), "back");
assert.equal(gasNews("low", { state: "out", at: T }, T + 1), "back", "on again, if still low");
assert.equal(gasNews("ok", { state: "low", at: T }, T + 1), null);

// ---- a day of runs, five minutes apart
const main = nets.NETWORK_KEYS.map((k) => nets.getNetwork(k)).find((n) => !n.testnet)!;
const test = nets.NETWORK_KEYS.map((k) => nets.getNetwork(k)).find((n) => n.testnet)!;
assert.ok(main && test, "a mainnet and a testnet to try");
const part = (id: string, g?: Part["gas"]): Part => ({ id, name: id, group: "payments", status: "operational", latencyMs: 1, reason: null, detail: null, ...(g ? { gas: g } : {}) });
const at = (i: number, ...parts: Part[]) => ({ checkedAt: T + i * 300_000, overall: "operational" as const, parts, packages: [] });
const out: string[] = [];
let up = false;
const send = async (t: string) => (up ? (out.push(t), true) : false);
const id = `relay:${main.chainId}`;
const low = { state: "low" as const, left: "0.006 ETH", sends: 12, address: WALLET };
const empty = { ...low, state: "out" as const, left: "0.0005 ETH", sends: 1 };
const full = { ...low, state: "ok" as const, left: "0.02 ETH", sends: 40 };
assert.equal(await warnRelayGas(at(0, part(id, low)), { send }), 0, "Telegram was down");
up = true;
assert.equal(await warnRelayGas(at(1, part(id, low)), { send }), 1, "so it is said on the next run");
for (let i = 2; i < 20; i++) assert.equal(await warnRelayGas(at(i, part(id, low)), { send }), 0);
assert.equal(await warnRelayGas(at(20, part(id, empty)), { send }), 1);
assert.equal(await warnRelayGas(at(21, part(id, empty)), { send }), 0);
assert.equal(await warnRelayGas(at(22, part(id)), { send }), 0, "an unread balance neither warns nor clears");
assert.equal(await warnRelayGas(at(23, part(id, full)), { send }), 1);
assert.equal(await warnRelayGas(at(24, part(id, full)), { send }), 0);
assert.equal(await warnRelayGas(at(25, part(`relay:${test.chainId}`, empty), part("relay:stellar", empty), part("bridge", empty), part("relay:1234567", empty)), { send }), 0, "only mainnet relays");
assert.equal(out.length, 3);
const where = nets.networkName(main);
assert.equal(out[0], `The relay is low on gas on ${where}. It stops when this runs out.\n\n0.006 ETH left, about 12 sends.\n\nTop up the relay wallet on ${where}:\n${WALLET}`);
assert.ok(out[1]!.startsWith(`The relay is out of gas on ${where}.`) && out[1]!.endsWith(WALLET), out[1]);
assert.equal(out[2], `The relay is back on for ${where}.\n\n0.02 ETH left, about 40 sends.`);
assert.ok(gasText("back", where, low).includes("That is still low."));
for (const t of out) assert.ok(!/—|undefined|null/.test(t), t);

// ---- the cron and the cash out use them
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
assert.match(read("../src/app/api/status/cron/route.ts"), /try \{\n\s*await warnRelayGas\(s, \{ send: tellOwners \}\);\n\s*\} catch/);
assert.equal(relayChainOff({ message: "Chain Disabled", errorCode: "CHAIN_DISABLED" }), true);
assert.equal(relayChainOff({ errorCode: "AMOUNT_TOO_LOW" }), false);
assert.equal(relayChainOff(null), false);
assert.match(read("../src/app/api/cashout/cross-chain/route.ts"), /if \(relayChainOff\(data\)\) return fail\(503, "Cashing out to another network is paused right now\./);

console.log("relay gas warning: all good");
