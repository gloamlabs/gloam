/**
 * The private balance from a backup's notes, the same rule as gloam.trade:
 * a note counts when it has its secret, isn't marked spent or unfunded, isn't
 * an outgoing payment record (`pay-` ids), and the vault doesn't show its
 * nullifier spent (app/src/lib/recovery.ts spendable, lib/spentCheck.ts).
 *
 * Each network has two vaults since 9 December 2026: the new one (post-quantum
 * proofs) and the one it moved from. Both are read, each note against the vault
 * it is in, and money in an old vault is its own row (`vault: 'old'`), listed
 * apart as on the web (MoveToNewVault).
 *
 * Read only: nothing here signs or sends.
 */
import { formatUnits, type Hex } from 'viem';

import { MONEY_NETWORKS, allVaults, type MoneyNetwork, type MoneyToken } from './config';
import { usdPrices } from './prices';
import type { BackupNote } from './recovery';
import { vaultClient } from './vaultState';

/** One coin on one network's vault. `vault` is 'old' for money left in the vault the network moved from. */
export type LiveHolding = { symbol: string; network: string; chainId: number; vault: 'new' | 'old'; usd: number; notes: number; /** How much of the coin itself. */ units?: number };

const isSpentAbi = [
  { type: 'function', name: 'isSpent', stateMutability: 'view', inputs: [{ name: 'nullifier', type: 'bytes32' }], outputs: [{ type: 'bool' }] },
] as const;

export function spendable(n: BackupNote): boolean {
  if (!n?.id || !n.secret || n.secret === '0x' || !n.commitment || !n.amountWei) return false;
  // A scheduled withdrawal or an outstanding spend proof can still settle elsewhere.
  if (n.cashOut || n.proofOutAt) return false;
  if (n.id.startsWith('pay-') || n.status === 'recovered' || n.unfunded) return false;
  return true;
}

/**
 * Which of these notes the vault has spent, from the vault's own events kept on
 * the phone (./vaultState): no node is asked about a note. Do not present an
 * unchecked note as available.
 */
export async function spentOnChain(net: MoneyNetwork, notes: BackupNote[]): Promise<Set<string>> {
  const asked = notes.filter((n) => n.nullifier && n.nullifier !== '0x');
  if (asked.length !== notes.length) throw new Error('Missing spend check');
  const out = new Set<string>();
  if (!asked.length) return out;
  const c = vaultClient(net, { timeout: 12_000 });
  const answers = await Promise.allSettled(
    asked.map((n) => c.readContract({ address: net.pool, abi: isSpentAbi, functionName: 'isSpent', args: [n.nullifier as Hex] })),
  );
  answers.forEach((a, i) => {
    if (a.status === 'rejected') throw new Error('Vault check unavailable');
    if (a.value === true) out.add(asked[i].id);
  });
  return out;
}

/** The token a note holds on its network, and what one whole unit is worth (1 for a dollar stablecoin). */
export function tokenOf(net: MoneyNetwork, asset: string): { token: MoneyToken; coingecko: string | null } | null {
  const a = asset.toLowerCase();
  const stable = net.stables.find((t) => t.address.toLowerCase() === a);
  if (stable) return { token: stable, coingecko: null };
  const priced = net.priced.find((t) => t.address.toLowerCase() === a);
  return priced ? { token: priced, coingecko: priced.coingecko } : null;
}

/**
 * Every price the app lists, in one read. The whole fixed list every time, never
 * the coins these notes hold, so the price sources learn nothing about the wallet.
 */
export async function pricesFor(_notes?: BackupNote[]): Promise<Record<string, number>> {
  // The same token list on both vaults of a network, so the new vaults' list is the whole list.
  return usdPrices(MONEY_NETWORKS.flatMap((n) => n.priced.map((t) => t.coingecko)));
}

/** Dollars for an amount of a token: $1 a unit for stablecoins, the market price otherwise, null with no price. */
export function usdOf(net: MoneyNetwork, asset: string, amountWei: bigint, prices: Record<string, number>): { usd: number; symbol: string; units: number } | null {
  const t = tokenOf(net, asset);
  if (!t) return null;
  const units = Number(formatUnits(amountWei, t.token.decimals));
  if (t.coingecko === null) return { usd: units, symbol: t.token.symbol, units };
  const price = prices[t.coingecko];
  return price === undefined ? null : { usd: units * price, symbol: t.token.symbol, units };
}

/**
 * Balances per network, vault and token, in dollars. Refuse a partial total
 * if a live holding cannot be priced. History can be unavailable independently.
 */
export async function readHoldings(
  notes: BackupNote[],
  prices?: Record<string, number>,
  spent: (net: MoneyNetwork, notes: BackupNote[]) => Promise<Set<string>> = spentOnChain,
  nets: MoneyNetwork[] = MONEY_NETWORKS,
): Promise<LiveHolding[]> {
  const holdings: LiveHolding[] = [];
  const priceList = prices ?? (await pricesFor(notes));
  await Promise.all(
    allVaults(nets).map(async (net) => {
      const mine = notes.filter((n) => n.chainId === net.chainId && n.pool.toLowerCase() === net.pool.toLowerCase() && spendable(n));
      if (!mine.length) return;
      const gone = await spent(net, mine);
      if (mine.some(n => !gone.has(n.id) && !tokenOf(net, n.asset))) throw new Error('Unknown holding');
      for (const t of [...net.stables, ...net.priced]) {
        const live = mine.filter((n) => n.asset.toLowerCase() === t.address.toLowerCase() && !gone.has(n.id));
        if (!live.length) continue;
        const wei = live.reduce((s, n) => s + BigInt(n.amountWei), 0n);
        const value = usdOf(net, t.address, wei, priceList);
        if (!value || !Number.isFinite(value.usd)) throw new Error('Missing token price');
        holdings.push({ symbol: t.symbol, network: net.name, chainId: net.chainId, vault: net.vault, usd: value.usd, notes: live.length, units: Number(formatUnits(wei, t.decimals)) });
      }
    }),
  );
  return holdings.sort((a, b) => b.usd - a.usd);
}
