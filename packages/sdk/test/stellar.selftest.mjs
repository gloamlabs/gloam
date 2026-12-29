/**
 * SDK self-test: Gloam on Stellar (src/stellarInfo.ts, src/stellar.ts). No network.
 *
 *  - the facts: the assets, the list ids and names, "not open yet" said plainly, and addresses read
 *    the way the Stellar SDK reads them
 *  - mainnet refuses (StellarOffError) while it has no vault, and the facts stop saying "not open
 *    yet" with the release that has one
 *  - an account opens the same each time, its address reads whole, a cut or changed one doesn't,
 *    and nothing printed or serialised from it carries its keys
 *  - a wrong recipient, amount or team is refused before anything is read or proven
 *  - an error says money may have moved only when it can have
 *
 * That the engine is the app's own runs first in this package's test script
 * (scripts/vendor-stellar.mjs --check). The moves run live in app/scripts/stellar-agent-testnet.mts.
 *
 * Run after build:  node test/stellar.selftest.mjs
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { StrKey } from "@stellar/stellar-sdk";
import { privateKeyToAccount } from "viem/accounts";

let asked = 0;
globalThis.fetch = async (url) => {
  asked++;
  throw new Error(`stellar selftest: no network calls allowed (${String(url)})`);
};
const root = await import("../dist/index.js");
const s = await import("../dist/stellar.js");

// ---------------------------------------------------------------- facts
assert.ok(typeof root.stellarNetworkInfo === "function" && root.STELLAR_PRIVACY === s.STELLAR_PRIVACY, "the root export carries the facts");
const info = s.stellarNetworkInfo();
assert.deepEqual([info.key, info.assets.map((a) => a.symbol).join()], ["stellar-mainnet", "USDC"], "mainnet takes USDC only");
/** Whether this build has the mainnet vault in it (app/scripts/pin-stellar-vault.mts). */
const pinned = !readFileSync(new URL("../src/stellar/deployment.ts", import.meta.url), "utf8").includes("export const MAIN_VAULT: StellarVault | null = null;");
assert.equal(/Not open yet/.test(info.status), !pinned, "stellarInfo.ts says whether mainnet is open: change it with the vault");
assert.equal(root.networkName(s.STELLAR_LIST_IDS.mainnet), "Stellar");
assert.equal(root.networkName(s.STELLAR_LIST_IDS.testnet), "Stellar testnet");
assert.ok(!/anonymous|untraceable|audited|—/i.test(JSON.stringify([s.STELLAR_PRIVACY, s.STELLAR_PRIVACY_NOTE, s.STELLAR_FEES])), "no overclaims");
assert.match(s.STELLAR_PRIVACY_NOTE, /no outside review/);

for (const n of ["mainnet", "testnet"]) {
  for (const a of s.STELLAR_ASSETS[n]) {
    assert.ok(s.isStellarContract(a.address) && StrKey.isValidContract(a.address));
    if (a.issuer) assert.ok(s.isStellarAddress(a.issuer) && StrKey.isValidEd25519PublicKey(a.issuer));
    assert.equal(s.stellarAsset(a.symbol.toLowerCase(), n), a);
    assert.equal(s.stellarAsset(a.address, n), a);
  }
}
for (let i = 0; i < 64; i++) {
  const raw = createHash("sha256").update(`k${i}`).digest(), g = StrKey.encodeEd25519PublicKey(raw), c = StrKey.encodeContract(raw);
  assert.ok(s.isStellarAddress(g) && !s.isStellarContract(g) && s.isStellarContract(c) && !s.isStellarAddress(c));
  const at = 1 + (i % 55), other = g[at] === "A" ? "B" : "A", wrong = g.slice(0, at) + other + g.slice(at + 1);
  assert.equal(s.isStellarAddress(wrong), StrKey.isValidEd25519PublicKey(wrong), "one letter changed");
  assert.ok(!s.isStellarAddress(StrKey.encodeEd25519SecretSeed(raw)), "a secret key is not an address");
}

// ---------------------------------------------------------------- amounts
assert.deepEqual(["1", "2.5", "0.0000001"].map(s.stellarAmount), [10_000_000n, 25_000_000n, 1n]);
for (const bad of ["0", "-1", "1e3", "0.00000001", "", "1,000", " ", "NaN", ".5"]) assert.equal(s.stellarAmount(bad), null, bad);
assert.equal(s.formatStellarAmount(25_000_000n), "2.5");

