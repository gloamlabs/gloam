/**
 * Self-test: private accounts on Stellar and Gloam's Stellar relay, with the network and the
 * proofs faked. No request leaves the process.
 *
 *  - networks: mainnet is off until its vault is pinned; one network's codes never read on the other.
 *  - accounts: the seed comes back from the same wallet or root, never matches another chain's,
 *    and a wallet that signs differently each time is refused.
 *  - staying open: a kept account opens for its own wallet only, and signing out removes it.
 *  - deposits: an account finds its own from any public wallet, and never someone else's.
 *  - the wire: an op reads back exactly, and anything malformed is refused.
 *  - the relay: rules, screening, proof, state, funds and caps before anything is sent; a failure
 *    before the last step is "nothing was sent"; the same notes twice go out once.
 *  - the node route: reads, and a signed deposit into the vault. Nothing else is sent through it.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-stellar-relay.mts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder, scValToNative, xdr } from "@stellar/stellar-sdk/base";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};
const env = process.env as Record<string, string | undefined>;
for (const k of Object.keys(env)) if (/STELLAR|UPSTASH/.test(k)) delete env[k];
env.GLOAM_PARTNERS_STORE = "memory";
env.NEXT_PUBLIC_STELLAR_ENABLED = "1";
env.GLOAM_RATE_LIMIT_KEY = randomBytes(32).toString("hex");
globalThis.fetch = async (u) => { throw new Error("a request left the process: " + String(u)); };

const d = await import("../src/lib/stellarPrivate/deployment");
const a = await import("../src/lib/stellarPrivate/account");
const starknet = await import("../src/lib/starknetPrivacy/account");
const k = await import("../src/lib/stellarPrivate/keys");
const keep = await import("../src/lib/stellarPrivate/keep");
const { STELLAR_NETS } = await import("../src/lib/stellarNet");
const ops = await import("../src/lib/stellarPrivate/ops");
const { NoteTree } = await import("../src/lib/stellarPrivate/tree");
const { makeNote } = await import("../src/lib/stellarPrivate/note");
const { poseidon3 } = await import("../src/lib/stellarPrivate/poseidon");
const flow = await import("../src/lib/stellarPrivate/flow");
const policy = await import("../src/lib/stellarPrivate/relayPolicy");
const server = await import("../src/lib/stellarPrivate/relayServer");
const { addRateCount } = await import("../src/lib/mcpRemote/rateLimit");
const { httpRelay, RelayRefused } = await import("../src/lib/stellarPrivate/relayClient");
const { rpcAllowed } = await import("../src/lib/stellarPrivate/rpcPolicy");
const { askNodes, nodesFor } = await import("../src/lib/stellarPrivate/rpcAsk");
const { WalletError } = await import("../src/lib/stellarWallet");
type VaultOp = import("../src/lib/stellarPrivate/ops").VaultOp;
type History = import("../src/lib/stellarPrivate/history").History;
type StellarVault = import("../src/lib/stellarPrivate/deployment").StellarVault;

let pass = 0;
const PIN = { wallet: "0fe86c24162df395b4a2059c1d5da2e47ab4cd0170aa9c972d2a2069747d5a01", passkey: "e5add8fade53ed758a1f722e1c35b334e218e00cb567a94113cac5ec03a9c13f", code: "d8d28ad0803e4c41d324c6044a0ba9c85d849e95040ca163a51bfab49c9957b1", tag: "07ab6a4e5c8f" };
const step = async (name: string, f: () => unknown) => { await f(); pass++; console.log("ok", name); };
const G = () => Keypair.random().publicKey();
const vault: StellarVault = d.TEST_VAULT;
const asset = vault.assets.USDC!;
/** What the mainnet vault will look like, at a made-up address. */
const main: StellarVault = { ...vault, network: "mainnet", contract: d.PREVIOUS_VAULT.contract, assets: { USDC: d.TEST_VAULT.assets.USDC } };

await step("mainnet stays off, its switch on, until a vault is pinned", () => {
  assert.equal(process.env.NEXT_PUBLIC_STELLAR_ENABLED, "1");
  assert.equal(d.currentVault("mainnet"), d.MAIN_VAULT);
  assert.equal(d.stellarOn("mainnet"), d.MAIN_VAULT !== null);
  assert.equal(d.stellarOn("testnet"), false, "testnet has its own switch");
  assert.equal(STELLAR_NETS.mainnet.friendbot, null);
  assert.equal(STELLAR_NETS.mainnet.passphrase, Networks.PUBLIC);
});

await step("the mainnet USDC contract is Circle's asset", () => {
  assert.equal(new Asset("USDC", STELLAR_NETS.mainnet.usdcIssuer).contractId(Networks.PUBLIC), "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75");
  assert.equal(new Asset("USDC", STELLAR_NETS.testnet.usdcIssuer).contractId(Networks.TESTNET), asset);
});

