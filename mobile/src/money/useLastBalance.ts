import { useEffect, useRef, useState } from 'react';

import type { BalanceRow } from './chains/ChainsProvider';
import { lastIn, lastOf, startHeld, stepHeld, worthKeeping, type LastBalance } from './lastBalance';
import type { MoneyStatus } from './MoneyProvider';
import { lastBalanceStore } from './walletKeyStore';

const kept = lastIn(lastBalanceStore);

/** Forget it (deleting the account). */
export const forgetLastBalance = (owner: string) => kept.clear(owner.toLowerCase());

/**
 * The balance this account had when it was last read whole, until this run reads
 * it whole itself: null from then on, so an old number never comes back over a
 * newer one. `whole` says `rows` is everything, and is when it is kept.
 */
export function useLastBalance({ owner, status, whole, rows }: { owner: string | null; status: MoneyStatus; whole: boolean; rows: readonly BalanceRow[] }): LastBalance | null {
  const [s, setS] = useState(() => startHeld(owner, status));
  const next = stepHeld(s, { owner, status, whole });
  if (next !== s) setS(next);

  useEffect(() => {
    if (!owner) return;
    let live = true;
    kept.get(owner).then(
      (last) => live && setS((x) => (x.owner === owner && !x.done ? { ...x, last } : x)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [owner]);

  const written = useRef<{ owner: string; last: LastBalance } | null>(null);
  const { drops } = s;
  useEffect(() => {
    if (!owner || !drops) return;
    written.current = null;
    kept.clear(owner).catch(() => {});
  }, [owner, drops]);
  useEffect(() => {
    if (!owner || !whole) return;
    const now = lastOf(rows, Date.now());
    if (!worthKeeping(written.current?.owner === owner ? written.current.last : null, now)) return;
    written.current = { owner, last: now };
    kept.put(owner, now).catch(() => {
      written.current = null;
    });
  }, [owner, whole, rows]);

  return next.last;
}
