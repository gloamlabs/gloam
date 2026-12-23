/**
 * Self-test: USDC between Stellar and other networks, the browser's side
 * (lib/stellarPrivate/cctpClient). Gloam's routes and the chain are faked, the
 * account's keys, the vault's moves and the exit's address are real. No request
 * leaves the process.
 *
 *  - out: where it goes is kept, sealed, before the relay hears of it; if it can't be kept,
 *    nothing is sent; the relay saying no before it sent forgets it again;
 *  - sending on is asked until it is done, and "arrived" is only ever Circle's word;
 *  - a closed tab, another device and a lost record each find the same exit again, and terms
 *    that don't make its address with the account's own salt are never believed;
 *  - in: a burn is kept until it is added, and carried on from wherever it stopped.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-stellar-cctp-client.mts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Keypair, Networks } from "@stellar/stellar-sdk/base";

globalThis.fetch = async (u) => { throw new Error("a request left the process: " + String(u)); };

const client = await import("../src/lib/stellarPrivate/cctpClient");
const { CCTP_PATHS, outCosts, stellarCctp } = await import("../src/lib/stellarPrivate/cctp");
const { encodeExit, exitAddress, parseExit } = await import("../src/lib/stellarPrivate/cctpOut");
const { openAccount } = await import("../src/lib/stellarPrivate/keys");
const { makeNote } = await import("../src/lib/stellarPrivate/note");
const { makeMove } = await import("../src/lib/stellarPrivate/moves");
const { RelayRefused } = await import("../src/lib/stellarPrivate/relayClient");
const { currentVault } = await import("../src/lib/stellarPrivate/deployment");
const sol = await import("../src/lib/starknetPrivacy/cctpOutSolana");
type VaultOp = import("../src/lib/stellarPrivate/ops").VaultOp;
type Unshield = Extract<VaultOp, { kind: "unshield" }>;
type Intent = import("../src/lib/stellarPrivate/flow").Intent;

let pass = 0;
const step = async (name: string, f: () => unknown) => { await f(); pass++; console.log("ok", name); };
const hex = (b: Uint8Array) => "0x" + Buffer.from(b).toString("hex");
const hash64 = () => randomBytes(32).toString("hex");

/** A browser's storage. `full`: it refuses to keep anything. */
const memory = (full = false) => {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { if (full) throw new Error("full"); m.set(k, v); } };
};
/** Time that only moves when something waits. */
const clock = () => {
  let t = 1_766_500_000_000;
  return { now: () => t, sleep: async (ms: number) => { t += ms; } };
};
type Said = { code: string; status?: number } | Record<string, unknown> | "lost";
type Ask = { path: string; query: URLSearchParams; body: Record<string, unknown> | null };
/** Gloam's routes: `say` answers each ask. */
const routes = (say: (a: Ask) => Said) => {
  const asks: Ask[] = [];
  const fetcher = (async (u: unknown, init?: RequestInit) => {
    const url = new URL(String(u), "https://gloam.test");
    const a = { path: url.pathname, query: url.searchParams, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null };
    asks.push(a);
    const s = say(a);
    if (s === "lost") throw new TypeError("fetch failed");
    return typeof (s as { code?: unknown }).code === "string"
      ? Response.json({ ok: false, error: { code: s.code, message: "said " + String(s.code) } }, { status: (s as { status?: number }).status ?? 409 })
      : Response.json({ ok: true, ...s });
  }) as typeof fetch;
  return { asks, fetcher };
};

const vault = currentVault("testnet")!;
const cctp = stellarCctp("testnet"), main = stellarCctp("mainnet");
const seed = randomBytes(32);
const keys = openAccount(seed), stranger = openAccount(randomBytes(32));
const base = cctp.chains.find((x) => x.domain === 6)!;
const solana = main.chains.find((x) => x.kind === "svm")!;
const typed = hex(randomBytes(20));
const forward = { low: 52_557n, med: 52_802n, high: 53_036n };
const quiet = () => routes(() => { throw new Error("nothing to ask"); });

