/**
 * Paying from more than one note: the planner and the part a code carries.
 *
 * A private payment spends one note, so a payment larger than any one note goes
 * as several payments, one per note. Checks the planner picks the fewest notes
 * (largest first, the last leaves the change), says when one note covers it or
 * the notes fall short before anything is proved, ignores other assets, keeps
 * 18-decimal amounts exact, and that "part i of n" rides in a gloam1. package
 * without changing a package that has none.
 *
 * Run after build:  node test/multiNote.selftest.mjs
 */
import {
  planMultiNotePayment,
  MULTI_NOTE_MAX_PARTS,
  PAYMENT_PART_MAX,
  paymentPartText,
  readPaymentPart,
  newPaymentPartId,
  encodeNotePackage,
  decodeNotePackage,
  fieldToHex,
  SEALED_VAULT,
} from "../dist/index.js";

let checks = 0;
function assert(cond, msg) {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exit(1);
  }
  checks++;
}

const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const OTHER = "0x00000000000000000000000000000000000000ee";
const usd = (s) => {
  const [w, f = ""] = s.split(".");
  return BigInt(w) * 1_000_000n + BigInt((f + "000000").slice(0, 6));
};
const note = (id, amount, asset = USDG) => ({ id, amountWei: amount.toString(), asset });

// Duke's balance: 497.37, 104.23, 14.27 and 2.90 USDG, and some ETH that is never used.
const held = [note("b", usd("104.23")), note("a", usd("497.37")), note("d", usd("2.90")), note("c", usd("14.27")), note("eth", 10n ** 21n, OTHER)];

// ── fewest notes, change on the last ──────────────────────────────────────────
{
  const p = planMultiNotePayment(held, { asset: USDG, amount: usd("550") });
  assert(p.kind === "multi", "550 from notes of at most 497.37 is a payment from several");
  assert(p.parts.length === 2, "two notes are enough");
  assert(p.parts[0].noteId === "a" && p.parts[0].amount === usd("497.37") && p.parts[0].change === 0n, "the largest is paid whole");
  assert(p.parts[1].noteId === "b" && p.parts[1].amount === usd("52.63") && p.parts[1].change === usd("51.60"), "the next pays the rest and keeps the change");
  assert(p.parts.reduce((t, x) => t + x.amount, 0n) === usd("550"), "the parts add up to the amount");
  assert(p.available === usd("618.77"), "what all of them hold");
}
// ── one note covers it: the smallest that does ────────────────────────────────
{
  const p = planMultiNotePayment(held, { asset: USDG, amount: usd("100") });
  assert(p.kind === "single" && p.parts[0].noteId === "b" && p.parts[0].change === usd("4.23"), "100 comes from 104.23, not 497.37");
  const e = planMultiNotePayment(held, { asset: USDG, amount: usd("497.37") });
  assert(e.kind === "single" && e.parts[0].noteId === "a" && e.parts[0].change === 0n, "a note that is exactly the amount is one payment");
}
// ── exact fit across notes: no change ─────────────────────────────────────────
{
  const p = planMultiNotePayment(held, { asset: USDG, amount: usd("601.60") });
  assert(p.kind === "multi" && p.parts.length === 2 && p.parts.every((x) => x.change === 0n), "497.37 + 104.23 pays 601.60 with nothing left over");
  const all = planMultiNotePayment(held, { asset: USDG, amount: usd("618.77") });
  assert(all.kind === "multi" && all.parts.length === 4 && all.parts[3].noteId === "d" && all.parts[3].change === 0n, "every note, all of each");
}
// ── not enough: said before anything is proved ────────────────────────────────
{
  const p = planMultiNotePayment(held, { asset: USDG, amount: usd("700") });
  assert(p.kind === "short" && p.parts.length === 0, "more than all of them hold is short");
  assert(p.short === usd("81.23") && p.available === usd("618.77"), "and says by how much");
  const none = planMultiNotePayment(held, { asset: "0x0000000000000000000000000000000000000001", amount: 1n });
  assert(none.kind === "short" && none.available === 0n, "an asset with no notes is short by all of it");
}
// ── mixed assets ignored, case aside ──────────────────────────────────────────
{
  const p = planMultiNotePayment(held, { asset: USDG.toLowerCase(), amount: usd("600") });
  assert(p.kind === "multi" && p.parts.every((x) => x.note.asset === USDG), "only notes of the asset asked, whatever its case");
  const eth = planMultiNotePayment(held, { asset: OTHER, amount: 10n ** 21n + 1n });
  assert(eth.kind === "short", "the ETH note is never topped up with USDG");
}
// ── 18 decimals: exact, past 2^53 ─────────────────────────────────────────────
{
  const e = (s) => {
    const [w, f = ""] = s.split(".");
    return BigInt(w) * 10n ** 18n + BigInt((f + "0".repeat(18)).slice(0, 18));
  };
  const big = [note("x", e("1.000000000000000001"), OTHER), note("y", e("0.7"), OTHER), note("z", e("0.300000000000000007"), OTHER)];
  const p = planMultiNotePayment(big, { asset: OTHER, amount: e("1.9") });
  assert(p.kind === "multi" && p.parts.length === 3, "1.9 from 1.000...001, 0.7 and 0.300...007");
  assert(p.parts[0].amount === e("1.000000000000000001") && p.parts[1].amount === e("0.7"), "whole notes first");
  assert(p.parts[2].amount === e("0.199999999999999999") && p.parts[2].change === e("0.100000000000000008"), "the last to the wei");
  assert(p.parts.reduce((t, x) => t + x.amount, 0n) === e("1.9"), "no wei lost or made");
  const bigint = planMultiNotePayment([{ id: "q", amountWei: e("5"), asset: OTHER }, { id: "r", amountWei: e("5"), asset: OTHER }], { asset: OTHER, amount: e("6") });
  assert(bigint.kind === "multi" && bigint.parts[0].noteId === "q" && bigint.parts[1].noteId === "r", "bigint amounts, ties in id order");
}
// ── too many notes, bad notes, bad amounts ────────────────────────────────────
{
  const dust = Array.from({ length: 8 }, (_, i) => note(`n${i}`, usd("1")));
  const p = planMultiNotePayment(dust, { asset: USDG, amount: usd("7") });
  assert(MULTI_NOTE_MAX_PARTS === 5, "five notes at most by default");
  assert(p.kind === "too_many" && p.needed === 7 && p.maxParts === 5 && p.most === usd("5"), "seven notes is more than one payment uses, and says what five can pay");
  assert(planMultiNotePayment(dust, { asset: USDG, amount: usd("7"), maxParts: 8 }).kind === "multi", "a caller may allow more");
  const odd = [note("a", usd("5")), note("a", usd("5")), { id: "bad", amountWei: "x", asset: USDG }, note("zero", 0n), note("neg", -5n)];
  const o = planMultiNotePayment(odd, { asset: USDG, amount: usd("6") });
  assert(o.kind === "short" && o.available === usd("5"), "a repeated id counts once; empty and unreadable notes are left out");
  let threw = false;
  try {
    planMultiNotePayment(held, { asset: USDG, amount: 0n });
  } catch (e) {
    threw = e instanceof RangeError;
  }
  assert(threw, "an amount of zero is refused");
  const again = planMultiNotePayment([...held].reverse(), { asset: USDG, amount: usd("550") });
  assert(again.kind === "multi" && again.parts.map((x) => x.noteId).join() === "a,b", "the order notes come in changes nothing");
}

