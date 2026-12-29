/**
 * Self-test: what the recovery backup carries for Stellar, and saved addresses (lib/recovery,
 * lib/stellarPrivate/linkBackup, lib/ownerCodes, lib/savedAddresses), against a stand-in
 * /api/recovery and an in-memory browser. Nothing leaves the process.
 *
 *  - signing in opens the same private account again, so the account itself is in no backup.
 *  - a claim link that may still hold money is in it from before its payment goes out, Stellar closed
 *    or open, and leaves once used or removed. A restored browser can take the money back, and a
 *    payment another device made into the same link is found before this one pays or drops it.
 *  - a Gloam wallet's backup code is in it, Starknet's and Solana's too, under a passkey or a wallet's
 *    version 2 signature, never under a version 1 key.
 *  - a code another device made for the same account stays in the backup beside this browser's own,
 *    and a move to a passkey backup brings both.
 *  - saved addresses come back, but never one removed here.
 *  - a backup without any of it is as it was, and a copy another device saved with more in it is
 *    read without this browser and that one saving over each other.
 *  - the phone hand-off still carries only what every phone build reads.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-stellar-backup.mts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { localStorage } from "./browser-shim.mjs";
import { Keypair } from "@stellar/stellar-sdk/base";

const win = globalThis.window as unknown as Record<string, unknown>;
win.setTimeout = setTimeout;
win.clearTimeout = clearTimeout;

const backups = new Map<string, { c: string; n: number; t: number }>();
let puts = 0;
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  assert.ok(String(url).startsWith("/api/recovery"), "only the stand-in is asked: " + url);
  if ((init?.method ?? "GET") === "GET") {
    const b = backups.get(new URL(String(url), "https://gloam.trade").searchParams.get("id")!);
    return b ? Response.json({ data: b }) : Response.json({ error: { message: "none" } }, { status: 404 });
  }
  const body = JSON.parse(String(init!.body)) as { id: string; c: string; n: number };
  if (init!.method === "DELETE") return backups.delete(body.id), Response.json({ ok: true });
  if ((backups.get(body.id)?.n ?? 0) >= body.n) return Response.json({ error: { message: "newer" } }, { status: 409 });
  const t = Date.now();
  backups.set(body.id, { c: body.c, n: body.n, t });
  puts++;
  return Response.json({ data: { n: body.n, t } });
}) as typeof fetch;

const { carriesCodes, connectRecovery, backupNow, pullBackup, turnOffRecovery, keysFromSecret } = await import("../src/lib/recovery");
const { linksStore, stellarLinksForBackup } = await import("../src/lib/stellarPrivate/linkBackup");
const { sentLinksStore, secretOf } = await import("../src/lib/stellarPrivate/sentLinks");
const { newLink, payLink, linkAccount, standing, withFound } = await import("../src/lib/stellarPrivate/claim");
const { STELLAR_CODES } = await import("../src/lib/stellarPrivate/gloamCodes");
const { keptStarknetCode, starknetCodeRootFor } = await import("../src/lib/starknetPrivacy/gloamCodes");
const { keepCodeSecret, keptCodeSecret } = await import("../src/lib/solanaRings/gloamCodes");
const { seedFromGloamRoot, seedFromWalletSignature } = await import("../src/lib/stellarPrivate/account");
const { openAccount } = await import("../src/lib/stellarPrivate/keys");
const { TEST_VAULT: vault } = await import("../src/lib/stellarPrivate/deployment");
const { savedAddresses, MAX_SAVED } = await import("../src/lib/savedAddresses");
const A = await import("../src/lib/addPhoneProtocol");
const { book } = await import("./stellar-book");

let pass = 0;
const step = async (name: string, f: () => unknown) => { await f(); pass++; console.log("ok", name); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const asset = vault.assets.USDC!;
const seed = new Uint8Array(randomBytes(32));
const ada = openAccount(seed, vault);
const bobTag = openAccount(new Uint8Array(randomBytes(32)), vault).tag;
const G = () => Keypair.random().publicKey();

/* The backup as the server holds it, opened with its key. */
type Link = import("../src/lib/stellarPrivate/linkBackup").CarriedLink;
type Held = { notes: { id: string }[]; addresses?: unknown[]; stellar?: { links?: Link[]; codes?: unknown[] }; starknet?: { codes?: unknown[] }; solana?: unknown[]; spareCodes?: unknown[]; moved?: unknown };
type Keys = Awaited<ReturnType<typeof keysFromSecret>>;
const raw = (keys: Keys) => crypto.subtle.importKey("raw", Buffer.from(keys.key, "base64"), "AES-GCM", false, ["encrypt", "decrypt"]);
const aad = (keys: Keys) => new TextEncoder().encode(keys.id);
async function held(keys: Keys): Promise<Held> {
  const b = Buffer.from(backups.get(keys.id)!.c, "base64");
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.subarray(0, 12), additionalData: aad(keys) }, await raw(keys), b.subarray(12))));
}
/** Another device saves on top. */
async function elsewhere(keys: Keys, change: (p: Held) => object) {
  const iv = randomBytes(12), p = change(await held(keys));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(keys) }, await raw(keys), new TextEncoder().encode(JSON.stringify(p)));
  backups.set(keys.id, { c: Buffer.concat([iv, Buffer.from(ct)]).toString("base64"), n: backups.get(keys.id)!.n + 1, t: Date.now() });
}
/** This browser is lost and another signs in: nothing of Stellar's, the codes' or the addresses' is left. */
const lose = () => {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i)!;
    if (/stellar|starknet|solana-codes|spare-codes|saved-addresses|gloam\.recovery/.test(k)) localStorage.removeItem(k);
  }
};

