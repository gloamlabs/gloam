import assert from "node:assert/strict";
import { encodeAbiParameters, encodeEventTopics, getAddress, zeroAddress, type Hex, type Log } from "viem";
import { frequentRecipients, recipientStore } from "../src/lib/cashOutRecipients";
import { evmRecipients, landedDestination } from "../src/lib/evmCashOutRecipients";
import { enforceAccountScope, bindSlot, unbindSlot, setAccountSignedIn } from "../src/lib/accountSlot";
import { shieldPoolAbi } from "../src/lib/shield";
import { runCipher } from "../src/lib/solanaRings/payrollStore";
import { MAX_SAVED, lookAlike, savedAddressStore, savedAddressText, savedAddresses, shortAddress } from "../src/lib/savedAddresses";
import { privateAddress, publicAddress } from "../src/lib/stellarPrivate/address";
import { sentTo } from "../src/lib/stellarPrivate/activityRead";
import { paidStore } from "../src/lib/stellarPrivate/activity";
import { TEST_VAULT, PREVIOUS_VAULT } from "../src/lib/stellarPrivate/deployment";
import { openAccount, recipient, type Activity } from "../src/lib/stellarPrivate/keys";
import { activityId } from "../src/lib/stellarPrivate/recordTimes";
import { validateAddress } from "../src/lib/stellarWallet";

const addr = (n: number) => ("0x" + n.toString(16).padStart(40, "0")) as Hex;
const own = addr(1);
const a = addr(0xabcdef);
const b = addr(99);
const row = (to: string, createdAt: number) => ({ id: String(createdAt), to, createdAt });
const picks = frequentRecipients("evm", [
  row(a, 1), row(getAddress(a), 2), row(b, 5), row(b, 5), row(addr(3), 4),
  row(own, 6), row(zeroAddress, 7), row("bad", 8),
], own);
assert.deepEqual(picks.map(r => [r.to, r.count]), [[getAddress(a), 2], [b, 1], [addr(3), 1]]);
assert.equal(frequentRecipients("evm", Array.from({ length: 10 }, (_, i) => row(addr(10 + i), i + 1)), own).length, 5);
assert.equal(frequentRecipients("starknet", [row("0x02", 1), row("0x2", 2), row("0x1", 3)], own)[0].count, 2);
const sol = "Ab".repeat(22);
assert.equal(frequentRecipients("solana", [row(sol, 1), row(sol.toLowerCase(), 2)], "").length, 2);

const pool = addr(42);
const nullifier = ("0x" + "12".repeat(32)) as Hex;
const target = { pool, owner: own, chainId: 1, to: a, nullifier };
const event = {
  address: pool,
  topics: encodeEventTopics({ abi: shieldPoolAbi, eventName: "Unshielded", args: { nullifier, asset: b, to: a } }),
  data: encodeAbiParameters([{ type: "uint256" }], [1n]),
} as Log;
const receipt = { status: "success", logs: [event] };
assert.ok(landedDestination(target, receipt));
assert.ok(!landedDestination(target, { ...receipt, status: "reverted" }));
assert.ok(!landedDestination(target, { ...receipt, logs: [] }));
assert.ok(!landedDestination({ ...target, pool: b }, receipt));
assert.ok(!landedDestination({ ...target, to: b }, receipt));
assert.ok(!landedDestination({ ...target, nullifier: "0x01" }, receipt));

const map = new Map<string, string>();
const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, x: string) => { map.set(k, x); } };
const cipher = await runCipher(crypto.getRandomValues(new Uint8Array(32)), own, "recipient-test");
const store = recipientStore("wallet-a", cipher, storage);
await store.save(row(sol, 1));
await store.save(row(sol, 1));
assert.deepEqual(await store.load(), [row(sol, 1)]);
assert.ok(!map.get("wallet-a")!.includes(sol));
map.set("wallet-b", map.get("wallet-a")!);
assert.deepEqual(await recipientStore("wallet-b", cipher, storage).load(), []);
enforceAccountScope();
await bindSlot(own, "");
setAccountSignedIn(true);
assert.equal(evmRecipients(b, 1), null);
setAccountSignedIn(false);
assert.equal(evmRecipients(own, 1), null);
await unbindSlot();

// Addresses saved with a name: one kind each, one way of writing it, sealed, and only for the signed-in account.
const usdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const stark = "0x04" + "c3".repeat(31);
assert.equal(savedAddressText("evm", ` ${usdc.toLowerCase()} `), usdc);
assert.equal(savedAddressText("evm", usdc.replace("fCD6", "FcD6")), null, "case mixed the wrong way is a mistyped address");
assert.equal(savedAddressText("starknet", usdc), null, "an Ethereum address is lost money on Starknet");
assert.equal(savedAddressText("starknet-private", "0x" + stark.slice(3)), stark);
assert.equal(savedAddressText("solana", usdc), null);
const book = savedAddressStore("book-a", cipher, storage);
await book.save("evm", usdc.toLowerCase(), "  Cold   wallet ", 1);
await book.save("evm", usdc, "Ledger", 2);
assert.deepEqual((await book.load()).map((r) => [r.to, r.name]), [[usdc, "Ledger"]], "saved again: renamed, not twice");
await assert.rejects(book.save("evm", a, "ledger"), /already use that name/);
await assert.rejects(book.save("evm", a, " "), /name/);
await assert.rejects(book.save("evm", a, "x".repeat(25)), /24/);
await assert.rejects(book.save("starknet", usdc, "Wrong"), /check out/);
await book.save("solana", sol, "Ledger", 3);
assert.equal((await book.load()).length, 2);
assert.ok(!map.get("book-a")!.includes(usdc) && !map.get("book-a")!.includes("Ledger"));
map.set("book-b", map.get("book-a")!);
assert.deepEqual(await savedAddressStore("book-b", cipher, storage).load(), []);
for (let i = 0; i < MAX_SAVED - 2; i++) await book.save("evm", addr(1000 + i), `n${i}`, 10 + i);
await assert.rejects(book.save("evm", a, "One more"), /Remove one/);
await book.remove((await book.load()).find((r) => r.name === "n0")!);
await book.save("evm", a, "One more");
assert.equal((await book.load()).length, MAX_SAVED);
assert.equal(savedAddresses(), null, "no account, nowhere to save");
const fake = "0x8335" + "1".repeat(32) + "2913";
assert.equal(lookAlike("evm", fake, [usdc]), usdc);
assert.equal(lookAlike("evm", usdc.toLowerCase(), [usdc]), null);
assert.equal(lookAlike("evm", a, [usdc]), null);

