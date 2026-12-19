import assert from "node:assert/strict";
import { encodeAbiParameters, encodeEventTopics, getAddress, zeroAddress, type Hex, type Log } from "viem";
import { frequentRecipients, recipientStore } from "../src/lib/cashOutRecipients";
import { evmRecipients, landedDestination } from "../src/lib/evmCashOutRecipients";
import { enforceAccountScope, bindSlot, unbindSlot, setAccountSignedIn } from "../src/lib/accountSlot";
import { shieldPoolAbi } from "../src/lib/shield";
import { runCipher } from "../src/lib/solanaRings/payrollStore";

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
console.log("Cash-out recipient checks passed");