const sig = new Uint8Array(randomBytes(65)); sig[64] = 27;
await step("the same wallet or root opens the same account, and no other chain's", async () => {
  const seed = a.seedFromWalletSignature(sig, 0);
  assert.deepEqual(a.seedFromWalletSignature(sig, 0), seed);
  assert.notDeepEqual(a.seedFromWalletSignature(sig, 1), seed);
  assert.notDeepEqual(await starknet.seedFromWalletSignature(sig, 0), seed);
  const root = new Uint8Array(randomBytes(32));
  assert.notDeepEqual(a.seedFromGloamRoot(root, "code", 0), a.seedFromGloamRoot(root, "passkey", 0));
  assert.notDeepEqual(a.seedFromGloamRoot(root, "code", 0), await starknet.seedFromGloamRoot(root, "code", 0));
  assert.throws(() => a.seedFromGloamRoot(new Uint8Array(8), "code", 0));
  assert.throws(() => a.seedFromWalletSignature(new Uint8Array(32), 0));
  // Pinned: changing any of it would change everyone's account.
  const fixed = a.seedFromWalletSignature(new Uint8Array(65).fill(7), 0);
  assert.equal(Buffer.from(fixed).toString("hex"), PIN.wallet);
  assert.equal(Buffer.from(a.seedFromGloamRoot(new Uint8Array(32).fill(7), "passkey", 0)).toString("hex"), PIN.passkey);
  assert.equal(Buffer.from(a.seedFromGloamRoot(new Uint8Array(16).fill(7), "code", 0)).toString("hex"), PIN.code);
  assert.equal(k.openAccount(fixed).tag.slice(-12), PIN.tag);
});
await step("a wallet that signs differently each time can't make a new account", async () => {
  const hex = "0x" + Buffer.from(sig).toString("hex");
  let asked = 0;
  const steady = async (m: string) => { asked++; assert.equal(m, a.stellarAccountMessage(0)); return hex; };
  await a.seedFromWallet(steady, 0, async () => false);
  assert.equal(asked, 1, "an account already in use needs one signature");
  await a.seedFromWallet(steady, 0, async () => true);
  assert.equal(asked, 3);
  const unsteady = async () => "0x" + randomBytes(64).toString("hex") + "1b";
  await assert.rejects(a.seedFromWallet(unsteady, 0, async () => true), /signs differently/);
});

await step("a kept account reopens for its own wallet only, for 30 days, until signing out", async () => {
  const box = new Map<string, unknown>();
  const db = { get: async (id: string) => box.get(id), put: async (id: string, v: unknown) => { box.set(id, v); }, del: async (id: string) => { box.delete(id); } };
  const seed = new Uint8Array(randomBytes(32)), now = 1_800_000_000_000, day = 86_400_000;
  const mine = { network: "mainnet" as const, owner: "0x" + "aB".repeat(20), index: 0 }, stellar = { ...mine, owner: G() };
  await keep.keepStellarAccount(db, { ...mine, seed, now });
  await keep.keepStellarAccount(db, { ...stellar, seed: new Uint8Array(32).fill(1), now });
  assert.deepEqual(await keep.keptStellarAccount(db, { ...mine, owner: mine.owner.toLowerCase(), now: now + 29 * day }), seed);
  for (const other of [{ ...mine, network: "testnet" as const }, { ...mine, index: 1 }, { ...mine, owner: "0x" + "ac".repeat(20) }]) assert.equal(await keep.keptStellarAccount(db, { ...other, now }), null);
  // Another wallet's record put in this wallet's place doesn't open.
  const slot = (x: typeof mine) => "account:" + x.network + ":" + (x.owner.startsWith("0x") ? x.owner.toLowerCase() : x.owner) + ":0";
  box.set(slot(mine), { ...(box.get(slot(stellar)) as object), slot: slot(mine).slice(8) });
  assert.equal(await keep.keptStellarAccount(db, { ...mine, now }), null);
  await keep.keepStellarAccount(db, { ...mine, seed, now });
  assert.equal(await keep.keptStellarAccount(db, { ...mine, now: now + 30 * day }), null, "ended");
  await keep.keepStellarAccount(db, { ...mine, seed, now });
  await keep.forgetStellarAccount(db, mine);
  assert.equal(await keep.keptStellarAccount(db, { ...mine, now }), null);
  assert.ok(await keep.keptStellarAccount(db, { ...stellar, now }), "the other wallet's stays");
  await keep.forgetStellarAccount(db);
  assert.equal(box.size, 0, "signing out leaves nothing");
  await assert.rejects(keep.keepStellarAccount(db, { ...mine, owner: "someone", seed, now }));
});

await step("one network's receive code is refused on the other", () => {
  const seed = new Uint8Array(randomBytes(32));
  const t = k.openAccount(seed, vault), m = k.openAccount(seed, main);
  assert.ok(t.tag.startsWith("gst1.") && m.tag.startsWith("gs1."));
  k.recipient(t.tag, vault); k.recipient(m.tag, main);
  assert.throws(() => k.recipient(m.tag, vault), WalletError);
  assert.throws(() => k.recipient(t.tag, main), WalletError);
  const note = makeNote(5n, asset);
  assert.throws(() => t.seal(note, m.tag, 1n, 0n), WalletError);
});

