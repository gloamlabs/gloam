/**
 * Self-test: short Gloam addresses (gloamr3.…) in the app, against a stand-in for Base.
 *
 *  - parity: the app's short form, prefixes and checks are the SDK's, byte for byte
 *  - paying: a short address is read and checked before anything is sealed; one not
 *    written, written with another key's bytes, or holding bytes that are not a whole
 *    gloamr2 key is refused with a plain message; sealing to one opens with the full key
 *  - the payer's own short address is their own (no read)
 *  - payroll takes a short address in a list, and a run refuses one that doesn't
 *    resolve before anything is approved, proven or sent, naming the person
 *  - payment requests take a short address
 *  - Receive: with NEXT_PUBLIC_SHORT_ADDRESSES off nothing is read or written; on, the
 *    short form shows only once its keys read back from the chain, one write per address,
 *    and a failed write leaves the full address
 *  - the relay's "address" action (lib/relay/server relayShortAddress): Base only, a whole
 *    gloamr2 address only (refused before any read), writes exactly its key bytes to
 *    GloamProofStage once, answers keys already written with no send, refuses when
 *    GloamProofStage is missing, and holds one sender to its daily count
 *
 * fetch is stubbed: nothing reaches any host. The relay key is a throwaway made here.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-short-address.mts
 */
import assert from "node:assert/strict";
import "./browser-shim.mjs";
import { concatHex, decodeFunctionData, keccak256, parseTransaction, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.CHAINALYSIS_API_KEY;
delete process.env.NEXT_PUBLIC_SHORT_ADDRESSES;
process.env.SCREENING_CHAINALYSIS_ORACLE = "0";
process.env.GLOAM_RELAYER_PRIVATE_KEY = generatePrivateKey();

const sdk = await import("@gloamtrade/sdk");
const rt = await import("../src/lib/receiveTag");
const sa = await import("../src/lib/shortAddress");
const { isOwnGloamAddress } = await import("../src/lib/payRecipient");
const { parsePayrollCsv, resolveShortRecipients } = await import("../src/lib/payroll");
const { isPayableAddress } = await import("../src/lib/payrollImport");
const { isValidRequestTag, readPaymentRequest, buildPaymentRequestLink, findRequestAsset } = await import("../src/lib/paymentRequest");
const { RelayError, relayShortAddress, ADDRESS_WRITES_PER_IP_DAY } = await import("../src/lib/relay/server");
const { getNetwork } = await import("../src/lib/networks");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}
async function throwsWith(fn: () => unknown, match: RegExp | string, what: string) {
  try {
    await fn();
  } catch (e) {
    const got = e instanceof RelayError ? e.code : e instanceof Error ? e.message : String(e);
    if (typeof match === "string") assert.equal(got, match, what);
    else assert.match(got, match, what);
    return;
  }
  assert.fail(`${what}: did not throw`);
}

// ---------------------------------------------------------------- stand-in for Base

