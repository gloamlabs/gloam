/**
 * How the private balance came to be what it is, for Home's chart: every note this
 * account has or had, when its vault took it in and when it was spent.
 *
 * Both moments come from the vaults' public records already on the phone
 * (./vaultState), and their times from the fixed grid of blocks everyone reads
 * (./blockClock). Nothing here asks a node, or gloam.trade, about a note.
 *
 * Notes in other coins than dollars count at today's price: the chart is what you
 * had, not what the market did.
 */
import type { TrackPoint } from '@/data/balanceLine';

import { usdOf } from './balance';
import { blockClock } from './blockClock';
import { MONEY_NETWORKS, allVaults, type MoneyNetwork } from './config';
import type { BackupNote } from './recovery';
import { noteBlocks, type NoteBlocks } from './vaultState';

export type TrackReads = {
  /** The vault's record as the phone has it now. Null when it hasn't been read. */
  blocks: (net: MoneyNetwork, notes: readonly Pick<BackupNote, 'commitment' | 'nullifier'>[]) => NoteBlocks | null;
  clock: typeof blockClock;
};

/** This account's own notes, spent ones too. Not a payment made to someone else, nor a deposit that never landed. */
const own = (n: BackupNote) => Boolean(n?.id && n.commitment && n.amountWei) && !n.id.startsWith('pay-') && !n.unfunded;

/** Every change to the balance, oldest first. Throws when any of it can't be told, so a chart is whole or not drawn. */
export async function balanceTrack(
  notes: readonly BackupNote[],
  prices: Record<string, number>,
  reads: TrackReads = { blocks: noteBlocks, clock: blockClock },
  nets: MoneyNetwork[] = MONEY_NETWORKS,
): Promise<TrackPoint[]> {
  const track: TrackPoint[] = [];
  await Promise.all(
    allVaults(nets).map(async (net) => {
      const seen = new Set<string>();
      const mine = notes.filter((n) => {
        if (!own(n) || n.chainId !== net.chainId || n.pool.toLowerCase() !== net.pool.toLowerCase()) return false;
        const key = n.commitment.toLowerCase();
        return !seen.has(key) && Boolean(seen.add(key));
      });
      if (!mine.length) return;
      const known = reads.blocks(net, mine);
      if (!known) throw new Error('Vault not read');
      const when = await reads.clock(net, known.head);
      mine.forEach((n, i) => {
        const { taken, spent } = known.notes[i]!;
        // Saved but never taken in by the vault: it was never money.
        if (taken === null) return;
        const value = usdOf(net, n.asset, BigInt(n.amountWei), prices);
        if (!value) throw new Error('No price');
        const from = when(taken);
        const to = spent === null ? null : when(spent);
        if (from === null || (spent !== null && to === null)) throw new Error('No time for a block');
        const { symbol, units } = value;
        track.push({ at: from, usd: value.usd, network: net.name, symbol, units });
        if (to !== null) track.push({ at: to, usd: -value.usd, network: net.name, symbol, units: -units });
      });
    }),
  );
  return track.sort((a, b) => a.at - b.at);
}