// A history built by hand, as the vault would record it.
function book(v: StellarVault = vault) {
  const tree = new NoteTree(), spent = new Set<bigint>();
  const history: History = { tree, spent, vault: v.contract, passphrase: STELLAR_NETS[v.network].passphrase, memos: [], events: [], withdrawals: [] };
  let ledger = v.ledger;
  return { history, spent,
    deposit(from: string, note: { commitment: bigint; amount: bigint }) {
      const index = tree.insert(note.commitment);
      history.events.push({ kind: "shield", index, ledger: ++ledger, leaves: [note.commitment], root: tree.root(), nullifiers: [], deposit: { from, amount: note.amount, asset } });
    },
    pay(keys: ReturnType<typeof k.openAccount>, input: ReturnType<typeof makeNote>, amount: bigint, tag: string) {
      const payment = makeNote(amount, asset), secret = keys.changeKey(input.nullifier, payment.commitment);
      const left = input.amount - amount, change = poseidon3(secret, left, input.assetInput);
      const memo = keys.seal(payment, tag, change, left);
      const index = tree.insert(payment.commitment); tree.insert(change); spent.add(input.nullifier);
      history.events.push({ kind: "transfer", index, ledger: ++ledger, leaves: [payment.commitment, change], root: tree.root(), nullifiers: [input.nullifier] });
      history.memos.push({ index, commitment: payment.commitment, memo });
      return { payment, change: makeNote(left, asset, secret) };
    } };
}

await step("an account finds its deposits from any wallet, and nobody else's", () => {
  const seed = new Uint8Array(randomBytes(32)), w1 = G(), w2 = G();
  const me = k.openAccount(seed), other = k.openAccount(new Uint8Array(randomBytes(32)));
  const b = book();
  b.deposit(w1, me.deposit(asset, 100n, 0, w1));
  b.deposit(w2, me.deposit(asset, 100n, 0, w2));
  b.deposit(w1, other.deposit(asset, 100n, 1, w1)); // the same wallet adding to another account
  b.deposit(w1, me.deposit(asset, 100n, 2, w1));
  b.deposit(w1, me.deposit(asset, 100n, 3, w1));
  b.deposit(w1, me.deposit(asset, 100n, 4, w2)); // paid in by another wallet than its note says: no one's
  assert.equal(k.openAccount(seed).replay(b.history).notes.length, 4);
  assert.equal(other.replay(b.history).notes.length, 1);
  assert.throws(() => me.deposit(asset, 100n, 0), WalletError, "a deposit names the wallet it is from");
  const late = book();
  late.deposit(w1, other.deposit(asset, 7n, 0, w1));
  late.deposit(w1, me.deposit(asset, 7n, 0, w1)); // counted before the other one landed
  assert.equal(me.replay(late.history).notes.length, 1, "a deposit counted a place early is still found");
});

await step("arranging its own notes is balance, not a payment; a payment from someone else is still open", () => {
  const me = k.openAccount(new Uint8Array(randomBytes(32))), you = k.openAccount(new Uint8Array(randomBytes(32))), w = G();
  const b = book();
  const start = me.deposit(asset, 1000n, 0, w);
  b.deposit(w, start);
  const amounts = (notes: { amount: bigint }[]) => notes.map(n => n.amount).sort((x, y) => Number(x - y));
  const { change } = b.pay(me, start, 300n, me.tag);
  let v = me.replay(b.history);
  assert.deepEqual([amounts(v.notes), v.incoming.length, v.activity.map(x => x.label)], [[300n, 700n], 0, ["Shielded"]]);
  b.pay(me, change, 200n, you.tag);
  v = me.replay(b.history);
  assert.deepEqual([amounts(v.notes), v.activity.map(x => [x.label, x.amount])], [[300n, 500n], [["Sent", 200n], ["Shielded", 1000n]]]);
  const theirs = you.replay(b.history);
  assert.deepEqual([theirs.notes.length, theirs.incoming.map(n => n.amount)], [0, [200n]]);
  // Cashed out by its payer to anyone: taken back, never "cashed out" by the person it was for.
  b.history.withdrawals.push({ ledger: vault.ledger + 50, nullifier: theirs.incoming[0]!.nullifier, asset, to: w, amount: 200n, fee: 1n });
  b.spent.add(theirs.incoming[0]!.nullifier);
  assert.deepEqual(you.replay(b.history).activity.map(x => [x.label, x.status]), [["Received", "taken back"]]);
});

await step("a large change comes back too", () => {
  const me = k.openAccount(new Uint8Array(randomBytes(32)), main), w = G(), b = book(main);
  const start = me.deposit(asset, 900_000_000_000n, 0, w);
  b.deposit(w, start);
  b.pay(me, start, 1n, k.openAccount(new Uint8Array(randomBytes(32)), main).tag);
  assert.deepEqual(me.replay(b.history).notes.map(n => n.amount), [899_999_999_999n]);
});

