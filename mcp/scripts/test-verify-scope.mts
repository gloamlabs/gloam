/**
 * gloam_verify_payment and the payment it settles: a payment is one note in one
 * vault on one chain. A note's commitment and nullifier name neither, so the same
 * secret, asset and amount read the same on two networks and in two vaults, and
 * everything this server keeps about a payment it took has to say which one.
 *
 *   pnpm --filter @gloamtrade/mcp exec tsx --test scripts/test-verify-scope.mts
 *
 * No chain: each network is a mock pool with the contract's rules, proofs are
 * stubbed. Covers x402 and MPP (push and pull), two networks in one note store,
 * the old and the new vault of one network, records kept before this, and that
 * each payment is still served exactly once.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Hex } from "viem";
import {
  GLOAM_X402_SCHEME,
  GLOAM_X402_VERSION,
  IncrementalMerkleTreePoseidon,
  NATIVE_ASSET,
  decodeRequirements,
  encodeNotePackage,
  encodePaymentHeader,
  fieldToHex,
  hexToField,
  noteCommitmentPoseidon,
  noteNullifierPoseidon,
  sealToReceiveTag,
  stampGloamPayment,
  type GloamPaymentPayload,
} from "@gloamtrade/sdk";
import { TRANSFERRED_TOPIC, createGloamChargeCredential, parsePaymentChallenges } from "@gloamtrade/mppx-gloam/core";
import { createGloamServer, type ServerDeps } from "../src/server.js";
import type { Signer } from "../src/signer.js";
import { networkByKey, type McpNetwork } from "../src/networks.js";
import { openNoteStore, type NewNote, type NoteStore } from "../src/noteStore.js";

type Env = Record<string, string | undefined>;
const TEST = networkByKey("base")!;
const MAIN = networkByKey("base-mainnet")!;
const AMOUNT = 10n ** 16n; // 0.01 ETH
const lc = (h: string) => h.toLowerCase();
const tmp = () => mkdtempSync(join(tmpdir(), "gloam-scope-"));
const stub = async () => ({ proofBytes: "0xdeadbeef" as Hex });
const MINUTE = 60_000;

/** One network's pool. `lose` makes the wallet's next transfers land with their answers lost, or not land yet. */
function mockChain(seed: number) {
  const tree = new IncrementalMerkleTreePoseidon();
  const index = new Map<string, number>();
  const roots = new Set<string>();
  const spent = new Set<string>();
  const receipts = new Map<string, { status: "success" | "reverted"; logs: unknown[] }>();
  const held: (readonly unknown[])[] = [];
  const state = { lose: false, transfers: 0, n: seed };
  const insert = async (c: string) => {
    index.set(lc(c), await tree.insert(hexToField(c)));
    roots.add(lc(fieldToHex(tree.currentRoot)));
  };
  async function apply(args: readonly unknown[], address: string): Promise<Hex> {
    const hash = `0x${(++state.n).toString(16).padStart(64, "0")}` as Hex;
    const [, root, nullifier, outs] = args as [Hex, Hex, Hex, Hex[]];
    const ok = roots.has(lc(root)) && !spent.has(lc(nullifier)) && outs.every((c) => !index.has(lc(c)));
    if (ok) {
      spent.add(lc(nullifier));
      for (const c of outs) await insert(c);
    }
    receipts.set(hash, {
      status: ok ? "success" : "reverted",
      logs: ok ? [{ address, topics: [TRANSFERRED_TOPIC, lc(nullifier)], data: `0x${outs.map((c) => lc(c).slice(2)).join("")}` }] : [],
    });
    return hash;
  }
  const receiptOf = async ({ hash }: { hash: Hex }) => {
    const r = receipts.get(hash);
    if (!r) throw Object.assign(new Error("not found"), { name: "TransactionReceiptNotFoundError" });
    return { ...r, from: "0x0000000000000000000000000000000000000abc" };
  };
  const publicClient = {
    waitForTransactionReceipt: receiptOf,
    getTransactionReceipt: receiptOf,
    getBlockNumber: async () => 10n,
    getTransaction: async ({ hash }: { hash: Hex }) => ({ hash }),
    readContract: async ({ functionName, args }: { functionName: string; args: [Hex] }) =>
      functionName === "isSpent" ? spent.has(lc(args[0])) : index.has(lc(args[0])),
  };
  const walletClient = {
    writeContract: async ({ args, address }: { args: readonly unknown[]; address: string }) => {
      state.transfers++;
      if (state.lose) {
        held.push(args);
        return `0x${"ee".repeat(31)}${(seed & 255).toString(16).padStart(2, "0")}` as Hex; // sent, no receipt yet
      }
      return apply(args, address);
    },
  };
  const syncTree = async () => ({ pathForCommitment: async (c: Hex) => (index.has(lc(c)) ? tree.path(index.get(lc(c))!) : null) });
  return {
    publicClient, walletClient, syncTree, insert, apply, spent, held, state,
    path: (c: Hex) => tree.path(index.get(lc(c))!),
    /** The held sweep is mined after all. */
    land: async (net: McpNetwork) => {
      state.lose = false;
      for (const args of held.splice(0)) await apply(args, net.pool);
    },
  };
}
type Chain = ReturnType<typeof mockChain>;