const STAGE = sdk.PROOF_STAGE_ADDRESS.toLowerCase();
const base = {
  codes: new Map<string, Hex>(),
  stageDeployed: true,
  reads: 0,
  sent: [] as { to: string; data: Hex }[],
  nonce: 0,
  /** writes the code GloamProofStage would: 0x00 and the bytes, at their CREATE2 address */
  put(data: Hex) {
    const part = sdk.proofPartAddress(data);
    base.codes.set(part.toLowerCase(), concatHex(["0x00", data]));
    return part;
  },
  getCode(a: string): Hex {
    base.reads++;
    const k = a.toLowerCase();
    if (k === STAGE) return base.stageDeployed ? "0x6080604052" : "0x";
    return base.codes.get(k) ?? "0x";
  },
};
const ZERO32 = `0x${"00".repeat(32)}`;
const BLOCK = {
  number: "0x1", hash: `0x${"12".repeat(32)}`, parentHash: ZERO32, nonce: "0x0000000000000000", sha3Uncles: ZERO32, logsBloom: `0x${"00".repeat(256)}`,
  transactionsRoot: ZERO32, stateRoot: ZERO32, receiptsRoot: ZERO32, miner: `0x${"00".repeat(20)}`, difficulty: "0x0", totalDifficulty: "0x0", extraData: "0x",
  size: "0x1", gasLimit: "0x2625a00", gasUsed: "0x0", timestamp: "0x1", baseFeePerGas: "0x1", transactions: [], uncles: [],
};
type RpcReq = { id: number; method: string; params?: unknown[] };
function answer(r: RpcReq): unknown {
  switch (r.method) {
    case "eth_chainId":
      return toHex(8453);
    case "eth_blockNumber":
      return "0x1";
    case "eth_getBlockByNumber":
      return { ...BLOCK, baseFeePerGas: "0x5f5e10" };
    case "eth_getTransactionCount":
      return toHex(base.nonce);
    case "eth_maxPriorityFeePerGas":
      return "0x1";
    case "eth_gasPrice":
      return "0x5f5e10";
    case "eth_getBalance":
      return toHex(10n ** 21n);
    case "eth_getCode":
      return base.getCode(String(r.params?.[0]));
    case "eth_estimateGas":
      return toHex(335_000n);
    case "eth_sendRawTransaction": {
      const raw = String(r.params?.[0]) as Hex;
      const tx = parseTransaction(raw);
      base.sent.push({ to: String(tx.to).toLowerCase(), data: tx.data! });
      if (String(tx.to).toLowerCase() === STAGE) {
        const call = decodeFunctionData({ abi: sdk.PROOF_STAGE_ABI, data: tx.data! });
        if (call.functionName === "stage") base.put(call.args[0] as Hex);
      }
      base.nonce++;
      return keccak256(raw);
    }
    case "eth_getTransactionReceipt":
      return {
        transactionHash: String(r.params?.[0]), transactionIndex: "0x0", blockHash: BLOCK.hash, blockNumber: "0x1", from: `0x${"00".repeat(20)}`, to: STAGE,
        cumulativeGasUsed: "0x1", gasUsed: toHex(335_000n), effectiveGasPrice: "0x5f5e10", contractAddress: null, logs: [], logsBloom: BLOCK.logsBloom, status: "0x1", type: "0x2",
      };
    default:
      throw new Error(`stand-in for Base: ${r.method}`);
  }
}
globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body));
  const one = (r: RpcReq) => {
    try {
      return { jsonrpc: "2.0", id: r.id, result: answer(r) };
    } catch (e) {
      return { jsonrpc: "2.0", id: r.id, error: { code: -32000, message: (e as Error).message } };
    }
  };
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

// the app reads Base through this (its own client for Base in the app)
sa.setShortAddressReader({ getCode: async ({ address }) => base.getCode(address) });

const payee = await sdk.generateReceiveKey();
const keys = sdk.shortAddressKeyBytes(payee.tag)!;
const short = sdk.shortReceiveTag(payee.tag)!;
const other = await sdk.generateReceiveKey();
const settled = () => new Promise((r) => setTimeout(r, 30));

// ---------------------------------------------------------------- tests

await test("parity: the app's short form, prefixes and checks are the SDK's", async () => {
  assert.equal(rt.SHORT_RECEIVE_TAG_PREFIX, sdk.SHORT_RECEIVE_TAG_PREFIX);
  assert.equal(rt.shortAddressOf(payee.tag), short);
  assert.equal(short.length, 36);
  const classic = sdk.classicReceiveTag(payee.tag)!;
  assert.equal(rt.shortAddressOf(classic), null, "a gloamr1 address has no short form");
  assert.equal(rt.shortAddressOf(short), null, "nor has a short one");
  for (const t of [payee.tag, classic, short, short.slice(0, -1), `${short}A`, "gloamr3.", "gloamr3.!!!", "0xabc", ""]) {
    assert.equal(rt.isPayableReceiveTag(t), sdk.isPayableReceiveTag(t), `isPayableReceiveTag agrees on ${t.slice(0, 20)}`);
    assert.equal(rt.isShortAddress(t), sdk.isShortReceiveTag(t), `isShortAddress agrees on ${t.slice(0, 20)}`);
  }
  assert.equal(rt.isReceiveTag(short), true, "starts like a Gloam address");
  assert.equal(rt.isValidReceiveTag(short), false, "isValidReceiveTag stays whole addresses only");
  assert.equal(rt.isPayableReceiveTag(short.slice(0, -2)), false, "a cut short address is not payable");
});

await test("paying: a short address not written yet is refused with a plain message", async () => {
  await throwsWith(() => rt.resolvePayAddress(short), /not on chain/, "not written");
  await throwsWith(() => rt.resolvePayAddress(short.slice(0, -2)), /incomplete or mistyped/, "malformed");
  await throwsWith(() => rt.encryptTicketForTag("gloam1.x", short), /not on chain/, "sealing refuses it too");
});

await test("paying: written, it resolves to the full address and seals to it", async () => {
  base.put(keys);
  assert.equal(await rt.resolvePayAddress(short), payee.tag);
  const sealed = await rt.encryptTicketForTag("gloam1.hello", short);
  assert.equal(await sdk.openSealedTicket(sealed, payee), "gloam1.hello", "the payee's full key opens it");
  await assert.rejects(sdk.openSealedTicket(sealed, other), "another key can't");
  assert.equal(await rt.resolvePayAddress(payee.tag), payee.tag, "a whole address is taken as it is");
});

