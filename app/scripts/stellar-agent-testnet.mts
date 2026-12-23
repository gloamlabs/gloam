/**
 * Live, on Stellar testnet with throwaway keys made here: an agent with nothing but Gloam's MCP
 * server and an EVM key. It is paid twice by an app account, accepts, pays a team of 7 in one
 * transaction, pays one person, is stopped by its owner's limits, and cashes out. The MCP server
 * runs as its own process over stdio, as an agent's does; Gloam's relay and proof files are served
 * here from this checkout. No existing wallet, key, setting or money is used. About three minutes.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/stellar-agent-testnet.mts testnet
 * MCP_ENTRY=../mcp/dist/index.js runs the built server.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Keypair, Networks, Transaction } from "@stellar/stellar-sdk/base";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};
if (process.argv[2] !== "testnet") throw Error("Say testnet: this sends real testnet transactions.");
process.env.GLOAM_PARTNERS_STORE = "memory";

const { activate, balances } = await import("../src/lib/stellarWallet");
const { TEST_VAULT: vault } = await import("../src/lib/stellarPrivate/deployment");
const { execute, statement } = await import("../src/lib/stellarPrivate/flow");
const { openAccount } = await import("../src/lib/stellarPrivate/keys");
const { parseOp } = await import("../src/lib/stellarPrivate/ops");
const { loadFiles, proveLocal } = await import("../src/lib/stellarPrivate/proofEngine");
const { httpRelay } = await import("../src/lib/stellarPrivate/relayClient");
const relay = await import("../src/lib/stellarPrivate/relayServer");

const mcp = new URL("../../mcp/", import.meta.url);
const fromMcp = createRequire(new URL("package.json", mcp));
const load = (id: string) => import(pathToFileURL(fromMcp.resolve(id)).href);
const { Client } = await load("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = await load("@modelcontextprotocol/sdk/client/stdio.js");

const started = Date.now();
const since = (at: number) => ((Date.now() - at) / 1000).toFixed(1) + "s";
const say = (...a: unknown[]) => console.log(since(started).padStart(7), ...a);
const signal = new AbortController().signal;

const main = Keypair.random(), wallet = Keypair.random(), out = Keypair.random();
await Promise.all([main, wallet, out].map((k) => activate(k.publicKey(), signal)));

// Gloam's site: the proof files and the relay route's answers, over the app's own relay code.
const channels = relay.relayChannels(main, { STELLAR_RELAY_CHANNELS: "2" }), chain = relay.relayChain(vault, main);
const finishing: Promise<void>[] = [], kinds: string[] = [];
const site = createServer(async (req, res) => {
  const json = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  try {
    const path = new URL(req.url!, "http://x").pathname;
    if (/^\/circuits\/[\w.-]+(\/[\w.-]+)*$/.test(path) && !path.includes("..")) {
      const file = await readFile(fileURLToPath(new URL("../public" + path, import.meta.url)));
      res.writeHead(200, { "content-length": file.length }); res.end(file);
      return;
    }
    if (path !== "/api/stellar/relay") return json(404, {});
    if (req.method === "GET") return json(200, { ok: true, networks: [{ network: "testnet", vault: vault.contract, on: true, funded: true, relayer: main.publicKey() }] });
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString()), op = parseOp(body.op);
    assert.equal(body.vault, vault.contract);
    assert.ok(op);
    kinds.push(op.kind);
    const sent = await relay.relaySend({ op, vault, main, channels, chain, verify: (o) => relay.verifyOp(o, base + "/circuits"), screen: async () => true, count: async () => null });
    if (!sent.ok) return json(400, { ok: false, error: { code: sent.code, message: sent.message } });
    finishing.push(sent.finish());
    json(200, { ok: true, hash: sent.hash });
  } catch (e) { say("site:", e); json(500, {}); }
});
await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(site.address() as { port: number }).port}`;

// The app's side: someone with money, and a team of 8.
const account = () => openAccount(new Uint8Array(randomBytes(32)), vault);
const boss = account(), team = Array.from({ length: 8 }, account);
const run = (keys: typeof boss, intent: Parameters<typeof execute>[0]["intent"]) => execute(
  { keys, intent, signal, from: wallet.publicKey(), relay: httpRelay(base + "/api/stellar/relay"), progress: () => {}, pending: () => {}, prove: async (job) => proveLocal(job, await loadFiles(job.circuit, base + "/circuits")) },
  async (envelope) => { const tx = new Transaction(envelope, Networks.TESTNET); tx.sign(wallet); return tx.toXDR(); });
await run(boss, { kind: "shield", symbol: "XLM", amount: 60_000_000n });
say("the app account has 6 XLM");

// The agent: its own process, its own empty home, a key made here, and the owner's limits.
const KEY = "0x" + randomBytes(32).toString("hex"), home = mkdtempSync(join(tmpdir(), "gloam-stellar-agent-"));
const entry = process.env.MCP_ENTRY, stderr: string[] = [];
const transport = new StdioClientTransport({
  command: entry ? process.execPath : fileURLToPath(new URL("node_modules/.bin/tsx", mcp)),
  args: [entry ? fileURLToPath(new URL(entry, `file://${process.cwd()}/`)) : fileURLToPath(new URL("src/index.ts", mcp))],
  cwd: home, stderr: "pipe",
  env: {
    PATH: process.env.PATH!, HOME: home, GLOAM_AGENT_PRIVATE_KEY: KEY, GLOAM_STELLAR_NETWORK: "testnet", GLOAM_STELLAR_BASE_URL: base, GLOAM_SPEND_LOG: join(home, "log.json"),
    GLOAM_LIMIT_NETWORK: "stellar-testnet", GLOAM_LIMIT_ASSETS: "XLM", GLOAM_LIMIT_MAX_PER_PAYMENT: "1", GLOAM_LIMIT_MAX_PER_DAY: "4", GLOAM_LIMIT_RECIPIENTS: "any", GLOAM_LIMIT_TOOLS: "pay",
  },
});
transport.stderr?.on("data", (d: Buffer) => stderr.push(String(d)));
const agent = new Client({ name: "agent", version: "0" });
await agent.connect(transport);
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const at = Date.now();
  const r = await agent.callTool({ name, arguments: args }, undefined, { timeout: 300_000 });
  const raw = (r.content as { text: string }[])[0]!.text;
  assert.ok(!raw.includes(KEY.slice(2)), "no answer carries the key");
  const v = JSON.parse(raw);
  say(name.replace("gloam_stellar_", "agent "), v.status ?? "read", "in", since(at), v.txHash ?? v.code ?? "", v.error ?? "");
  return v;
};

const info = await call("gloam_stellar_info");
assert.equal(info.status, "open", JSON.stringify(info));
const tag: string = info.agent.privateAddress;
for (const amount of [22_000_000n, 18_000_000n]) await run(boss, { kind: "send", symbol: "XLM", amount, tag, inputs: 1 });
say("the app account paid the agent 2.2 and 1.8 XLM");

let b = await call("gloam_stellar_balance", { asset: "XLM" });
assert.equal(b.balance, "0");
assert.deepEqual(b.waiting.map((w: { amount: string }) => w.amount).sort(), ["1.8", "2.2"]);
const early = await call("gloam_stellar_pay", { to: team[0]!.tag, amount: "0.1", asset: "XLM" });
assert.equal(early.code, "insufficient", "money that can be taken back is not spent");
const accepted = await call("gloam_stellar_accept", { asset: "XLM" });
assert.deepEqual([accepted.status, accepted.accepted], ["accepted", "4"]);

const wages = [0.5, 0.4, 0.35, 0.3, 0.25, 0.4, 0.3], people = wages.map((amount, i) => ({ to: team[i]!.tag, amount: String(amount), name: `P${i}` }));
const over = await call("gloam_stellar_pay_team", { payments: [...people.slice(0, 2), { to: team[2]!.tag, amount: "1.5" }], asset: "XLM" });
assert.deepEqual([over.code, over.payment], ["over_per_payment", 3], "one person over the cap and nobody is paid");
const before = kinds.length;
const paid = await call("gloam_stellar_pay_team", { payments: people, asset: "XLM" });
assert.deepEqual([paid.status, paid.people, paid.total], ["sent", 7, "2.5 XLM"]);
assert.deepEqual(kinds.slice(before), ["transfer2", "payroll"], "its two notes joined, then one transaction for the team");

const one = await call("gloam_stellar_pay", { to: team[7]!.tag, amount: "0.6", asset: "XLM" });
assert.equal(one.status, "sent");
const day = await call("gloam_stellar_pay", { to: team[7]!.tag, amount: "0.95", asset: "XLM" });
assert.equal(day.code, "over_daily");
const cash = await call("gloam_stellar_cash_out", { to: out.publicKey(), amount: "0.5", asset: "XLM" });
assert.deepEqual([cash.status, cash.arrives], ["sent", "0.5 XLM"]);

b = await call("gloam_stellar_balance", { asset: "XLM" });
assert.equal(b.balance, "0.4");
const views = await Promise.all(team.map((t) => statement(t, signal)));
assert.deepEqual(views.map((v) => v.incoming.map((n) => Number(n.amount) / 1e7)), [...wages, 0.6].map((n) => [n]), "each was paid once, the exact amount");
assert.equal(Number((await balances(out.publicKey(), signal))!.xlm), 10_000.5);
const log = JSON.parse(readFileSync(join(home, "log.json"), "utf8")).entries as { status: string; amount: string; hash?: string }[];
assert.equal(log.filter((e) => e.status === "sent" && e.hash === paid.txHash).length, 7, "the owner's log has every person");
assert.ok(!stderr.join("").includes(KEY.slice(2)) && !JSON.stringify(log).includes(KEY.slice(2)));
await agent.close();
await Promise.all(finishing);
say("every payment checked from the other side, and the log has them all");
process.exit(0);