// ── the part a code carries ───────────────────────────────────────────────────
{
  const id = newPaymentPartId();
  assert(/^[0-9a-f]{8}$/.test(id) && newPaymentPartId() !== id, "a part id is 8 random hex characters");
  assert(paymentPartText({ id, index: 2, count: 3 }) === `${id}.2.3`, "written as id.index.count");
  assert(readPaymentPart(`${id}.2.3`)?.index === 2, "read back");
  for (const bad of [`${id}.0.3`, `${id}.4.3`, `${id}.1.1`, `${id}.1.${PAYMENT_PART_MAX + 1}`, "ABCDEF12.1.2", "abc.1.2", `${id}.1.2.3`, 7, null]) {
    assert(readPaymentPart(bad) === null, `a malformed part is no part (${String(bad)})`);
  }
  assert(paymentPartText({ id: "nothex!!", index: 1, count: 2 }) === null, "a part that would not read back is not written");

  const pkg = { pool: SEALED_VAULT, asset: USDG, amountWei: "250", secret: fieldToHex(99n), commitment: fieldToHex(100n), chainId: 4663 };
  const plain = encodeNotePackage(pkg);
  assert(encodeNotePackage({ ...pkg, part: undefined }) === plain, "a package with no part keeps its old bytes");
  assert(decodeNotePackage(plain).part === undefined, "and reads back with none");
  const parted = encodeNotePackage({ ...pkg, part: { id, index: 1, count: 2 } });
  const json = JSON.parse(Buffer.from(parted.slice("gloam1.".length), "base64url").toString());
  assert(json.pt === `${id}.1.2` && Object.keys(json).at(-1) === "pt", "the part rides last, under pt");
  const back = decodeNotePackage(parted);
  assert(back.part?.id === id && back.part.index === 1 && back.part.count === 2, "and reads back");
  assert(back.secret === pkg.secret && back.amountWei === "250" && back.chainId === 4663, "the rest of the package is untouched");
  const junk = "gloam1." + Buffer.from(JSON.stringify({ ...json, pt: "nope" })).toString("base64url");
  assert(decodeNotePackage(junk).part === undefined && decodeNotePackage(junk).secret === pkg.secret, "a malformed part is skipped, the note still opens");
}

console.log(`multiNote selftest: ${checks} checks passed`);