await test("paying: another key's bytes at the address, or bytes that are no key, are refused", async () => {
  // another key's bytes at this address: the CREATE2 check fails
  const victim = await sdk.generateReceiveKey();
  const victimShort = sdk.shortReceiveTag(victim.tag)!;
  const victimPart = sdk.parseShortReceiveTag(victimShort)!.part;
  base.codes.set(victimPart.toLowerCase(), concatHex(["0x00", sdk.shortAddressKeyBytes(other.tag)!]));
  await throwsWith(() => rt.resolvePayAddress(victimShort), /does not lead to a whole Gloam address/, "swapped content");
  // 1,249 bytes written at their own address, but the point is not on P-256
  const bad = (`0x04${"11".repeat(64)}${(sdk.shortAddressKeyBytes(other.tag) as string).slice(2 + 130)}`) as Hex;
  const badPart = base.put(bad);
  const badShort = `${sdk.SHORT_RECEIVE_TAG_PREFIX}${Buffer.concat([Buffer.of(1), Buffer.from(badPart.slice(2), "hex")]).toString("base64url")}`;
  assert.ok(sdk.isShortReceiveTag(badShort));
  await throwsWith(() => rt.resolvePayAddress(badShort), /does not lead to a whole Gloam address/, "not a key");
});

await test("the payer's own short address is their own, with no read", async () => {
  const before = base.reads;
  assert.equal(isOwnGloamAddress(short, payee.tag), true);
  assert.equal(isOwnGloamAddress(sdk.shortReceiveTag(other.tag)!, payee.tag), false);
  assert.equal(base.reads, before);
});

await test("payroll: a list takes a short address; a run refuses one that doesn't resolve, naming the person", async () => {
  const ASSET = "0x0000000000000000000000000000000000000001" as Address;
  const { rows } = parsePayrollCsv(`Ada,${short},10\nTunde,${short.slice(0, -3)},5`, ASSET);
  assert.equal(rows[0]!.error, null);
  assert.equal(rows[0]!.kind, "gloam");
  assert.match(rows[1]!.error ?? "", /incomplete or mistyped/);
  assert.equal(isPayableAddress(short), true, "the address book takes it");
  const ghost = sdk.shortReceiveTag((await sdk.generateReceiveKey()).tag)!;
  await resolveShortRecipients({ rows: [{ name: "Ada", recipient: short, status: "pending" }] } as never);
  await throwsWith(
    () => resolveShortRecipients({ rows: [{ name: "Ada", recipient: short, status: "pending" }, { name: "Kemi", recipient: ghost, status: "pending" }] } as never),
    /^Kemi's short Gloam address didn't check out\. Nothing was sent\./,
    "a ghost address stops the run"
  );
  await resolveShortRecipients({ rows: [{ name: "Kemi", recipient: ghost, status: "paid" }] } as never);
});

await test("payment requests take a short address", async () => {
  assert.equal(isValidRequestTag(short), true);
  assert.equal(isValidRequestTag(short.slice(0, -1)), false);
  const asset = findRequestAsset("base-mainnet", "USDC")!;
  const url = buildPaymentRequestLink({ to: short, network: "base-mainnet", asset, amount: "5", note: "", name: "" });
  const read = readPaymentRequest(new URLSearchParams(new URL(url).hash.slice(1)), "base-mainnet")!;
  assert.equal(read.to, short);
  assert.equal(read.toKind, "gloam");
  assert.deepEqual(read.problems, []);
});

await test("Receive: flag off, nothing is read or written", async () => {
  sa.resetShortAddresses();
  const before = base.reads;
  let writes = 0;
  assert.equal(await sa.ensureShortAddress(payee.tag, { write: async () => void writes++ }), null);
  assert.equal(base.reads, before);
  assert.equal(writes, 0);
});

await test("Receive: flag on, keys already written show at once with no write", async () => {
  process.env.NEXT_PUBLIC_SHORT_ADDRESSES = "1";
  sa.resetShortAddresses();
  let writes = 0;
  assert.equal(await sa.ensureShortAddress(payee.tag, { write: async () => void writes++ }), short);
  assert.equal(writes, 0);
  assert.equal(await sa.ensureShortAddress(sdk.classicReceiveTag(payee.tag)), null, "a gloamr1 address shows as it is");
});

