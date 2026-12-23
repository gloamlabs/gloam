/**
 * Self-test: from a connected wallet to a first deposit (lib/firstDeposit).
 *
 * Which other network's money is offered, when Add funds shows the wallet's own
 * address instead of a form it can't fill in, and what Home says under a private
 * balance of $0. The rule they share: a read still running, or one that failed,
 * is never taken for "nothing". How often each step is counted is held by
 * selftest-funnel.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-first-deposit.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ASK_HREF,
  addScreen,
  homeNudge,
  nothingOnSelected,
  nothingToAdd,
  offerHref,
  offerLine,
  pickOffer,
  publicMoneyLine,
  type HeldOn,
  type NetworkRead,
} from "../src/lib/firstDeposit";
import { moveModeFromParam } from "../src/lib/vaultNav";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok  ${name}`);
}

const usdc = (usd: number | null, id = "usdc", symbol = "USDC"): HeldOn => ({ id, symbol, decimals: 6, raw: BigInt(Math.round((usd ?? 5) * 1e6)), usd });
const on = (key: string, held: HeldOn[], more: Partial<NetworkRead> = {}): NetworkRead =>
  ({ key, name: key.replace("-mainnet", ""), chainId: key.length, testnet: false, state: "read", held, feeCoin: "ETH", fee: 1n, ...more }) as NetworkRead;
const RH = "robinhood-mainnet" as const;

test("the largest holding on another mainnet is the one offered", () => {
  const o = pickOffer(RH, [on(RH, [usdc(900)]), on("base-mainnet", [usdc(50.75), usdc(3, "eurc", "EURC")]), on("bnb-mainnet", [usdc(20, "usdt", "USDT")])]);
  assert.equal(o?.key, "base-mainnet");
  assert.equal(o?.id, "usdc");
  assert.equal(offerLine(o!, "50.75", false), "You have 50.75 USDC on base");
  assert.equal(offerHref(o!), "/app/vault?tab=shield&asset=usdc");
});

test("amounts hidden: the offer names the asset and the network, never how much", () => {
  assert.equal(offerLine({ symbol: "USDC", name: "Base" }, "50.75", true), "You have USDC on Base");
});

test("never offered: this network, a testnet, dust, an asset with no price", () => {
  assert.equal(pickOffer(RH, [on(RH, [usdc(900)])]), null);
  assert.equal(pickOffer(RH, [on("base", [usdc(900)], { testnet: true })]), null);
  assert.equal(pickOffer(RH, [on("base-mainnet", [usdc(0.99)])]), null);
  assert.equal(pickOffer(RH, [on("base-mainnet", [usdc(null)])]), null);
  assert.equal(pickOffer(RH, [on("base-mainnet", [{ ...usdc(5), raw: 0n }])]), null);
  assert.equal(pickOffer(RH, [on("base-mainnet", [usdc(1)])])?.usd, 1);
});

test("a network that failed is left out, and the ones that answered still count", () => {
  const reads = [on("arc-mainnet", [], { state: "failed" }), on("bnb-mainnet", [usdc(12)])];
  assert.equal(pickOffer(RH, reads)?.key, "bnb-mainnet");
  assert.equal(pickOffer(RH, reads.slice(0, 1)), null);
});

test("nothing is offered until every network answered and every price is in, so the offer never changes under a thumb", () => {
  const bnb = on("bnb-mainnet", [usdc(12)]);
  assert.equal(pickOffer(RH, [bnb, on("ethereum-mainnet", [], { state: "reading" })]), null);
  const hype: HeldOn = { id: "eth", symbol: "HYPE", decimals: 18, raw: 4n * 10n ** 18n, usd: null };
  assert.equal(pickOffer(RH, [bnb, on("elysium-mainnet", [{ ...hype, pricing: true }])]), null);
  assert.equal(pickOffer(RH, [bnb, on("elysium-mainnet", [hype])])?.key, "bnb-mainnet", "no price is coming");
  assert.equal(pickOffer(RH, [bnb, on(RH, [], { state: "reading" })])?.key, "bnb-mainnet", "the picked one has its own rule");
});

test("the fee coin is asked for only when it is read and the wallet has none", () => {
  const need = (more: Partial<NetworkRead>, held = [usdc(50)]) => pickOffer(RH, [on("base-mainnet", held, more)])?.needsFee;
  assert.equal(need({ fee: 0n }), "ETH");
  assert.equal(need({ fee: 1n }), null);
  assert.equal(need({ fee: null }), null, "unread: nothing is claimed");
  assert.equal(need({ fee: 0n, feeCoin: null }), null, "Tempo, Arc, or a wallet Gloam pays for");
  assert.equal(need({ fee: 0n }, [{ id: "eth", symbol: "ETH", decimals: 18, raw: 10n ** 17n, usd: 300 }]), null, "the coin itself pays its own way");
});

test("a wallet on another network: the picked one has to have answered before it is called empty", () => {
  assert.equal(nothingOnSelected(RH, []), false);
  assert.equal(nothingOnSelected(RH, [on(RH, [], { state: "reading" })]), false);
  assert.equal(nothingOnSelected(RH, [on(RH, [], { state: "failed" })]), false);
  assert.equal(nothingOnSelected(RH, [on(RH, [usdc(5)])]), false);
  assert.equal(nothingOnSelected(RH, [on(RH, [usdc(null)])]), false, "no price is not nothing");
  assert.equal(nothingOnSelected(RH, [on(RH, [])]), true);
  assert.equal(nothingOnSelected(RH, [on(RH, [usdc(0.2)])]), true);
});

test("nothing to add: every balance read and zero, the gas coin no more than its fee", () => {
  const w = { listRead: true, tokens: [0n, 0n], native: { value: 0n, reserve: 100n } };
  assert.equal(nothingToAdd(w), true);
  assert.equal(nothingToAdd({ ...w, native: null }), true);
  assert.equal(nothingToAdd({ ...w, native: { value: 100n, reserve: 100n } }), true, "only enough for the fee");
  assert.equal(nothingToAdd({ ...w, native: { value: 101n, reserve: 100n } }), false);
  assert.equal(nothingToAdd({ ...w, tokens: [0n, 1n] }), false);
  assert.equal(nothingToAdd({ ...w, tokens: [0n, undefined] }), false, "unread or failed");
  assert.equal(nothingToAdd({ ...w, native: { value: undefined, reserve: 100n } }), false);
  assert.equal(nothingToAdd({ ...w, listRead: false }), false, "what Add takes isn't known yet");
});

test("Add funds shows the address only to a real, empty mainnet wallet", () => {
  const s = { ready: true, nothing: true, testnet: false, paused: false, demo: false };
  assert.equal(addScreen(s), "address");
  assert.equal(addScreen({ ...s, nothing: false }), "form");
  assert.equal(addScreen({ ...s, ready: false }), "form", "mid-deposit, blocked or on another network");
  assert.equal(addScreen({ ...s, testnet: true }), "test-funds");
  assert.equal(addScreen({ ...s, demo: true }), "test-funds", "never a pretend wallet's address");
  assert.equal(addScreen({ ...s, paused: true }), "form", "no one is asked to send money that can't be added");
});

test("Home under $0: the wallet's money here, then money elsewhere, then a way in", () => {
  const s = { live: true, hasPrivate: false, privateKnown: true, walletHas: false, walletNothing: false, offer: false };
  assert.equal(homeNudge(s), "none", "the wallet is still being read, or a read failed");
  assert.equal(homeNudge({ ...s, walletHas: true, offer: true }), "wallet");
  assert.equal(homeNudge({ ...s, walletNothing: true, offer: true }), "offer");
  assert.equal(homeNudge({ ...s, offer: true }), "offer", "a wallet on another network");
  assert.equal(homeNudge({ ...s, walletNothing: true }), "ask");
  for (const off of [{ live: false }, { hasPrivate: true }, { privateKnown: false }]) {
    assert.equal(homeNudge({ ...s, walletHas: true, walletNothing: true, offer: true, ...off }), "none");
  }
});

test("the public money line: the amount, or none of it while amounts are hidden", () => {
  assert.equal(publicMoneyLine({ main: "$50.75", rest: null }, false), "Your $50.75 is in your public wallet below. Add it to make it private.");
  assert.equal(publicMoneyLine({ main: "$50.75", rest: "+ 20.00 EURC" }, false), "Your $50.75 + 20.00 EURC is in your public wallet below. Add it to make it private.");
  assert.equal(publicMoneyLine({ main: "$50.75", rest: null }, true), "Your money is in your public wallet below. Add it to make it private.");
  assert.equal(publicMoneyLine({ main: "$0.00", rest: null }, false), null);
});

test("Ask someone to pay you opens Receive", () => {
  const q = new URL(ASK_HREF, "https://www.gloam.trade").searchParams;
  assert.equal(q.get("tab"), "move");
  assert.equal(moveModeFromParam(q.get("mode")), "receive");
});

test("the pages: the wallet's address in full, no one named as a provider, no em dashes", () => {
  const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
  const view = read("components/app/FirstDeposit.tsx");
  assert.match(view, /break-all[^>]*>\{address\}</, "the whole address, never cut");
  assert.match(view, /copyText\(address\)/, "Copied is said only when it was");
  const shown = view.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  assert.ok(!/\u2014|\u2013/.test(shown));
  assert.match(read("components/app/ShieldView.tsx"), /screen === "address" \? \(\s*<WalletAddressToFund/);
  assert.match(read("components/app/SolanaVault.tsx"), /screen === "address" \? \(\s*<WalletAddressToFund/);
});

console.log(`\n${passed} passed`);
