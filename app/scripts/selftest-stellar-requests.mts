/**
 * Self-test: payment requests and address links on Stellar
 * (lib/stellarPrivate/requestLink and links, components/app/StellarRequests,
 * the Vault's Pay and Receive on Stellar).
 *
 *  - the link: both ways of writing it (base58 to send, digits for a QR code)
 *    give back the whole private address, the amount, the note and the name; a
 *    cut, mistyped, newer or other network's link is refused, and so is an
 *    address from another vault; the fragment is letters, digits and "=";
 *  - the QR of an address stays small enough for a phone camera, smaller than
 *    the address written as text;
 *  - no other reader takes it, and it takes no other;
 *  - Pay fills in from it, says why when it can't, and the banner says the
 *    name comes from the link; the Vault moves to Stellar for it, and only
 *    where Stellar is on.
 *
 * No network. Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-stellar-requests.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import QR from "qrcode";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";

const env = process.env as Record<string, string | undefined>;
env.NEXT_PUBLIC_STELLAR_TESTNET = "1";
env.NEXT_PUBLIC_STELLAR_APP_TESTNET = "1";
env.NEXT_PUBLIC_SOLANA_RINGS_ENABLED = "1";
env.NEXT_PUBLIC_SOLANA_RINGS_NETWORK = "mainnet";

const R = await import("../src/lib/stellarPrivate/requestLink");
const L = await import("../src/lib/stellarPrivate/links");
const { openAccount } = await import("../src/lib/stellarPrivate/keys");
const { TEST_VAULT, PREVIOUS_VAULT } = await import("../src/lib/stellarPrivate/deployment");
const Sn = await import("../src/lib/starknetPrivacy/claimLink");
const SnReq = await import("../src/lib/starknetPrivacy/requestLink");
const Sol = await import("../src/lib/solanaRings/claimLink");
const { ringsAssets } = await import("../src/lib/solanaRings/config");
const evm = await import("../src/lib/claimLink");
const { isClaimLink } = await import("../src/lib/funnel");
const { readPaymentRequest, requestParamsFrom } = await import("../src/lib/paymentRequest");
const { vaultActionFromUrl } = await import("../src/lib/vaultHub");
const { STELLAR_VAULT_ACTIONS } = await import("../src/lib/stellarPrivate/vaultActions");

let checks = 0;
const ok = (cond: unknown, msg: string) => (assert.ok(cond, msg), checks++);
const eq = <T,>(a: T, b: T, msg: string) => (assert.deepEqual(a, b, msg), checks++);
const SITE = "https://www.gloam.trade";
const seed = (n: number) => new Uint8Array(32).fill(n);
const vault = TEST_VAULT;

// Both signs of the address's point: an odd and an even one are compressed differently.
const tags = [1, 2, 3, 4, 5, 6].map((n) => openAccount(seed(n), vault).tag);
const TO = tags[0]!;
type Request = import("../src/lib/stellarPrivate/requestLink").StellarRequest;
const base: Request = { to: TO, amount: 250_000_000n, note: "Invoice 042", name: "Ada" };
const plain: Request = { to: TO, amount: null, note: "", name: "" };
const bytes = R.requestBytes(base, vault);
const body = R.requestText(bytes);
const digits = R.requestDigits(bytes);
const hash = `#xlmreq=${body}`;

/** The bytes changed by `edit`, their check made again, so only the change is read. */
function resealed(from: Uint8Array, edit: (head: Uint8Array) => void): string {
  const head = from.slice(0, from.length - 4);
  edit(head);
  let x = 0x811c9dc5;
  for (const b of [...new TextEncoder().encode("xlmreq"), ...head]) x = Math.imul(x ^ b, 0x01000193) >>> 0;
  return R.requestText(Uint8Array.from([...head, x & 255, (x >>> 8) & 255, (x >>> 16) & 255, x >>> 24]));
}