const passkey = await keysFromSecret("passkey", crypto.getRandomValues(new Uint8Array(32)));
const pay = (ok = true) => async (_tag: string, _amount: bigint, proved: (m: never) => Promise<void>) => {
  await proved({ payment: 5n, nullifiers: [6n] } as never);
  if (!ok) throw new Error("no answer");
};

await step("signing in opens the same private account, so it needs no backup", () => {
  const signature = new Uint8Array(65).fill(7), root = new Uint8Array(32).fill(9);
  for (const make of [() => seedFromWalletSignature(signature, 0), () => seedFromGloamRoot(root, "passkey", 0), () => seedFromGloamRoot(root.slice(0, 16), "code", 0)])
    assert.equal(openAccount(make(), vault).tag, openAccount(make(), vault).tag);
});

await step("with nothing of Stellar's, the backup is as it was", async () => {
  await connectRecovery(passkey, null);
  const p = await held(passkey);
  assert.deepEqual(Object.keys(p).sort(), ["links", "notes", "payroll", "receive", "savedAt", "solana", "v"]);
});

const b = book(vault, asset);
const money = b.add(ada, G(), 50_0000000n);
await step("a link is in the backup from before its payment goes out, and until it is used", async () => {
  const store = await linksStore(ada);
  const link = await newLink(vault, { amount: 5_0000000n, name: "Tunde" });
  let before = 0;
  await payLink(store, link, vault, async (tag, amount, proved) => {
    before = (await stellarLinksForBackup()).length;
    await pay()(tag, amount, proved);
    assert.equal((await stellarLinksForBackup()).length, 1, "there by the time the payment goes out");
  });
  assert.equal(before, 0, "nothing in it yet, so nothing to carry");
  await backupNow();
  const [c] = (await held(passkey)).stellar!.links!;
  assert.deepEqual([c.link.secret, c.link.state, c.link.name, c.vault], [link.secret, "paid", "Tunde", vault.contract]);
  assert.ok(![...Array(localStorage.length).keys()].some((i) => localStorage.getItem(localStorage.key(i)!)!.includes(link.secret)), "sealed in this browser");
  await store.edit(link.id, (x) => ({ ...x, state: "used" }));
  await backupNow();
  assert.equal((await held(passkey)).stellar, undefined, "a used one leaves");
  assert.equal((await store.load()).length, 1, "and stays in the list");

  // One that never went out, removed by hand, and one whose sending failed outright.
  const gone = await newLink(vault, { amount: 1n, name: "" });
  await store.save(gone);
  await store.remove(gone.id);
  await assert.rejects(payLink(store, await newLink(vault, { amount: 1n, name: "" }), vault, async () => { throw new Error("no"); }));
  assert.equal((await (await linksStore(ada)).load()).length, 1, "neither comes back");
  assert.equal((await stellarLinksForBackup()).length, 0);
});