await test("Receive: flag on, a new address shows short only once its keys read back", async () => {
  sa.resetShortAddresses();
  const fresh = await sdk.generateReceiveKey();
  const freshShort = sdk.shortReceiveTag(fresh.tag)!;
  let writes = 0;
  let land: (() => void) | null = null;
  const write = async (tag: string) => {
    writes++;
    // lands a moment after the relay answers
    land = () => base.put(sdk.shortAddressKeyBytes(tag)!);
  };
  const shown = sa.ensureShortAddress(fresh.tag, { write, everyMs: 5, waitMs: 2_000 });
  const again = sa.ensureShortAddress(fresh.tag, { write, everyMs: 5, waitMs: 2_000 });
  await settled();
  assert.equal(writes, 1, "one write for both");
  land!();
  assert.equal(await shown, freshShort);
  assert.equal(await again, freshShort);
});

await test("Receive: a failed write leaves the full address, and a write that never lands too", async () => {
  sa.resetShortAddresses();
  const a = await sdk.generateReceiveKey();
  assert.equal(await sa.ensureShortAddress(a.tag, { write: async () => { throw new Error("relay off"); } }), null);
  const b = await sdk.generateReceiveKey();
  assert.equal(await sa.ensureShortAddress(b.tag, { write: async () => undefined, everyMs: 5, waitMs: 40 }), null);
  delete process.env.NEXT_PUBLIC_SHORT_ADDRESSES;
});

// ---------------------------------------------------------------- the relay's "address" action

const baseNet = getNetwork("base-mainnet");
await test("relay: Base only, and a whole gloamr2 address only, refused before any read", async () => {
  const before = base.reads;
  await throwsWith(() => relayShortAddress(getNetwork("robinhood-mainnet"), { tag: other.tag }, "ip|a"), "network", "another chain");
  for (const tag of [sdk.classicReceiveTag(other.tag), sdk.shortReceiveTag(other.tag), `${other.tag}A`, "0x00", 7, undefined, "x".repeat(5000)]) {
    await throwsWith(() => relayShortAddress(baseNet, { tag }, "ip|a"), "bad_tag", `refuses ${String(tag).slice(0, 12)}`);
  }
  assert.equal(base.reads, before, "nothing read");
  assert.equal(base.sent.length, 0, "nothing sent");
});

await test("relay: writes exactly the key bytes to GloamProofStage, once", async () => {
  const key = await sdk.generateReceiveKey();
  const out = await relayShortAddress(baseNet, { tag: key.tag, to: "0x000000000000000000000000000000000000dead", data: "0xff" }, "ip|b");
  await settled();
  assert.equal(base.sent.length, 1);
  assert.equal(base.sent[0]!.to, STAGE, "to GloamProofStage, nowhere else");
  const call = decodeFunctionData({ abi: sdk.PROOF_STAGE_ABI, data: base.sent[0]!.data });
  assert.equal(call.functionName, "stage");
  assert.equal(call.args[0], sdk.shortAddressKeyBytes(key.tag), "exactly the key bytes");
  assert.equal(out.short, sdk.shortReceiveTag(key.tag));
  assert.equal(out.part.toLowerCase(), sdk.parseShortReceiveTag(out.short)!.part.toLowerCase());
  assert.ok(out.hash && out.hash.startsWith("0x"));
  // and the short form now resolves to the address it was made from
  assert.equal(await rt.resolvePayAddress(out.short), key.tag);
  const again = await relayShortAddress(baseNet, { tag: key.tag }, "ip|b");
  assert.equal(again.hash, null, "keys already written: no send");
  assert.equal(base.sent.length, 1);
});

await test("relay: GloamProofStage missing, nothing is sent", async () => {
  base.stageDeployed = false;
  await throwsWith(async () => relayShortAddress(baseNet, { tag: (await sdk.generateReceiveKey()).tag }, "ip|c"), "stage_missing", "no stage");
  base.stageDeployed = true;
  assert.equal(base.sent.length, 1);
});

await test(`relay: one sender writes at most ${ADDRESS_WRITES_PER_IP_DAY} short addresses a day`, async () => {
  const start = base.sent.length;
  for (let i = 0; i < ADDRESS_WRITES_PER_IP_DAY; i++) await relayShortAddress(baseNet, { tag: (await sdk.generateReceiveKey()).tag }, "ip|d");
  await settled();
  assert.equal(base.sent.length - start, ADDRESS_WRITES_PER_IP_DAY);
  await throwsWith(async () => relayShortAddress(baseNet, { tag: (await sdk.generateReceiveKey()).tag }, "ip|d"), "rate_limit", "one more");
  // an address already written still answers, with no write
  assert.equal((await relayShortAddress(baseNet, { tag: payee.tag }, "ip|d")).hash, null);
  assert.equal(base.sent.length - start, ADDRESS_WRITES_PER_IP_DAY);
});

console.log(`\nselftest-short-address: ${passed} passed`);
