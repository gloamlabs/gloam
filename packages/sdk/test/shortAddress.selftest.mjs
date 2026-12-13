/**
 * Short Gloam addresses (gloamr3.…, src/receiveTag.ts "short addresses"):
 *  - a gloamr2 address's short form is 36 characters, worked out from the address
 *    alone: the store byte (1, Base mainnet) and the part's CREATE2 address under
 *    GloamProofStage (checked with viem's getContractAddress); a gloamr1 address has none
 *  - malformed, padded, cut or unknown-store short addresses are refused without a read
 *  - resolving reads the part's code once and caches it; the code must be 0x00 then
 *    exactly the bytes whose CREATE2 address is the part, so swapped, flipped or
 *    unprefixed content is refused; bytes that are written at the right address but
 *    are not a whole gloamr2 key (a point off P-256, an ML-KEM coefficient at q, a
 *    wrong length) are refused too
 *  - no code is not_found, a failed read is unreachable (and not cached)
 *  - sealing to a short address seals to the full key; only that key opens it
 *  - isOwnReceiveTag knows a key's own short form, and no other
 *  - a short payTo that does not resolve is refused before anything is proved
 *    (buildPrivatePaymentWithReceipt, buildGloamPayment), and one that resolves pays
 *  - the stage call writes exactly the key bytes to GloamProofStage on Base
 *  - request links take a short address
 * A stand-in code reader answers every read: nothing reaches a host.
 *
 * Run after build:  node test/shortAddress.selftest.mjs
 */
import assert from "node:assert/strict";
import { concatHex, decodeFunctionData, getContractAddress, keccak256, size, toHex } from "viem";
import {
  IncrementalMerkleTreePoseidon,
  PQ_RECEIVE_TAG_PREFIX,
  PROOF_STAGE_ABI,
  PROOF_STAGE_ADDRESS,
  RH_TESTNET_CHAIN_ID,
  RH_USDG,
  SHORT_ADDRESS_STORE,
  SHORT_ADDRESS_STORES,
  SHORT_RECEIVE_TAG_PREFIX,
  ShortAddressError,
  assertPayableReceiveTag,
  buildGloamPayment,
  buildGloamPaymentRequirements,
  buildPaymentRequestLink,
  buildPrivatePaymentWithReceipt,
  classicReceiveTag,
  decodeNotePackage,
  generateReceiveKey,
  isOwnReceiveTag,
  isPayableReceiveTag,
  isReceiveTag,
  isShortReceiveTag,
  makeBoundNotePoseidon,
  openSealedTicket,
  parsePaymentRequestLink,
  parseShortReceiveTag,
  proofPartAddress,
  receiveTagFromPartCode,
  resolveReceiveTag,
  sealToReceiveTag,
  shortAddressKeyBytes,
  shortReceiveTag,
  shortReceiveTagStageCall,
  shortReceiveTagWritten,
} from "../dist/index.js";

let n = 0;
const ok = (c, m) => {
  assert.ok(c, m);
  n++;
};
async function refuses(fn, code, msg) {
  try {
    await fn();
  } catch (e) {
    if (code instanceof RegExp) ok(code.test(e.message), `${msg} (message: ${e.message})`);
    else ok(e instanceof ShortAddressError && e.code === code, `${msg} (got ${e?.name}: ${e?.code ?? e?.message})`);
    return;
  }
  assert.fail(`${msg} (did not throw)`);
}
const b64url = (bytes) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const shortOf = (store, part) => SHORT_RECEIVE_TAG_PREFIX + b64url(Buffer.concat([Buffer.of(store), Buffer.from(part.slice(2), "hex")]));
const initOf = (data) => concatHex(["0x61", toHex(size(data) + 1, { size: 2 }), "0x80600c6000396000f3", "0x00", data]);

/** A stand-in for Base: the code at each address, and how many reads it answered. */
function chain(codes = {}) {
  const c = {
    reads: 0,
    codes: Object.fromEntries(Object.entries(codes).map(([k, v]) => [k.toLowerCase(), v])),
    fail: false,
    async getCode({ address }) {
      c.reads++;
      if (c.fail) throw new Error("rpc down");
      return c.codes[address.toLowerCase()];
    },
    write(data) {
      const part = proofPartAddress(data);
      c.codes[part.toLowerCase()] = concatHex(["0x00", data]);
      return part;
    },
  };
  return c;
}

