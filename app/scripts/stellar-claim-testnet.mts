/**
 * Live, on Stellar testnet with throwaway keys made here: claim links paid, claimed, raced for, taken
 * back and cashed out, through Gloam's relay code. No existing wallet, key or money is used.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/stellar-claim-testnet.mts testnet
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
const CIRCUITS = "https://local.invalid/circuits";
const online = globalThis.fetch;
globalThis.fetch = async (u, init) => String(u).startsWith(CIRCUITS)
  ? new Response(await readFile(fileURLToPath(new URL("../public/circuits" + String(u).slice(CIRCUITS.length), import.meta.url))))
  : online(u, init);

const { activate, balances } = await import("../src/lib/stellarWallet");
type SignTrust = import("../src/lib/stellarWallet").SignTrust;
const { TEST_VAULT: vault } = await import("../src/lib/stellarPrivate/deployment");
const flow = await import("../src/lib/stellarPrivate/flow");
type Request = import("../src/lib/stellarPrivate/flow").Request;
const { openAccount } = await import("../src/lib/stellarPrivate/keys");
type Keys = import("../src/lib/stellarPrivate/keys").Keys;
const { encodeOp, parseOp } = await import("../src/lib/stellarPrivate/ops");
const { loadFiles, proveLocal } = await import("../src/lib/stellarPrivate/proofEngine");
const { RelayRefused } = await import("../src/lib/stellarPrivate/relayClient");
const relay = await import("../src/lib/stellarPrivate/relayServer");
const C = await import("../src/lib/stellarPrivate/claim");
const L = await import("../src/lib/stellarPrivate/claimLink");
const S = await import("../src/lib/stellarPrivate/sentLinks");

const started = Date.now();
const say = (...a: unknown[]) => console.log(((Date.now() - started) / 1000).toFixed(0).padStart(4) + "s", ...a);
const signal = new AbortController().signal;
const asset = vault.assets.XLM!;

const main = Keypair.random(), payerWallet = Keypair.random(), outWallet = Keypair.random();
await Promise.all([main, payerWallet, outWallet].map((k) => activate(k.publicKey(), signal)));
say("three throwaway accounts open");

const channels = relay.relayChannels(main, { STELLAR_RELAY_CHANNELS: "2" });
const chain = relay.relayChain(vault, main);
const finishing: Promise<void>[] = [];
/** Set to close the tab the moment the relay has sent: its answer never comes back. */
let closing: AbortController | null = null;
const relayed: Request["relay"] = {
  async send(_v, op) {
    const read = parseOp(JSON.parse(JSON.stringify(encodeOp(op))));
    const out = await relay.relaySend({ op: read!, vault, main, channels, chain, verify: (o) => relay.verifyOp(o, CIRCUITS), screen: async () => true, count: async () => null });
    // As relayClient reads them: after these two the move may still land.
    if (!out.ok) throw ["maybe_sent", "in_flight"].includes(out.code) ? new Error(out.message) : new RelayRefused(out.message);
    finishing.push(out.finish());
    if (closing) {
      closing.abort();
      throw new Error("the tab was closed");
    }
    return out.hash;
  },
};
const files = new Map<string, ReturnType<typeof loadFiles>>();
const prove: Request["prove"] = async (job) => {
  if (!files.has(job.circuit)) files.set(job.circuit, loadFiles(job.circuit, CIRCUITS));
  return proveLocal(job, await files.get(job.circuit)!);
};
const sign: SignTrust = async (xdr) => {
  const tx = new Transaction(xdr, Networks.TESTNET);
  tx.sign(payerWallet);
  return tx.toXDR();
};
const run = async (keys: Keys, intent: Request["intent"], proved?: Request["proved"], stop = signal) => {
  const at = Date.now();
  const hash = await flow.execute({ keys, intent, prove, signal: stop, from: payerWallet.publicKey(), relay: relayed, progress: () => {}, pending: () => {}, proved }, intent.kind === "shield" ? sign : null);
  say(intent.kind, Number(intent.amount) / 1e7, "landed in", ((Date.now() - at) / 1000).toFixed(0) + "s", hash ?? "(found in the vault's history)");
  return hash;
};
const person = () => openAccount(new Uint8Array(randomBytes(32)), vault);
const spendable = async (keys: Keys) => (await flow.statement(keys)).notes.reduce((s, n) => s + n.amount, 0n);