// Stellar: a public address to cash out to, a private one to pay, never one for the other.
const g = "GCV4YYLLWXBL4KT5HHQQE5CST2TJ7NA5KYO7CPLGDBX4NX2MRLHPJ63O";
const seed = (n: number) => new Uint8Array(32).fill(n);
const tag = openAccount(seed(1)).tag;
const swap = (t: string, i: number) => t.slice(0, i) + (t[i] === "A" ? "B" : "A") + t.slice(i + 1);
assert.equal(savedAddressText("stellar", ` ${g} `), g);
assert.equal(savedAddressText("stellar-private", tag), tag);
assert.equal(savedAddressText("stellar", tag), null, "a private address is no place to cash out");
assert.equal(savedAddressText("stellar-private", g), null, "a public one is no private account");
for (const kind of ["evm", "solana", "starknet"] as const) assert.equal(savedAddressText(kind, tag), null);
assert.equal(savedAddressText("evm", g), null);
assert.equal(savedAddressText("starknet", g), null);
// The same answers as the SDK's reader and Pay's own, one wrong character at a time.
for (let i = 0; i < g.length; i++) {
  const bad = swap(g, i);
  assert.throws(() => validateAddress(bad));
  assert.equal(publicAddress(bad), null, "a mistyped address is refused");
}
for (let i = 5; i < tag.length; i += 53) {
  const bad = swap(tag, i);
  assert.throws(() => recipient(bad, TEST_VAULT));
  assert.equal(privateAddress(bad), null, "a mistyped private address is refused");
}
assert.equal(privateAddress(tag.slice(0, -20)), null, "a cut one too");
assert.ok(privateAddress(openAccount(seed(1), PREVIOUS_VAULT).tag), "an earlier vault's address still reads, so a saved one isn't dropped");
const xlm = savedAddressStore("book-xlm", cipher, storage);
await xlm.save("stellar", g, "Exchange", 1);
await xlm.save("stellar-private", tag, "Ada", 2);
await assert.rejects(xlm.save("stellar-private", g, "Wrong"), /check out/);
assert.deepEqual((await xlm.load()).map((r) => [r.kind, r.to]), [["stellar-private", tag], ["stellar", g]]);
assert.ok(!map.get("book-xlm")!.includes(g));
// Every private address starts alike, so its chip shows past that, and so does the check for a made-up one.
assert.equal(shortAddress("stellar", g), "GCV4YY…J63O");
assert.equal(shortAddress("stellar-private", tag), `${tag.slice(0, 10)}…${tag.slice(-4)}`);
assert.notEqual(shortAddress("stellar-private", tag), shortAddress("stellar-private", openAccount(seed(2)).tag));
assert.equal(lookAlike("stellar-private", openAccount(seed(2)).tag, [tag]), null, "two private addresses don't look alike for starting alike");
assert.equal(lookAlike("stellar", g, [g]), null);
// Used most: a cash out from the vault's record, a payment from this browser's own, once it is on chain.
const keys = openAccount(seed(3));
const paid = await paidStore(keys, storage);
const act = (label: Activity["label"], n: bigint, party?: string): Activity => ({ label, ledger: Number(n), asset: "x", amount: 1n, record: [label === "Sent" ? 1 : 2, n], ...(party ? { party } : {}) });
for (const n of [1n, 2n, 3n]) await paid.save({ v: 1, id: activityId([1, n]), createdAt: Number(n), to: n === 2n ? openAccount(seed(2)).tag : tag });
(globalThis as { localStorage?: unknown }).localStorage = storage;
const rows = [act("Sent", 1n), act("Sent", 3n), act("Cashed out", 9n, g), act("Cashed out", 10n, g), act("Shielded", 4n, g)];
const people = frequentRecipients("stellar-private", await sentTo(keys, rows, "pay"), keys.tag);
assert.deepEqual(people.map((r) => [r.to, r.count]), [[tag, 2]], "a payment that never landed is nobody used");
assert.deepEqual(frequentRecipients("stellar-private", await sentTo(keys, rows, "pay"), tag), [], "nor is your own address offered");
assert.deepEqual(frequentRecipients("stellar", await sentTo(keys, rows, "cashout"), "").map((r) => [r.to, r.count]), [[g, 2]]);
console.log("Cash-out recipient checks passed");