/** One seller, one note store, both networks. */
async function seller() {
  const dir = tmp();
  const env: Env = {
    GLOAM_AGENT_ID: "seller",
    GLOAM_AGENT_PRIVATE_KEY: `0x${"22".repeat(32)}`,
    GLOAM_NOTE_STORE: join(dir, "notes.json"),
    GLOAM_SPEND_LOG: join(dir, "log.json"),
    GLOAM_LIMITS: "off",
  };
  const chains: Record<number, Chain> = { [TEST.chainId]: mockChain(0x1000), [MAIN.chainId]: mockChain(0x2000) };
  const deps: Partial<ServerDeps> = {
    env,
    signer: (net) =>
      ({
        account: { address: "0x0000000000000000000000000000000000000abc" },
        network: net,
        walletClient: chains[net.chainId]!.walletClient,
        publicClient: chains[net.chainId]!.publicClient,
      }) as unknown as Signer,
    publicClient: (net) => chains[net.chainId]!.publicClient as unknown as Signer["publicClient"],
    shieldProver: async () => stub,
    transferProver: async () => stub,
    syncTree: (async (_c: unknown, p: { chainId: number }) => chains[p.chainId]!.syncTree()) as unknown as ServerDeps["syncTree"],
    relay: async () => {
      throw new Error("no relay here");
    },
  };
  const server = createGloamServer(deps);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "gloam-scope-test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return JSON.parse((r.content as { text: string }[])[0]!.text);
  };
  const price = (net: McpNetwork, resource: string, amount = 0.01) =>
    call("gloam_payment_requirements", { amount, decimals: 18, assetSymbol: "ETH", asset: NATIVE_ASSET, resource, network: net.key });
  const store = () => openNoteStore(env);
  const refresh = () => call("gloam_list_notes", { refresh: true });
  return { env, call, price, store, refresh, test: chains[TEST.chainId]!, main: chains[MAIN.chainId]!, of: (net: McpNetwork) => chains[net.chainId]! };
}
type Seller = Awaited<ReturnType<typeof seller>>;

const commitmentOf = async (secret: bigint, amount = AMOUNT) => fieldToHex(await noteCommitmentPoseidon(secret, amount, NATIVE_ASSET));
const nullifierOf = async (secret: bigint, amount = AMOUNT) => fieldToHex(await noteNullifierPoseidon(secret, hexToField(await commitmentOf(secret, amount))));

