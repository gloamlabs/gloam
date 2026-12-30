/**
 * Self-test: the bring-over panel never greys its button without saying why
 * (lib/bridge bridgeAmountOk, bridgeFormReason, payAmountText; BridgeIn).
 *
 * The founder opened it on BNB Chain mainnet, paying ETH on Robinhood Chain into
 * USDT privately, typed 0.01 and got a grey Continue with no reason: a private
 * landing takes at least 1 USDT. Covered here:
 *  - every amount bridgeAmountOk refuses has a reason, and one it takes has none
 *  - the reasons themselves: the private minimum, two places, commas, a stray dot,
 *    the bridge's limits, zero, what the wallet holds and what that buys, a
 *    missing refund address
 *  - a coin amount in an estimate keeps six places, so it never reads "<0.01 ETH"
 *  - the panel labels what you pay and what you get, shows the cost in the coin
 *    under the amount with Max, and dropped the "not the ETH" workaround line
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-bridge-reason.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { BRIDGE_MAX_USD, ETHEREUM_PRIVATE_MIN_USD, bridgeAmountOk, bridgeFormReason, payAmountText, privateBridgeMinUsd } = await import(
  "../src/lib/bridge"
);

const { amountChars, amountTextError } = await import("../src/lib/amountText");

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok  ${name}`);
}

type Form = Parameters<typeof bridgeFormReason>[0];
const privately = (amount: string, extra: Partial<Form> = {}): Form => ({
  amount,
  privately: true,
  symbol: "USDT",
  stable: true,
  decimals: 2,
  privateMin: 1,
  short: null,
  refund: null,
  ...extra,
});
const publicly = (amount: string, extra: Partial<Form> = {}): Form => ({
  amount,
  privately: false,
  symbol: "USDC",
  stable: true,
  decimals: 6,
  privateMin: 1,
  short: null,
  refund: null,
  ...extra,
});

test("a Gloam wallet with none of the paying chain's coin: says which coin and where, after the amount and balance", () => {
  const noFeeCoin = { chain: "Ethereum", coin: "ETH" };
  const says = "Your wallet has no ETH on Ethereum for the network fee. Send it a little ETH first.";
  assert.equal(bridgeFormReason(publicly("75.03013", { symbol: "USDT", noFeeCoin })), says);
  assert.equal(bridgeFormReason(privately("75", { noFeeCoin })), says);
  assert.equal(bridgeFormReason(publicly("", { noFeeCoin })), null);
  assert.match(bridgeFormReason(publicly("0.5", { noFeeCoin }))!, /^At least/);
  assert.equal(bridgeFormReason(publicly("75", { noFeeCoin: null })), null);
});

test("the founder's case: 0.01 USDT privately is under the minimum, and says so", () => {
  assert.equal(bridgeAmountOk({ amount: "0.01", privately: true, stable: false, privateMin: 1, overBalance: false }), false);
  assert.equal(bridgeFormReason(privately("0.01")), "At least 1.00 USDT.");
  assert.equal(bridgeFormReason(privately("0")), "At least 1.00 USDT.");
  assert.equal(bridgeFormReason(privately("1")), null);
  assert.equal(bridgeFormReason(privately("12.5")), null);
});

test("Ethereum's post-quantum vault: the higher floor is the reason", () => {
  const min = privateBridgeMinUsd({ key: "ethereum-mainnet", proofSystem: "pq" });
  assert.equal(min, ETHEREUM_PRIVATE_MIN_USD);
  assert.equal(bridgeFormReason(privately("10", { symbol: "USDC", privateMin: min })), "At least 25.00 USDC.");
  assert.equal(bridgeFormReason(privately("25", { symbol: "USDC", privateMin: min })), null);
});

test("what was typed: two places privately, no commas, no stray dot", () => {
  assert.equal(bridgeFormReason(privately("1.234")), "Use at most 2 decimal places.");
  assert.equal(bridgeFormReason(privately("1,250")), "Leave out the commas, like 1250.50.");
  assert.equal(bridgeFormReason(publicly("1,250")), "Leave out the commas, like 1250.50.");
  assert.equal(bridgeFormReason(privately(".5")), "Type it like 0.5.");
  assert.equal(bridgeFormReason(privately("5.")), "Type it like 5.00.");
  assert.equal(bridgeFormReason(privately("1,25")), "Use a dot for decimals, like 1.25.");
  assert.equal(bridgeFormReason(privately("1.2.3")), "Use one dot for decimals, like 12.50.");
});

test("nothing typed yet: no reason, the empty field says it", () => {
  for (const amount of ["", " ", "."]) {
    assert.equal(bridgeFormReason(privately(amount)), null, JSON.stringify(amount));
    assert.equal(bridgeFormReason(publicly(amount, { refund: { name: "Tron", typed: false } })), null, JSON.stringify(amount));
  }
});

test("a deposit address or the wallet: the bridge's limits, and above zero for a coin", () => {
  assert.equal(bridgeFormReason(publicly("0.5")), "At least 1.00 USDC.");
  assert.equal(bridgeFormReason(publicly("30000")), `At most 25,000.00 USDC.`);
  assert.equal(bridgeFormReason(publicly(String(BRIDGE_MAX_USD))), null);
  assert.equal(bridgeFormReason(publicly("0", { symbol: "ETH", stable: false, decimals: 18 })), "Type an amount above 0.");
  assert.equal(bridgeFormReason(publicly("0.0001", { symbol: "ETH", stable: false, decimals: 18 })), null);
});

test("short of money: what the wallet holds, and in a coin what that buys", () => {
  const coin = { wallet: "Your wallet on Robinhood Chain", holds: payAmountText(4_213_000_000_000_000n, 18, false), paySymbol: "ETH", buys: "12.40" };
  assert.equal(
    bridgeFormReason(privately("20", { short: coin })),
    "Your wallet on Robinhood Chain holds about 0.004213 ETH, enough for about 12.40 USDT."
  );
  assert.equal(
    bridgeFormReason(publicly("20", { short: { wallet: "Your wallet on Base", holds: payAmountText(5_000_000n, 6, true), paySymbol: "USDC", buys: null } })),
    "Your wallet on Base holds 5.00 USDC."
  );
  assert.equal(
    bridgeFormReason(publicly("1", { symbol: "ETH", stable: false, decimals: 18, short: { wallet: "This wallet", holds: "0.0042", paySymbol: "ETH", buys: null } })),
    "This wallet holds 0.0042 ETH."
  );
  // the amount's own problem comes first
  assert.equal(bridgeFormReason(privately("0.5", { short: coin })), "At least 1.00 USDT.");
});

test("a deposit address from Solana, Tron or Bitcoin needs a refund address", () => {
  assert.equal(bridgeFormReason(publicly("5", { refund: { name: "Tron", typed: false } })), "Add your Tron address below. A failed transfer comes back to it.");
  assert.equal(bridgeFormReason(publicly("5", { refund: { name: "Solana", typed: true } })), "Check your Solana address. It looks too short.");
  // the amount first
  assert.equal(bridgeFormReason(publicly("0.5", { refund: { name: "Tron", typed: false } })), "At least 1.00 USDC.");
});

test("every amount the button refuses has a reason; every one it takes has none", () => {
  // what the field can hold: amountChars keeps digits, dots and commas only
  const amounts = ["0", "0.", "0.01", "0.5", ".5", "1", "1.", "1.5", "1.25", "1.234", "12", "1,250", "1,25", "24.99", "25", "100", "25000", "25000.01", "30000", "1e5", "-1", "1.2.3", "007", "1.1234567"].map(amountChars);
  let refused = 0;
  for (const amount of amounts) {
    for (const priv of [true, false]) {
      for (const stable of [true, false]) {
        for (const privateMin of [1, ETHEREUM_PRIVATE_MIN_USD]) {
          for (const overBalance of [false, true]) {
            const ok = bridgeAmountOk({ amount, privately: priv, stable, privateMin, overBalance });
            const short = overBalance && !priv ? { wallet: "This wallet", holds: "0.0042", paySymbol: "ETH", buys: null } : null;
            const reason = bridgeFormReason({
              amount,
              privately: priv,
              symbol: priv || stable ? "USDC" : "ETH",
              stable: priv || stable,
              decimals: priv ? 2 : stable ? 6 : 18,
              privateMin,
              short,
              refund: null,
            });
            const label = JSON.stringify({ amount, priv, stable, privateMin, overBalance });
            if (!ok) {
              refused++;
              assert.ok(reason, `refused with no reason: ${label}`);
            } else {
              // a typo the button lets through (more places than the token has) keeps the
              // line the field always showed for it; nothing else speaks up
              assert.equal(reason, amountTextError(amount, priv ? 2 : stable ? 6 : 18), `taken, yet a reason: ${label}`);
            }
          }
        }
      }
    }
  }
  assert.ok(refused > 100, "the grid reaches the refusals");
});

test("a coin in an estimate keeps six places, cut down; a stablecoin two", () => {
  const e18 = 10n ** 18n;
  assert.equal(payAmountText(4_213_987_000_000_000n, 18, false), "0.004213");
  assert.equal(payAmountText(300_000_000_000_000n, 18, false), "0.0003");
  assert.equal(payAmountText(1n, 18, false), "<0.000001");
  assert.equal(payAmountText(15n * e18 / 10n, 18, false), "1.5");
  assert.equal(payAmountText(0n, 18, false), "0");
  assert.equal(payAmountText(-1n, 18, false), "0");
  assert.equal(payAmountText(727_493_821n, 6, true), "727.49");
});

const view = readFileSync(new URL("../src/components/app/BridgeIn.tsx", import.meta.url), "utf8");

test("the panel says what you pay and what you get", () => {
  assert.match(view, /label="You pay"/);
  assert.match(view, />\s*You pay\s*</);
  assert.match(view, />\s*You get\s*</);
  assert.match(view, /Private balance on \{dest\.chain\}/);
  assert.doesNotMatch(view, /not the \$\{token\.symbol\}/, "the workaround line is gone");
  assert.doesNotMatch(view, /label="Token"/);
});

test("the reason is drawn under the amount, from the same checks as the button", () => {
  assert.match(view, /const amountOk = bridgeAmountOk\(/);
  assert.match(view, /bridgeFormReason\(\{/);
  assert.match(view, /<FormReason text=\{reason\} \/>/);
  // the estimate in the coin, with Max beside it
  assert.match(view, /`About \$\{payAmountText\(coinCost, token\.decimals, false\)\} \$\{token\.symbol\}`/);
  // what the button checks didn't change
  assert.match(view, /disabled=\{!\(walletPays \? walletOk : amountOk && refundOk && !noFeeCoin\) \|\| stage\.kind === "loading" \|\| working !== null\}/);
});

test("no em dashes in the new copy", () => {
  const lib = readFileSync(new URL("../src/lib/bridge.ts", import.meta.url), "utf8");
  assert.ok(!lib.includes("—"));
  assert.ok(!view.includes("—"));
});

console.log(`\nbridge reason: ${passed} passed`);