// ── the short form ────────────────────────────────────────────────────────────
const payee = await generateReceiveKey();
const keys = shortAddressKeyBytes(payee.tag);
ok(keys && size(keys) === 65 + 1184, "a gloamr2 address writes its 1,249 key bytes");
ok(PQ_RECEIVE_TAG_PREFIX + b64url(Buffer.from(keys.slice(2), "hex")) === payee.tag, "the key bytes are exactly the gloamr2 body");
const short = shortReceiveTag(payee.tag);
ok(short.startsWith(SHORT_RECEIVE_TAG_PREFIX) && short.length === 36, `the short form is 36 characters (${short})`);
ok(payee.tag.length > 1600, `against ${payee.tag.length} for the gloamr2 form`);
ok(shortReceiveTag(` ${payee.tag}\n`) === short, "the same short form for the address with spaces around it");
const parsed = parseShortReceiveTag(short);
ok(parsed.store === SHORT_ADDRESS_STORE && parsed.store === 1, "store byte 1");
ok(parsed.chainId === 8453 && SHORT_ADDRESS_STORES[1].chainId === 8453, "on Base mainnet");
ok(parsed.stage === PROOF_STAGE_ADDRESS, "through GloamProofStage");
const create2 = getContractAddress({ opcode: "CREATE2", from: PROOF_STAGE_ADDRESS, salt: toHex(0n, { size: 32 }), bytecode: initOf(keys) });
ok(parsed.part === create2, "the part is the CREATE2 address of the key bytes under GloamProofStage, salt 0");
ok(parsed.part === proofPartAddress(keys), "the same address stage() writes to (proofPartAddress)");
ok(shortReceiveTag(classicReceiveTag(payee.tag)) === null, "a gloamr1 address has no short form");
ok(shortReceiveTag("gloamr2.nope") === null && shortReceiveTag("") === null, "nor does anything that is not a whole gloamr2 address");
ok(shortReceiveTag(payee.tag, 2) === null, "nor a store this version does not know");
const other = await generateReceiveKey();
ok(shortReceiveTag(other.tag) !== short, "another address, another short form");

// ── shape, without a read ─────────────────────────────────────────────────────
ok(isShortReceiveTag(short) && isShortReceiveTag(` ${short} `), "a short address is one, trimmed");
ok(!isReceiveTag(short), "isReceiveTag stays whole addresses only: a short one needs a read first");
ok(isPayableReceiveTag(short) && isPayableReceiveTag(payee.tag) && isPayableReceiveTag(classicReceiveTag(payee.tag)), "payable: short, gloamr2 and gloamr1");
const body = Buffer.from(short.slice(8).replace(/-/g, "+").replace(/_/g, "/"), "base64");
for (const [what, bad] of [
  ["cut short", short.slice(0, -1)],
  ["one character more", short + "A"],
  ["padded", short + "="],
  ["unknown store 2", shortOf(2, parsed.part)],
  ["store 0", shortOf(0, parsed.part)],
  ["a 19-byte part", SHORT_RECEIVE_TAG_PREFIX + b64url(body.subarray(0, 20))],
  ["a + in it", `${SHORT_RECEIVE_TAG_PREFIX}+${short.slice(9)}`],
  ["the prefix alone", SHORT_RECEIVE_TAG_PREFIX],
  ["another prefix", "gloamr4." + short.slice(8)],
  ["empty", ""],
]) {
  ok(!isShortReceiveTag(bad) && !isPayableReceiveTag(bad), `not a short address: ${what}`);
}
ok(!isShortReceiveTag(null) && !isShortReceiveTag(42), "not a string, not an address");
assertPayableReceiveTag(short);
await refuses(() => assertPayableReceiveTag("gloamr3.nope"), /must be a Gloam receive tag/, "assertPayableReceiveTag refuses a broken one");

// ── resolving ─────────────────────────────────────────────────────────────────
const base = chain();
ok(!(await shortReceiveTagWritten(short, { client: base })), "not written yet");
await refuses(() => resolveReceiveTag(short, { client: base }), "not_found", "no code at the part: not_found");
ok(base.reads === 2, "each try read the chain (a miss is never cached)");
ok(base.write(keys) === parsed.part, "written where the short form says");
ok((await resolveReceiveTag(short, { client: base })) === payee.tag, "resolves to the very gloamr2 address");
ok((await resolveReceiveTag(` ${short}\n`, { client: base })) === payee.tag && base.reads === 3, "then from the cache, with no second read");
ok(await shortReceiveTagWritten(short, { client: base, tag: payee.tag }), "written, and to this address");
ok(!(await shortReceiveTagWritten(short, { client: base, tag: other.tag })), "not to another one");
ok((await resolveReceiveTag(payee.tag)) === payee.tag && (await resolveReceiveTag(` ${classicReceiveTag(payee.tag)} `)) === classicReceiveTag(payee.tag), "a whole address comes back as it is, with no read");
await refuses(() => resolveReceiveTag("0x" + "11".repeat(20)), /payTo must be a Gloam receive tag/, "anything else: the receive-tag error");
await refuses(() => resolveReceiveTag("gloamr1.x", { what: "to" }), /to must be a Gloam receive tag/, "naming the field");

