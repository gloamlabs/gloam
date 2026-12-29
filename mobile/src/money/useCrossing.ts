import { useEffect, useState } from 'react';

import { bridgeStatus, type BridgeStage } from './bridgeIn';
import { useChains } from './chains/ChainsProvider';
import type { Crossing, CrossingEnd } from './crossing';
import { useMoney } from './MoneyProvider';

const ENDS: readonly BridgeStage[] = ['done', 'refunded', 'failed'];
const EVERY_MS = 4_000;

/** On the development screens nothing is asked: it crosses, then it is there. */
const standIn: (looks: number) => ReturnType<typeof bridgeStatus> = async (looks) => ({ stage: looks < 3 ? 'moving' : 'done', outTx: null });

/**
 * Follows one while its page is open, until it lands or comes back, and writes
 * the end down so it is never asked again. Null while it is still crossing (or
 * nobody has answered yet).
 */
export function useCrossing(c: Crossing | null | undefined, moveId?: string): { end: CrossingEnd | null; tx?: string } {
  const { crossed, preview } = useMoney();
  // A private account on its own chain keeps its cash outs itself.
  const { crossed: crossedThere } = useChains();
  const [seen, setSeen] = useState<{ order: string; end: CrossingEnd; tx?: string } | null>(null);
  const order = c?.order;
  const address = c?.address;
  const known = Boolean(c?.end);
  useEffect(() => {
    if (!order || !address || known) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let looks = 0;
    const look = async () => {
      looks++;
      const s = await (preview ? standIn(looks) : bridgeStatus(order, address)).catch(() => null);
      if (!live) return;
      if (s && ENDS.includes(s.stage)) {
        const tx = s.outTx ?? undefined;
        setSeen({ order, end: s.stage as CrossingEnd, ...(tx ? { tx } : {}) });
        // Failed is not the end of it: the money still has to come back.
        if (moveId && s.stage !== 'failed') {
          void crossed?.(moveId, s.stage as CrossingEnd, tx).catch(() => {});
          void crossedThere(moveId, s.stage as CrossingEnd, tx).catch(() => {});
        }
        if (s.stage !== 'failed') return;
      }
      timer = setTimeout(look, EVERY_MS);
    };
    void look();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
    // One follow per order; the provider's functions change with every read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, address, known]);
  if (c?.end) return { end: c.end, ...(c.tx ? { tx: c.tx } : {}) };
  return seen && seen.order === order ? { end: seen.end, ...(seen.tx ? { tx: seen.tx } : {}) } : { end: null };
}