/** A payer's own x402 payment, from a secret it picked, already in that network's pool. */
async function x402(s: Seller, net: McpNetwork, priced: { encoded: string }, secret: bigint, over: { issuedAt?: number } = {}) {
  const req = decodeRequirements(priced.encoded);
  const commitment = await commitmentOf(secret);
  await s.of(net).insert(commitment);
  const secretHex = fieldToHex(secret);
  const paymentNote = await sealToReceiveTag(
    encodeNotePackage({ pool: net.pool, asset: NATIVE_ASSET, amountWei: AMOUNT.toString(), secret: secretHex, commitment, chainId: net.chainId }),
    req.payTo
  );
  const payload: GloamPaymentPayload = {
    x402Version: GLOAM_X402_VERSION,
    scheme: GLOAM_X402_SCHEME,
    network: net.chainId,
    payload: {
      paymentNote,
      txHash: null,
      exec: { poolAddress: net.pool, fn: "transfer", valueWei: 0n, args: ["0xdeadbeef", `0x${"01".repeat(32)}`, `0x${"02".repeat(32)}`, [commitment, `0x${"03".repeat(32)}`]] },
    },
  };
  return encodePaymentHeader(await stampGloamPayment({ payload, requirements: req, secret: secretHex, commitment, ...over }));
}

const later = async <T,>(ms: number, fn: () => Promise<T>): Promise<T> => {
  const now = Date.now;
  Date.now = () => now() + ms;
  try {
    return await fn();
  } finally {
    Date.now = now;
  }
};

test("one secret paid on two networks is two payments: each settles from its own sweep, once", async () => {
  const s = await seller();
  const secret = 424_242n;
  const cheap = await s.price(TEST, "https://api.example/cheap");
  const dear = await s.price(MAIN, "https://api.example/dear");
  const payCheap = await x402(s, TEST, cheap, secret);
  const payDear = await x402(s, MAIN, dear, secret);
  const nullifier = await nullifierOf(secret);
  const verify = (priced: { encoded: string }, payment: string) => s.call("gloam_verify_payment", { requirements: priced.encoded, payment });

  // The first network's sweep goes out, its answer is lost, and it lands later: in the store, not served yet.
  s.test.state.lose = true;
  const v1 = await verify(cheap, payCheap);
  assert.equal(v1.status, "unconfirmed", JSON.stringify(v1));
  await s.test.land(TEST);
  await s.refresh();
  const [swept] = s.store().list().filter((n) => n.origin === "received");
  assert.deepEqual([swept?.chainId, swept?.status, swept?.served], [TEST.chainId, "unspent", false]);

  // The second network's payment: served only from a sweep of its own note, on its own chain.
  const v2 = await verify(dear, payDear);
  assert.equal(v2.status, "settled", JSON.stringify(v2));
  assert.equal(v2.received.network, MAIN.key);
  assert.equal(v2.sweptBy, "server wallet", "its own sweep, not an earlier one");
  assert.equal(s.main.spent.has(lc(nullifier)), true, "the payer cannot spend it back");
  assert.equal(s.main.state.transfers, 1);
  const own = s.store().get(v2.received.handle)!;
  assert.deepEqual([own.chainId, own.pool, own.served], [MAIN.chainId, MAIN.pool, true]);
  assert.equal(s.store().get(swept!.handle)!.served, false, "the other payment is still to be served");

  // The first one is served too, once, from the sweep that landed late.
  const v3 = await verify(cheap, payCheap);
  assert.equal(v3.status, "settled", JSON.stringify(v3));
  assert.equal(v3.received.handle, swept!.handle);
  assert.equal(s.test.state.transfers, 1, "and it is not swept again");
  for (const [p, h] of [[cheap, payCheap], [dear, payDear]] as const) {
    const again = await verify(p, h);
    assert.equal(again.status, "already_settled", JSON.stringify(again));
    assert.equal(again.grantAccess, false);
  }
  assert.equal(s.store().list().filter((n) => n.origin === "received").length, 2);
});