/** One cash out across, made by the app's own mover: the exit, and what the relay was sent. */
async function cashOut(o: { say?: (a: Ask) => Said; storage?: ReturnType<typeof memory>; onSend?: (s: ReturnType<typeof memory>) => void } = {}) {
  const storage = o.storage ?? memory();
  const store = await client.exitStore(keys, storage);
  const to = await client.exitTo(cctp, base, ` ${typed} `, quiet());
  const n = outCosts(50_000_000n, 25, forward)!;
  const note = makeNote(n.gross, vault.assets.USDC!);
  const tx = hash64();
  const net = routes((a) => { o.onSend?.(storage); return o.say?.(a) ?? { hash: tx }; });
  const exit = client.makeExit({ keys, to, typed: ` ${typed} `, net: n.net, maxFee: n.maxFee, store, fetcher: net.fetcher });
  assert.throws(() => exit.terms, /Nothing was sent/, "no exit before a note is picked");
  const intents: Intent[] = [];
  const done = makeMove({
    symbol: "USDC", asset: vault.assets.USDC!,
    read: async () => [note],
    run: async (intent) => {
      intents.push(intent);
      // What flow.ts does: proved, then the relay.
      await exit.proved();
      const op: Unshield = { kind: "unshield", asset: note.asset, amount: note.amount, to: (intent as { to: string }).to, nullifiers: [note.nullifier], root: 1n, proof: new Uint8Array(8) } as unknown as Unshield;
      return exit.relay().send(vault, op, new AbortController().signal);
    },
  }, { kind: "cash", amount: n.gross, to: exit.to, feeBps: 25 });
  return { storage, store, exit, note, n, tx, intents, done, asks: net.asks };
}

await step("where it goes is kept, sealed, before the relay is asked, and the terms go with the cash out", async () => {
  let kept = 0;
  const c = await cashOut({ onSend: (s) => { kept = s.m.size; } });
  assert.equal(await c.done, c.tx);
  assert.equal(kept, 1, "kept first");
  const intent = c.intents[0] as { to: string; exit?: true; commitment: bigint };
  assert.equal(intent.exit, true);
  assert.equal(intent.commitment, c.note.commitment);
  assert.equal(intent.to, exitAddress(cctp.exitFactory!, Networks.TESTNET, c.exit.terms));
  const [asked] = c.asks;
  assert.equal(asked!.path, CCTP_PATHS.out);
  assert.equal(asked!.body!.vault, vault.contract);
  assert.deepEqual(parseExit(asked!.body!.exit), c.exit.terms);
  assert.deepEqual(c.exit.terms, { domain: 6, recipient: "0x" + "0".repeat(24) + typed.slice(2), maxFee: 590_000n, hook: c.exit.terms.hook, salt: c.exit.terms.salt });
  const [saved] = await c.store.load();
  assert.equal(saved!.id, intent.to);
  assert.equal(saved!.to, typed);
  assert.equal(saved!.net, String(c.n.net));
  assert.ok(!saved!.done && saved!.burn === null);
  const raw = [...c.storage.m.entries()].flat().join(" ").toLowerCase();
  for (const secret of [typed.slice(2), intent.to.toLowerCase(), c.exit.terms.salt.slice(2)]) assert.ok(!raw.includes(secret), "it is sealed");
  assert.deepEqual(await (await client.exitStore(stranger, c.storage)).load(), [], "another account can't read it");
});

await step("if it can't be kept, nothing is sent", async () => {
  const c = await cashOut({ storage: memory(true) });
  await assert.rejects(c.done);
  assert.equal(c.asks.length, 0);
});

await step("the relay saying no forgets it; an answer that was lost doesn't", async () => {
  const no = await cashOut({ say: () => ({ code: "fee_changed" }) });
  await assert.rejects(no.done, (e) => e instanceof RelayRefused && e.code === "fee_changed");
  assert.deepEqual(await no.store.load(), []);
  for (const say of [() => "lost" as const, () => ({ code: "maybe_sent" }), () => ({ code: "in_flight" })]) {
    const lost = await cashOut({ say });
    await assert.rejects(lost.done, (e) => !(e instanceof RelayRefused));
    assert.equal((await lost.store.load()).length, 1);
  }
});

await step("an address that can't be paid is refused before anything is proved", async () => {
  for (const bad of ["", "0x12", typed + "00", Keypair.random().publicKey(), "0x" + "0".repeat(40), base.usdc.slice(-40)]) await assert.rejects(client.exitTo(cctp, base, bad, quiet()));
  const owner = sol.bytes32ToSolana(hex(randomBytes(32)));
  const ata = await sol.solanaUsdcAta(owner);
  for (const hasAccount of [true, false]) {
    const net = routes(() => ({ owner, ata, hasAccount }));
    const to = await client.exitTo(main, solana, owner, net);
    assert.equal(net.asks[0]!.path, CCTP_PATHS.solanaRecipient);
    assert.equal(to.recipient, sol.solanaToBytes32(ata), "its USDC account, not the wallet");
    assert.equal(to.setup, !hasAccount);
    assert.equal(to.hook.includes(sol.solanaToBytes32(owner).slice(2)), !hasAccount, "Circle opens the account when there is none");
  }
  const other = await sol.solanaUsdcAta(sol.bytes32ToSolana(hex(randomBytes(32))));
  await assert.rejects(client.exitTo(main, solana, owner, routes(() => ({ owner, ata: other, hasAccount: true }))), /didn’t match/);
  await assert.rejects(client.exitTo(main, solana, owner, routes(() => ({ code: "screened", status: 403 }))), /said screened/);
  await assert.rejects(client.exitTo(main, solana, typed, quiet()));
});