// Content checks, each on a fresh address (nothing cached).
const fresh = async () => {
  const k = await generateReceiveKey();
  const d = shortAddressKeyBytes(k.tag);
  return { k, d, s: shortReceiveTag(k.tag), part: proofPartAddress(d) };
};
{
  const a = await fresh();
  const b = await fresh();
  const c = chain({ [a.part]: concatHex(["0x00", b.d]) });
  await refuses(() => resolveReceiveTag(a.s, { client: c }), "bad_keys", "another address's keys at this part (swapped content): refused, CREATE2 does not match");
  ok(receiveTagFromPartCode(concatHex(["0x00", b.d]), a.s) === null, "receiveTagFromPartCode says the same");
  ok(receiveTagFromPartCode(concatHex(["0x00", a.d]), a.s) === a.k.tag, "and gives the address for the right bytes");
}
{
  const a = await fresh();
  const flipped = `${a.d.slice(0, 100)}${a.d[100] === "0" ? "1" : "0"}${a.d.slice(101)}`;
  await refuses(() => resolveReceiveTag(a.s, { client: chain({ [a.part]: concatHex(["0x00", flipped]) }) }), "bad_keys", "one byte changed: refused");
  await refuses(() => resolveReceiveTag(a.s, { client: chain({ [a.part]: a.d }) }), "bad_keys", "the bytes without the leading 0x00: refused");
  await refuses(() => resolveReceiveTag(a.s, { client: chain({ [a.part]: concatHex(["0x01", a.d]) }) }), "bad_keys", "a leading byte other than 0x00: refused");
  await refuses(() => resolveReceiveTag(a.s, { client: chain({ [a.part]: concatHex(["0x00", a.d, "0x00"]) }) }), "bad_keys", "a byte more: refused");
  await refuses(() => resolveReceiveTag(a.s, { client: chain({ [a.part]: "0x00" }) }), "bad_keys", "an empty part: refused");
}
// Bytes written at exactly their own address (so CREATE2 matches) that are not a whole key.
{
  const a = await fresh();
  const raw = Buffer.from(a.d.slice(2), "hex");
  const mlkemAtQ = Buffer.from(raw);
  mlkemAtQ[65] = 0x01; // the first 12-bit coefficient: 0xd01 = 3329 = q
  mlkemAtQ[66] = (mlkemAtQ[66] & 0xf0) | 0x0d;
  const offCurve = Buffer.from(raw);
  offCurve[64] ^= 1; // y's last bit: off P-256
  const notUncompressed = Buffer.from(raw);
  notUncompressed[0] = 0x02;
  for (const [what, bytes] of [
    ["an ML-KEM coefficient at q (fails the FIPS 203 check)", mlkemAtQ],
    ["a P-256 point off the curve", offCurve],
    ["a point that is not 0x04 uncompressed", notUncompressed],
    ["a gloamr1 key's 91 bytes", Buffer.from(classicReceiveTag(a.k.tag).slice(8).replace(/-/g, "+").replace(/_/g, "/"), "base64")],
    ["1,248 bytes", raw.subarray(0, 1248)],
  ]) {
    const d = toHex(bytes);
    const c = chain();
    const part = c.write(d);
    await refuses(() => resolveReceiveTag(shortOf(1, part), { client: c }), "bad_keys", `written at its own address, but ${what}: refused`);
  }
}
{
  const a = await fresh();
  const c = chain();
  c.write(a.d);
  c.fail = true;
  await refuses(() => resolveReceiveTag(a.s, { client: c }), "unreachable", "a failed read: unreachable");
  c.fail = false;
  ok((await resolveReceiveTag(a.s, { client: c })) === a.k.tag, "and it resolves once the chain answers (the failure was not cached)");
}
ok(new ShortAddressError("not_found").message.includes("not on chain") && !/—/.test(new ShortAddressError("bad_keys").message + new ShortAddressError("unreachable").message), "plain messages");

// ── sealing and owning ────────────────────────────────────────────────────────
const sealed = await sealToReceiveTag("gloam1.for-the-short-one", short, { resolve: { client: base } });
ok((await openSealedTicket(sealed, payee)) === "gloam1.for-the-short-one", "sealed to the short address, opened with the key");
await refuses(() => openSealedTicket(sealed, other), /different receive tag/, "and no other key opens it");
{
  const a = await fresh();
  await refuses(() => sealToReceiveTag("x", a.s, { resolve: { client: chain() } }), "not_found", "nothing is sealed to a short address that does not resolve");
}
ok(isOwnReceiveTag(short, payee), "a key owns its own short form");
ok(!isOwnReceiveTag(short, other) && !isOwnReceiveTag(shortReceiveTag(other.tag), payee), "and no other key's");
ok(!isOwnReceiveTag(short, { tag: classicReceiveTag(payee.tag) }), "a gloamr1 key (no ML-KEM half) owns no short form");

