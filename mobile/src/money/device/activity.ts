import { baseScope, validScope, keyOfScope, type Scope } from './scopes';
import { digest } from '../../lib/phoneProtocol';
import { chainId, pool } from './approval';
import type { Channel } from './channel';

// All rows are display-only. Never derive spendable notes or a balance by
// summing this journal. Public and private records may describe the same move.
const states = {
  link: ['saved', 'used', 'reclaimed'],
  send: ['pending', 'confirmed'],
  deposit: ['pending', 'confirmed'],
  receive: ['pending', 'confirmed'],
  withdrawal: ['pending', 'confirmed'],
  swap: ['pending', 'confirmed'],
} as const;
export type Event = {
  id: string;
  chainId: number;
  pool: string;
  asset: string;
  units: string;
  at: number;
  kind: keyof typeof states;
  status: 'saved' | 'used' | 'reclaimed' | 'pending' | 'confirmed';
};
export const eventId = (kind: Event['kind'], reference: string, scope: Scope = baseScope) =>
  digest(
    JSON.stringify(validScope(scope) ? [chainId, pool, kind, reference] : [keyOfScope(scope), kind, reference]),
  );
function rank(row: Event) {
  const options = Object.hasOwn(states, row.kind) ? (states[row.kind] as readonly string[]) : [];
  return options.indexOf(row.status);
}
function clean(e: Event, portfolio = false): Event {
  if (
    !e ||
    !validScope(e, portfolio) ||
    !/^[a-f0-9]{64}$/.test(e.id) ||
    typeof e.units !== 'string' ||
    !/^[1-9]\d{0,36}$/.test(e.units) ||
    !Number.isSafeInteger(e.at) ||
    e.at <= 0 ||
    rank(e) < 0
  )
    throw Error('Invalid testnet activity');
  return {
    id: e.id,
    chainId: e.chainId,
    pool: e.pool,
    asset: e.asset,
    units: e.units,
    at: e.at,
    kind: e.kind,
    status: e.status,
  };
}
export function mergeEvents(...lists: Event[][]) {
  return merge(false, ...lists);
}
function merge(portfolio: boolean, ...lists: Event[][]) {
  const rows = new Map<string, Event>();
  for (const list of lists)
    for (const entry of list) {
      const e = clean(entry, portfolio);
      const old = rows.get(e.id);
      if (old && (keyOfScope(e) !== keyOfScope(old) || old.units !== e.units || old.kind !== e.kind))
        throw Error('Conflicting activity');
      if (old) {
        e.at = Math.min(e.at, old.at);
        if (rank(old) > rank(e)) e.status = old.status;
      }
      rows.set(e.id, e);
    }
  return [...rows.values()].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
}

// Append updates to the last page, keep full pages immutable. Retry a racing
// version with a fresh merge. Each client replays the pages on cold start.
export function activity(channel: Channel) {
  const combine = (...lists: Event[][]) => merge(channel.pair.portfolio === true, ...lists);
  let history: Event[] = [];
  let cursor = 0;
  const size = 600;
  let queue = Promise.resolve();
  function sync(local: Event[]) {
    const task = queue.then(async () => {
      let remaining = combine(local);
      let conflicts = 0;
      for (;;) {
        channel.check();
        const name = 'events/' + cursor;
        const { value, n } = await channel.read<Event[]>(name);
        if (value !== null && (!Array.isArray(value) || value.length > size))
          throw Error('Invalid activity page');
        const page = value ?? [];
        history = combine(history, page);
        if (page.length === size) {
          cursor++;
          continue;
        }
        const before = new Map(history.map((e) => [e.id, e]));
        remaining = combine(history, remaining).filter((e) => {
          const old = before.get(e.id);
          return !old || old.status !== e.status || old.at !== e.at;
        });
        if (!remaining.length) return;
        const next = page.concat(remaining.slice(0, size - page.length));
        if (!(await channel.put(name, n, next))) {
          if (++conflicts > 6) throw Error('Activity changed, retrying later');
          continue;
        }
        history = combine(history, next);
        remaining = remaining.slice(size - page.length);
        if (!remaining.length) return;
        cursor++;
      }
    });
    queue = task.catch(() => {});
    return task.then(() => {
      channel.check();
      return history.map((e) => ({ ...e }));
    });
  }
  // The source is the client's durable activity store. Re-read it after
  // outages rather than discarding offline payments on a failed request.
  function follow(
    local: () => Promise<Event[]>,
    apply: (merged: Event[]) => void,
    onError: () => void,
    interval = 30000,
  ) {
    return followUpdates(channel, local, sync, apply, onError, interval);
  }
  return { sync, follow };
}

// Never overlap polls. Stop before writing if a lock or a wallet switch
// occurred during a local read. Do not render responses from a prior session.
export function followUpdates<T, U>(
  channel: Channel,
  local: () => Promise<T>,
  sync: (input: T) => Promise<U>,
  apply: (next: U) => void,
  onError: () => void,
  interval = 30000,
) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  async function run() {
    try {
      channel.check();
      const rows = await local();
      if (stopped) return;
      channel.check();
      const next = await sync(rows);
      channel.check();
      if (!stopped) apply(next);
    } catch {
      if (!stopped) onError();
    } finally {
      if (!stopped) timer = setTimeout(run, interval);
    }
  }
  void run();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