test("a payment that is waiting, or was served, on one network holds nothing up on another", async () => {
  const s = await seller();
  const cheap = await s.price(TEST, "https://api.example/cheap");
  const dear = await s.price(MAIN, "https://api.example/dear");
  const verify = (priced: { encoded: string }, payment: string) => s.call("gloam_verify_payment", { requirements: priced.encoded, payment });

  // waiting: the first network's sweep has not landed
  const a = 1_111n;
  s.test.state.lose = true;
  assert.equal((await verify(cheap, await x402(s, TEST, cheap, a))).status, "unconfirmed");
  const v = await verify(dear, await x402(s, MAIN, dear, a));
  assert.equal(v.status, "settled", JSON.stringify(v));
  assert.equal(v.received.network, MAIN.key);
  s.test.state.lose = false;

  // served: the first network's payment is done
  const b = 2_222n;
  assert.equal((await verify(cheap, await x402(s, TEST, cheap, b))).status, "settled");
  const w = await verify(dear, await x402(s, MAIN, dear, b));
  assert.equal(w.status, "settled", JSON.stringify(w));
  assert.equal(w.received.network, MAIN.key);
});

test("only this payment's own sweep excuses its age", async () => {
  const s = await seller();
  const secret = 3_333n;
  const cheap = await s.price(TEST, "https://api.example/cheap");
  const dear = await s.price(MAIN, "https://api.example/dear");
  const payCheap = await x402(s, TEST, cheap, secret);
  const payDear = await x402(s, MAIN, dear, secret);
  const verify = (priced: { encoded: string }, payment: string) => s.call("gloam_verify_payment", { requirements: priced.encoded, payment });
  assert.equal((await verify(cheap, payCheap)).status, "settled");
  await later(60 * MINUTE, async () => {
    const old = await verify(dear, payDear);
    assert.equal(old.status, "rejected", JSON.stringify(old));
    assert.equal(old.problem, "payment-expired");
    assert.equal(s.main.state.transfers, 0, "nothing swept for it");
    assert.equal((await verify(cheap, payCheap)).status, "already_settled", "the one this server took still answers from its record");
  });
});

/** A received note in the store, as a sweep of `secret` left it. */
async function received(store: NoteStore, net: McpNetwork, secret: bigint, over: Partial<NewNote> = {}) {
  return store.add({
    network: net.key,
    chainId: net.chainId,
    pool: net.pool,
    asset: NATIVE_ASSET,
    symbol: "ETH",
    decimals: 18,
    amountWei: AMOUNT.toString(),
    secret: fieldToHex(secret + 1n),
    commitment: await commitmentOf(secret + 1n),
    nullifier: await nullifierOf(secret + 1n),
    status: "unspent",
    origin: "received",
    createdTx: null,
    sweptFrom: await nullifierOf(secret),
    served: false,
    ...over,
  });
}

test("the old vault's sweep never answers for a payment in the new one", { skip: !MAIN.legacyVault }, async () => {
  const s = await seller();
  const secret = 5_555n;
  const dear = await s.price(MAIN, "https://api.example/dear");
  const kept = await received(s.store(), MAIN, secret, { pool: MAIN.legacyVault!.pool });
  const pay = await x402(s, MAIN, dear, secret);
  const v = await s.call("gloam_verify_payment", { requirements: dear.encoded, payment: pay });
  assert.equal(v.status, "settled", JSON.stringify(v));
  assert.notEqual(v.received.handle, kept.handle);
  assert.equal(s.main.spent.has(lc(await nullifierOf(secret))), true, "its own note was swept");
  assert.equal(s.store().get(kept.handle)!.served, false);
});

test("a record that names another asset or amount never serves a payment", async () => {
  for (const over of [{ amountWei: "1" }, { asset: MAIN.defaultAsset }]) {
    const s = await seller();
    const secret = 6_666n;
    const dear = await s.price(MAIN, "https://api.example/dear");
    const kept = await received(s.store(), MAIN, secret, over);
    const v = await s.call("gloam_verify_payment", { requirements: dear.encoded, payment: await x402(s, MAIN, dear, secret) });
    assert.equal(v.status, "settled", JSON.stringify(v));
    assert.notEqual(v.received.handle, kept.handle, JSON.stringify(over));
    assert.equal(s.main.state.transfers, 1);
  }
});