await step("the vault's fee rounds down, and amounts keep to each network's limits", () => {
  assert.deepEqual([600n, 1n, 199n, 200n, 19_999n].map(x => flow.cashOutFee(x, 50)), [3n, 0n, 0n, 1n, 99n]);
  assert.equal(flow.parseAmount("2500.5", false, "mainnet"), 25_005_000_000n);
  assert.throws(() => flow.parseAmount("2500.5"), /10 test units/);
  // No limit on mainnet, for a deposit, a payment or a payroll's line: any amount that can be typed.
  const all = 9_999_999_999_999_999_999n;
  for (const send of [false, true]) assert.equal(flow.parseAmount("999999999999.9999999", send, "mainnet"), all);
  assert.ok(all <= (1n << 64n) - 1n, "a payroll's circuit holds it");
  assert.throws(() => flow.parseAmount("1000000000000", false, "mainnet"), WalletError);
});

// ------------------------------------------------------------------ the wire and the relay
const proof = new Uint8Array(randomBytes(190_000));
const word = () => BigInt("0x" + randomBytes(31).toString("hex")) + 1n;
/** As long as every message Gloam makes, and starting the same way. */
const message = () => { const m = new Uint8Array(randomBytes(ops.PAYMENT_MEMO.length)); m.set(Buffer.from(ops.PAYMENT_MEMO.start)); return m; };
const pay = (): VaultOp => ({ kind: "transfer", proof, root: word(), nullifiers: [word()], payment: word(), change: word(), memo: message() });
const pay2 = (): VaultOp => ({ ...pay(), kind: "transfer2", nullifiers: [word(), word()] } as VaultOp);
const payroll = (people = 25): VaultOp => ({ kind: "payroll", proof: new Uint8Array(234_176), root: word(), nullifiers: [word()], payments: Array.from({ length: people }, word), change: word(), memo: Uint8Array.of(255, 3, people, ...new Uint8Array(77 + 1144 * people)) });
const cash = (to = G(), amount = 5_000_000n): VaultOp => ({ kind: "unshield", proof, root: word(), nullifiers: [word()], asset, to, amount });

await step("an op reads back exactly, and a malformed one doesn't read", () => {
  for (const op of [pay(), pay2(), cash(), payroll(), payroll(1)]) assert.deepEqual(ops.parseOp(JSON.parse(JSON.stringify(ops.encodeOp(op)))), op);
  const good = ops.encodeOp(pay2()), out = ops.encodeOp(cash());
  const n = (good.nullifiers as string[])[0];
  for (const bad of [null, [], "x", { ...good, kind: "shield" }, { ...good, root: "0" }, { ...good, root: "1e3" }, { ...good, root: "9".repeat(78) }, { ...good, nullifiers: [n, n] },
    { ...good, nullifiers: [n] }, { ...good, change: good.payment }, { ...good, memo: "" }, { ...good, proof: "%%%" }, { ...good, proof: Buffer.alloc(300_001).toString("base64") },
    { ...good, memo: Buffer.alloc(8_193).toString("base64") }, { ...out, amount: "-5" }, { ...out, amount: "0" }, { ...out, to: "nobody" }, { ...out, amount: String(1n << 127n) }])
    assert.equal(ops.parseOp(bad), null);
  const team = ops.encodeOp(payroll(3)), [p] = team.payments as string[];
  for (const bad of [{ ...team, payments: [] }, { ...team, payments: [p, p] }, { ...team, payments: Array.from({ length: 26 }, (_, i) => String(i + 1)) }, { ...team, change: p }, { ...team, payments: [p, "0"] }, { ...team, nullifiers: [n, p] },
    { ...team, memo: Buffer.alloc(32_769).toString("base64") }]) assert.equal(ops.parseOp(bad), null);
  assert.ok(JSON.stringify({ vault: vault.contract, op: ops.encodeOp({ ...payroll(), proof: new Uint8Array(300_000) } as VaultOp) }).length < 460_000, "the largest one fits the relay's limit");
});

await step("the proof goes in parts, and only the last call moves money", () => {
  const who = G();
  const names = (op: VaultOp) => ops.vaultCalls(op, who).map(c => c.method + (c.final ? "!" : ""));
  assert.deepEqual(names(pay()), ["stage", "stage", "transfer!"]);
  assert.deepEqual(names(pay2()), ["stage", "stage", "prepare2", "settle2!"]);
  assert.deepEqual(names(payroll()), ["stage", "stage", "prepare_many", "settle_many!"]);
  const team = payroll(3), { circuit, publicInputs } = ops.opStatement(team);
  assert.deepEqual([circuit, publicInputs.length, publicInputs.slice(5, 27).every(x => x === 0n), publicInputs[27]], ["payroll", 29, true, team.kind === "payroll" && team.change]);
  assert.deepEqual(ops.outputs(team).length, 4);
  assert.deepEqual(names({ ...cash(), proof: proof.slice(0, 100_000) }), ["unshield!"]);
  const calls = ops.vaultCalls(pay(), who);
  const sent = Buffer.concat(calls.map(c => Buffer.from(scValToNative(c.args[3]!) as Uint8Array)));
  assert.ok(sent.equals(Buffer.from(proof)), "the parts are the whole proof, in order");
});

