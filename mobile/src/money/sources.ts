/**
 * Everywhere a payment or cash out can be made from: each coin in each vault
 * (money/spend Pot), and each coin in a private account on a chain of its own
 * (money/chains). Send offers them on one list, and an address that only one
 * kind of them can pay picks it. Pure rules, checked by scripts/selftest-sources.mts.
 */
import { CHAIN_ASSETS, CHAIN_NETWORK, type ChainAsset } from './chains/assets';
import type { ChainKey } from './chains/keys';
import type { ChainRequest } from './chains/requests';
import { STELLAR_PRIVATE, sameAccount, solanaAddressProblem, starknetAddressProblem, stellarAddressProblem, unitsInput, unitsText } from './chains/rules';
import { heldFirst } from './chains/sendForm';

/** A coin held in a private account on a chain of its own. */
export type ChainPot<A = { id: string; chain: ChainKey; address: string; balances: Readonly<Record<string, bigint>> }> = { account: A; asset: ChainAsset; units: bigint };

/** What goes along when the money comes from somewhere else: the amount, who it is for, and the page it was on. */
export type Carry = { typed: string; to: string; asLink: boolean; step: 'amount' | 'to' | 'review'; /** What the person asking to be paid wrote. */ note?: string };

/**
 * The same payment from another coin. A number typed for one coin only means the same
 * for another when both are dollars, or it is the same coin: 0.5 ETH is not 0.50 USDC,
 * so then the amount is asked for again.
 */
export function carryTo(c: Carry, from: { symbol: string; stable: boolean }, to: { symbol: string; stable: boolean }): Carry {
  const same = from.symbol === to.symbol || (from.stable && to.stable);
  return same ? c : { ...c, typed: '0', step: 'amount' };
}

export const potKey = (x: { net: { chainId: number; vault?: string }; token: { symbol: string } }) => `${x.net.chainId}:${x.net.vault ?? ''}:${x.token.symbol}`;
export const chainPotKey = (x: ChainPot<{ id: string }>) => `${x.account.id}:${x.asset.id}`;

/** What the accounts hold, dollars first in each. An account that never opened has no address, and nothing to send. */
export function chainPots<A extends { id: string; chain: ChainKey; address: string; balances: Readonly<Record<string, bigint>> }>(accounts: readonly A[]): ChainPot<A>[] {
  return accounts.flatMap((account) => (account.address ? heldFirst(CHAIN_ASSETS[account.chain], account.balances).map((asset) => ({ account, asset, units: account.balances[asset.id] ?? 0n })) : []));
}

/** The chain of its own an address belongs to, when it can belong to no other network here. */
export function chainOfAddress(text: string): ChainKey | null {
  const t = text.trim();
  if (!t) return null;
  if (STELLAR_PRIVATE.test(t) || (t.startsWith('G') && !stellarAddressProblem(t))) return 'stellar';
  if (/^0x/i.test(t)) return t.length >= 52 && !starknetAddressProblem(t) ? 'starknet' : null;
  return solanaAddressProblem(t) ? null : 'solana';
}

/** Whether a private payment to `text` comes from the main balance: an @name or a Gloam address. */
export const paidFromVaults = (text: string) => /^(@[a-z0-9_]{3,}|gloamr[123][.0-9A-Za-z_-]{20,})$/i.test(text.trim());

/**
 * Which of `pots` pays the amount `typed` on `chain`: one that has enough, dollars
 * first and the fullest of them, else the fullest. Null with nothing there.
 */
export function bestOn<P extends ChainPot<{ id: string; chain: ChainKey }>>(pots: readonly P[], chain: ChainKey, typed: string): P | null {
  const here = pots.filter((x) => x.account.chain === chain);
  const need = Number(typed) || 0;
  const whole = (x: P) => Number(x.units) / 10 ** x.asset.decimals;
  // An amount typed in dollars can't mean that many of a coin that isn't one.
  const list = here.some((x) => x.asset.stable) ? here.filter((x) => x.asset.stable) : here;
  const full = [...list].sort((a, b) => whole(b) - whole(a));
  return full.find((x) => whole(x) >= need) ?? full[0] ?? null;
}