const payer = person();
await run(payer, { kind: "shield", symbol: "XLM", amount: 20_000_000n });
const disk = new Map<string, string>();
const store = await S.sentLinksStore(payer, { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => void disk.set(k, v) });
/** What the sender shares: made, paid, and given out as a link. */
const send = async (amount: bigint, phrase?: string) => {
  const l = await C.payLink(store, await C.newLink(vault, { amount, name: "Ada", phrase }), vault, (tag, value, proved) => run(payer, { kind: "send", symbol: "XLM", amount: value, tag, inputs: 1 }, proved));
  return { l, url: S.sentLinkUrl(l, vault) };
};
/** What the person who gets it does, from the link alone. */
const open = async (url: string, phrase?: string) => {
  const read = L.linkFromHash(new URL(url).hash)!;
  assert.equal(L.linkProblem(read.claim ?? read.locked!, vault), null);
  const { secret } = read.claim ?? (await L.unlockClaimBody(read.body, phrase!))!;
  const link = C.linkAccount(secret, vault);
  return { link, held: await C.readHolding(link, await flow.vaultHistory(link), asset) };
};
const claim = (keys: Keys, o: Awaited<ReturnType<typeof open>>, proved?: Request["proved"], stop?: AbortSignal) => {
  const note = o.held.notes[0]!;
  return run(keys, { kind: "claim", symbol: "XLM", amount: note.amount, commitment: note.commitment, link: o.link }, proved, stop);
};
const at = async () => {
  const history = await flow.vaultHistory(payer);
  return (await store.load()).map((l) => C.standing(l, vault, history, Date.now()).at);
};

// Two people open the same link at once: one of them gets it, whole.
const first = await send(3_000_000n);
assert.equal((await open(first.url)).held.amount, 3_000_000n);
assert.deepEqual(await at(), ["waiting"]);
const ada = person(), tunde = person();
const [a, t] = await Promise.all([open(first.url), open(first.url)]);
const race = await Promise.allSettled([claim(ada, a), claim(tunde, t)]);
assert.deepEqual(race.map((r) => r.status).sort(), ["fulfilled", "rejected"], "a link is claimed once");
const lost = race.find((r) => r.status === "rejected") as PromiseRejectedResult;
say("the other was told:", lost.reason.message);
assert.match(lost.reason.message, /used before yours got there/);
assert.deepEqual([await spendable(ada), await spendable(tunde)].sort(), [0n, 3_000_000n].sort());
const winner = race[0]!.status === "fulfilled" ? ada : tunde;
assert.deepEqual((await flow.statement(winner)).activity.map((r) => [r.label, r.amount, r.status]), [["Received", 3_000_000n, "final"]]);
const empty = (await open(first.url)).held;
assert.equal(C.holdingMessage(empty), C.LINK_GONE);
assert.deepEqual(await at(), ["used"]);

// Locked, never opened by anyone, and taken back by the sender, whose tab lost the answer.
const second = await send(4_000_000n, "coffee-tuesday");
assert.ok(L.linkFromHash(new URL(second.url).hash)!.locked);
assert.equal((await open(second.url, "coffee-tuesday")).held.amount, 4_000_000n);
const before = await spendable(payer);
const mine = { link: C.linkAccount(S.secretOf(second.l), vault) };
const back = { ...mine, held: await C.readHolding(mine.link, await flow.vaultHistory(payer), asset) };
closing = new AbortController();
await assert.rejects(claim(payer, back, ({ payment }) => store.edit(second.l.id, (x) => ({ ...x, back: String(payment) })), closing.signal), /the tab was closed/);
closing = null;
await Promise.all(finishing);
await new Promise((r) => setTimeout(r, 6000));
assert.equal(await spendable(payer), before + 4_000_000n, "the money is the sender's again");
const history = await flow.vaultHistory(payer);
const reread = (await store.load()).map((l) => C.settledLink(l, C.standing(l, vault, history, Date.now()).at, history));
assert.deepEqual(reread.find((l) => l.id === second.l.id)!.takenBack, true, "and its list says so, though no answer ever came");
say("taken back, and known after a closed tab");

// Straight to a public Stellar address, with no private account at all.
const third = await send(5_000_000n);
const o = await open(third.url);
const note = o.held.notes[0]!;
const had = Number((await balances(outWallet.publicKey(), signal))!.xlm);
const feeBps = await flow.cashOutFeeBps(vault);
await run(o.link, { kind: "cash", symbol: "XLM", amount: note.amount, commitment: note.commitment, to: outWallet.publicKey(), feeBps, fromLink: true });
const got = Number((await balances(outWallet.publicKey(), signal))!.xlm) - had;
assert.equal(got.toFixed(7), (Number(note.amount - flow.cashOutFee(note.amount, feeBps)) / 1e7).toFixed(7));
assert.equal((await open(third.url)).held.used, true);
say("cashed out from the link:", got, "test XLM to a public address, fee", feeBps, "bps");
await Promise.all(finishing);
say("done");
process.exit(0);