const relayKey = Keypair.random();
const channels = server.relayChannels(relayKey, { STELLAR_RELAY_CHANNELS: "2" });
await step("sending accounts come from the relay's key", () => {
  assert.deepEqual(server.relayChannels(relayKey, { STELLAR_RELAY_CHANNELS: "3" }).slice(0, 2).map(c => c.publicKey()), channels.map(c => c.publicKey()));
  assert.equal(server.relayChannels(relayKey, { STELLAR_RELAY_CHANNELS: "99" }).length, 4);
  assert.equal(server.relayMain({ GLOAM_STELLAR_RELAYER_SECRET: "nope" }), null);
  assert.equal(server.relayMain({}), null);
  assert.equal(server.relayMain({ GLOAM_STELLAR_RELAYER_SECRET: relayKey.secret() })!.publicKey(), relayKey.publicKey());
});

type Over = Partial<Parameters<typeof server.relaySend>[0]> & { state?: Partial<import("../src/lib/stellarPrivate/relayPolicy").OpState>; xlm?: bigint | null; send?: (method: string) => void; land?: (hash: string) => "success" | "failed" | "unknown" };
function rig(over: Over = {}) {
  const sent: string[] = [], opened: string[] = [];
  const chain: import("../src/lib/stellarPrivate/relayServer").RelayChain = {
    balance: async () => over.xlm === undefined ? 1_000_000_000n : over.xlm,
    state: async () => ({ knownRoot: true, spent: false, seen: false, canReceive: true, needsMemo: false, ...over.state }),
    open: async c => { opened.push(c.publicKey()); },
    send: async (c, call) => { over.send?.(call.method); sent.push(call.method); return { hash: call.method + sent.length, fee: 100n }; },
    wait: async h => over.land?.(h) ?? "success",
  };
  const run = (op: VaultOp) => server.relaySend({ op, vault, main: relayKey, channels, chain, verify: async () => true, screen: async () => true, count: async () => null, ...over });
  return { sent, opened, run };
}
const code = async (over: Over, op = pay()) => {
  const r = rig(over), out = await r.run(op);
  assert.ok(!out.ok);
  return [out.code, r.sent.length] as const;
};

await step("a payment, a two-note payment and a cash out are sent in order", async () => {
  for (const [op, want] of [[pay(), ["stage", "stage", "transfer"]], [pay2(), ["stage", "stage", "prepare2", "settle2"]], [cash(), ["stage", "stage", "unshield"]], [payroll(), ["stage", "stage", "prepare_many", "settle_many"]]] as const) {
    const r = rig(), out = await r.run(op);
    assert.ok(out.ok); assert.deepEqual(r.sent, want); assert.equal(out.hash, want.at(-1)! + want.length);
    assert.ok(channels.some(c => c.publicKey() === r.opened[0]));
    await out.finish();
  }
});

await step("everything is checked before the relay pays for anything", async () => {
  assert.deepEqual(await code({ verify: async () => false }), ["bad_proof", 0]);
  assert.deepEqual(await code({ verify: async () => { throw Error("no files"); } }), ["relay_unavailable", 0]);
  assert.deepEqual(await code({ state: { spent: true } }), ["already_spent", 0]);
  assert.deepEqual(await code({ state: { seen: true } }), ["already_spent", 0]);
  assert.deepEqual(await code({ state: { knownRoot: false } }), ["stale", 0]);
  assert.deepEqual(await code({ state: { canReceive: false } }, cash()), ["no_trustline", 0]);
  assert.deepEqual(await code({ state: { needsMemo: true } }, cash()), ["needs_memo", 0], "an exchange couldn't tell whose it was");
  assert.deepEqual(await code({ xlm: 1n }), ["relay_low", 0]);
  assert.deepEqual(await code({ xlm: null }), ["relay_low", 0]);
  assert.deepEqual(await code({ screen: async () => false }, cash()), ["screened", 0]);
  assert.deepEqual(await code({ count: async () => ({ status: 429, code: "rate_limited", message: "" }) }), ["rate_limited", 0]);
  assert.deepEqual(await code({}, { ...cash(), asset: d.PREVIOUS_VAULT.contract } as VaultOp), ["not_relayable", 0]);
  assert.deepEqual(await code({}, cash(vault.contract)), ["bad_recipient", 0], "a cash out to a contract");
  assert.deepEqual(await code({}, cash(relayKey.publicKey())), ["bad_recipient", 0]);
  assert.deepEqual(await code({}, cash(channels[1]!.publicKey())), ["bad_recipient", 0]);
  const team = payroll(3);
  assert.deepEqual(await code({}, { ...team, payments: team.kind === "payroll" ? team.payments.slice(1) : [] } as VaultOp), ["not_relayable", 0], "messages for other payments");
  assert.deepEqual(await code({ vault: d.DECEMBER_VAULT }, team), ["not_relayable", 0], "a vault without payrolls");
  // The vault keeps a message for months at the relay's cost, so only Gloam's own go.
  for (const memo of [new Uint8Array(8_192), message().slice(1), Uint8Array.of(...message(), 0), new Uint8Array(ops.PAYMENT_MEMO.length)])
    for (const op of [pay(), pay2()]) assert.deepEqual(await code({}, { ...op, memo } as VaultOp), ["not_relayable", 0], "a message Gloam didn't make");
  const me = k.openAccount(new Uint8Array(randomBytes(32))), you = k.openAccount(new Uint8Array(randomBytes(32)));
  for (const [note, to, left, secures] of [[makeNote(1n, asset), you.tag, 0n], [makeNote((1n << 96n) - 1n, asset), you.tag, (1n << 96n) - 1n], [makeNote((1n << 96n) - 1n, asset), me.tag, 0n, word()]] as const) {
    const memo = me.seal(note, to, word(), left, secures);
    assert.equal(policy.checkOp({ ...pay(), memo } as VaultOp, { vault, minCashOut: 1n, relays: [] }), null, "every message the app seals is taken");
  }
  assert.deepEqual([payroll(25), payroll(5), payroll(1), pay(), cash()].map(policy.moveWeight), [15, 3, 1, 1, 1]);
  assert.equal(policy.checkOp(cash(G(), 999_999n), { vault: main, minCashOut: policy.MIN_CASH_OUT.mainnet, relays: [] })?.code, "too_small");
});

