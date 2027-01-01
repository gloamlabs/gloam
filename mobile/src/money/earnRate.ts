/**
 * What lending dollars pays right now, for Home's Yields tile: the best rate Aave's own
 * contracts give for USDC or USDT on the networks the app already reads. Never a number
 * typed in here. Asking says nothing about a wallet: the question is the same for everyone.
 */
import { useEffect, useState } from 'react';
import { parseAbi, type Address } from 'viem';

import { load, save } from '@/storage';

import { MONEY_NETWORKS } from './config';
import { clientFor } from './deposit';

const POOLS: Record<number, Address> = {
  1: '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2',
  8453: '0xA238Dd80C259a72e81d7e4664a9801593F98d1c5',
  56: '0x6807dc923806fE8Fd134338EABCA509979a7e0cB',
};
const abi = parseAbi([
  'struct Reserve { uint256 configuration; uint128 liquidityIndex; uint128 currentLiquidityRate; uint128 variableBorrowIndex; uint128 currentVariableBorrowRate; uint128 currentStableBorrowRate; uint40 lastUpdateTimestamp; uint16 id; address aToken; address stableDebtToken; address variableDebtToken; address interestRateStrategy; uint128 accruedToTreasury; uint128 unbacked; uint128 isolationModeTotalDebt; }',
  'function getReserveData(address asset) view returns (Reserve)',
]);

const KEY = 'gloam.earnRate.v1';
const FRESH_MS = 60 * 60_000;
/** Older than this, a rate says nothing about now. */
const STALE_MS = 24 * 60 * 60_000;
/** A dollar rate above this is a market in trouble, not an offer. */
const TOO_MUCH = 0.15;

type Kept = { apy: number; at: number };
const usable = (k: Kept | null, now = Date.now()) => (k && Number.isFinite(k.apy) && k.apy > 0 && k.apy < TOO_MUCH && now - k.at < STALE_MS ? k : null);

/** Aave's yearly rate, in 1e27ths, with the interest on interest it pays every second. */
export const apyOf = (ray: bigint) => Math.exp(Number(ray) / 1e27) - 1;

/** "3.6": cut down, so "up to" never promises more than was read. */
export const percent = (apy: number) => (Math.floor(apy * 1000) / 10).toFixed(1);

async function read(): Promise<Kept | null> {
  const asked = MONEY_NETWORKS.filter((n) => POOLS[n.chainId]).flatMap((n) =>
    n.stables
      .filter((t) => t.symbol === 'USDC' || t.symbol === 'USDT')
      .map((t) => clientFor(n).readContract({ address: POOLS[n.chainId]!, abi, functionName: 'getReserveData', args: [t.address] }).then((r) => apyOf(r.currentLiquidityRate))),
  );
  const rates = (await Promise.allSettled(asked)).flatMap((r) => (r.status === 'fulfilled' && r.value > 0 && r.value < TOO_MUCH ? [r.value] : []));
  return rates.length ? { apy: Math.max(...rates), at: Date.now() } : null;
}

let last: Kept | null = null;

/** The rate, and as words ("3.6"). Null while there is none to show. */
export function useEarnRate(): { apy: number; says: string } | null {
  const [kept, setKept] = useState(last);
  useEffect(() => {
    let live = true;
    (async () => {
      last ??= usable(await load<Kept>(KEY));
      if (live) setKept(last);
      if (last && Date.now() - last.at < FRESH_MS) return;
      const now = await read();
      if (!now) return;
      last = now;
      save(KEY, now);
      if (live) setKept(now);
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const good = usable(kept);
  return good ? { apy: good.apy, says: percent(good.apy) } : null;
}
