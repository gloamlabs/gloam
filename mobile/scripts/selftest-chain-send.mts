/**
 * Paying and cashing out from Solana and Starknet private accounts on the phone
 * (src/money/chains/rules.ts, used by the review and by the chains engine):
 *
 *  - the Solana cash-out split matches gloam.trade's cashOutSplit (0.5%,
 *    rounded down, none when it rounds to nothing or goes to the treasury)
 *  - the treasury and the Starknet pool and token are the SDK's and gloam.trade's
 *  - an EVM address is refused on both chains, before anything is proven
 *  - amounts parse exactly, refuse too many places, and Max writes back in full
 *
 * Run: npx tsx scripts/selftest-chain-send.mts
 */
import assert from 'node:assert/strict';

import { STARKNET_ASSETS, STARKNET_MAINNET_POOL } from '@gloamtrade/sdk/starknet';

import {
  CASH_OUT_FEE_BPS,
  SOLANA_TREASURY,
  STARKNET_CONTRACTS,
  parseUnits,
  solanaAddressProblem,
  solanaCashOutSplit,
  starknetAddressProblem,
  unitsInput,
  unitsText,
} from '../src/money/chains/rules';

// gloam.trade, app/src/lib/solanaRings/cashOutFee.ts and lib/cashOutFee.ts (main, 20 Dec 2026)
assert.equal(SOLANA_TREASURY, 'HzBmGsdh5WkKDg2ZAgn6yW9pyXR3qbUHNLL2Jb1F1gA8');
assert.equal(CASH_OUT_FEE_BPS, 50);

// the web's cashOutSplit, as written there
function webSplit(amount: bigint, to: string): { out: bigint; fee: bigint } {
  if (amount <= 0n || to === SOLANA_TREASURY) return { out: amount, fee: 0n };
  const fee = (amount * 50n) / 10_000n;
  return fee > 0n && fee < amount ? { out: amount - fee, fee } : { out: amount, fee: 0n };
}
const someone = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
for (const amount of [0n, 1n, 199n, 200n, 201n, 1_000_000n, 12_345_678n, 10n ** 18n]) {
  assert.deepEqual(solanaCashOutSplit(amount, someone), webSplit(amount, someone), `split ${amount}`);
  const s = solanaCashOutSplit(amount, someone);
  assert.equal(s.out + s.fee, amount, 'nothing lost or made in the split');
}
assert.deepEqual(solanaCashOutSplit(1_000_000n, someone), { out: 995_000n, fee: 5_000n });
assert.deepEqual(solanaCashOutSplit(199n, someone), { out: 199n, fee: 0n }, 'a fee that rounds to nothing is none');
assert.deepEqual(solanaCashOutSplit(1_000_000n, SOLANA_TREASURY), { out: 1_000_000n, fee: 0n }, 'no fee to the treasury');

// Starknet contracts are the SDK's
assert.ok(
  STARKNET_CONTRACTS.some((c) => BigInt(c) === BigInt(STARKNET_MAINNET_POOL)),
  'pool listed',
);
for (const a of STARKNET_ASSETS.mainnet)
  assert.ok(
    STARKNET_CONTRACTS.some((c) => BigInt(c) === BigInt(a.address)),
    `${a.symbol} listed`,
  );

// addresses
const evm = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
assert.match(solanaAddressProblem(evm) ?? '', /EVM/);
assert.equal(solanaAddressProblem(someone), null);
assert.match(solanaAddressProblem(someone, someone) ?? '', /itself/);
assert.match(solanaAddressProblem('0OIl' + someone.slice(4)) ?? '', /Not a Solana/);
assert.match(solanaAddressProblem('') ?? '', /Enter/);

const stark = '0x0596e1e7c4e1ed3d6e8a4fe1d7e0c35e2a8b1b2e4c8cf1f3d0a5f1e2b3c4d5e6';
assert.equal(starknetAddressProblem(stark), null);
assert.match(starknetAddressProblem(evm) ?? '', /EVM/, 'a 20-byte address is refused on Starknet');
assert.match(starknetAddressProblem(evm.toLowerCase()) ?? '', /EVM/);
assert.match(starknetAddressProblem('0x' + '0'.repeat(24) + evm.slice(2)) ?? '', /EVM/, 'zero-padded EVM address');
assert.match(starknetAddressProblem(STARKNET_MAINNET_POOL) ?? '', /contract/);
assert.match(starknetAddressProblem(stark, stark.replace('0x0', '0x')) ?? '', /own account/);
assert.match(starknetAddressProblem('0x' + '8'.repeat(64)) ?? '', /Not a Starknet/, 'above 2^251');
assert.match(starknetAddressProblem(someone) ?? '', /Not a Starknet/);

// amounts
assert.equal(parseUnits('12.5', 6), 12_500_000n);
assert.equal(parseUnits('0.000001', 6), 1n);
assert.equal(parseUnits('0.0000001', 6), null, 'more places than the token has');
assert.equal(parseUnits('1,000.25', 6), 1_000_250_000n);
assert.equal(parseUnits('.5', 9), 500_000_000n);
assert.equal(parseUnits('5.', 9), 5_000_000_000n);
assert.equal(parseUnits('', 6), null);
assert.equal(parseUnits('.', 6), null);
assert.equal(parseUnits('1.2.3', 6), null);
assert.equal(parseUnits('-1', 6), null);
assert.equal(parseUnits('1e6', 6), null);
for (const [u, d] of [
  [12_500_000n, 6],
  [1n, 6],
  [0n, 9],
  [123_456_789_012n, 9],
  [10n ** 8n, 8],
] as const) {
  assert.equal(parseUnits(unitsInput(u, d), d), u, `Max round trip ${u}`);
}
assert.equal(unitsText(12_500_000n, 6, true), '12.50');
assert.equal(unitsText(1_234_567_890n, 9, false), '1.234567');
assert.equal(unitsText(500_000_000n, 9, false), '0.50');

console.log('selftest-chain-send: ok');