await step("a failure before the last step is nothing sent, and frees the notes to try again", async () => {
  const op = pay();
  let fail = true;
  const over: Over = { send: m => { if (fail && m === "transfer") throw new server.NotSent("would not run"); } };
  assert.deepEqual(await code(over, op), ["relay_failed", 2]);
  assert.deepEqual(await code({ land: () => "failed" }, op), ["relay_failed", 1]);
  assert.deepEqual(await code({ land: () => "unknown" }, op), ["relay_failed", 1]);
  fail = false;
  const again = await rig(over).run(op);
  assert.ok(again.ok); await again.finish();
});

await step("an answer lost at the last step says it may have been sent, and holds the notes", async () => {
  const op = pay();
  assert.equal((await code({ send: m => { if (m === "transfer") throw new Error("socket hang up"); } }, op))[0], "maybe_sent");
  assert.equal((await code({}, op))[0], "in_flight");
});

await step("a lost answer is followed, whatever the node says to the next copy", async () => {
  // The copy the relay itself loaded, so what is faked here is what it calls.
  const load = Module.createRequire(import.meta.url);
  const { Server } = load("@stellar/stellar-sdk/rpc") as typeof import("@stellar/stellar-sdk/rpc");
  const { SorobanDataBuilder } = load("@stellar/stellar-sdk/base") as typeof import("@stellar/stellar-sdk/base");
  const was = { ...Object.fromEntries((["getAccount", "getFeeStats", "simulateTransaction", "getTransaction", "sendTransaction"] as const).map(m => [m, Server.prototype[m]])) };
  const proto = Server.prototype as unknown as Record<string, unknown>;
  const fees: number[] = [];
  let last: { innerTransaction: { toEnvelope(): unknown } } | null = null;
  type Reply = "lost" | "PENDING" | "DUPLICATE" | "TRY_AGAIN_LATER" | "ERROR";
  let replies: Reply[] = [], ledger = false, asked = 0;
  proto.getAccount = async (address: string) => new Account(address, "1");
  proto.getFeeStats = async () => ({ sorobanInclusionFee: { p90: "100" } });
  proto.simulateTransaction = async () => ({ _parsed: true, id: "1", latestLedger: 1, events: [], minResourceFee: "1000", transactionData: new SorobanDataBuilder().setResources(1000, 10, 10).setResourceFee(1000), result: { auth: [], retval: xdr.ScVal.scvVoid() } });
  proto.getTransaction = async () => ({ status: ledger ? "SUCCESS" : "NOT_FOUND" });
  proto.sendTransaction = async (tx: { fee: string; innerTransaction: { toEnvelope(): unknown } }) => { fees.push(Number(tx.fee)); last = tx; const r = replies[Math.min(asked++, replies.length - 1)]!; if (r === "lost") throw new Error("socket hang up"); return { status: r, hash: "", latestLedger: 1, latestLedgerCloseTime: 1 }; };
  const later = globalThis.setTimeout;
  globalThis.setTimeout = ((f: () => void) => later(f, 0)) as typeof setTimeout;
  try {
    const chain = server.relayChain(vault, relayKey);
    const call = ops.vaultCalls(cash(), channels[0]!.publicKey())[0]!;
    const go = async (r: Reply[], inLedger = false) => { replies = r; ledger = inLedger; asked = 0; return chain.send(channels[0]!, call).then(s => s.hash.length, e => (e instanceof server.NotSent ? "not sent" : e)); };
    assert.equal(await go(["PENDING"]), 64);
    for (const next of ["TRY_AGAIN_LATER", "ERROR", "DUPLICATE", "lost"] as const) {
      assert.equal(await go(["lost", next]), 64, `lost, then ${next}`);
      assert.equal(await go(["TRY_AGAIN_LATER", "lost", next]), 64);
    }
    assert.equal(await go(["ERROR"]), "not sent");
    assert.equal(asked, 1);
    assert.equal(await go(["TRY_AGAIN_LATER"]), "not sent", "a queue that stays full took nothing");
    assert.equal(await go(["TRY_AGAIN_LATER", "ERROR"], true), 64, "found in a ledger after all");
    // The last call of a two-note payment or a payroll has room for the place its notes get in the tree.
    const declared = async (op: VaultOp) => {
      await chain.send(channels[0]!, ops.vaultCalls(op, channels[0]!.publicKey()).at(-1)!);
      const data = (last!.innerTransaction.toEnvelope() as { value: { tx: { ext: { value: { resources: { instructions: number }; resourceFee: unknown } } } } }).value.tx.ext.value;
      return [data.resources.instructions, Number(data.resourceFee)];
    };
    replies = ["PENDING"];
    assert.deepEqual([await declared(cash()), await declared(pay2()), await declared(payroll())], [[1000, 1000], [25_001_000, 11_000], [25_001_000, 11_000]]);
    // One that ran out of time was held out of the ledgers: the next ones bid more, up to a limit,
    // and what a call itself may cost doesn't count the bid.
    const bid = async () => { await go(["PENDING"]); return fees.at(-1)!; };
    const [first, second] = [await bid(), (ledger = false, assert.equal(await chain.wait("ab".repeat(32), 1), "unknown"), await bid())];
    assert.equal(second - first, 2 * (server.INCLUSION_BIDS[1] - server.INCLUSION_BIDS[0]));
    for (let i = 0; i < 4; i++) await chain.wait("ab".repeat(32), 1);
    assert.equal((await bid()) - first, 2 * (server.INCLUSION_BIDS[2] - server.INCLUSION_BIDS[0]));
  } finally {
    globalThis.setTimeout = later;
    Object.assign(Server.prototype, was);
  }
});

