/**
 * One Send over every place money sits (src/money/sources.ts):
 *
 *  - an address that belongs to one chain is known as that chain's, and a 0x
 *    wallet, an @name, a Gloam address or half an address as none of them
 *  - the money picked for an address has enough when any does, dollars first,
 *    and never stands in dollars for a coin that isn't one
 *  - an amount is only carried to another coin when it means the same there
 *  - an account that never opened, or holds nothing, isn't offered
 *
 * Run: npx tsx scripts/selftest-sources.mts
 */
import assert from 'node:assert/strict';

import type { ChainKey } from '../src/money/chains/keys.ts';
import { bestOn, bestVault, carryTo, chainOfAddress, chainPotKey, chainPots, paidFromVaults, placeOf, potKey } from '../src/money/sources.ts';

// ---- whose address it is
const SOL = '8kvtHN7Ygt53MQPSvhcKMWBVtkrV57qsxMV68oSdRWkd';
const STARK = '0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7';
const EVM = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const XLM = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
assert.equal(chainOfAddress(SOL), 'solana');
assert.equal(chainOfAddress(`  ${SOL}\n`), 'solana', 'spaces round a pasted address');
assert.equal(chainOfAddress(STARK), 'starknet');
assert.equal(chainOfAddress(XLM), 'stellar');
for (const none of ['', EVM, EVM.toLowerCase(), '@ada', 'gloamr1.abcdefghijklmnopqrstuvwxyz', SOL.slice(0, 20), STARK.slice(0, 40), 'https://www.gloam.trade/r#8Kd93LmQ2x', 'hello'])
  assert.equal(chainOfAddress(none), null, `not one chain's: ${none}`);

for (const yes of ['@ada', '@ADA_1', 'gloamr1.abcdefghijklmnopqrstuvwxyz', 'gloamr3abcdefghijklmnopqrstuvwxyz0123']) assert.equal(paidFromVaults(yes), true, yes);
for (const no of ['', '@', '@ab', 'ada', EVM, SOL, STARK, 'gloamr1.short']) assert.equal(paidFromVaults(no), false, no);

// ---- which money pays it
const acct = (chain: ChainKey, id: string, balances: Record<string, bigint>, address = `${id}-address`) => ({ id, chain, address, balances });
const one = acct('solana', 's1', { usdc: 5_000_000n, sol: 9_000_000_000n });
const two = acct('solana', 's2', { usdc: 1_000_000n, usdt: 80_000_000n });
const star = acct('starknet', 'k1', { usdc: 30_000_000n });
const pots = chainPots([one, two, star, acct('solana', 's3', { usdc: 0n }), acct('starknet', 'k2', { usdc: 7_000_000n }, '')]);
assert.deepEqual(pots.map(chainPotKey).sort(), ['k1:usdc', 's1:sol', 's1:usdc', 's2:usdc', 's2:usdt'], 'nothing empty, and nothing from an account with no address');

const pick = (chain: ChainKey, typed: string) => {
  const got = bestOn(pots, chain, typed);
  return got && chainPotKey(got);
};
assert.equal(pick('solana', '4'), 's2:usdt', 'the fullest dollars that have enough');
assert.equal(pick('solana', '80'), 's2:usdt', 'all of it');
assert.equal(pick('solana', '500'), 's2:usdt', 'none has enough: the fullest, and the page says it is short');
assert.equal(pick('starknet', '0'), 'k1:usdc');
assert.equal(pick('stellar', '1'), null, 'no money there');
const onlySol = chainPots([acct('solana', 's4', { sol: 2_000_000_000n })]);
assert.equal(chainPotKey(bestOn(onlySol, 'solana', '1')!), 's4:sol', 'a coin that isn’t dollars only when there are none');

const vault = (symbol: string, stable: boolean, total: bigint, largest: bigint, decimals = 6, multi?: bigint) => ({ net: { chainId: 1, vault: 'new' }, token: { symbol, decimals }, stable, totalWei: total, largestWei: largest, ...(multi === undefined ? {} : { multiWei: multi }) });
const eth = vault('ETH', false, 5n * 10n ** 18n, 5n * 10n ** 18n, 18);
const usdc = vault('USDC', true, 50_000_000n, 10_000_000n);
const usdt = vault('USDT', true, 20_000_000n, 20_000_000n);
const usdg = vault('USDG', true, 40_000_000n, 5_000_000n, 6, 35_000_000n);
assert.equal(bestVault([eth, usdc, usdt], '8'), usdc);
assert.equal(bestVault([eth, usdc, usdt], '15'), usdt, 'the one that can pay it in one go, not the bigger one that can’t');
assert.equal(bestVault([eth, usdt, usdg], '30'), usdg, 'several notes together count where one payment can use them');
assert.equal(bestVault([eth, usdc], '900'), usdc, 'never the coin that isn’t dollars for an amount in dollars');
assert.equal(bestVault([eth], '1'), eth);
assert.equal(bestVault([], '1'), null);
assert.notEqual(potKey({ net: { chainId: 8453, vault: 'old' }, token: { symbol: 'USDC' } }), potKey({ net: { chainId: 8453, vault: 'new' }, token: { symbol: 'USDC' } }), 'the old vault’s money is its own');

// ---- what goes along
const c = { typed: '12.50', to: SOL, asLink: false, step: 'review' as const };
const usd = (symbol: string) => ({ symbol, stable: true });
assert.deepEqual(carryTo(c, usd('USDG'), usd('USDC')), c, 'dollars to dollars');
assert.deepEqual(carryTo(c, { symbol: 'SOL', stable: false }, { symbol: 'SOL', stable: false }), c, 'the same coin');
assert.deepEqual(carryTo(c, { symbol: 'ETH', stable: false }, usd('USDC')), { ...c, typed: '0', step: 'amount' }, '12.5 ETH is not 12.50 USDC');
assert.deepEqual(carryTo(c, usd('USDC'), { symbol: 'SOL', stable: false }), { ...c, typed: '0', step: 'amount' }, '12.50 USDC is not 12.5 SOL');

// ---- where it says it is
const short = (a: string) => a.slice(0, 2);
assert.equal(placeOf(pots.find((x) => x.account.id === 'k1')!, pots, short), 'Starknet');
assert.equal(placeOf(pots.find((x) => x.account.id === 's1')!, pots, short), 'Solana, s1', 'two accounts there: which one');

console.log('ok: one Send over the vaults and the accounts');