await step("a cash out is priced again as it goes, and stops when less would arrive than was shown", async () => {
  const store = await client.exitStore(keys, memory());
  const priced = (fee: typeof forward | null) => routes((a) => {
    assert.equal(a.path + "?" + a.query, CCTP_PATHS.info + "?network=testnet");
    return { on: true, sources: [], destinations: [{ domain: 6, chainId: base.chainId, forward: fee && { low: String(fee.low), med: String(fee.med), high: String(fee.high) } }] };
  });
  const seen = outCosts(50_000_000n, 25, forward)!;
  const plan = (fee: typeof forward | null, value = 50_000_000n) => client.planOut({ keys, dest: base, typed, value, arrives: value === 50_000_000n ? seen.arrives : 0n, feeBps: 25, store, ...priced(fee) });
  assert.deepEqual((await plan(forward)).costs, seen);
  assert.ok((await plan({ ...forward, high: 40_000n })).costs.arrives > seen.arrives, "cheaper is fine");
  // Up a little, the fee the person saw stands; once it wouldn't pay for delivery, nothing goes.
  assert.deepEqual((await plan({ low: 57_000n, med: 58_000n, high: 63_036n })).costs, seen);
  await assert.rejects(plan({ low: 57_000n, med: 59_001n, high: 63_036n }), /just went up/);
  await assert.rejects(plan(null), /isn’t available/);
  await assert.rejects(plan(forward, 500_000n), /less than the transfer fee/);
  assert.deepEqual(await store.load(), [], "nothing is kept until it is proved");
});

await step("sending on is asked again until it is done, and a clear no stops it with the record kept", async () => {
  const c = await cashOut();
  await c.done;
  const burn = hash64(), later: Said[] = [{ code: "nothing_there" }, "lost", { code: "in_flight" }, { code: "maybe_sent" }, { burn }];
  const net = routes(() => later.shift()!);
  assert.equal(await client.sendOn(keys, c.exit.terms, c.store, { ...clock(), ...net }), burn);
  assert.equal(net.asks.length, 5);
  for (const a of net.asks) assert.deepEqual(a, { path: CCTP_PATHS.send, query: a.query, body: { network: "testnet", exit: encodeExit(c.exit.terms) } });
  assert.deepEqual((await c.store.load()).map((s) => [s.burn, s.done]), [[burn, false]], "sent on isn’t arrived");
  assert.deepEqual((await client.onTheirWay(keys, c.store)).map((x) => [x.saved.burn, x.dest.name]), [[burn, base.name]]);

  const d = await cashOut();
  await d.done;
  const closed = routes(() => ({ code: "circle_closed", status: 503 }));
  await assert.rejects(client.sendOn(keys, d.exit.terms, d.store, { ...clock(), ...closed }), (e) => e instanceof client.CctpRefused && e.code === "circle_closed");
  assert.equal(closed.asks.length, 1);
  assert.equal((await d.store.load())[0]!.burn, null);
  const never = routes(() => ({ code: "in_flight" }));
  await assert.rejects(client.sendOn(keys, d.exit.terms, d.store, { ...clock(), ...never }), (e) => e instanceof client.CctpRefused && e.code === "in_flight");
  assert.ok(never.asks.length > 20 && never.asks.length < 80);
  // Paid, and empty for a while: someone sent it on already. It says so, and never that it arrived.
  assert.equal(await client.sendOn(keys, d.exit.terms, d.store, { ...clock(), ...routes(() => ({ code: "nothing_there" })) }), null);
  assert.equal((await d.store.load())[0]!.done, false);
  await assert.rejects(client.sendOn(keys, d.exit.terms, d.store, { ...clock(), ...routes(() => ({ burn: "soon" })) }), /didn’t answer/);
});