await step("the same notes twice go out once, whichever payment they are in", async () => {
  const two = pay2(), one = { ...pay(), nullifiers: [two.nullifiers[1]!] } as VaultOp;
  // The lost answer above still holds its sending account, as it should, so this uses fresh ones.
  const fresh = server.relayChannels(Keypair.random(), { STELLAR_RELAY_CHANNELS: "2" });
  const first = await rig({ channels: fresh }).run(two);
  assert.ok(first.ok);
  assert.equal((await code({ channels: fresh }, one))[0], "in_flight");
  await first.finish();
  const later = await rig({ channels: fresh }).run(one); // freed once it landed (the vault itself refuses a spent note)
  assert.ok(later.ok); await later.finish();
});

await step("caps hold per IP and for everyone, and the day's XLM", async () => {
  const from = (ip: string) => new Request("https://gloam.test/api/stellar/relay", { headers: { "x-forwarded-for": ip } });
  const at = 1_800_000_000_000;
  const e = { STELLAR_RELAY_MOVES_PER_IP_PER_DAY: "3", STELLAR_RELAY_MOVES_PER_DAY: "5" };
  for (let i = 0; i < 3; i++) assert.equal(await server.relayCount(from("1.1.1.1"), vault, e, at + i * 61_000), null);
  assert.equal((await server.relayCount(from("1.1.1.1"), vault, e, at + 300_000))?.code, "rate_limited");
  assert.equal((await server.relayCount(from("9.9.9.9"), vault, { STELLAR_RELAY_MOVES_PER_IP_PER_DAY: "14" }, at + 2 * 864e5, 15))?.code, "rate_limited", "a payroll of 25 counts as 15");
  for (let i = 0; i < 2; i++) assert.equal(await server.relayCount(from("2.2.2." + i), vault, e, at), null);
  assert.equal((await server.relayCount(from("3.3.3.3"), vault, e, at))?.code, "relay_day_used");
  assert.equal((await server.relayCount(from("4.4.4.4"), vault, { STELLAR_RELAY_XLM_PER_DAY: "0" }, at + 9e8))?.code, "relay_day_used");
  // Payments, which cost whoever makes them nothing, can't use up the way out: cash outs have their own count,
  assert.equal(await server.relayCount(from("3.3.3.4"), vault, e, at, 1, true), null);
  // and the last of the day's XLM.
  const xlm = { STELLAR_RELAY_XLM_PER_DAY: "10" }, day = at + 5 * 864e5;
  await addRateCount("all", "stellar-relay-spend", 70_000_000, day, 86_400);
  assert.equal((await server.relayCount(from("5.5.5.5"), vault, xlm, day))?.code, "relay_day_used");
  assert.equal(await server.relayCount(from("5.5.5.5"), vault, xlm, day, 1, true), null);
  await addRateCount("all", "stellar-relay-spend", 30_000_000, day, 86_400);
  assert.equal((await server.relayCount(from("5.5.5.6"), vault, xlm, day, 1, true))?.code, "relay_day_used");
  assert.deepEqual([policy.relayCaps(true, {}).spendPerDay, policy.relayCaps(true, { STELLAR_RELAY_XLM_PER_DAY: "lots" }).spendPerDay], [1_500_000_000n, 1_500_000_000n]);
});

