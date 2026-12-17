/**
 * Self-test: Max for a private landing paid in a stablecoin never asks for more
 * than the wallet holds, and when the private route still says the wallet is
 * short, the panel offers the amount it does cover (lib/bridge
 * privateLandingAllowance, privateLandingMax, privateLandingFit, paysLandingCoin;
 * BridgeIn; app/api/bridge/private).
 *
 * The founder paid USDC from a Solana wallet holding 93.31 into the private
 * balance on Base and pressed Max. Max priced the whole balance on the public
 * route (93.128362 out, a 0.18 fee), kept a quarter over and set 93.07. The
 * private route costs more, since the deposit runs on arrival: it wanted
 * 93.338349 for 93.07, and Continue failed with "That wallet doesn't hold
 * enough". Covered here:
 *  - Max takes the network's private-landing allowance off too, and in that case
 *    leaves room for what the private route really charged
 *  - Max, across sizes and fees, stays under the balance when the private route
 *    costs the public fee with a quarter over plus up to the allowance
 *  - with no price, 0.5% and the allowance come off
 *  - the fit for the founder's case covers the need, with room for the cost to
 *    move; none when the balance already covers it or it falls under the minimum
 *  - only a wallet paying the stablecoin that lands gets the offer
 *  - the panel and the route are wired that way: one price for Max, the need
 *    beside the words on every "doesn't hold enough", one line with a chip
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-bridge-private-max.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const {
  BRIDGE_DESTINATIONS,
  ETHEREUM_PRIVATE_MIN_USD,
  PRIVATE_LANDING_ALLOWANCE_DEFAULT_USD,
  paysLandingCoin,
  privateLandingAllowance,
  privateLandingFit,
  privateLandingMax,
} = await import("../src/lib/bridge");

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok  ${name}`);
}

// The founder's case, 2026-12-13: the public price of the whole balance (read back
// from gloam.trade/api/bridge/quote the same day) and the private route's refusal.
const WHOLE = 93.31;
const PUBLIC_OUT = 93.128362;
const TYPED = 93.07;
const NEED = 93.338349;
const PRIVATE_COST = NEED - TYPED; // 0.268349
const PUBLIC_FEE = WHOLE - PUBLIC_OUT; // 0.181638
const base = { family: "base" as const };
const cents = /^\d+(\.\d{1,2})?$/;

test("the old Max reproduced: a quarter over the public fee gave 93.07, which the private route can't fill", () => {
  const old = Math.floor((WHOLE - PUBLIC_FEE * 1.25 - 0.01) * 100) / 100;
  assert.equal(old, TYPED);
  assert.ok(old + PRIVATE_COST > WHOLE, "93.07 needed 93.338349 of 93.31");
});

test("Max now takes Base's private-landing allowance off too, and the private route's real cost fits", () => {
  const max = privateLandingMax({ whole: WHOLE, publicOut: PUBLIC_OUT, allowance: privateLandingAllowance(base) });
  assert.match(max, cents);
  assert.equal(max, "92.87");
  assert.ok(Number(max) + PRIVATE_COST <= WHOLE, `${max} + ${PRIVATE_COST.toFixed(6)} within ${WHOLE}`);
  // and it would still fit with the private route's cost a quarter higher than it was
  assert.ok(Number(max) + PRIVATE_COST * 1.25 <= WHOLE);
});

test("the allowances cover what was measured: Base's extra that day, 0.29 elsewhere, 2.91 on Ethereum", () => {
  const extraOnBase = PRIVATE_COST - PUBLIC_FEE; // about 0.087
  assert.ok(privateLandingAllowance(base) >= extraOnBase * 2, "twice Base's extra, for its gas moving");
  assert.ok(PRIVATE_LANDING_ALLOWANCE_DEFAULT_USD > 0.29);
  assert.ok(privateLandingAllowance({ family: "ethereum" }) > 2.91);
  for (const family of Object.keys(BRIDGE_DESTINATIONS) as (keyof typeof BRIDGE_DESTINATIONS)[]) {
    const a = privateLandingAllowance({ family });
    assert.ok(a > 0 && a < 5, `${family}: ${a}`);
  }
  assert.equal(privateLandingAllowance({ family: "tempo" }), PRIVATE_LANDING_ALLOWANCE_DEFAULT_USD);
});

test("across sizes and fees, Max plus the private cost (the public fee a quarter higher, plus the allowance) stays within the balance", () => {
  let checked = 0;
  for (const family of ["base", "ethereum", "robinhood", "tempo", "bnb", "elysium", "arc", "arbitrum"] as const) {
    const allowance = privateLandingAllowance({ family });
    for (const whole of [1.5, 2, 5, 9.99, 25, 93.31, 100, 826.32, 1234.56, 9999.99, 25000]) {
      for (const share of [0, 0.0005, 0.002, 0.01, 0.03]) {
        const fee = whole * share + 0.01;
        if (fee >= whole) continue;
        const max = privateLandingMax({ whole, publicOut: whole - fee, allowance });
        assert.match(max, cents, `${family} ${whole} ${share}: ${max}`);
        const m = Number(max);
        assert.ok(m >= 0);
        if (m > 0) assert.ok(m + fee * 1.25 + allowance <= whole + 1e-9, `${family} ${whole} ${share}: ${max}`);
        checked++;
      }
    }
  }
  assert.ok(checked > 300);
});

test("no usable price: 0.5% and the allowance come off; a balance too small for the allowance gives 0", () => {
  const allowance = privateLandingAllowance(base);
  for (const publicOut of [null, NaN, 0, -1, WHOLE + 1]) {
    assert.equal(privateLandingMax({ whole: WHOLE, publicOut, allowance }), String(Math.floor((WHOLE * 0.995 - allowance) * 100) / 100), String(publicOut));
  }
  assert.equal(privateLandingMax({ whole: 0.1, publicOut: 0.09, allowance }), "0");
  assert.equal(privateLandingMax({ whole: 0.1, publicOut: null, allowance }), "0");
});

test("Max rounds down to whole cents, without float error taking a cent off", () => {
  // 100 - 0.4 * 1.25 - 0.2 - 0.01 = 99.29 exactly; floating point makes it 99.28999...
  assert.equal(privateLandingMax({ whole: 100, publicOut: 99.6, allowance: 0.2 }), "99.29");
  assert.equal(privateLandingMax({ whole: 100, publicOut: 99.6001, allowance: 0.2 }), "99.29");
  assert.equal(privateLandingMax({ whole: 100, publicOut: 99.5999, allowance: 0.2 }), "99.28");
});

test("the fit for the founder's case covers the need, with room for the route's cost to move", () => {
  const fit = privateLandingFit({ typed: TYPED, need: NEED, balance: WHOLE, min: 1 });
  assert.equal(fit, "92.96");
  const f = Number(fit);
  assert.ok(f + PRIVATE_COST <= WHOLE, `${fit} needs about ${(f + PRIVATE_COST).toFixed(6)} of ${WHOLE}`);
  assert.ok(f + PRIVATE_COST * 1.25 <= WHOLE, "and a quarter more cost still fits");
  assert.ok(f < TYPED);
});

test("the fit: whole cents under the typed amount; none when the balance covers the need, under the minimum, or unreadable", () => {
  // a bigger shortfall
  assert.equal(privateLandingFit({ typed: 500, need: 500.9, balance: 300, min: 1 }), "298.86");
  // the balance covers the order: what's missing is the network fee, a smaller amount won't help
  assert.equal(privateLandingFit({ typed: TYPED, need: NEED, balance: NEED, min: 1 }), null);
  assert.equal(privateLandingFit({ typed: TYPED, need: NEED, balance: 100, min: 1 }), null);
  // under the private minimum: Ethereum's is 25
  assert.equal(privateLandingFit({ typed: 30, need: 33, balance: 26, min: ETHEREUM_PRIVATE_MIN_USD }), null);
  assert.equal(privateLandingFit({ typed: 30, need: 33, balance: 29, min: ETHEREUM_PRIVATE_MIN_USD }), "25.24");
  assert.equal(privateLandingFit({ typed: 1.5, need: 1.8, balance: 0.9, min: 1 }), null);
  for (const bad of [NaN, Infinity]) {
    assert.equal(privateLandingFit({ typed: bad, need: NEED, balance: WHOLE, min: 1 }), null);
    assert.equal(privateLandingFit({ typed: TYPED, need: bad, balance: WHOLE, min: 1 }), null);
    assert.equal(privateLandingFit({ typed: TYPED, need: NEED, balance: bad, min: 1 }), null);
  }
  assert.equal(privateLandingFit({ typed: 0, need: 1, balance: 0.5, min: 1 }), null);
  for (const [typed, need, balance] of [[10, 10.4, 10.1], [93.07, 93.338349, 93.31], [2500, 2503.1, 2400], [26, 28.9, 27.5]] as const) {
    const fit = privateLandingFit({ typed, need, balance, min: 1 });
    assert.ok(fit !== null && /^\d+\.\d{2}$/.test(fit), `${typed}: ${fit}`);
    assert.ok(Number(fit) + (need - typed) <= balance, `${typed}: ${fit} covers the need at the same cost`);
  }
});

test("only a wallet paying the stablecoin that lands gets the offer", () => {
  const usdc = { symbol: "USDC" };
  assert.equal(paysLandingCoin({ symbol: "USDC", stable: true }, usdc), true);
  assert.equal(paysLandingCoin({ symbol: "USDC.e", stable: true }, usdc), true, "bridged USDC is USDC");
  assert.equal(paysLandingCoin({ symbol: "USDT", stable: true }, usdc), false);
  assert.equal(paysLandingCoin({ symbol: "USDT", stable: true }, { symbol: "USDT" }), true, "BNB Chain lands USDT");
  assert.equal(paysLandingCoin({ symbol: "SOL" }, usdc), false);
  assert.equal(paysLandingCoin({ symbol: "ETH" }, { symbol: "USDG" }), false);
  assert.equal(paysLandingCoin({ symbol: "USDG", stable: true }, { symbol: "USDG" }), true);
});

const view = readFileSync(new URL("../src/components/app/BridgeIn.tsx", import.meta.url), "utf8");
const route = readFileSync(new URL("../src/app/api/bridge/private/route.ts", import.meta.url), "utf8");

test("the panel's Max is still one price, with the network's allowance taken off", () => {
  const body = view.match(/async function privateMax\(balance: bigint\) \{[\s\S]*?\n {2}\}\n/)?.[0] ?? "";
  assert.ok(body.length > 0);
  assert.equal(body.match(/fetch\(/g)?.length, 1, "one request");
  assert.match(body, /"\/api\/bridge\/quote"/);
  assert.match(body, /const allowance = privateLandingAllowance\(network\);/);
  assert.equal(body.match(/privateLandingMax\(\{ whole, publicOut: /g)?.length, 2, "priced and unpriced both go through it");
  assert.doesNotMatch(body, /fee \* 1\.25/, "the math lives in lib/bridge, where it is tested");
});

test("the route puts what the order needs beside the words, on every \"doesn't hold enough\"", () => {
  assert.match(route, /const short = \(held\?: bigint \| null\) =>\s*fail\(400, notEnough, \{\s*need: formatUnits\(inAmount, token\.decimals\),\s*\.\.\.\(held != null \? \{ have: formatUnits\(held, token\.decimals\) \} : \{\}\),/);
  // Solana, the swap on this chain, and a cross-chain EVM wallet (with its balance)
  assert.match(route, /if \(built\.reason === "funds"\) return short\(\);/);
  assert.match(route, /\? short\(\) : fail\(400, ROUTE_BUSY\)/);
  assert.match(route, /if \(held !== null && held < inAmount\) return short\(held\);/);
  assert.equal(route.match(/fail\(400, notEnough\b/g)?.length, 1, "notEnough goes out only through short()");
  // the words themselves are unchanged
  assert.match(route, /`That wallet doesn't hold enough for this\. It needs \$\{sendAmount\} \$\{token\.symbol\} on \$\{chain\.name\}, plus a little for the network fee\.`/);
});

test("the panel offers the fit in one line with a chip, only for the coin that lands and while that amount is typed", () => {
  assert.match(view, /throw new PrivateQuoteError\(json\?\.error \?\? \{ message: "Something went wrong\. Try again\." \}\)/);
  assert.match(view, /!paysLandingCoin\(token, dest\.token\)\) return null;/);
  assert.match(view, /privateLandingFit\(\{ typed: Number\(typed\), need: Number\(err\.need\), balance, min: privateBridgeMinUsd\(network\) \}\)/);
  assert.match(view, /const use = step === "price" \? walletFit\(err, amount\) : null;/);
  assert.match(view, /stage\.fit\.typed === amount \? stage\.fit\.use : null/);
  assert.match(view, /Your wallet covers about \{displayAmountText\(fitUse\)\} \{dest\.token\.symbol\}\./);
  assert.match(view, /Use \{displayAmountText\(fitUse\)\}/);
  assert.match(view, /setAmount\(fitUse\);\s*setStage\(\{ kind: "form", error: null \}\);/);
});

test("no em dashes, and no provider named in the new words", () => {
  const lib = readFileSync(new URL("../src/lib/bridge.ts", import.meta.url), "utf8");
  for (const src of [lib, view, route]) assert.ok(!src.includes("—"));
  const line = view.match(/Your wallet covers about[^<]*/)?.[0] ?? "";
  assert.ok(line.length > 0);
  assert.doesNotMatch(line, /Relay|Solana|Phantom/);
});

console.log(`\nbridge private max: ${passed} passed`);