// ── the write ─────────────────────────────────────────────────────────────────
const call = shortReceiveTagStageCall(payee.tag);
ok(call.chainId === 8453 && call.to === PROOF_STAGE_ADDRESS && call.part === parsed.part && call.short === short, "stage call: Base, GloamProofStage, the part, the short form");
const decoded = decodeFunctionData({ abi: PROOF_STAGE_ABI, data: call.data });
ok(decoded.functionName === "stage" && decoded.args[0] === keys, "stage(the key bytes), nothing else");
ok(keccak256(decoded.args[0]) === keccak256(keys), "the bytes hash the same");
await refuses(() => shortReceiveTagStageCall(classicReceiveTag(payee.tag)), /Only a whole post-quantum/, "a gloamr1 address has nothing to write");

// ── paying: refused before proving, or paid ───────────────────────────────────
const chainId = RH_TESTNET_CHAIN_ID;
const asset = RH_USDG;
const tree = new IncrementalMerkleTreePoseidon();
const funding = await makeBoundNotePoseidon(100_000_000n, asset);
const at = await tree.insert(funding.commitmentField);
const path = await tree.path(at);
let proved = 0;
const prove = async () => {
  proved++;
  return { proofBytes: "0x" };
};
{
  const lost = await fresh();
  await refuses(
    () => buildPrivatePaymentWithReceipt({ payTo: lost.s, resolve: { client: chain() }, chainId, asset, amountWei: 1_000_000n, from: { secretHex: funding.secret, amountWei: 100_000_000n, path }, prove, receipt: { verifier: "x" } }),
    "not_found",
    "commerce: a short payTo that is not written is refused"
  );
  const req = buildGloamPaymentRequirements({ amountWei: 1_000_000n, asset, payTo: lost.s, resource: "/x", network: chainId });
  ok(req.payTo === lost.s, "402 requirements may name a short payTo");
  await refuses(
    () => buildGloamPayment({ requirements: req, resolve: { client: chain() }, senderSecretHex: funding.secret, senderNoteAmountWei: 100_000_000n, path, prove }),
    "not_found",
    "x402: a short payTo that is not written is refused"
  );
  await refuses(
    () => buildGloamPayment({ requirements: req, resolve: { client: { getCode: async () => { throw new Error("down"); } } }, senderSecretHex: funding.secret, senderNoteAmountWei: 100_000_000n, path, prove }),
    "unreachable",
    "x402: one that can't be read now is refused too"
  );
  ok(proved === 0, "nothing was proved for any of them");
}
{
  const pay = await buildPrivatePaymentWithReceipt({ payTo: short, resolve: { client: base }, chainId, asset, amountWei: 25_000_000n, from: { secretHex: funding.secret, amountWei: 100_000_000n, path }, prove, receipt: { verifier: "shop" } });
  ok(proved === 1, "a short payTo that resolves is proved once");
  const note = decodeNotePackage(await openSealedTicket(pay.sealedTicket, payee));
  ok(note.secret === pay.paymentNote.secret && note.amountWei === "25000000", "commerce: the payee opens it with the key behind the short address");
  const req = buildGloamPaymentRequirements({ amountWei: 2_000_000n, asset, payTo: short, resource: "/y", network: chainId });
  const built = await buildGloamPayment({ requirements: req, resolve: { client: base }, senderSecretHex: funding.secret, senderNoteAmountWei: 100_000_000n, path, prove });
  ok(proved === 2, "x402: proved once");
  ok((await openSealedTicket(built.payload.payload.paymentNote, payee)).startsWith("gloam1."), "x402: the payment note is sealed to the key behind the short payTo");
}

// ── request links ─────────────────────────────────────────────────────────────
const link = buildPaymentRequestLink({ payTo: short, network: "robinhood-mainnet", asset: "USDG", amount: "12.5" });
ok(link.length < 200, `a request link to a short address is short (${link.length} characters)`);
ok(parsePaymentRequestLink(link).payTo === short, "and reads back with the short address");
await refuses(() => buildPaymentRequestLink({ payTo: "gloamr3.nope", network: "robinhood-mainnet", asset: "USDG" }), /payTo must be a Gloam receive tag/, "a broken short address makes no link");

console.log(`shortAddress: ${n} checks passed`);