await step("the app knows a refusal from an answer that was lost", async () => {
  const signal = new AbortController().signal;
  const ask = (r: () => Response | Promise<Response>) => httpRelay("https://x.test", (async () => r()) as typeof fetch).send(vault, pay(), signal);
  assert.equal(await ask(() => Response.json({ ok: true, hash: "ab".repeat(32) })), "ab".repeat(32));
  const refused = (c: string, status = 422) => () => Response.json({ ok: false, error: { code: c, message: "m" } }, { status });
  for (const c of ["stale", "bad_proof", "relay_failed", "rate_limited"]) await assert.rejects(ask(refused(c)), RelayRefused);
  await assert.rejects(ask(() => new Response("busy", { status: 429 })), RelayRefused);
  for (const lost of [refused("maybe_sent", 502), refused("in_flight", 409), () => new Response("<html>", { status: 504 }), () => Response.json({ ok: true, hash: "nope" }), () => { throw new TypeError("failed"); }])
    await assert.rejects(ask(lost), (e: unknown) => e instanceof WalletError && !(e instanceof RelayRefused));
});

await step("the node route reads, and sends only a deposit into the vault", () => {
  const key = Keypair.random();
  const tx = (contract: string, fn: string, pass: string = Networks.TESTNET, extra = false) => {
    const b = new TransactionBuilder(new Account(key.publicKey(), "1"), { networkPassphrase: pass, fee: "100" })
      .addOperation(Operation.invokeContractFunction({ contract, function: fn, args: [xdr.ScVal.scvU32(1)] })).setTimeout(60);
    if (extra) b.addOperation(Operation.payment({ destination: G(), asset: Asset.native(), amount: "1" }));
    const t = b.build(); t.sign(key);
    return { method: "sendTransaction", params: { transaction: t.toXDR() } };
  };
  assert.ok(rpcAllowed(tx(vault.contract, "shield"), vault));
  assert.ok(!rpcAllowed(tx(vault.contract, "transfer"), vault));
  assert.ok(!rpcAllowed(tx(d.LEGACY_VAULT.contract, "shield"), vault));
  assert.ok(!rpcAllowed(tx(vault.contract, "shield", Networks.TESTNET, true), vault));
  for (const m of ["getNetwork", "getHealth", "simulateTransaction", "getTransaction"]) assert.ok(rpcAllowed({ method: m }, vault));
  for (const m of ["getEvents", "getTransactions", "getLedgers", "sendTransaction", "constructor", ""]) assert.ok(!rpcAllowed({ method: m, params: {} }, vault));
  assert.ok(rpcAllowed({ method: "getLedgerEntries", params: { keys: ["a"] } }, vault));
  assert.ok(!rpcAllowed({ method: "getLedgerEntries", params: { keys: Array(201).fill("a") } }, vault));
});

await step("a read the first node doesn't answer goes to the spare; a deposit and its outcome never do", async () => {
  const env = { STELLAR_RPC_URL: "https://one.example/rpc", STELLAR_RPC_SPARE_URL: "https://two.example/rpc" };
  const both = [env.STELLAR_RPC_URL, env.STELLAR_RPC_SPARE_URL];
  for (const method of ["getLedgerEntries", "simulateTransaction", "getLatestLedger"]) assert.deepEqual(nodesFor({ method }, main, env), both, method);
  for (const method of ["sendTransaction", "getTransaction"]) assert.deepEqual(nodesFor({ method }, main, env), [both[0]], method);
  assert.equal(nodesFor({ method: "getHealth" }, vault, env).length, 1, "testnet has one");
  assert.equal(nodesFor({ method: "getHealth" }, main, { STELLAR_RPC_URL: both[1], STELLAR_RPC_SPARE_URL: both[1] }).length, 1, "never the same one twice");
  assert.equal(new Set(nodesFor({ method: "getHealth" }, main, {})).size, 2, "two public ones when none is set");

  const asked: string[] = [];
  const node = (first: () => Promise<Response>) => (async (u: string) => { asked.push(u); return u === both[0] ? first() : new Response("two"); }) as unknown as typeof fetch;
  assert.equal(await askNodes(both, "{}", node(async () => new Response("one"))), "one");
  assert.deepEqual(asked.splice(0), [both[0]], "the spare is left alone while the first answers");
  assert.equal(await askNodes(both, "{}", node(async () => new Response("", { status: 429 }))), "two", "turned away");
  assert.equal(await askNodes(both, "{}", node(async () => { throw new TypeError("down"); })), "two", "down");
  assert.equal(await askNodes([both[0]!], "{}", node(async () => new Response("", { status: 503 }))), null, "nobody answers");
});
console.log(pass + " passed");