await step("a lost browser: signing in elsewhere, the money in an unclaimed link can be taken back", async () => {
  const link = await newLink(vault, { amount: 12_0000000n, name: "Ada's friend" });
  const { payment } = b.pay(ada, money, 12_0000000n, linkAccount(secretOf(link), vault).tag);
  await payLink(await linksStore(ada), link, vault, async (_t, _a, proved) => proved({ payment: payment.commitment, nullifiers: [money.nullifier] } as never));
  await savedAddresses()!.save("stellar-private", bobTag, "Bob");
  await backupNow();
  lose();
  assert.equal((await (await sentLinksStore(ada)).load()).length, 0);
  await connectRecovery(passkey, null, { mustExist: true });
  // The same person's account again, opened from the same seed.
  const back = (await (await linksStore(openAccount(seed, vault))).load())[0]!;
  assert.deepEqual([back.id, back.secret, back.name], [link.id, link.secret, "Ada's friend"]);
  assert.equal(standing(back, vault, b.history, Date.now()).at, "waiting");
  assert.equal(linkAccount(secretOf(back), vault).replay(b.history).incoming[0]!.amount, 12_0000000n, "it opens what the link holds");
  assert.deepEqual((await savedAddresses()!.load()).map((a) => [a.name, a.to]), [["Bob", bobTag]]);
  const other = openAccount(new Uint8Array(randomBytes(32)), vault);
  assert.equal((await (await linksStore(other)).load()).length, 0, "another private account in this browser doesn't get it");
});

await step("a link finished on another device is never paid again from this one", async () => {
  const c = book(vault, asset);
  const from = c.add(ada, G(), 9_0000000n);
  const store = await linksStore(ada);
  const link = await newLink(vault, { amount: 2_0000000n, name: "" });
  // Here: one payment that never landed. There: a second one, which did.
  await store.save({ ...link, tries: [{ payment: "77", nullifiers: ["78"], at: 1 }] });
  assert.equal(standing((await store.load())[0]!, vault, c.history, Date.now()).at, "not paid");
  const { payment } = c.pay(ada, from, 2_0000000n, linkAccount(secretOf(link), vault).tag);
  const mine = (await store.load()).find((l) => l.id === link.id)!;
  const found = await withFound(mine, vault, c.history);
  assert.equal(standing(found, vault, c.history, Date.now()).at, "waiting", "the vault says so, whatever this browser knew");
  assert.equal(await withFound(found, vault, c.history), found);
  // And the backup brings the payment along by itself.
  await backupNow();
  await elsewhere(passkey, (p) => ({ ...p, stellar: { ...p.stellar, links: p.stellar!.links!.map((l) => (l.link.id === link.id ? { ...l, link: { ...l.link, tries: [...l.link.tries, { payment: String(payment.commitment), nullifiers: [], at: 2 }] } } : l)) } }));
  await pullBackup({ force: true });
  assert.equal((await (await linksStore(ada)).load()).find((l) => l.id === link.id)!.tries.length, 2);
  await (await linksStore(ada)).remove(link.id);
});

await step("a backup code is carried by a passkey's backup and a wallet's, never under a version 1 key", async () => {
  const owner = "0x" + "ab".repeat(20), secret = new Uint8Array(randomBytes(16));
  await STELLAR_CODES.rootFor(owner, secret);
  await backupNow();
  const code = Buffer.from(secret).toString("hex");
  assert.deepEqual((await held(passkey)).stellar!.codes, [{ owner, secret: code }]);
  lose();
  await connectRecovery(passkey, null, { mustExist: true });
  assert.deepEqual(await STELLAR_CODES.kept(owner), secret);
  // Never over one kept here.
  await elsewhere(passkey, (p) => ({ ...p, stellar: { ...p.stellar, codes: [{ owner, secret: "00".repeat(16) }, { owner: "x", secret: 5 }, null] } }));
  await pullBackup({ force: true });
  assert.deepEqual(await STELLAR_CODES.kept(owner), secret);
  await turnOffRecovery({ deleteBackup: true });
  const wallet = await keysFromSecret("wallet", crypto.getRandomValues(new Uint8Array(65)));
  await connectRecovery({ ...wallet, wallet: 2 } as never, null);
  const p = await held(wallet);
  assert.deepEqual(p.stellar!.codes, [{ owner, secret: code }], "an email sign-in's backup brings the account back too");
  assert.equal(p.stellar!.links!.length, 1);
  assert.deepEqual([carriesCodes(passkey), carriesCodes({ source: "wallet", wallet: "0x1" }), carriesCodes({ source: "wallet" })], [true, true, false], "a version 1 key is tied to no site, so it carries none");
  await turnOffRecovery({ deleteBackup: true });
  await connectRecovery(passkey, null);
});

