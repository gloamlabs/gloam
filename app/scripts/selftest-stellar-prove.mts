/**
 * Self-test: proof of funds and proof of payment on Stellar (lib/proofs/stellarProof,
 * lib/stellarPrivate/holderProof, proved, moves, components/app/StellarProve). Real Groth16 proofs,
 * made with the circuits' own files against a vault history built by hand. No request leaves the
 * process.
 *
 *  - a proof made here checks out, says only what it should, and carries no note's secret.
 *  - it fails once anything about it changes: the amount, the asset, the reader, the expiry, the
 *    network, the vault, the kind, the maths, or the balance behind it.
 *  - change, a deposit or somebody else's note never passes as a payment, and one note never
 *    counts twice.
 *  - a network that can't be read is "couldn't check", never a pass, and it is read only for a
 *    proof that holds so far.
 *  - the notes behind a proof of funds are written down before there is one, and a cash out from
 *    this browser never spends them directly.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-stellar-prove.mts
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Keypair } from "@stellar/stellar-sdk/base";
import * as snarkjs from "snarkjs";

globalThis.fetch = async (u) => { throw new Error("a request left the process: " + String(u)); };
const env = process.env as Record<string, string | undefined>;
env.NEXT_PUBLIC_STELLAR_TESTNET = "1";
env.NEXT_PUBLIC_STELLAR_APP_TESTNET = "1";

const P = await import("../src/lib/proofs/stellarProof");
const H = await import("../src/lib/stellarPrivate/holderProof");
const { provedStore } = await import("../src/lib/stellarPrivate/proved");
const { makeMove, movesBefore } = await import("../src/lib/stellarPrivate/moves");
const { decodeChainProof, isChainProofText } = await import("../src/lib/proofs/chainProofs");
const { isGloamProof } = await import("../src/lib/proofs");
const { proofArtifactsFor } = await import("../src/lib/proofs/artifacts");
const { addressInput } = await import("../src/lib/stellarPrivate/field");
const { makeNote } = await import("../src/lib/stellarPrivate/note");
const { selectNotes } = await import("../src/lib/stellarPrivate/selection");
const { openAccount } = await import("../src/lib/stellarPrivate/keys");
const { TEST_VAULT: vault, PREVIOUS_VAULT, currentVault } = await import("../src/lib/stellarPrivate/deployment");
const { ChainProofVerdict } = await import("../src/components/verify/ChainProofVerdict");
const { book } = await import("./stellar-book");
type Proof = import("../src/lib/proofs/stellarProof").StellarProof;
type Note = import("../src/lib/stellarPrivate/note").Note;
type Intent = import("../src/lib/stellarPrivate/flow").Intent;

let pass = 0;
const step = async (name: string, f: () => unknown) => { await f(); pass++; console.log("ok", name); };
const pub = (path: string) => fileURLToPath(new URL("../public" + path, import.meta.url));
const asset = vault.assets.USDC!;
const account = () => openAccount(new Uint8Array(randomBytes(32)), vault);
const G = () => Keypair.random().publicKey();
const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};
const soon = () => Math.floor(Date.now() / 1000) + 86_400;
const who = () => ({ verifier: "Acme Bank", expiresAt: soon() });

for (const c of ["funds", "receipt"] as const)
  for (const f of Object.values(proofArtifactsFor(c, "dev"))) assert.equal(createHash("sha256").update(readFileSync(pub(f.path))).digest("hex"), f.sha256, f.path);
const run: import("../src/lib/stellarPrivate/holderProof").HolderProver = async (circuit, input) => {
  const f = proofArtifactsFor(circuit, "dev");
  return snarkjs.groth16.fullProve(input as never, pub(f.wasm.path), pub(f.zkey.path));
};

const ada = account(), bob = account();
const b = book(vault, asset);
const d1 = b.add(ada, G(), 50_0000000n);
const d2 = b.add(ada, G(), 30_0000000n);
const { payment, change } = b.pay(ada, d1, 12_5000000n, bob.tag);
const secured = b.accept(bob, payment);
const reads: string[] = [];
const deps = (o: Partial<import("../src/lib/proofs/stellarProof").StellarProofDeps> = {}) => ({
  vault: currentVault,
  assetInput: addressInput,
  history: async () => { reads.push("history"); return b.history; },
  landed: async () => ({ at: 1_766_000_000, exact: true }),
  verifySnark: async (c: "funds" | "receipt", signals: string[], proof: unknown) =>
    snarkjs.groth16.verify(JSON.parse(readFileSync(pub(proofArtifactsFor(c, "dev").vkey.path), "utf8")), signals, proof as never),
  ...o,
});
const failed = (r: { checks: { label: string; state: string }[] }) => r.checks.filter((c) => c.state !== "pass").map((c) => `${c.label}: ${c.state}`);
const mine = ada.replay(b.history), his = bob.replay(b.history);
const kept = memory();
const store = await provedStore(ada, kept as never);

let funds!: Proof, paid!: Proof, atLeast!: Proof;
await step("a proof of funds checks out, and says only the minimum", async () => {
  funds = await H.proveFunds({ keys: ada, history: b.history, notes: mine.notes, asset, least: 40_0000000n, ...who() }, store, run);
  const r = await P.checkStellarProof(funds, deps());
  assert.deepEqual(failed(r), []);
  assert.ok(r.ok && !r.expired);
  assert.equal(funds.least, "400000000");
  const text = P.encodeStellarProof(funds);
  assert.ok(isChainProofText(text) && !isGloamProof(text), "read by its own checker only");
  assert.deepEqual(await decodeChainProof("  " + text + "\n"), JSON.parse(JSON.stringify(funds)));
  assert.ok(encodeURIComponent(text).length < 3900, "fits in a link: " + text.length);
  // What it carries: the root, the asset, the minimum, the seal and two spend markers. Nothing else.
  const all = JSON.stringify(funds);
  for (const n of [d2, change]) for (const v of [n.secret, n.amount, n.commitment]) assert.ok(!all.includes(`"${v}"`) && !all.includes(String(n.secret)));
  assert.ok(!all.includes(ada.tag));
});

await step("a proof of payment checks out, with the amount or only a minimum", async () => {
  const [row] = H.provablePayments(his.activity);
  assert.equal(row!.note, payment.commitment);
  paid = await H.provePayment({ keys: bob, history: b.history, all: his.all, note: row!.note!, least: null, ...who() }, run);
  const r = await P.checkStellarProof(paid, deps());
  assert.deepEqual(failed(r), []);
  assert.deepEqual([paid.amount, paid.least, r.paidAt], ["125000000", "125000000", 1_766_000_000]);
  atLeast = await H.provePayment({ keys: bob, history: b.history, all: his.all, note: row!.note!, least: 10_0000000n, ...who() }, run);
  assert.ok((await P.checkStellarProof(atLeast, deps())).ok);
  assert.deepEqual([atLeast.amount, atLeast.least], [null, "100000000"]);
  assert.ok(!JSON.stringify(atLeast).includes("125000000"), "the exact amount is nowhere in it");
  for (const p of [paid, atLeast]) for (const n of [payment, secured]) assert.ok(!JSON.stringify(p).includes(String(n.secret)) && !JSON.stringify(p).includes(String(n.nullifier)), "no secret, and not even when it was spent");
});

await step("anything changed fails, before the network is read", async () => {
  const cases: [string, Partial<Proof>, Proof][] = [
    ["more held", { least: "900000000" }, funds],
    ["more paid", { least: "999000000", amount: "999000000" }, paid],
    ["a minimum shown as the amount", { amount: "100000000" }, atLeast],
    ["another asset", { asset: vault.assets.XLM }, funds],
    ["an asset the vault doesn't list", { asset: PREVIOUS_VAULT.contract }, funds],
    ["another reader", { verifier: "Someone else" }, paid],
    ["a later expiry", { expiresAt: funds.expiresAt + 1 }, funds],
    ["the other network", { network: "mainnet" }, funds],
    ["another vault", { vault: PREVIOUS_VAULT.contract }, funds],
    ["the other kind", { kind: "stellar-payment" }, funds],
    ["another proof's maths", { proof: atLeast.proof }, paid],
    ["no maths", { proof: {} }, paid],
    ["signals that aren't numbers", { publicSignals: funds.publicSignals.map((s) => " " + s) }, funds],
    ["fewer signals", { publicSignals: funds.publicSignals.slice(1) }, funds],
    ["a signal past the field", { publicSignals: [String(BigInt(funds.publicSignals[0]!) + 21888242871839275222246405745257275088548364400416034343698204186575808495617n), ...funds.publicSignals.slice(1)] }, funds],
  ];
  for (const [name, change_, p] of cases) {
    reads.length = 0;
    const r = await P.checkStellarProof({ ...p, ...change_ }, deps());
    assert.equal(r.ok, false, name);
    assert.ok(r.checks.some((c) => c.state === "fail"), name);
    assert.deepEqual(reads, [], name);
  }
  const text = P.encodeStellarProof(funds);
  for (const bad of [text.slice(0, -9), "gloamxlmproof1:", "gloamxlmproof1:e30=", P.encodeStellarProof({ ...funds, least: "0" }), P.encodeStellarProof({ ...funds, amount: "5" })])
    assert.throws(() => P.decodeStellarProof(bad), /damaged/);
});

await step("an expired one says so, and a network that can't be read is never a pass", async () => {
  const late = await P.checkStellarProof(funds, deps({ now: () => funds.expiresAt + 1 }));
  assert.ok(!late.ok && late.expired);
  for (const p of [funds, paid]) {
    const r = await P.checkStellarProof(p, deps({ history: async () => { throw new Error("offline"); } }));
    assert.equal(r.ok, false);
    assert.ok(r.checks.some((c) => c.state === "unknown") && !r.checks.some((c) => c.state === "fail"));
  }
  const noTime = await P.checkStellarProof(paid, deps({ landed: async () => { throw new Error("no times"); } }));
  assert.ok(noTime.ok && noTime.paidAt === undefined, "when it landed is a detail, not a check");
});

await step("a proof of a vault state that never was, or of money that moved, fails", async () => {
  const other = book(vault, asset);
  other.add(ada, G(), 50_0000000n);
  assert.deepEqual(failed(await P.checkStellarProof(funds, deps({ history: async () => other.history }))), ["Matches a real vault state: fail"]);
  const spent = new Set(b.history.spent).add(change.nullifier);
  assert.deepEqual(failed(await P.checkStellarProof(funds, deps({ history: async () => ({ ...b.history, spent }) }))), ["Balance is still unspent: fail"]);
  // The payment itself stays proved after its money is spent.
  assert.ok((await P.checkStellarProof(paid, deps({ history: async () => ({ ...b.history, spent }) }))).ok);
});

await step("change, a deposit and somebody else's note are no payment", async () => {
  const all = mine.all;
  for (const n of [change, d1]) {
    assert.notEqual(P.noteOrigin(b.history, n.commitment)?.as, "payment");
    await assert.rejects(H.provePayment({ keys: ada, history: b.history, all, note: n.commitment, least: null, ...who() }, run), /isn’t in the vault/);
    // Made anyway, by a changed app: the checker finds it out.
    const lying = { ...b.history, events: b.history.events.map((e) => ({ ...e, kind: "transfer" as const, leaves: [...e.leaves, 1n] })) };
    const p = await H.provePayment({ keys: ada, history: lying, all, note: n.commitment, least: null, ...who() }, run);
    assert.deepEqual(failed(await P.checkStellarProof(p, deps())), ["Made by a private payment: fail"]);
  }
  await assert.rejects(H.provePayment({ keys: ada, history: b.history, all, note: payment.commitment, least: null, ...who() }, run), /isn’t in the vault/);
  assert.equal(P.noteOrigin(b.history, 7n), null);
});

await step("a payment that came in a payroll can be proven, and the payer's change can't", async () => {
  const p = book(vault, asset), eve = account();
  const team = p.payroll(ada, p.add(ada, G(), 40_0000000n), [{ tag: eve.tag, amount: 3_0000000n }, { tag: bob.tag, amount: 9_0000000n }]);
  const got = bob.replay(p.history);
  assert.deepEqual(H.provablePayments(got.activity), [], "not before it is accepted");
  p.accept(bob, got.incoming[0]!);
  const v = bob.replay(p.history), [row] = H.provablePayments(v.activity);
  assert.equal(row!.note, team.payments[1]);
  const proof = await H.provePayment({ keys: bob, history: p.history, all: v.all, note: row!.note!, least: null, ...who() }, run);
  const r = await P.checkStellarProof(proof, deps({ history: async () => p.history }));
  assert.deepEqual([failed(r), proof.amount], [[], "90000000"]);
  assert.equal(P.noteOrigin(p.history, team.payments[1]!)?.as, "payment");
  assert.equal(P.noteOrigin(p.history, team.change.commitment)?.as, "change");
});

await step("one note never counts twice", async () => {
  const twice = { ...change, commitment: change.commitment };
  await assert.rejects(H.proveFunds({ keys: ada, history: b.history, notes: [change, twice], asset, least: 60_0000000n, ...who() }, store, run), /listed twice/);
  // The circuit itself doesn't mind, so the checker does.
  const r = await P.checkStellarProof({ ...funds, publicSignals: [...funds.publicSignals.slice(0, 4), funds.publicSignals[4]!, funds.publicSignals[4]!, "0", "0"] }, deps({ verifySnark: async () => true }));
  assert.ok(failed(r).includes("No balance counted twice: fail"));
});

await step("the fewest notes are used, and four at most", async () => {
  const notes = [5n, 9n, 2n, 7n, 3n].map((v) => makeNote(v, asset));
  const used = (least: bigint) => { const x = H.fundsNotes(notes, asset, least); return "notes" in x ? x.notes.map((n) => n.amount) : x; };
  assert.deepEqual(used(9n), [9n]);
  assert.deepEqual(used(10n), [9n, 7n]);
  assert.deepEqual(used(24n), [9n, 7n, 5n, 3n]);
  assert.deepEqual(used(25n), { most: 24n, total: 26n });
  await assert.rejects(H.proveFunds({ keys: ada, history: b.history, notes: mine.notes, asset, least: 999_0000000n, ...who() }, store, run), /more than your private balance/);
  for (const bad of [{ verifier: " " }, { verifier: "x".repeat(81) }, { expiresAt: 1 }])
    await assert.rejects(H.proveFunds({ keys: ada, history: b.history, notes: mine.notes, asset, least: 1n, ...who(), ...bad }, store, run));
});

await step("the notes behind a proof of funds are written down first, or there is no proof", async () => {
  const ids = (await store.load()).map((x) => x.id).sort();
  assert.deepEqual(ids, [change.nullifier, d2.nullifier].map(String).sort());
  assert.ok(![...kept.m.values()].some((v) => ids.some((i) => v.includes(i))), "sealed");
  let proved = 0;
  await assert.rejects(H.proveFunds({ keys: ada, history: b.history, notes: mine.notes, asset, least: 1n, ...who() }, { save: async () => { throw new Error("full"); } }, async (...a) => { proved++; return run(...a); }), /couldn’t save/);
  assert.equal(proved, 0);
});

await step("a cash out never spends a note a proof has shown", async () => {
  const cashing = async (own: Note[], amount: bigint, shown?: ReadonlySet<bigint>) => {
    const ran: Intent[] = [], spent: Note[] = [];
    const before = movesBefore(own, asset, amount, "cash", shown);
    await makeMove({
      symbol: "USDC", asset, shown, read: async () => own, wait: async () => {},
      run: async (i) => {
        ran.push(i);
        if (i.kind === "cash") { spent.push(own.find((n) => n.commitment === i.commitment)!); return "hash"; }
        const used = selectNotes(own, asset, i.amount);
        const left = used.reduce((s, n) => s + n.amount, 0n) - i.amount;
        own = [...own.filter((n) => !used.includes(n)), makeNote(i.amount, asset), ...(left > 0n ? [makeNote(left, asset)] : [])];
        return "hash";
      },
    }, { kind: "cash", amount, to: G(), feeBps: 0 });
    assert.equal(ran.length - 1, before, "as many moves as it said");
    return { kinds: ran.map((i) => i.kind), spent: spent[0]! };
  };
  const note = makeNote(10n, asset), twin = makeNote(10n, asset);
  assert.deepEqual((await cashing([note], 10n)).kinds, ["cash"]);
  const moved = await cashing([note], 10n, new Set([note.nullifier]));
  assert.deepEqual(moved.kinds, ["arrange", "cash"]);
  assert.notEqual(moved.spent.nullifier, note.nullifier);
  const other = await cashing([note, twin], 10n, new Set([note.nullifier]));
  assert.deepEqual([other.kinds, other.spent.nullifier], [["cash"], twin.nullifier], "one no proof has shown goes straight out");
  const src = readFileSync(new URL("../src/components/app/StellarAccount.tsx", import.meta.url), "utf8");
  assert.match(src, /movesBefore\(notes, asset, what\.amount, what\.kind, shown\)/);
  assert.match(src, /asset,\n\s+shown,\n\s+read:/);
});

await step("the verifier says what it shows, and what it doesn't", async () => {
  const show = async (p: Proof, d = deps()) => renderToStaticMarkup(h(ChainProofVerdict, { proof: p, result: await P.checkStellarProof(p, d), checkedAt: 0 })).replace(/<[^>]+>/g, "\n").replace(/&#x27;/g, "'");
  const f = await show(funds);
  for (const s of ["Verified", "Holds at least 40 USDC", "Acme Bank", "Stellar testnet", "What this does not prove"]) assert.ok(f.includes(s), s);
  const m = await show(atLeast);
  for (const s of ["A private payment of at least 10 USDC", "The payer can make this same proof", "to themselves"]) assert.ok(m.includes(s), s);
  assert.ok(!m.includes("12.5"));
  assert.ok((await show(paid)).includes("A private payment of 12.5 USDC on"));
  const bad = await show({ ...funds, least: "900000000" });
  assert.ok(bad.includes("Not verified") && !bad.includes("What this does not prove"));
});

await step("the verify page loads none of this until a Stellar proof is opened", () => {
  const src = readFileSync(new URL("../src/lib/proofs/chainProofs.ts", import.meta.url), "utf8");
  assert.ok(!/^import (?!type)/m.test(src));
  const page = readFileSync(new URL("../src/app/app/disclose/page.tsx", import.meta.url), "utf8");
  assert.match(page, /stellar=\{<StellarProveSide \/>\}/);
  assert.ok(!/stellar-sdk|flow"/.test(readFileSync(new URL("../src/lib/proofs/stellarProof.ts", import.meta.url), "utf8").replace(/^import type.*$/gm, "")));
});

console.log(`stellar prove: ${pass} passed`);
process.exit(0);
