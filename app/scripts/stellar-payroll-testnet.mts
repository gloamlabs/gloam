/**
 * Live, on Stellar testnet with throwaway keys made here: a payroll run through the app's own
 * engine and Gloam's relay code, with the proof made by the browser's prover. 26 people: 25 in one
 * transaction, then one. The page is closed the moment the relay has the first, and resumed.
 * No existing wallet, key or money is used. About two minutes.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/stellar-payroll-testnet.mts testnet
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { Keypair, Networks, Transaction } from "@stellar/stellar-sdk/base";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};
if (process.argv[2] !== "testnet") throw Error("Say testnet: this sends real testnet transactions.");
process.env.GLOAM_PARTNERS_STORE = "memory";

// The proof files as this checkout serves them.
const LOCAL = "https://local.invalid/circuits";
const online = globalThis.fetch;
globalThis.fetch = async (u, init) => String(u).startsWith(LOCAL)
  ? new Response(await readFile(fileURLToPath(new URL("../public/circuits" + String(u).slice(LOCAL.length), import.meta.url))))
  : online(u, init);

const { activate, balances } = await import("../src/lib/stellarWallet");
const { TEST_VAULT: vault } = await import("../src/lib/stellarPrivate/deployment");
const { execute, statement } = await import("../src/lib/stellarPrivate/flow");
const { openAccount, recipient } = await import("../src/lib/stellarPrivate/keys");
const { encodeOp, parseOp } = await import("../src/lib/stellarPrivate/ops");
const P = await import("../src/lib/stellarPrivate/payroll");
const { stellarPayrollDeps } = await import("../src/lib/stellarPrivate/payrollSession");
const { loadFiles, proveLocal } = await import("../src/lib/stellarPrivate/proofEngine");
const { RelayRefused } = await import("../src/lib/stellarPrivate/relayClient");
const relay = await import("../src/lib/stellarPrivate/relayServer");
type Request = import("../src/lib/stellarPrivate/flow").Request;
type Op = Parameters<typeof encodeOp>[0];

const started = Date.now();
const since = (at: number) => ((Date.now() - at) / 1000).toFixed(1) + "s";
const say = (...a: unknown[]) => console.log(since(started).padStart(7), ...a);
const signal = new AbortController().signal;
const xlm = (n: bigint) => (Number(n) / 1e7).toFixed(2) + " XLM";

const main = Keypair.random(), wallet = Keypair.random(), out = Keypair.random();
await Promise.all([main, wallet, out].map((k) => activate(k.publicKey(), signal)));
const channels = relay.relayChannels(main, { STELLAR_RELAY_CHANNELS: "2" }), chain = relay.relayChain(vault, main);
const finishing: Promise<void>[] = [];
const relayed = { async send(_: typeof vault, op: Op) {
  const read = parseOp(JSON.parse(JSON.stringify(encodeOp(op))));
  assert.deepEqual(read, op, "the wire changes nothing");
  const before = (await chain.balance())!, at = Date.now();
  const sent = await relay.relaySend({ op: read!, vault, main, channels, chain, verify: (o) => relay.verifyOp(o, LOCAL), screen: async () => true, count: async () => null });
  if (!sent.ok) throw new RelayRefused(sent.code + ": " + sent.message, sent.code);
  finishing.push(sent.finish().then(async () => say(op.kind, "sent in", since(at), "for", xlm(before - (await chain.balance())!), sent.hash)));
  return sent.hash;
} };
const prove: Request["prove"] = async (job) => {
  const at = Date.now(), proof = await proveLocal(job, await loadFiles(job.circuit, LOCAL));
  say(job.circuit, "proven in", since(at), proof.proof.length, "bytes");
  return proof;
};
const account = () => openAccount(new Uint8Array(randomBytes(32)), vault);
const boss = account(), team = Array.from({ length: 26 }, account);
const request = (keys: typeof boss) => async (intent: Request["intent"]): Promise<Request> =>
  ({ keys, intent, prove, signal, from: wallet.publicKey(), relay: relayed, progress: () => {}, pending: () => {} });
const sign = async (envelope: string) => { const tx = new Transaction(envelope, Networks.TESTNET); tx.sign(wallet); return tx.toXDR(); };
for (const amount of [30_000_000n, 25_000_000n, 20_000_000n]) await execute(await request(boss)({ kind: "shield", symbol: "XLM", amount }), sign);
say("three deposits in: no one of them covers the payroll");

const list = P.parseStellarPayroll(team.map((t, i) => `P${i},${t.tag},${(0.1 + i / 100).toFixed(2)}`).join("\n"), { decimals: 7, symbol: "XLM" },
  (v) => { try { recipient(v, vault); return v; } catch { return null; } });
assert.ok(list.rows.every((r) => !r.error));
const total = list.rows.reduce((sum, r) => sum + r.amount!, 0n);

class Closed extends Error {}
let stored = P.newRun({ id: "live", network: "testnet", vault: vault.contract, rows: list.rows, now: Date.now() }), open = true, closing = true;
const wired = stellarPayrollDeps({ keys: boss, symbol: "XLM", signal, request: request(boss) });
const deps: Parameters<typeof P.runPayroll>[1] = {
  ...wired,
  pay: async (to, proved) => {
    const hash = await wired.pay(to, proved);
    if (closing) { closing = open = false; throw new Closed(); }
    return hash;
  },
  fate: async (f) => { if (!open) throw new Closed(); return wired.fate(f); },
  save: async (r) => { stored = JSON.parse(JSON.stringify(r)); },
  message: (e) => { if (e instanceof Closed) throw e; return e instanceof Error ? e.message : String(e); },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now(), stopRequested: () => false,
};
let at = Date.now();
await assert.rejects(P.runPayroll(stored, deps), Closed);
say("closed after", since(at), "with", stored.inflight?.rows.length, "in flight");
assert.equal(stored.inflight?.rows.length, 25);
open = true; at = Date.now();
const done = await P.runPayroll(stored, deps);
say("resumed and finished in", since(at), done.state, done.error ?? "");
assert.equal(done.state, "done");
assert.ok(done.rows.every((r) => r.status === "paid"));

const views = await Promise.all(team.map((t) => statement(t, signal)));
views.forEach((v, i) => assert.deepEqual(v.incoming.map((n) => n.amount), [list.rows[i]!.amount], `person ${i} was paid once`));
const mine = await statement(boss, signal);
assert.equal(mine.notes.reduce((sum, n) => sum + n.amount, 0n), 75_000_000n - total);
assert.deepEqual(mine.activity.filter((a) => a.label === "Sent").map((a) => a.payroll), [undefined, 25]);
say("each of the 26 was paid once, and the rest is the payer's");

// One of them makes it theirs, and takes it out to a public wallet.
const paid = views[7]!.incoming[0]!, seven = request(team[7]!);
await execute(await seven({ kind: "secure", symbol: "XLM", amount: paid.amount, commitment: paid.commitment }), null);
const own = (await statement(team[7]!, signal)).notes[0]!;
const before = await balances(out.publicKey(), signal);
await execute(await seven({ kind: "cash", symbol: "XLM", amount: own.amount, commitment: own.commitment, to: out.publicKey() }), null);
assert.equal(Math.round((Number((await balances(out.publicKey(), signal))!.xlm) - Number(before!.xlm)) * 1e7), Number(paid.amount));
await Promise.all(finishing);
say("and one of them accepted theirs and cashed it out");
process.exit(0);