await step("arrived is only Circle's word", async () => {
  const c = await cashOut();
  await c.done;
  const burn = hash64(), mint = "0x" + hash64();
  await client.sendOn(keys, c.exit.terms, c.store, { ...clock(), ...routes(() => ({ burn })) });
  const slow = await client.followOut(keys, burn, c.exit.id, c.store, { ...clock(), ...routes(() => ({ status: "signed", failed: false, mint: null })) });
  assert.equal(slow.status, "signed");
  assert.equal((await c.store.load())[0]!.done, false, "signed isn’t arrived");
  const failed = await client.followOut(keys, burn, c.exit.id, c.store, { ...clock(), ...routes(() => ({ status: "signed", failed: true, mint: null })) });
  assert.ok(failed.failed && failed.status === "signed");
  const gone: (string | null)[] = [];
  const there = await client.carryOut(keys, c.exit.terms, await client.exitStore(keys, memory()), (b) => gone.push(b), { ...clock(), ...routes((a) => (a.path === CCTP_PATHS.send ? { burn } : { status: "delivered", mint })) });
  assert.deepEqual([there, gone], [{ burn, delivered: true }, [burn]]);
  const swept = await client.carryOut(keys, c.exit.terms, c.store, (b) => gone.push(b), { ...clock(), ...routes(() => ({ code: "nothing_there" })) });
  assert.deepEqual([swept, gone], [{ burn: null, delivered: false }, [burn, null]], "gone, and never said to have arrived");
  const says: Said[] = [{ status: "pending" }, "lost", { code: "no_transfer", status: 404 }, { status: "signed", mint: null }, { status: "delivered", mint }];
  const net = routes(() => says.shift()!);
  assert.deepEqual(await client.followOut(keys, burn, c.exit.id, c.store, { ...clock(), ...net }), { status: "delivered", failed: false, mint });
  assert.equal(net.asks[0]!.query.get("tx"), burn);
  assert.equal(net.asks[0]!.query.get("domain"), "27");
  assert.equal((await c.store.load())[0]!.done, true);
  assert.deepEqual(await client.onTheirWay(keys, c.store), []);
});

await step("money still at an exit is found again: from this browser, from Gloam, or from what the person says", async () => {
  const c = await cashOut();
  await c.done;
  const { terms, id } = c.exit;
  const row = { ledger: 7, nullifier: c.note.nullifier, exit: id, net: c.n.net };
  const chain = (amount = c.n.net) => ({ rows: async () => [row], balances: async () => new Map([[id, amount]]) });
  const whole = [{ exit: id, amount: c.n.net, nullifier: c.note.nullifier, terms, dest: base, to: typed }];
  // The same browser: nothing is asked.
  assert.deepEqual(await client.openExits(keys, c.store, { chain: chain(), ...quiet() }), whole);
  // Another device with the same account: the keys are derived again, the terms come from Gloam.
  const again = openAccount(seed), blank = await client.exitStore(again, memory());
  const knows = routes(() => ({ exit: encodeExit(terms), burn: null }));
  assert.deepEqual(await client.openExits(again, blank, { chain: chain(), ...knows }), whole);
  assert.deepEqual(knows.asks[0]!.body, { network: "testnet", address: id });
  // Terms that aren't this exit's are never used, whoever says them.
  for (const lie of [{ ...terms, recipient: "0x" + "0".repeat(24) + "11".repeat(20) }, { ...terms, maxFee: terms.maxFee + 10_000n }, { ...terms, salt: hex(randomBytes(32)) }])
    assert.equal((await client.openExits(again, blank, { chain: chain(), ...routes(() => ({ exit: encodeExit(lie) })) }))[0]!.terms, null);
  // Nobody knows: it is still shown, and where it was going finds it.
  const [lost] = await client.openExits(again, blank, { chain: chain(), ...routes(() => ({ code: "unknown_exit", status: 404 })) });
  assert.deepEqual({ ...lost }, { exit: id, amount: c.n.net, nullifier: c.note.nullifier, terms: null, dest: null, to: null });
  assert.deepEqual(await client.findLost(again, lost!, { dest: base, typed }), terms);
  // Another account can't claim it, even knowing all of that.
  assert.equal((await client.openExits(stranger, await client.exitStore(stranger, memory()), { chain: chain(), ...knows }))[0]!.terms, null);
  // Sent on, or only dust left: nothing to show.
  for (const left of [0n, 7n, terms.maxFee]) assert.deepEqual(await client.openExits(keys, c.store, { chain: chain(left), ...quiet() }), []);
});

const wallet = Keypair.random().publicKey();
const pending = { domain: 6, chainId: base.chainId, tx: "0x" + hash64(), amount: "2000000", to: wallet, at: 1_766_500_000_000 };

