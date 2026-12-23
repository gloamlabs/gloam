/**
 * Self-test: claim links on Stellar (lib/stellarPrivate/claimLink, claim, sentLinks, claimKeep,
 * components/app/StellarLinks, StellarClaimLanding). No request leaves the process.
 *
 *  - the link: what it carries, that a cut or changed one is refused, that no other reader takes it
 *    and it takes nobody else's, and that a lock opens only with its phrase.
 *  - its account comes from the link alone, apart from every account seed, and differs by network.
 *  - paying it: written down before anything goes out, shown as paid only once it is, and what a
 *    closed tab comes back to.
 *  - claiming and taking back, against a vault history built by hand: who holds the money after.
 *  - this tab keeps an opened link, and nothing about a link is sent anywhere.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-stellar-claim-links.mts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Keypair } from "@stellar/stellar-sdk/base";

const asked: string[] = [];
globalThis.fetch = async (u) => { asked.push(String(u)); throw new Error("a request left the process: " + String(u)); };
const env = process.env as Record<string, string | undefined>;
env.NEXT_PUBLIC_STELLAR_TESTNET = "1";
env.NEXT_PUBLIC_STELLAR_APP_TESTNET = "1";

const L = await import("../src/lib/stellarPrivate/claimLink");
const C = await import("../src/lib/stellarPrivate/claim");
const S = await import("../src/lib/stellarPrivate/sentLinks");
const K = await import("../src/lib/stellarPrivate/claimKeep");
const A = await import("../src/lib/stellarPrivate/activity");
const T = await import("../src/lib/stellarPrivate/recordTimes");
const { stellarLinkKind } = await import("../src/lib/stellarPrivate/links");
const { openAccount } = await import("../src/lib/stellarPrivate/keys");
const { RelayRefused } = await import("../src/lib/stellarPrivate/relayClient");
const F = await import("../src/lib/stellarPrivate/flow");
const { TEST_VAULT: vault } = await import("../src/lib/stellarPrivate/deployment");
const { base58, isStarknetClaimHash, unbase58 } = await import("../src/lib/starknetPrivacy/claimLink");
const { solanaLinkKind } = await import("../src/lib/solanaRings/claimLink");
const { vaultActionFromUrl } = await import("../src/lib/vaultHub");
const { STELLAR_VAULT_ACTIONS } = await import("../src/lib/stellarPrivate/vaultActions");
const { analyticsUrl } = await import("../src/lib/analyticsClean");
const { StellarClaimLanding } = await import("../src/components/app/StellarClaimLanding");
const UI = await import("../src/components/app/StellarActivity");
const { book } = await import("./stellar-book");

let pass = 0;
const step = async (name: string, f: () => unknown) => { await f(); pass++; console.log("ok", name); };
const asset = vault.assets.USDC!;
const account = () => openAccount(new Uint8Array(randomBytes(32)), vault);
const G = () => Keypair.random().publicKey();
const src = (p: string) => readFileSync(new URL("../src/" + p, import.meta.url), "utf8");
const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
};
const amount = 12_3456789n;
const secret = L.newClaimSecret();
const body = L.claimBody(vault, amount, secret);

await step("a link carries its amount, network, vault and secret, in the fragment", () => {
  const url = new URL(L.claimUrl(body));
  assert.equal(url.href, `https://www.gloam.trade/c#xlm=${body}`);
  assert.equal(url.pathname + url.search, "/c", "nothing of it is in what a server gets");
  const read = L.linkFromHash(url.hash)!;
  assert.deepEqual(read, { body, claim: { network: "testnet", vault: L.vaultId(vault), amount, secret } });
  assert.equal(unbase58(body)!.length, 35);
  assert.ok(L.claimUrl(body).length < 90, "short enough to send in a message");
  assert.equal(L.linkFromHash(new URL(L.appClaimPath(body), "https://x").hash)!.body, body);
  assert.throws(() => L.claimBody(vault, 0n, secret));
  assert.throws(() => L.claimBody(vault, 1n << 64n, secret));
});

await step("a cut, changed or unknown link is refused", () => {
  for (let i = 0; i < body.length; i++) {
    const other = body[i] === "z" ? "y" : "z";
    assert.equal(L.readClaimBody(body.slice(0, i) + other + body.slice(i + 1)), null, "changed at " + i);
  }
  for (const n of [1, 2, 8]) assert.equal(L.readClaimBody(body.slice(0, -n)), null);
  const bytes = unbase58(body)!;
  for (const [at, v] of [[0, 3], [1, 2], [2, 1]] as const) {
    const b = bytes.slice();
    b[at] = v;
    assert.equal(L.readClaimBody(base58(b)), null);
  }
  assert.equal(L.linkFromHash("#xlm="), null);
});

await step("no other reader takes it, and it takes nobody else's", () => {
  assert.equal(stellarLinkKind(`#xlm=${body}`), "claim");
  assert.equal(stellarLinkKind(`#xlmreq=${body}`), "request");
  assert.equal(isStarknetClaimHash(`#xlm=${body}`), false);
  assert.equal(solanaLinkKind(`#xlm=${body}`), null);
  for (const other of ["#sn=", "#sol=", "#claim=", "#"]) assert.equal(L.linkFromHash(other + body), null, other);
  assert.equal(vaultActionFromUrl(null, null, `#xlm=${body}`, STELLAR_VAULT_ACTIONS), "receive");
});

await step("a link for another network or an earlier vault says so", () => {
  const shown = L.readClaimBody(body)!.claim!;
  assert.equal(L.linkProblem(shown, vault), null);
  assert.match(L.linkProblem(shown, null)!, /isn't open in Gloam yet/);
  assert.match(L.linkProblem({ ...shown, network: "mainnet" }, vault)!, /for Stellar, which this app doesn't run/);
  assert.match(L.linkProblem(shown, { ...vault, contract: G() })!, /earlier version/);
});

const lockedBody = await L.lockedClaimBody(vault, amount, secret, "coffee-tuesday");
await step("a locked link shows its amount and opens only with its phrase", async () => {
  const read = L.readClaimBody(lockedBody)!;
  assert.deepEqual(read, { body: lockedBody, locked: { network: "testnet", vault: L.vaultId(vault), amount } });
  assert.deepEqual((await L.unlockClaimBody(lockedBody, "coffee-tuesday"))!.secret, secret);
  assert.equal(await L.unlockClaimBody(lockedBody, "coffee-monday"), null);
  assert.equal(await L.unlockClaimBody(body, "coffee-tuesday"), null);
  assert.ok(!Buffer.from(unbase58(lockedBody)!).includes(Buffer.from(secret)), "the secret isn't in it");
  // The amount it shows is under the seal: one changed, with its check made good again, never opens.
  const b = unbase58(lockedBody)!;
  b[7]! ^= 1;
  let f = 0x811c9dc5;
  for (const x of [...Buffer.from("xlm"), ...b.subarray(0, -4)]) f = Math.imul(f ^ x, 0x01000193) >>> 0;
  b.set([f & 255, (f >>> 8) & 255, (f >>> 16) & 255, f >>> 24], b.length - 4);
  const forged = base58(b);
  assert.ok(L.readClaimBody(forged)?.locked);
  assert.equal(await L.unlockClaimBody(forged, "coffee-tuesday"), null);
});

await step("its account comes from the link alone, apart from every other seed", async () => {
  const { seedFromWalletSignature, seedFromGloamRoot } = await import("../src/lib/stellarPrivate/account");
  const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
  assert.equal(C.linkAccount(secret, vault).tag, C.linkAccount(secret.slice(), vault).tag);
  assert.notEqual(hex(L.claimSeed(secret, "testnet")), hex(L.claimSeed(secret, "mainnet")));
  // Pinned: a link already sent must open the same account in every later version.
  assert.equal(hex(L.claimSeed(new Uint8Array(16).fill(7), "testnet")), "d0220aa0cf47e4625ae5b33c7278505e33af59dfaec37ba3f2d11e1ed4b881ab");
  const root = new Uint8Array(32);
  root.set(secret);
  const seeds = [seedFromGloamRoot(root, "passkey", 0), seedFromGloamRoot(root, "code", 0), seedFromWalletSignature(new Uint8Array(65).fill(1), 0)].map(hex);
  assert.ok(!seeds.includes(hex(L.claimSeed(secret, "testnet"))));
  assert.doesNotMatch(src("lib/stellarPrivate/account.ts"), /gloam\/stellar-claim/);
});

// ---------------------------------------------------------------- paying, claiming, taking back

const wallet = G();
const setup = async () => {
  const payer = account(), b = book(vault, asset);
  const note = b.add(payer, wallet, 100_0000000n);
  const l = await C.newLink(vault, { amount, name: "  Ada   L " });
  return { payer, b, note, l, link: C.linkAccount(S.secretOf(l), vault) };
};
const spendable = (k: ReturnType<typeof account>, history: ReturnType<typeof book>["history"]) => k.replay(history).notes.reduce((s, n) => s + n.amount, 0n);

await step("what a link holds: nothing yet, then its payment, then nothing again", async () => {
  const { payer, b, note, l, link } = await setup();
  assert.equal(l.name, "Ada L");
  assert.deepEqual(await C.readHolding(link, b.history, asset), { notes: [], amount: 0n, used: false });
  assert.equal(C.holdingMessage(await C.readHolding(link, b.history, asset)), C.LINK_NOT_READY);
  const paid = b.pay(payer, note, amount, link.tag);
  const held = await C.readHolding(link, b.history, asset);
  assert.deepEqual([held.amount, held.used, C.holdingMessage(held)], [amount, false, null]);
  // Claimed: straight into a note only the claimer can make.
  const ada = account();
  b.claim(ada, paid.payment);
  const after = await C.readHolding(link, b.history, asset);
  assert.deepEqual([after.amount, after.used, C.holdingMessage(after)], [0n, true, C.LINK_GONE]);
});

await step("a claim is the claimer's at once, once, and shows in their activity", async () => {
  const { payer, b, note, link } = await setup();
  const paid = b.pay(payer, note, amount, link.tag);
  const ada = account(), mallory = account();
  b.claim(ada, paid.payment);
  const v = ada.replay(b.history);
  assert.deepEqual([v.notes.map((n) => n.amount), v.incoming.length], [[amount], 0]);
  assert.deepEqual(v.activity.map((r) => [r.label, r.amount, r.status]), [["Received", amount, "final"]]);
  assert.equal(v.activity[0]!.record![1], v.notes[0]!.commitment);
  // Nobody else who holds the link, the sender included, sees or can spend it after.
  for (const other of [payer, link, mallory]) assert.ok(![...other.replay(b.history).notes, ...other.replay(b.history).incoming].some((n) => n.commitment === v.notes[0]!.commitment));
  assert.equal(spendable(payer, b.history), 100_0000000n - amount);
});

await step("an ordinary payment that is accepted still shows once", () => {
  const me = account(), ada = account(), b = book(vault, asset);
  const paid = b.pay(ada, b.add(ada, G(), 9_0000000n), 4_0000000n, me.tag);
  b.accept(me, paid.payment);
  assert.deepEqual(me.replay(b.history).activity.map((r) => [r.label, r.status]), [["Received", "final"]]);
});

await step("the sender takes one back into the same balance", async () => {
  const { payer, b, note, link } = await setup();
  const paid = b.pay(payer, note, amount, link.tag);
  assert.equal(spendable(payer, b.history), 100_0000000n - amount);
  b.claim(payer, paid.payment);
  assert.equal(spendable(payer, b.history), 100_0000000n);
  assert.deepEqual(payer.replay(b.history).activity.map((r) => r.label).sort(), ["Received", "Sent", "Shielded"]);
});

const at0 = 1_766_000_000_000;
await step("a link is written down before it is paid, and its payment before that goes out", async () => {
  const { payer, b, note, l } = await setup();
  const store = await S.sentLinksStore(payer, memory());
  const seen: string[] = [];
  const done = await C.payLink(store, l, vault, async (tag, value, proved) => {
    assert.deepEqual((await store.load()).map((x) => [x.id, x.state, x.tries.length]), [[l.id, "new", 0]]);
    const paid = b.pay(payer, note, value, tag);
    await proved({ payment: paid.payment.commitment, nullifiers: [note.nullifier] });
    const kept = (await store.load())[0]!;
    seen.push(kept.state);
    assert.deepEqual(kept.tries, [{ payment: String(paid.payment.commitment), nullifiers: [String(note.nullifier)], at: at0 }]);
  }, () => at0);
  assert.deepEqual([seen, done.state, (await store.load())[0]!.state], [["new"], "paid", "paid"]);
  assert.equal(C.standing(done, vault, b.history, at0).at, "waiting");
  assert.equal(S.sentLinkUrl(done, vault), L.claimUrl(L.claimBody(vault, amount, S.secretOf(done))));
});

await step("one the browser can't keep is never paid", async () => {
  const { payer, l } = await setup();
  const full = { ...memory(), setItem: () => { throw new Error("full"); } };
  const store = await S.sentLinksStore(payer, full);
  let went = false;
  await assert.rejects(C.payLink(store, l, vault, async () => { went = true; }), /couldn’t keep the link, so nothing was sent/);
  assert.equal(went, false);
});

await step("a payment that failed: forgotten, kept or tried again, by what is known", async () => {
  const { payer, b, note, l } = await setup();
  const store = await S.sentLinksStore(payer, memory());
  const move = { payment: 77n, nullifiers: [note.nullifier] };
  // Nothing was ever sent for it.
  await assert.rejects(C.payLink(store, l, vault, async () => { throw new Error("no proof"); }));
  assert.equal((await store.load()).length, 0);
  // The relay refused it: never sent either.
  await assert.rejects(C.payLink(store, l, vault, async (_t, _a, proved) => { await proved(move); throw new RelayRefused("no"); }));
  assert.equal((await store.load()).length, 0);
  // The relay had it and says it couldn't send it. If that was wrong, the link holds the money and
  // its secret is the only key: it stays, and whoever finishes it finds the payment in it.
  {
    const w = await setup();
    const mine = await S.sentLinksStore(w.payer, memory());
    await assert.rejects(C.payLink(mine, w.l, vault, async (tag, value, proved) => {
      const paid = w.b.pay(w.payer, w.note, value, tag);
      await proved({ payment: paid.payment.commitment, nullifiers: [w.note.nullifier] });
      throw new RelayRefused("couldn't send", "relay_failed");
    }));
    const left = (await mine.load())[0]!;
    assert.deepEqual([left.id, left.tries.length], [w.l.id, 0]);
    const found = await C.withFound(left, vault, w.b.history);
    assert.equal(C.standing(found, vault, w.b.history, at0).at, "waiting", "the money is still there to give out or take back");
  }
  // Its answer was lost: it stays, and may still land for a while.
  await assert.rejects(C.payLink(store, l, vault, async (_t, _a, proved) => { await proved(move); throw new Error("lost"); }, () => at0));
  const kept = (await store.load())[0]!;
  assert.equal(kept.state, "new");
  assert.equal(C.standing(kept, vault, b.history, at0 + 60_000).at, "checking");
  assert.equal(C.standing(kept, vault, b.history, at0 + C.COULD_LAND_MS).at, "not paid");
  // Its note went elsewhere: it never can.
  const spent = { ...b.history, spent: new Set([note.nullifier]) };
  assert.equal(C.standing(kept, vault, spent, at0 + 60_000).at, "not paid");
  // Paid the second time: the first try stays written down, and only the one that landed counts.
  await C.payLink(store, kept, vault, async (tag, value, proved) => {
    const paid = b.pay(payer, note, value, tag);
    await proved({ payment: paid.payment.commitment, nullifiers: [note.nullifier] });
  });
  const twice = (await store.load())[0]!;
  assert.equal(twice.tries.length, 2);
  assert.deepEqual([C.standing(twice, vault, b.history, at0).at, C.standing(twice, vault, b.history, at0).notes.length], ["waiting", 1]);
});

await step("the relay's word that nothing was sent is checked in the vault first", async () => {
  const { payer, b, note, link } = await setup();
  const op = (payment: bigint, change: bigint) => ({ kind: "transfer" as const, proof: new Uint8Array(1), root: 1n, nullifiers: [note.nullifier] as [bigint], payment, change, memo: new Uint8Array(1) });
  let looks = 0;
  const go = (move: ReturnType<typeof op>, err: unknown, o: { own?: boolean; securing?: { gone: string } } = {}) => { looks = 0; return F.landing(move, {
    own: true, signal: new AbortController().signal, progress: () => {}, wait: async () => {}, ...o,
    send: async () => { throw err; }, history: async () => { looks++; return b.history; } }); };
  const failed = new RelayRefused("couldn't send", "relay_failed"), spent = new RelayRefused("moved", "already_spent");
  // Not in the vault: it is as the relay says, after one look.
  await assert.rejects(go(op(5n, 6n), failed), (e) => e === failed);
  assert.equal(looks, 1);
  const paid = b.pay(payer, note, amount, link.tag);
  const event = b.history.events.find((e) => e.leaves[0] === paid.payment.commitment)!;
  const landed = op(event.leaves[0]!, event.leaves.at(-1)!);
  // In the vault: it was sent, whatever the relay said.
  for (const err of [failed, spent, new Error("no answer")]) assert.equal(await go(landed, err), null);
  // The same money moved by something else: never sent, and never will be.
  for (const err of [failed, spent]) await assert.rejects(go(op(5n, 6n), err), /already moved, on another device/);
  await assert.rejects(go(op(5n, 6n), failed, { securing: { gone: "gone" } }), /^WalletError: gone$|gone/);
  // Its first note put in by someone else's own deposit, copied from a payment that failed: not this payment.
  const copied = { events: [{ ...event, kind: "shield" as const, nullifiers: [] }], spent: new Set<bigint>() } as unknown as typeof b.history;
  const asked = { payment: landed.payment, nullifiers: landed.nullifiers };
  assert.deepEqual([F.fateIn(b.history, asked), F.fateIn(copied, asked), F.fateIn(b.history, { ...asked, payment: 5n })], ["landed", "open", "never"]);
  // Refused before anything was tried: said at once.
  const busy = new RelayRefused("busy", "busy");
  await assert.rejects(go(landed, busy), (e) => e === busy);
  assert.equal(looks, 0);
});

await step("finished on another device while this one was proving: not paid twice", async () => {
  const { payer, b, note, l, link } = await setup();
  const store = await S.sentLinksStore(payer, memory());
  // This device knows of one try, which never landed.
  await store.save({ ...l, tries: [{ payment: "77", nullifiers: [], at: at0 - 9e9 }] });
  const kept = (await store.load())[0]!;
  const again = (now: typeof l) => C.withFound(now, vault, b.history);
  assert.equal((await again(kept)).tries.length, 1);
  let went = false;
  let theirs = "";
  await assert.rejects(C.payLink(store, kept, vault, async (_tag, value, proved) => {
    theirs = String(b.pay(payer, note, value, link.tag).payment.commitment);
    await proved({ payment: 88n, nullifiers: [note.nullifier] });
    went = true;
  }, () => at0, again), (e: Error) => e.message === C.LINK_PAID);
  assert.equal(went, false, "nothing goes out");
  const after = (await store.load())[0]!;
  assert.deepEqual(after.tries.map((t) => t.payment), ["77", theirs], "and this device knows that payment now");
  assert.deepEqual([C.standing(after, vault, b.history, at0).at, C.standing(after, vault, b.history, at0).notes.length], ["waiting", 1]);
  // A vault that can't be read then sends nothing either.
  const other = await setup();
  await assert.rejects(C.payLink(store, other.l, vault, async (_t, _a, proved) => { await proved({ payment: 5n, nullifiers: [] }); went = true; }, () => at0, async () => { throw new Error("offline"); }));
  assert.equal(went, false);
});

await step("a closed tab comes back to the truth", async () => {
  const { payer, b, note, l, link } = await setup();
  const store = await S.sentLinksStore(payer, memory());
  await store.save({ ...l, tries: [] });
  const paid = b.pay(payer, note, amount, link.tag);
  await store.edit(l.id, (x) => ({ ...x, tries: [{ payment: String(paid.payment.commitment), nullifiers: [String(note.nullifier)], at: at0 }] }));
  let kept = (await store.load())[0]!;
  const read = () => { const { at } = C.standing(kept, vault, b.history, at0 + 9e9); kept = C.settledLink(kept, at, b.history); return [at, kept.state, kept.takenBack ?? false]; };
  assert.deepEqual(read(), ["waiting", "paid", false]);
  const back = b.claim(payer, paid.payment);
  kept = { ...kept, back: String(back.commitment) };
  assert.deepEqual(read(), ["used", "used", true], "its own take back, even when its answer was lost");
  // The same, claimed by someone else while the sender tried.
  const other = await setup();
  const theirs = other.b.pay(other.payer, other.note, amount, other.link.tag);
  other.b.claim(account(), theirs.payment);
  const lost: typeof l = { ...other.l, state: "paid", back: "123", tries: [{ payment: String(theirs.payment.commitment), nullifiers: [], at: at0 }] };
  const now = C.settledLink(lost, C.standing(lost, vault, other.b.history, at0).at, other.b.history);
  assert.deepEqual([now.state, now.takenBack], ["used", undefined]);
});

await step("the list is sealed, never loses one that may hold money, and opens only for its account", async () => {
  const me = account(), disk = memory();
  const store = await S.sentLinksStore(me, disk);
  const one = await C.newLink(vault, { amount, name: "Ada Lovelace", phrase: "coffee-tuesday" });
  await store.save({ ...one, state: "paid" });
  for (let i = 0; i < 60; i++) await store.save({ ...(await C.newLink(vault, { amount, name: "n" + i })), createdAt: Date.now() + i + 1, state: "used" });
  const all = await store.load();
  assert.ok(all.some((x) => x.id === one.id) && all.length <= 51);
  const raw = [...disk.m.values()].join();
  // Long enough that sealed bytes, written as text, never spell one by chance.
  for (const s of [one.secret, one.locked!, "Ada Lovelace", "coffee-tuesday"]) assert.ok(!raw.includes(s), "sealed at rest");
  assert.equal((await (await S.sentLinksStore(account(), disk)).load()).length, 0);
  // Locked: shared as it was locked, taken back without the phrase, which is kept nowhere.
  assert.ok(S.isLocked(one) && S.sentLinkUrl(one, vault).endsWith(one.locked!));
  assert.deepEqual((await L.unlockClaimBody(one.locked!, "coffee-tuesday"))!.secret, S.secretOf(one));
  assert.ok(!JSON.stringify(one).includes("coffee"));
  assert.equal(S.isLocked({ ...one, amount: "5" }), false);
  assert.equal(S.isSentLink({ ...one, back: "x" }), false);
});

await step("activity: the sender's link by its name, never a person", async () => {
  const { payer, b, note, l, link } = await setup();
  const paid = b.pay(payer, note, amount, link.tag);
  const back = b.claim(payer, paid.payment);
  const rows = payer.replay(b.history).activity;
  const links = new Map([[T.activityId([1, paid.payment.commitment]), l.name], [T.activityId([1, back.commitment]), l.name]]);
  const ids = new Map(rows.map((r) => [A.rowKey(r), T.activityId(r.record!)]));
  const items = A.buildActivity(rows, { ids, time: () => null, day: () => at0, paid: [], payroll: [], links, exits: new Map() });
  const line = (k: string) => UI.activityLine(items.find((i) => i.kind === k)!);
  assert.match(line("paid"), /^Claim link for Ada L/);
  assert.match(line("received"), /^Claim link for Ada L, taken back/);
  const detail = renderToStaticMarkup(h(UI.ActivityDetail, { item: items.find((i) => i.kind === "paid")!, hidden: false, read: true }));
  assert.ok(detail.includes("Whoever has the link can claim it") && !detail.includes("Not known"));
});

// ---------------------------------------------------------------- the tab and the screens

await step("the tab keeps an opened link for a while, whole or locked, and drops it", () => {
  const s = memory();
  assert.equal(K.claimInTab(`#xlm=${body}`, s, at0)!.body, body);
  assert.equal(K.claimInTab("", s, at0 + 1000)!.body, body);
  assert.equal(K.claimInTab(`#xlm=${lockedBody}`, s, at0)!.body, lockedBody, "a newer one takes its place");
  assert.ok(K.claimInTab("", s, at0)!.locked, "a locked one stays locked");
  assert.equal(K.claimInTab("", s, at0 + K.KEEP_MS), null);
  assert.equal(s.m.size, 0);
  K.keepClaim(body, s, at0);
  K.dropClaim(s);
  assert.equal(K.claimInTab("", s, at0), null);
  K.keepClaim("nonsense", s, at0);
  assert.equal(s.m.size, 0);
});

await step("the screens: only a paid link is shown, and nothing about one leaves this browser", () => {
  assert.ok(renderToStaticMarkup(h(StellarClaimLanding)).includes('aria-busy="true"'), "no amount before the link is read");
  const links = src("components/app/StellarLinks.tsx"), account = src("components/app/StellarAccount.tsx"), landing = src("components/app/StellarClaimLanding.tsx");
  assert.match(links, /const link = await act\("new", .*\n\s+if \(!link\) return;\n\s+setMade\(link\);/);
  assert.match(links, /const good = now === "waiting" \|\| \(now === "unknown" && l\.state === "paid"\);/);
  assert.match(links, /good && !mine && <LinkButtons/);
  for (const f of ["claimLink", "claim", "claimKeep", "sentLinks"]) {
    const s = src(`lib/stellarPrivate/${f}.ts`);
    assert.doesNotMatch(s, /fetch\(|console\.|track\(|countAdd|sendBeacon/, f);
  }
  for (const s of [links, landing]) assert.doesNotMatch(s, /fetch\(|console\.|track\(|countAdd|—|audited/);
  assert.match(account, /onForgetClaim\(\(\) => \{\n\s+forgetAll\(\);[\s\S]{0,240}dropClaim/);
  // The page a link lands on fetches its own code only for one, and never the Stellar SDK.
  assert.match(src("app/c/page.tsx"), /dynamic\(\(\) => import\("@\/components\/app\/StellarClaimLanding"\)/);
  for (const f of ["lib/stellarPrivate/claimLink.ts", "lib/stellarPrivate/claimKeep.ts", "components/app/StellarClaimLanding.tsx"])
    assert.doesNotMatch(src(f), /import (?!type)[^;]*(stellarNet|stellar-sdk|\/keys")/, f);
  for (const u of [L.claimUrl(body), `https://www.gloam.trade${L.appClaimPath(body)}`]) assert.ok(!analyticsUrl(u).includes(body), "analytics never see it");
  assert.deepEqual(asked, []);
});

console.log(`${pass} checks passed`);
process.exit(0);
