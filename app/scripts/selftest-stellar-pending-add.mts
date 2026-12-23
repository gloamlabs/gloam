/**
 * Self-test: an add whose page closed before it landed (lib/stellarPrivate/pendingAdd). No request
 * leaves the process.
 *
 *  - it is "landed" only once the vault's history has it, "failed" only once it can't land any more
 *    and a read after that doesn't have it, and "waiting" in between.
 *  - two of the same amount from the same wallet are never both taken for one deposit.
 *  - it is written down, sealed, before the transaction is handed over, and only then.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-stellar-pending-add.mts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk/base";

globalThis.fetch = async (u) => { throw new Error("a request left the process: " + String(u)); };
const P = await import("../src/lib/stellarPrivate/pendingAdd");
const { openAccount } = await import("../src/lib/stellarPrivate/keys");
const { TEST_VAULT: vault } = await import("../src/lib/stellarPrivate/deployment");
const { book } = await import("./stellar-book");
type Pending = import("../src/lib/stellarPrivate/pendingAdd").PendingAdd;

let pass = 0;
const step = async (name: string, f: () => unknown) => { await f(); pass++; console.log("ok", name); };
const asset = vault.assets.USDC!;
const hex = () => randomBytes(32).toString("hex");
const me = openAccount(new Uint8Array(randomBytes(32)), vault), wallet = Keypair.random().publicKey(), other = Keypair.random().publicKey();
const t0 = 1_800_000_000_000, expiry = t0 / 1000 + 180;
const add = (o: Partial<Pending> = {}): Pending => ({ v: 1, id: hex(), createdAt: t0, expiry, amount: "50000000", from: wallet, before: 0, ...o });
const soon = t0 + 20_000, late = expiry * 1000 + P.SETTLE_MS + 1;
const b = book(vault, asset);
const rows = () => me.replay(b.history).activity;
const fate = (p: Pending[], at: number, txs: string[] | null = null) => {
  const m = P.fates(p, rows(), asset, txs && new Map(txs.map((tx, i) => [String(i), { tx, at: 1 }])), at);
  return p.map((x) => m.get(x.id));
};

await step("nothing is said before the vault says it", () => {
  const p = add();
  assert.deepEqual(fate([p], soon), ["waiting"]);
  assert.deepEqual(fate([p], expiry * 1000), ["waiting"], "its time just ran out: a ledger could still be on its way to the node");
  assert.deepEqual(fate([p], late), ["failed"]);
  assert.deepEqual(fate([p], late, [hex()]), ["failed"]);
});

await step("it landed once the vault has it", () => {
  const p = add();
  b.add(me, other, 50000000n);
  b.add(me, wallet, 60000000n);
  assert.deepEqual(fate([p], soon), ["waiting"], "another wallet's, and another amount");
  b.add(me, wallet, 50000000n);
  assert.deepEqual([fate([p], soon), fate([p], late)], [["landed"], ["landed"]]);
  assert.deepEqual(fate([add({ before: 1 })], soon), ["waiting"], "one that was there before isn't this one");
  assert.deepEqual(fate([add({ before: 1 })], late), ["failed"]);
});

await step("two alike are never both the same deposit", () => {
  const first = add(), second = add({ createdAt: t0 + 1 });
  assert.deepEqual(fate([second, first], late), ["failed", "landed"]);
  assert.deepEqual(fate([first, second], late, [second.id]), ["failed", "landed"], "the list of transactions names the one");
  const next = add({ createdAt: t0 + 2, before: 1 });
  assert.deepEqual(fate([first, next], soon), ["landed", "waiting"]);
  b.add(me, wallet, 50000000n, 1);
  assert.deepEqual(fate([first, next], soon), ["landed", "landed"]);
});

await step("it is kept sealed, and a list never drops one", async () => {
  const box = new Map<string, string>();
  const storage = { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => void box.set(k, v) };
  const store = await P.pendingAddStore(me, storage);
  const all = Array.from({ length: 12 }, (_, i) => add({ createdAt: t0 + i }));
  for (const p of all) await store.save(p);
  assert.deepEqual((await store.load()).map((p) => p.id), all.map((p) => p.id).reverse());
  assert.ok(![...box.values()].some((v) => v.includes(wallet) || v.includes(all[0]!.id)));
  await store.remove(all[3]!.id);
  assert.equal((await store.load()).length, 11);
  for (const bad of [{ ...add(), amount: "0" }, { ...add(), from: "x" }, { ...add(), expiry: NaN }, { ...add(), before: -1 }, { ...add(), id: "ab" }]) assert.ok(!P.isPendingAdd(bad));
});

await step("the page writes it down before it goes, and forgets it only when settled", () => {
  const src = readFileSync(new URL("../src/components/app/StellarAccount.tsx", import.meta.url), "utf8");
  const flow = readFileSync(new URL("../src/lib/stellarPrivate/flow.ts", import.meta.url), "utf8");
  assert.ok(flow.indexOf("await pending(hash") > 0 && flow.indexOf("await pending(hash") < flow.indexOf("server.sendTransaction(signed)"));
  assert.match(src, /pending: async \(id, _stage, expiry\) => \{/);
  assert.match(src, /if \(e instanceof ChainRejected\) await forget\(\);\s+throw e;/);
  assert.match(src, /if \(at\.get\(a\.id\) !== "waiting"\) await store\.remove\(a\.id\)/);
  const view = readFileSync(new URL("../src/components/app/StellarLastAdd.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(view, /\bSent\b/);
  assert.match(readFileSync(new URL("../src/components/app/StellarVault.tsx", import.meta.url), "utf8"), /st\.adds\.length && !working \? "Checking your last add"/);
});

console.log(`${pass} checks passed`);
