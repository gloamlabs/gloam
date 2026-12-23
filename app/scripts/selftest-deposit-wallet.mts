import assert from "node:assert/strict";
import { chainTxGasCap } from "../src/lib/relay/txGasCap";
process.env.NEXT_PUBLIC_PQ_VAULTS = "1";
const { approveGasFor, depositGasFor, gasFor, nativeGasReserve, nativeDepositGas, SHIELD_BOUND_GAS_LIMIT } = await import("../src/lib/shield");

for (const chain of [1, 8453]) {
  const gas = depositGasFor(chain, true)!;
  assert.equal(gas, 8_500_000n);
  assert.ok(gas > 5_600_000n, "headroom over observed Base shield gas");
  assert.ok(gas <= chainTxGasCap(chain));
  assert.equal(depositGasFor(chain, false), undefined, "legacy deposit still estimates");
  assert.equal(approveGasFor(chain), undefined, "approval does not use proof gas");
  assert.equal(nativeDepositGas(chain), gas, "Max reserves for the actual deposit limit");
  assert.equal(nativeGasReserve(chain, 1_000_000_000n), gas * 3_000_000_000n);
}
for (const chain of [4663, 46630, 4217, 42431, 84532, 11155111, 56, 99901]) {
  assert.equal(depositGasFor(chain, true), gasFor(chain, SHIELD_BOUND_GAS_LIMIT));
}
console.log("deposit wallet gas: passed");
