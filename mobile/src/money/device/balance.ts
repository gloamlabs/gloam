import type { Channel } from './channel';
import { validScope, keyOfScope, testScopes } from './scopes';
import { activity, followUpdates, type Event } from './activity';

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
function checked(s: Snapshot, portfolio = false): Snapshot {
  if (
    !s ||
    !validScope(s, portfolio) ||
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
  return {
    chainId: s.chainId,
    pool: s.pool,
    asset: s.asset,
    units: s.units,
    block: s.block,
    hash: s.hash,
    observed: s.observed,
  };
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

// Display observations are scoped by chain, vault AND asset. A missing
// observation is unknown. It is never a zero and cannot fund a transfer.
export function portfolio(c: Channel) {
  if (c.pair.portfolio !== true) throw Error('Approve network sync first');
  const feed = activity(c);
  const name = 'testnets/v1/balances';
  async function balances(input: Snapshot[]) {
    const incoming = input.map((s) => checked(s, true));
    for (let retry = 0; retry < 6; retry++) {
      const { n, value } = await c.read<Snapshot[]>(name);
      if (value !== null && (!Array.isArray(value) || value.length > testScopes.length))
        throw Error('Invalid balance list');
      const rows = new Map<string, Snapshot>();
      for (const snapshot of value ?? []) {
        const row = checked(snapshot, true);
        const key = keyOfScope(row);
        if (rows.has(key)) throw Error('Repeated observation');
        rows.set(key, row);
      }
      let changed = false;
      for (const row of incoming) {
        const key = keyOfScope(row);
        const prior = rows.get(key);
        if (prior && prior.block > row.block) continue;
        if (prior && prior.block === row.block) {
          if (prior.hash !== row.hash || prior.units !== row.units)
            throw Error('Recheck conflicting vault readings');
          if (prior.observed >= row.observed) continue;
        }
        rows.set(key, row);
        changed = true;
      }
      const next = [...rows.values()].sort((a, b) => keyOfScope(a).localeCompare(keyOfScope(b)));
      if (!changed || (await c.put(name, n, next))) {
        c.check();
        return next.map((snapshot) => ({ snapshot, stale: Date.now() - snapshot.observed > 120000 }));
      }
    }
    throw Error('Sync busy, retry later');
  }

  type Update = { snapshots: Snapshot[]; events: Event[] };
  async function sync({ snapshots, events }: Update) {
    c.check();
    const merged = await balances(snapshots);
    const history = await feed.sync(events);
    c.check();
    return { balances: merged, events: history };
  }

  function follow(
    readLocal: () => Promise<Update>,
    apply: (result: Awaited<ReturnType<typeof sync>>) => void,
    failed: () => void,
    interval = 30000,
  ) {
    return followUpdates(c, readLocal, sync, apply, failed, interval);
  }
  return { sync, follow };
}