test("a sweep kept from before the served flag still counts as served, on its own network only", async () => {
  const s = await seller();
  const secret = 7_777n;
  const cheap = await s.price(TEST, "https://api.example/cheap");
  const dear = await s.price(MAIN, "https://api.example/dear");
  const old = await received(s.store(), TEST, secret, { served: undefined });
  const again = await s.call("gloam_verify_payment", { requirements: cheap.encoded, payment: await x402(s, TEST, cheap, secret) });
  assert.equal(again.status, "already_settled", JSON.stringify(again));
  assert.match(again.message, new RegExp(old.handle));
  assert.equal(s.test.state.transfers, 0);
  const v = await s.call("gloam_verify_payment", { requirements: dear.encoded, payment: await x402(s, MAIN, dear, secret) });
  assert.equal(v.status, "settled", JSON.stringify(v));
});

// ── MPP ──────────────────────────────────────────────────────────────────────

/** A payer's pull credential: its transfer from a note of `from`, paying a note whose secret it cannot pick. */
async function pull(s: Seller, net: McpNetwork, issued: { mpp: { wwwAuthenticate: string } }, from: bigint) {
  const c = await commitmentOf(from);
  await s.of(net).insert(c);
  const challenge = parsePaymentChallenges(issued.mpp.wwwAuthenticate)[0]!;
  return createGloamChargeCredential({ challenge, note: { secret: fieldToHex(from), amountWei: AMOUNT, path: await s.of(net).path(c) }, prove: stub, mode: "pull", pools: { [net.chainId]: net.pool } });
}

test("MPP pull: a transfer sent on one network says nothing about a payment on another", async () => {
  const s = await seller();
  const cheap = await s.price(TEST, "https://api.example/cheap");
  const dear = await s.price(MAIN, "https://api.example/dear");
  const verify = (priced: { mpp: { wwwAuthenticate: string } }, payment: string) =>
    s.call("gloam_verify_payment", { requirements: priced.mpp.wwwAuthenticate, payment });
  const credDear = await pull(s, MAIN, dear, 81n);

  // The payment's nullifier is on record for the other network, under that network's own challenge.
  const { openGloamPaymentNote } = await import("@gloamtrade/sdk");
  const { parseCredential } = await import("@gloamtrade/mppx-gloam/core");
  const ticket = parseCredential<{ ticket: string }>(credDear.authorization).payload.ticket;
  const note = await openGloamPaymentNote(ticket, s.store().receiveKey()!);
  const nullifier = await nullifierOf(hexToField(note.secret));
  s.store().markPull({ nullifier, chainId: TEST.chainId, pool: TEST.pool }, parsePaymentChallenges(cheap.mpp.wwwAuthenticate)[0]!.id);

  const v = await verify(dear, credDear.authorization);
  assert.equal(v.status, "settled", JSON.stringify(v));
  assert.equal(v.received.network, MAIN.key);
  assert.equal(s.main.spent.has(lc(nullifier)), true);
  assert.equal(Object.keys(s.store().pulls()).length, 1, "the other network's record stays; this one's is gone");
  assert.equal((await verify(dear, credDear.authorization)).status, "already_settled");
});

test("MPP pull: a transfer whose sweep was lost is served once, from its own network's record", async () => {
  const s = await seller();
  const dear = await s.price(MAIN, "https://api.example/dear");
  const cred = await pull(s, MAIN, dear, 82n);
  const verify = () => s.call("gloam_verify_payment", { requirements: dear.mpp.wwwAuthenticate, payment: cred.authorization });
  s.main.state.lose = true;
  const v1 = await verify();
  assert.equal(v1.status, "unconfirmed", JSON.stringify(v1));
  assert.equal(Object.keys(s.store().pulls()).length, 1);
  await s.main.land(MAIN); // the payer's transfer lands late
  const v2 = await later(20 * MINUTE, verify);
  assert.equal(v2.status, "settled", JSON.stringify(v2));
  assert.deepEqual(s.store().pulls(), {}, "its record goes once it is served");
  assert.equal((await later(20 * MINUTE, verify)).status, "already_settled");
});

