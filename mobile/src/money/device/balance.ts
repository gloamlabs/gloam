import type { Channel } from './channel';
import { chainId, pool, usdc } from './approval';

// Only the unlocked browser has all private notes. A phone payment needs a
// new vault read. Never subtract a requested amount or infer value from history.
export type Snapshot = {
  chainId: number;
  pool: string;
  asset: string;
  units: string;
  block: number;
  hash: string;
  observed: number;
};
function checked(s: Snapshot): Snapshot {
  if (
    !s ||
    s.chainId !== chainId ||
    s.pool !== pool ||
    s.asset !== usdc ||
    typeof s.units !== 'string' ||
    !/^(0|[1-9]\d{0,77})$/.test(s.units) ||
    !Number.isSafeInteger(s.block) ||
    s.block < 1 ||
    !/^0x[\da-f]{64}$/i.test(s.hash) ||
    !Number.isSafeInteger(s.observed) ||
    s.observed <= 0 ||
    s.observed > Date.now() + 60000
  )
    throw Error('Invalid balance reading');
  return { chainId, pool, asset: usdc, units: s.units, block: s.block, hash: s.hash, observed: s.observed };
}
export async function publishBalance(c: Channel, observation: Snapshot) {
  if (c.role !== 'browser') throw Error('Read the balance from the browser wallet');
  const next = checked(observation);
  for (let tries = 0; tries < 4; tries++) {
    const { n, value } = await c.read<Snapshot>('balance');
    if (value) {
      const old = checked(value);
      if (old.block > next.block || (old.block === next.block && old.hash !== next.hash))
        throw Error('Check the vault again');
      if (old.block === next.block && old.observed >= next.observed) return;
    }
    if (await c.put('balance', n, next)) return;
  }
  throw Error('Wallet changed during refresh');
}
export async function readBalance(c: Channel) {
  const { value } = await c.read<Snapshot>('balance');
  if (!value) return null;
  const snapshot = checked(value);
  return { snapshot, stale: Date.now() - snapshot.observed > 120000 };
}