// ---------------------------------------------------------------- accounts
const key = `0x${"44".repeat(32)}`, wallet = privateKeyToAccount(key);
if (pinned) assert.equal((await s.openStellarAccount({ wallet })).network, "mainnet");
else await assert.rejects(s.openStellarAccount({ wallet }), s.StellarOffError, "mainnet has no vault yet");
await assert.rejects(s.openStellarAccount({ wallet, network: "testnet", baseUrl: "http://evil.example" }), /https origin/);
const open = (index) => s.openStellarAccount({ wallet, network: "testnet", index });
const a = await open(0), again = await open(0), second = await open(1);
assert.equal(a.address, again.address);
assert.notEqual(a.address, second.address);
let turn = 0;
await assert.rejects(s.openStellarAccount({ network: "testnet", wallet: { signMessage: async () => privateKeyToAccount(`0x${String(++turn).repeat(64)}`).signMessage({ message: "x" }) } }), "a wallet that signs differently each time opens nothing");
assert.ok(s.isStellarPrivateAddress(a.address, "testnet") && s.looksLikeStellarPrivateAddress(a.address));
const cut = a.address.slice(0, -1), middle = a.address.slice(0, 800) + (a.address[800] === "A" ? "B" : "A") + a.address.slice(801);
for (const bad of [cut, middle, "", "gst1.abc", a.address.replace("gst1.", "gs1.")]) assert.ok(!s.isStellarPrivateAddress(bad, "testnet"));
assert.deepEqual(Object.keys(a).sort(), ["address", "index", "network"]);
assert.ok(Object.isFrozen(a) && inspect(a, { showHidden: true, depth: 9 }).length < 2_400, "an account shows its address and nothing else");

// ---------------------------------------------------------------- refusals, before anything is read
const refuses = (p, code) => assert.rejects(p, (e) => e instanceof s.StellarError && e.code === code && e.maybeSent === false);
const to = second.address, amount = 1n;
await refuses(s.payStellarPrivately(a, { to: cut, amount }), "bad_recipient");
await refuses(s.payStellarPrivately(a, { to: a.address, amount }), "bad_recipient");
await refuses(s.payStellarPrivately(a, { to, amount: 0n }), "bad_amount");
await refuses(s.payStellarPrivately(a, { to, amount: 1 }), "bad_amount");
await refuses(s.payStellarPrivately(a, { to, amount: 1n << 90n }), "bad_amount");
await refuses(s.payStellarTeam(a, { payments: [] }), "bad_input");
await refuses(s.payStellarTeam(a, { payments: Array(s.STELLAR_TEAM_MAX + 1).fill({ to, amount }) }), "bad_input");
await refuses(s.payStellarTeam(a, { payments: [{ to, amount }, { to: middle, amount }] }), "bad_recipient");
await refuses(s.cashOutStellar(a, { to: "GABC", amount }), "bad_recipient");
await refuses(s.cashOutStellar(a, { to, amount }), "bad_recipient");
assert.equal(asked, 0, "none of that asked anyone anything");
s.closeStellarAccount(again);
await refuses(s.stellarBalance(again), "closed");

// ---------------------------------------------------------------- the relay's word, and errors
assert.deepEqual(await s.stellarRelayStatus({ network: "testnet" }), { reachable: false, on: false, funded: false, relayer: null });
const answer = (networks) => { globalThis.fetch = async () => Response.json({ ok: true, networks }); return s.stellarRelayStatus({ network: "testnet" }); };
assert.deepEqual(await answer([]), { reachable: true, on: false, funded: false, relayer: null });
assert.equal((await answer([{ network: "testnet", vault: "CA27TNJSGLLOL2BJ2DAS3HLTLB4Z6TGZS2AIRZMECC2UHN6CVXXUYRXS", on: true, funded: true }])).on, false, "a relay on another vault can't send for this one");
const e1 = s.asStellarError(new Error("lost"), true), e2 = s.asStellarError(new Error("bad"));
assert.deepEqual([e1.code, e1.maybeSent, e2.maybeSent, s.asStellarError(e1) === e1], ["unconfirmed", true, false, true]);

console.log("stellar.selftest: ok");
