/**
 * When a Starknet block happened, worked out on this phone (./blockClock):
 * the points Starknet gave when this build was made, and the current blocks
 * this phone read itself. A block's time is never asked of Gloam's node proxy
 * (it would tie this phone to the blocks of its private payments, as
 * gloam.trade's Starknet activity says too). Blocks ran 1.665 to 1.710 s
 * apart from one three-day stretch to the next (November to December 2026),
 * so a time between two nearby points is off by minutes at most. Checked by
 * scripts/selftest-starknet-history.mts.
 */
import { blockClock, type ClockPoint } from './blockClock';

/** Read from Starknet mainnet (starknet_getBlockWithTxHashes) on 21 December 2026, every three days back to 1 November. */
export const STARKNET_BUILT_POINTS: readonly ClockPoint[] = [
  [17219201, 1793433159000],
  [17373438, 1793692034000],
  [17527675, 1793949824000],
  [17681912, 1794206591000],
  [17836149, 1794464526000],
  [17990386, 1794722965000],
  [18144623, 1794981783000],
  [18298860, 1795240898000],
  [18453097, 1795501107000],
  [18607334, 1795759948000],
  [18761571, 1796018016000],
  [18915808, 1796277125000],
  [19070045, 1796540869000],
  [19224282, 1796802458000],
  [19378519, 1797061350000],
  [19532756, 1797320178000],
  [19686993, 1797578957000],
  [19841230, 1797838295000],
];

/** Where the points this phone saw are kept (no secret: when a block was is public). */
export const STARKNET_CLOCK_KEY = 'gloam.starknet-clock.v1';

/** A phone's reading implying under half a second or over ten a block means its own clock is wrong. */
export const starknetClock = blockClock(STARKNET_BUILT_POINTS, [0.5, 10]);
