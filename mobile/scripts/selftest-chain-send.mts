/**
 * Paying and cashing out from Solana and Starknet private accounts on the phone
 * (src/money/chains/rules.ts, used by the review and by the chains engine):
 *
 *  - the Solana cash-out split matches gloam.trade's cashOutSplit (0.5%,
 *    rounded down, none when it rounds to nothing or goes to the treasury)
 *  - the treasury and the Starknet pool and token are the SDK's and gloam.trade's
 *  - an EVM address is refused on both chains, before anything is proven
 *  - amounts parse exactly, refuse too many places, and Max writes back in full
 *  - the send sheet (src/money/chains/sendForm.ts) slides only with an amount, someone
 *    to pay and every check answered, and says what is wrong as soon as it is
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
  shortAddress,
  solanaAddressProblem,
  solanaCashOutSplit,
  starknetAddressProblem,
  stellarAddressProblem,
  stellarCashOutSplit,
  stellarPrivateProblem,
  unitsInput,
  unitsText,
} from '../src/money/chains/rules';
import { CHAIN_ASSETS } from '../src/money/chains/assets';
import { heldFirst, sendGate, type SendForm } from '../src/money/chains/sendForm';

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

// Stellar: addresses with their check, and the vault's cut of a cash out
const G = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
for (const a of [G, 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN']) assert.equal(stellarAddressProblem(a), null, a);
for (let i = 1; i < G.length; i++) {
  const typo = G.slice(0, i) + (G[i] === 'A' ? 'B' : 'A') + G.slice(i + 1);
  assert.equal(stellarAddressProblem(typo), 'Not a Stellar address', `a typo at ${i}`);
}
assert.match(stellarAddressProblem('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913') ?? '', /EVM address/);
assert.match(stellarAddressProblem(`M${'A'.repeat(68)}`) ?? '', /start with M/);
assert.equal(stellarAddressProblem(`C${G.slice(1)}`), 'Not a Stellar address', 'a contract is not a wallet');
const gs1 = `gs1.${'B'.repeat(1666)}.0123456789ab`;
assert.match(stellarAddressProblem(gs1) ?? '', /Use Send/);
assert.equal(stellarPrivateProblem(gs1), null);
assert.match(stellarPrivateProblem(gs1, gs1) ?? '', /your own/);
assert.match(stellarPrivateProblem(gs1.slice(0, -1)) ?? '', /isn't the whole address/);
assert.match(stellarPrivateProblem(gs1.replace('gs1', 'gst1')) ?? '', /testnet/);
assert.match(stellarPrivateProblem(G) ?? '', /public Stellar address/);
assert.match(stellarPrivateProblem('hello') ?? '', /Not a private address/);
assert.equal(shortAddress(gs1), 'gs1.BBBBBB…6789ab');
assert.equal(shortAddress(G), 'GBBD47…FLA5');
// the web's cashOutFee, as written there (app/src/lib/stellarPrivate/flow)
const webCashOutFee = (amount: bigint, bps: number) => (amount * BigInt(bps)) / 10_000n;
for (const n of [1n, 199n, 200n, 10_000_001n]) {
  const cut = stellarCashOutSplit(n, 50);
  assert.equal(cut.fee, webCashOutFee(n, 50), `the web's fee of ${n}`);
  assert.equal(cut.out + cut.fee, n);
}

// the sheet: 100 USDC held on Starknet, a 0.25 fee, 10 to an account that can be paid
const usdc = CHAIN_ASSETS.starknet[0]!;
const form = (over: Partial<SendForm> & { typed?: string }): SendForm => {
  const { typed, ...rest } = over;
  const amount = typed ?? '10';
  return { asset: usdc, amount, value: parseUnits(amount, 6), balance: 100_000_000n, fees: 250_000n, manyFees: false, relay: 'on', link: false, to: '0x1', toProblem: null, payee: 'ok', out: null, ...rest };
};
const gate = (over: Partial<SendForm> & { typed?: string }) => sendGate(form(over));
const clear = { amount: null, to: null, stuck: null, missing: null };
assert.deepEqual(gate({}), { ...clear, complete: true, ready: true });
// nothing typed is missing, never wrong; the amount comes first, then who
for (const typed of ['', ' ', '.', '0', '0.', '0.00']) assert.deepEqual(gate({ typed }), { ...clear, missing: 'amount', complete: false, ready: false }, `"${typed}"`);
assert.deepEqual(gate({ to: '', payee: null }), { ...clear, missing: 'to', complete: false, ready: false });
assert.deepEqual(gate({ typed: '', to: '', payee: null }).missing, 'amount');
assert.deepEqual(gate({ to: '', payee: null, link: true, manyFees: true, fees: 750_000n }), { ...clear, complete: true, ready: true }, 'a link needs no one');
// too much: the fee counts, and is named once it is known
assert.equal(gate({ typed: '99.75' }).ready, true);
assert.equal(gate({ typed: '99.76' }).amount, 'More than you hold, with Gloam’s fee of 0.25 USDC');
assert.equal(gate({ typed: '99.76', manyFees: true, fees: 750_000n }).amount, 'More than you hold, with Gloam’s fees of 0.75 USDC');
assert.equal(gate({ typed: '100.01' }).amount, 'More than you hold');
assert.equal(gate({ typed: '1.0000001' }).amount, 'USDC goes to 6 decimal places');
assert.equal(gate({ typed: '1.2.3' }).amount, 'Not an amount');
assert.equal(gate({ typed: '100.01' }).complete, false);
// a wrong address, or one that can't be paid privately
assert.equal(gate({ toProblem: 'Not a Starknet address', payee: null }).to, 'Not a Starknet address');
assert.match(gate({ payee: 'closed' }).to ?? '', /no private account/);
assert.equal(gate({ payee: 'closed' }).complete, false);
// checks still out: everything shows, nothing slides
for (const over of [{ relay: 'reading' }, { payee: 'reading' }, { payee: 'failed' }, { out: { name: 'Base', price: 'reading' } }] as Partial<SendForm>[]) {
  assert.deepEqual(gate(over), { ...clear, complete: true, ready: false }, JSON.stringify(over));
}
assert.equal(gate({ relay: 'reading', fees: 0n, typed: '99.9' }).amount, null, 'no fee is guessed before the relay said it');
// off: said plainly, and never slides
assert.match(gate({ relay: 'off' }).stuck ?? '', /Paused/);
assert.equal(gate({ relay: 'off' }).ready, false);
assert.match(gate({ out: { name: 'Base', price: 'off' } }).stuck ?? '', /Base is paused/);
assert.equal(gate({ out: { name: 'Base', price: 'off' } }).ready, false);
assert.equal(gate({ typed: '0.05', out: { name: 'Base', price: 'short' } }).amount, 'That is less than the transfer fee');
// Solana has no relay to wait for
assert.equal(gate({ relay: null, payee: null, fees: 0n }).ready, true);
// dollars first, the largest one on top, and nothing that isn't held
assert.deepEqual(heldFirst(CHAIN_ASSETS.solana, { sol: 5n, usdc: 1n, usdt: 9n, zec: 0n }).map((x) => x.id), ['usdt', 'usdc', 'sol']);
assert.deepEqual(heldFirst(CHAIN_ASSETS.solana, { sol: 5n }).map((x) => x.id), ['sol']);

console.log('selftest-chain-send: ok');