await step("Starknet's backup code comes back the same way", async () => {
  const owner = "0x" + "cd".repeat(20), secret = new Uint8Array(randomBytes(16)), code = Buffer.from(secret).toString("hex");
  assert.equal((await held(passkey)).starknet, undefined, "nothing of Starknet's, nothing in the backup");
  await starknetCodeRootFor(owner, secret);
  await backupNow();
  assert.deepEqual((await held(passkey)).starknet, { codes: [{ owner, secret: code }] });
  assert.ok(![...Array(localStorage.length).keys()].some((i) => localStorage.getItem(localStorage.key(i)!)!.includes(code)), "sealed in this browser");
  lose();
  assert.equal(await keptStarknetCode(owner), null);
  await connectRecovery(passkey, null, { mustExist: true });
  assert.deepEqual(await keptStarknetCode(owner), secret, "signing in elsewhere opens the account with nothing to type");
  // Never over one kept here, and junk is left out.
  await elsewhere(passkey, (p) => ({ ...p, starknet: { codes: [{ owner, secret: "00".repeat(16) }, { owner: "x", secret: 5 }, null] } }));
  await pullBackup({ force: true });
  assert.deepEqual(await keptStarknetCode(owner), secret);
  // A copy an older page saved, without the code: this browser puts it back.
  await elsewhere(passkey, ({ starknet: _gone, ...p }) => p);
  await pullBackup({ force: true });
  await backupNow();
  assert.deepEqual((await held(passkey)).starknet!.codes, [{ owner, secret: code }]);
  await turnOffRecovery({ deleteBackup: true });
  const wallet = await keysFromSecret("wallet", crypto.getRandomValues(new Uint8Array(65)));
  await connectRecovery({ ...wallet, wallet: 2 } as never, null);
  assert.deepEqual((await held(wallet)).starknet, { codes: [{ owner, secret: code }] });
  lose();
  await connectRecovery({ ...wallet, wallet: 2 } as never, null, { mustExist: true });
  assert.deepEqual(await keptStarknetCode(owner), secret, "signing in with an email elsewhere opens it with nothing to type");
  await turnOffRecovery({ deleteBackup: true });
  await connectRecovery(passkey, null);
});

await step("two devices with a code each for one account: neither ever leaves the backup, and they don't save over each other", async () => {
  const sol = "7".repeat(43), evm = "0x" + "ef".repeat(20);
  const mine = new Uint8Array(randomBytes(16)), theirs = "11".repeat(16), hex = Buffer.from(mine).toString("hex");
  const wallet = { ...(await keysFromSecret("wallet", crypto.getRandomValues(new Uint8Array(65)))), wallet: 2 } as never as Keys;
  await turnOffRecovery({ deleteBackup: false });
  lose();
  await connectRecovery(wallet, null);
  assert.ok(!("solana" in (await held(wallet))) && !("spareCodes" in (await held(wallet))), "nothing to carry, nothing added");
  // A phone files one while this browser keeps another it has not saved yet.
  await elsewhere(wallet, (p) => ({ ...p, solana: [{ owner: sol, secret: theirs }], starknet: { codes: [{ owner: evm, secret: theirs }] } }));
  await keepCodeSecret(sol, mine);
  await starknetCodeRootFor(evm, mine);
  await backupNow();
  const both = await held(wallet);
  assert.deepEqual([both.solana, both.starknet], [[{ owner: sol, secret: hex }], { codes: [{ owner: evm, secret: hex }] }], "this browser opens with its own");
  const spares = [{ chain: "solana", owner: sol, secret: theirs }, { chain: "starknet", owner: evm, secret: theirs }];
  assert.deepEqual(both.spareCodes, spares);
  assert.ok(![...Array(localStorage.length).keys()].some((i) => localStorage.getItem(localStorage.key(i)!)!.includes(theirs)), "sealed in this browser");

  // The other device's own copy has them the other way round: everything is there, so nothing is saved back.
  await elsewhere(wallet, (p) => ({ ...p, solana: [{ owner: sol, secret: theirs }], starknet: { codes: [{ owner: evm, secret: theirs }] }, spareCodes: [{ chain: "solana", owner: sol, secret: hex }, { chain: "starknet", owner: evm, secret: hex }, { chain: "x", owner: sol, secret: hex }, { chain: "solana", owner: "0", secret: 1 }, null] }));
  const n = puts;
  await pullBackup({ force: true });
  await sleep(2700);
  assert.equal(puts, n, "no saving over each other");
  assert.deepEqual(Buffer.from((await keptCodeSecret(sol))!).toString("hex"), hex, "never over the one kept here");

  // Moving to a passkey backup brings both before the wallet's is emptied.
  const own = await keysFromSecret("passkey", crypto.getRandomValues(new Uint8Array(32)));
  await connectRecovery(own, null);
  for (let i = 0; i < 40 && !(await held(wallet)).moved; i++) { await backupNow(); await sleep(50); }
  assert.ok((await held(wallet)).moved && !JSON.stringify(await held(wallet)).includes(theirs));
  const after = await held(own);
  assert.deepEqual([after.solana, after.spareCodes], [[{ owner: sol, secret: hex }], spares]);
  // And a browser that signs in fresh takes them all.
  lose();
  await connectRecovery(own, null, { mustExist: true });
  await backupNow();
  assert.deepEqual((await held(own)).spareCodes, spares);
  await turnOffRecovery({ deleteBackup: true });
  lose();
  await connectRecovery(passkey, null);
});