test("MPP pull: a record kept by nullifier alone, from before, still settles its own challenge and is then gone", async () => {
  const s = await seller();
  const dear = await s.price(MAIN, "https://api.example/dear");
  const cred = await pull(s, MAIN, dear, 83n);
  const { openGloamPaymentNote } = await import("@gloamtrade/sdk");
  const { parseCredential } = await import("@gloamtrade/mppx-gloam/core");
  const parsed = parseCredential<{ ticket: string; transfer: { proof: Hex; root: Hex; nullifier: Hex; newCommitments: Hex[] } }>(cred.authorization);
  const note = await openGloamPaymentNote(parsed.payload.ticket, s.store().receiveKey()!);
  const nullifier = await nullifierOf(hexToField(note.secret));
  // as an older server left it: the payer's transfer went out and landed, nothing is served
  const store = s.store() as unknown as { mutate: (fn: (d: { pulls?: Record<string, unknown> }) => void) => void };
  store.mutate((d) => void (d.pulls = { [nullifier]: { challenge: parsed.challenge.id, at: new Date().toISOString() } }));
  const t = parsed.payload.transfer;
  await s.main.apply([t.proof, t.root, t.nullifier, t.newCommitments], MAIN.pool);
  const verify = () => s.call("gloam_verify_payment", { requirements: dear.mpp.wwwAuthenticate, payment: cred.authorization });
  const v = await later(20 * MINUTE, verify);
  assert.equal(v.status, "settled", JSON.stringify(v));
  assert.deepEqual(s.store().pulls(), {});
  assert.equal((await later(20 * MINUTE, verify)).status, "already_settled");
});

// ── the store ────────────────────────────────────────────────────────────────

test("the store serves and settles per network, vault and payment", async () => {
  const s = await seller();
  const store = s.store();
  const secret = 9_999n;
  const nullifier = await nullifierOf(secret);
  const a = await received(store, TEST, secret);
  const b = await received(store, MAIN, secret);
  const c = await received(store, MAIN, secret, { pool: `0x${"0c".repeat(20)}` });
  const twin = await received(store, MAIN, secret, { pool: MAIN.pool.toUpperCase().replace("0X", "0x") as Hex });
  for (const n of [a, b, c]) assert.equal(store.claimServed(n.handle).claimed, true, `${n.chainId} ${n.pool}`);
  assert.deepEqual(store.claimServed(twin.handle), { claimed: false, servedBy: b.handle }, "a second sweep of one payment is not served again");

  const on = (net: { chainId: number; pool: string }) => ({ nullifier, chainId: net.chainId, pool: net.pool as Hex });
  const other = `${process.pid}:other`;
  assert.equal(store.claimSettle(on(TEST), 10 * MINUTE, "1:a"), true);
  assert.equal(store.claimSettle(on(MAIN), 10 * MINUTE, `${process.pid}:me`), true, "another network's payment is not held up");
  assert.equal(store.claimSettle(on(MAIN), 10 * MINUTE, other), false, "this one is");
  store.releaseSettle(on(MAIN));
  assert.equal(store.claimSettle(on(MAIN), 10 * MINUTE, other), true);
  // One an older server holds, by nullifier alone, is respected on every network until it is let go.
  store.releaseSettle(on(MAIN));
  (store as unknown as { mutate: (fn: (d: { settling?: Record<string, unknown> }) => void) => void }).mutate(
    (d) => void ((d.settling ??= {})[nullifier] = { at: new Date().toISOString(), by: `${process.pid}:older` })
  );
  assert.equal(store.claimSettle(on(MAIN), 10 * MINUTE, other), false);
  assert.equal(await later(11 * MINUTE, async () => store.claimSettle(on(MAIN), 10 * MINUTE, other)), true);
});