// ------------------------------------------------------------------ the link
{
  for (const to of tags)
    for (const text of [R.requestText, R.requestDigits]) {
      const r = R.readRequest(text(R.requestBytes({ ...plain, to }, vault)), vault);
      ok(r.ok && r.request.to === to && r.request.amount === null, "a private address comes back whole");
    }
  eq(R.readRequest(body, vault), { ok: true, request: base }, "a request round trips");
  eq(R.readRequest(digits, vault), { ok: true, request: base }, "and in digits");
  const links = R.requestLinks(base, vault, `${SITE}/`);
  eq(links.url, `${SITE}/app/vault?tab=move&mode=pay#xlmreq=${body}`, "the link opens Pay, the body in the fragment");
  eq(links.qr, `${SITE}/app/vault?tab=move&mode=pay#xlmreq=${digits}`, "the QR's link too");
  for (const url of [links.url, links.qr]) {
    ok(/^#[A-Za-z0-9=]+$/.test(new URL(url).hash), "its fragment is letters, digits and = only");
    ok(!`${new URL(url).pathname}${new URL(url).search}`.includes(TO.slice(5, 25)) && new URL(url).search === "?tab=move&mode=pay", "nothing of the address is outside the fragment");
    eq(L.stellarLinkKind(new URL(url).hash), "request", "and the Vault knows it");
  }
  const wide = R.requestBytes({ to: TO, amount: (1n << 64n) - 1n, note: "🏠".repeat(80), name: "🏠".repeat(40) }, vault);
  for (const t of [R.requestText(wide), R.requestDigits(wide)]) {
    eq(L.requestBodyFromHash(`#xlmreq=${t}`), t, "the longest request still reads from the fragment");
    const r = R.readRequest(t, vault);
    ok(r.ok && /^(🏠)+$/u.test(r.request.note) && r.request.amount === (1n << 64n) - 1n, "its note cut to fit, never mid-character");
  }
  const dirty = R.readRequest(R.requestText(R.requestBytes({ ...base, note: "  Pay\u0000 me\u202e now " + "x".repeat(200) }, vault)), vault);
  ok(dirty.ok && !/[\u0000\u202e]/.test(dirty.request.note) && dirty.request.note.length === R.REQUEST_NOTE_MAX, "the note is cleaned and capped");
  assert.throws(() => R.requestBytes({ ...base, amount: 0n }, vault), /above zero/);
  assert.throws(() => R.requestBytes({ ...base, amount: 1n << 64n }, vault), /above zero/);
  assert.throws(() => R.requestBytes({ ...base, to: openAccount(seed(1), PREVIOUS_VAULT).tag }, vault));
  assert.throws(() => R.requestBytes({ ...base, to: TO.slice(0, -1) }, vault));
  checks += 4;

  for (const t of [body, digits]) {
    for (let i = 1; i < t.length; i += 97) ok(!R.readRequest(t.slice(0, i), vault).ok, "a link cut at any length is refused");
    for (let i = 0; i < t.length; i += 131) ok(!R.readRequest(t.slice(0, i) + (t[i] === "2" ? "3" : "2") + t.slice(i + 1), vault).ok, "a link with one character changed is refused");
  }
  const why = (b: string) => { const r = R.readRequest(b, vault); return r.ok ? "ok" : r.why; };
  eq(why(resealed(bytes, (b) => (b[0] = 2))), "unknown", "a newer version reads as newer");
  eq(why(resealed(bytes, (b) => (b[1] = 0))), "network", "mainnet's is another network's");
  eq(why(resealed(bytes, (b) => (b[1] = 7))), "unknown", "an unknown network reads as newer");
  eq(why(resealed(bytes, (b) => (b[2] = 1))), "unknown", "so does another token");
  eq(why(resealed(bytes, (b) => (b[3] = 3))), "unknown", "and an unknown flag");
  eq(why(R.requestText(R.requestBytes({ ...plain, to: openAccount(seed(1), PREVIOUS_VAULT).tag }, PREVIOUS_VAULT))), "vault", "an address from an earlier vault can't be paid here");
}

// ------------------------------------------------------------------ the QR code
{
  const side = (t: string) => QR.create(t, { errorCorrectionLevel: "L" }).modules.size;
  const qr = side(R.requestLinks(plain, vault, SITE).qr);
  ok(qr <= 121, `the address's QR is ${qr} modules a side, 121 at most`);
  ok(side(R.requestLinks(plain, vault, SITE).url) > qr && side(TO) > qr, "smaller than the same link in letters, or the address as text");
  ok(side(R.requestLinks({ ...base, note: "n".repeat(80), name: "N".repeat(40) }, vault, SITE).qr) <= 129, "a long note and name keep it under 130");
}

// ------------------------------------------------------------------ no other reader takes it, it takes no other
{
  const usdcSol = ringsAssets("mainnet").find((a) => a.id === "usdc")!;
  const snClaim = Sn.claimBody({ network: "mainnet", token: 0, amount: 5n, secret: seed(1).slice(0, 16) });
  const snReq = SnReq.encodeStarknetRequest({ network: "mainnet", to: "0x68b843b246348a56c37e5b4f485ae3cc0df3d6f6ab80f8d89406a70780ee656", token: 0, amount: 5n, note: "x", name: "y" });
  const solReq = Sol.encodeRequest({ network: "mainnet", to: "9wPkC6bZ3mWtq8FxVhN2sRj4LdYa7GuE5oTcKpB1iHzX", asset: usdcSol, amount: 5n, note: "x", name: "y" });
  const others = [`#sn=${snClaim}`, `#snreq=${snReq}`, `#solreq=${solReq}`, "#sol=3kY7pQ2mZr8xVb4NcT6wHj9LdFs5Ga1EoUi", "#3kY7pQ2mZr8xVb4NcT6wHj9LdFs5Ga1EoUi", "#claim=gloam1=eyJ2IjoxLCJwb29sIjoiMHgzOWUyOGNkZTU1Y2FiNzk4ODc0NzQ2YWM1MmNiNGI1Y2M5OWEwMTk0In0", "#to=gloamr1.AbC&amount=5&asset=USDG&chain=robinhood-mainnet", "#", "", `#xlmreqx=${body}`, `${hash}&x=1`];
  for (const o of others) {
    eq(L.stellarLinkKind(o), null, `no Stellar link (${o.slice(0, 18) || "empty"})`);
    eq(R.requestForPay(o, vault), null, "and Pay reads nothing from it");
  }
  for (const b of [snClaim, snReq, solReq]) ok(!R.readRequest(b, vault).ok, "no other link's body reads as one");
  for (const x of [hash, `#xlmreq=${digits}`, `#xlm=${snClaim}`]) {
    eq([SnReq.starknetLinkKind(x), Sol.solanaLinkKind(x), evm.codeFromHash(x), evm.shortCodeFromHash(x)], [null, null, null, null], "no other network's reader takes a Stellar link");
    eq(readPaymentRequest(requestParamsFrom("?tab=move&mode=pay", x), "robinhood-mainnet"), null, "nor the EVM request reader");
    ok(!isClaimLink(`${SITE}/app/vault?tab=move${x}`), "nor the funnel");
  }
  eq(L.stellarLinkKind(`#xlm=${snClaim}`), "claim", "#xlm= is a claim link");
}

// ------------------------------------------------------------------ Pay
{
  eq(R.requestForPay(hash, vault), { body, request: base, problem: null }, "Pay reads the request");
  eq(R.requestForPay(`#xlmreq=${body.slice(0, -40)}`, vault)?.problem, "This link is cut off or damaged. Ask them to send it again.", "a cut link says so, and fills nothing");
  eq(R.requestForPay(`#xlmreq=${resealed(bytes, (b) => (b[1] = 0))}`, vault)?.problem, "This link is for another Stellar network, and this is Gloam on Stellar testnet.", "so does another network's");
  eq(vaultActionFromUrl("move", "pay", hash, STELLAR_VAULT_ACTIONS), "pay", "the link opens Pay");
  eq(vaultActionFromUrl("move", "receive", "#xlm=abc", STELLAR_VAULT_ACTIONS), "receive", "a claim link opens Receive");

  const { StellarRequestBanner, StellarRequestLead } = await import("../src/components/app/StellarRequests");
  const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  const banner = text(renderToString(h(StellarRequestBanner, { request: base, onDismiss: () => {} })));
  ok(banner.includes("Ada asked for 25.00 USDC") && banner.includes("Invoice 042"), `the banner names who, how much and what for (${banner})`);
  ok(banner.includes("The note stays with you") && banner.includes("The name comes from the link."), "the note isn't sent, and the name is only the link's");
  const nameless = text(renderToString(h(StellarRequestBanner, { request: plain, onDismiss: () => {} })));
  ok(nameless.includes("Someone asked to be paid in USDC") && !nameless.includes("comes from the link") && !nameless.includes("stays with you"), "a plain address says only that");
  ok(text(renderToString(h(StellarRequestLead, { request: base }))).includes("Open your private account on Stellar testnet below."), "before the account is open, the lead says what is asked");
}

// ------------------------------------------------------------------ the screens, read from their source
{
  const src = (f: string) => readFileSync(fileURLToPath(new URL(`../src/${f}`, import.meta.url)), "utf8");
  const hub = src("components/app/VaultHub.tsx");
  ok(/const xlmLink = STELLAR_APP \? stellarLinkKind\(hash\) : null;/.test(hub), "the Vault reads Stellar links, only where Stellar is on");
  ok(/if \(!stellar\) selectStellar\(\);/.test(hub) && /!snLink && !xlmLink && /.test(hub), "moves to Stellar for one, and never back to an EVM network");
  ok(!/from "@\/lib\/stellarPrivate\/(requestLink|keys)"/.test(hub), "and loads none of Stellar's cryptography to know");
  ok(!/^import /m.test(src("lib/stellarPrivate/links.ts")), "the link reader it uses imports nothing");
  const vaultScreen = src("components/app/StellarVault.tsx");
  ok(vaultScreen.includes("setTo(fromUrl.request.to)") && vaultScreen.includes("history.replaceState(null"), "Pay fills it in, and a paid request leaves the address bar");
  ok((vaultScreen.match(/\{asked\}/g) ?? []).length === 2, "with an empty balance too");
  const screens = src("components/app/StellarRequests.tsx") + src("components/app/StellarQr.tsx");
  ok(!/—/.test(screens) && !/import \{[^}]*\} from "@\/lib\/stellarPrivate\/requestLink"/.test(screens), "no em dash, and the codec loads only when needed");
}

console.log(`selftest-stellar-requests: ${checks} checks passed`);