await step("saved addresses: a restore adds, never brings back a removed one, and numbers a name used twice", async () => {
  const list = savedAddresses()!;
  const g1 = G(), g2 = G();
  await list.save("stellar", g1, "Desk");
  await backupNow();
  const was = await held(passkey);
  await list.remove((await list.load()).find((a) => a.to === g1)!);
  await elsewhere(passkey, () => ({ ...was, addresses: [...was.addresses!, { id: `stellar:${g2}`, kind: "stellar", to: g2, name: "Bob", createdAt: Date.now() }, { id: "stellar:x", kind: "stellar", to: "x", name: "Bad", createdAt: 1 }] }));
  await pullBackup({ force: true });
  assert.deepEqual((await list.load()).map((a) => [a.name, a.to]).sort(), [["Bob", bobTag], ["Bob", g2]].sort(), "each kind has its own names");
  await elsewhere(passkey, (p) => ({ ...p, addresses: [{ id: `stellar:${g1}`, kind: "stellar", to: g1, name: "Bob", createdAt: Date.now() + 1000 }] }));
  await pullBackup({ force: true });
  assert.deepEqual((await list.load()).filter((a) => a.kind === "stellar").map((a) => a.name).sort(), ["Bob", "Bob 2"], "saved again since, so it comes");
  for (let i = (await list.load()).length; i < MAX_SAVED; i++) await list.save("stellar", G(), `n${i}`);
  await elsewhere(passkey, (p) => ({ ...p, addresses: [{ id: `stellar:${G()}`, kind: "stellar", to: g1, name: "Over", createdAt: 1 }] }));
  await pullBackup({ force: true });
  assert.equal((await list.load()).length, MAX_SAVED);
});

await step("two browsers with different lists settle: a pull never starts a save war", async () => {
  await sleep(2_700); // past the 2.5 s a change waits before it is saved
  await backupNow();
  const p = await held(passkey);
  const extra = { ...p.stellar!.links![0]!, link: { ...p.stellar!.links![0]!.link, id: "beef" } };
  await elsewhere(passkey, () => ({ ...p, addresses: [], stellar: { ...p.stellar, links: [...p.stellar!.links!, { ...extra, id: `${extra.vault}:${extra.account}:beef` }, { id: "junk" }] } }));
  await pullBackup({ force: true });
  assert.equal((await stellarLinksForBackup()).length, 2, "the other browser's link is here too");
  const n = puts;
  await sleep(2_700);
  assert.equal(puts, n, "nothing to save back");
});

await step("saved addresses never crowd out a balance", async () => {
  const { setAllNotes, getAllNotes } = await import("../src/lib/noteVault");
  setAllNotes([...getAllNotes(), { id: "big", secret: "0x11", status: "open", pad: "x".repeat(290_000) } as never]);
  await backupNow();
  const p = await held(passkey);
  assert.ok(p.notes.some((x) => x.id === "big") && p.stellar!.links!.length === 2);
  assert.equal(p.addresses, undefined);
});

await step("the phone hand-off is unchanged: a chain a phone doesn't know would make it refuse the whole wallet", () => {
  const h = { v: 1 as const, owner: "0x" + "1".repeat(40), source: "passkey" as const, id: "1".repeat(64), write: "2".repeat(64), key: Buffer.alloc(32).toString("base64"), receive: null, at: Date.now() };
  const key = new Uint8Array(32).fill(3), pub = "4".repeat(64), iv = new Uint8Array(12);
  const open = (x: object) => A.openHandoff(key, h.owner, A.sealHandoff(key, pub, { ...h, ...x } as never, iv));
  assert.ok(open({ chains: [{ chain: "starknet", seed: "5".repeat(64) }] }));
  assert.throws(() => open({ chains: [{ chain: "stellar", seed: "5".repeat(64) }] }), /Invalid handoff/);
  assert.ok(open({ stellar: "5".repeat(64) }), "a field of its own would pass every build, when a phone reads one");
});

console.log(`stellar backup: ${pass} passed`);
process.exit(0);