/** The same among the vaults: one that can pay `typed` in one go, dollars first and the fullest of them. */
export function bestVault<P extends { stable: boolean; totalWei: bigint; largestWei: bigint; multiWei?: bigint; token: { decimals: number } }>(pots: readonly P[], typed: string): P | null {
  const need = Number(typed) || 0;
  const list = pots.some((x) => x.stable) ? pots.filter((x) => x.stable) : pots;
  const full = [...list].sort((a, b) => Number(b.totalWei) / 10 ** b.token.decimals - Number(a.totalWei) / 10 ** a.token.decimals);
  return full.find((x) => Number(x.multiWei ?? x.largestWei) / 10 ** x.token.decimals >= need) ?? full[0] ?? null;
}

/**
 * What pays a request on Solana or Starknet: the coin it names, there. `own` (the account
 * already picked) when it has enough, else one that does, else the fullest. The account
 * that asks is only picked when there is no other, and Send then says it is your own.
 */
export function potForRequest<P extends ChainPot<{ id: string; chain: ChainKey; address: string }>>(pots: readonly P[], r: ChainRequest, own?: string): P | null {
  const there = pots.filter((x) => x.account.chain === r.chain && x.asset.id === r.asset.id);
  const others = there.filter((x) => !sameAccount(r.chain, x.account.address, r.to));
  const full = [...(others.length ? others : there)].sort((a, b) => (a.units === b.units ? 0 : a.units < b.units ? 1 : -1));
  const enough = full.filter((x) => x.units >= (r.amount ?? 1n));
  return enough.find((x) => x.account.id === own) ?? enough[0] ?? full[0] ?? null;
}

/** A request filled in: its amount to the last unit, or the one already typed when it names none and the coin means the same. */
export function carryRequest(r: ChainRequest, typed: string, from: { symbol: string; stable: boolean } | null): Carry {
  const filled = { to: r.to, asLink: false, ...(r.note ? { note: r.note } : {}) };
  if (r.amount !== null) return { ...filled, typed: unitsInput(r.amount, r.asset.decimals), step: 'review' };
  const kept: Carry = { ...filled, typed: from ? typed : '0', step: from && Number(typed) > 0 ? 'review' : 'amount' };
  return from ? carryTo(kept, from, r.asset) : kept;
}

/** "25 USDC", or "USDC" when they left the amount open. */
export const askedFor = (r: ChainRequest) => (r.amount === null ? r.asset.symbol : `${unitsText(r.amount, r.asset.decimals, r.asset.stable)} ${r.asset.symbol}`);

/** Why a request can't be paid when nothing pays it: not read yet, not answering, or none of that coin there. */
export function noPotFor(r: ChainRequest, chains: { unread: readonly ChainKey[]; failed: readonly { chain: ChainKey }[] }): string {
  const net = CHAIN_NETWORK[r.chain];
  if (chains.unread.includes(r.chain)) return `They ask for ${askedFor(r)} on ${net}. Your ${net} balance is still loading.`;
  if (chains.failed.some((f) => f.chain === r.chain)) return `They ask for ${askedFor(r)} on ${net}, and your ${net} balance didn’t load.`;
  return `They ask for ${askedFor(r)} on ${net}, and you have no private ${r.asset.symbol} there.`;
}

/** "Solana", or "Solana, 8kvt…Rdkd" when there is more than one account there. */
export function placeOf(x: ChainPot<{ id: string; chain: ChainKey; address: string }>, all: readonly ChainPot<{ id: string; chain: ChainKey }>[], short: (a: string) => string): string {
  const net = CHAIN_NETWORK[x.account.chain];
  return all.some((o) => o.account.chain === x.account.chain && o.account.id !== x.account.id) ? `${net}, ${short(x.account.address)}` : net;
}