await step("a burn on its way in is kept until it is dropped, and a damaged list is empty", () => {
  const s = memory();
  client.keepPendingIn("testnet", pending, s);
  client.keepPendingIn("testnet", pending, s);
  client.keepPendingIn("testnet", { ...pending, tx: "0x" + hash64() }, s);
  assert.equal(client.pendingIns("testnet", s).length, 2);
  assert.deepEqual(client.pendingIns("mainnet", s), []);
  client.dropPendingIn("testnet", pending.tx, s);
  assert.ok(client.pendingIns("testnet", s).every((p) => p.tx !== pending.tx));
  for (const bad of ["{", "{}", "[null]", JSON.stringify([{ ...pending, to: "0x1" }]), JSON.stringify([{ ...pending, amount: "-1" }]), JSON.stringify([{ ...pending, tx: "x" }])]) {
    s.m.set([...s.m.keys()][0]!, bad);
    assert.deepEqual(client.pendingIns("testnet", s), []);
  }
  client.keepPendingIn("testnet", pending, memory(true));
  assert.deepEqual(client.pendingIns("testnet", null), []);
});

await step("a burn is carried in: Circle signs, the relay delivers, and what landed is the relay's word", async () => {
  const hash = hash64(), steps: number[] = [];
  const looks: Said[] = [{ status: "pending" }, { code: "circle_unavailable", status: 502 }, "lost", { status: "signed", to: wallet, amount: "20000000" }];
  const takes: Said[] = [{ code: "cctp_expired" }, { code: "pending" }, { code: "in_flight" }, { hash, amount: "20000000", to: wallet }];
  const net = routes((a) => (a.path === CCTP_PATHS.message ? looks : takes).shift()!);
  assert.deepEqual(await client.deliverIn("testnet", pending, base, (n) => steps.push(n), { ...clock(), ...net }), { amount: 20_000_000n, to: wallet, hash });
  assert.deepEqual(steps, [0, 1]);
  assert.deepEqual(net.asks.at(-1)!.body, { network: "testnet", domain: 6, tx: pending.tx });
  assert.ok(looks.length === 0 && takes.length === 0);
});

await step("a wait that ends says it is still on its way, and a no is said as it is", async () => {
  const run = (say: (a: Ask) => Said) => client.deliverIn("testnet", pending, base, () => {}, { ...clock(), ...routes(say) });
  await assert.rejects(run(() => ({ status: "pending" })), (e) => e instanceof client.CctpRefused && e.code === "pending" && /still on its way/.test(e.message));
  await assert.rejects(run((a) => (a.path === CCTP_PATHS.message ? { status: "signed" } : "lost")), /still on its way/);
  await assert.rejects(run((a) => (a.path === CCTP_PATHS.message ? { status: "signed" } : { code: "no_trustline", status: 422 })), /said no_trustline/);
  await assert.rejects(run(() => ({ code: "no_transfer", status: 404 })), /said no_transfer/);
  for (const bad of [{}, { amount: "0", to: wallet }, { amount: 5, to: wallet }, { amount: "-5", to: wallet }]) await assert.rejects(run((a) => (a.path === CCTP_PATHS.message ? { status: "signed" } : bad)));
});

await step("a transaction someone typed in is never called sent before Circle has it", async () => {
  const pasted = { ...pending, pasted: true }, said: [number, boolean][] = [];
  const looks: Said[] = [{ status: "pending", unseen: true }, "lost", { status: "pending" }, { status: "signed" }];
  const net = routes((a) => (a.path === CCTP_PATHS.message ? looks.shift()! : { hash: null, amount: "20000000", to: wallet }));
  assert.equal((await client.deliverIn("testnet", pasted, base, (n, seen) => said.push([n, seen]), { ...clock(), ...net })).amount, 20_000_000n);
  assert.deepEqual(said, [[0, false], [0, true], [1, true]]);
  // One that never turns up, or can't be looked up: said within two minutes, and never as on its way.
  for (const say of [{ status: "pending", unseen: true }, "lost"] as Said[]) {
    const c = clock(), at = c.now(), steps: boolean[] = [];
    await assert.rejects(client.deliverIn("testnet", pasted, base, (_n, seen) => steps.push(seen), { ...c, ...routes(() => say) }),
      (e) => e instanceof client.CctpRefused && !/on its way/.test(e.message) && (say === "lost" || /No USDC transfer to Stellar/.test(e.message)));
    assert.ok(c.now() - at < 120_000 && !steps.includes(true));
  }
  await assert.rejects(client.deliverIn("testnet", pasted, base, () => {}, { ...clock(), ...routes(() => ({ code: "no_transfer", status: 404 })) }), /said no_transfer/);
});

console.log(`\n${pass} passed`);
