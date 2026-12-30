/**
 * A payday from a private account on Solana (./payrollChain), as gloam.trade pays one
 * (app/src/lib/solanaRings/payroll): one private transfer pays up to fifteen people. It is
 * paid again only when Solana failed it, or when its blockhash ran out with its notes
 * unspent. Each claim link is paid in a transfer of its own, so each has a row of its own.
 *
 * All storage and network come in from outside: scripts/selftest-payroll-solana.mts.
 */
import type { SolanaTeamBuilt, SolanaTeamLooked, SolanaTeamSent } from './chains/types';
import type { Payroll, PayrollBatch, PayrollPerson } from './payrollBook';
import { leaveOutChain, misfit, runChainPayroll, type ChainPayrollDeps, type Rail } from './payrollChain';
import { SpendRefused } from './spend';

export const BATCH_MAX = 15;
/** Between two sends, so no more than nine go out in a minute: the relay takes ten. */
export const GAP_MS = 7_000;
/** Its blockhash lasts about a minute, so ten say all there is to say. */
export const GIVE_UP_MS = 10 * 60_000;
export const NO_APPROVAL = 'Someone has to approve your paydays, and that doesn’t work from Solana yet. Pay this one from another network.';

/** Where each person is paid, by their id. Throws with their name when one has no private account there. */
export async function checkSolanaPeople(people: PayrollPerson[], own: string, canPay: (owners: string[]) => Promise<Record<string, boolean>>): Promise<Map<string, string>> {
  const wrong = misfit(people, 'solana', own);
  if (wrong) throw new SpendRefused(wrong);
  const out = new Map(people.filter((p) => p.to.trim()).map((p) => [p.id, p.to.trim()]));
  if (!out.size) return out;
  const ready = await canPay([...new Set(out.values())]);
  const not = people.find((p) => out.has(p.id) && ready[out.get(p.id)!] !== true);
  if (not) throw new SpendRefused(`${not.name} has no private account at that Solana address. Ask for the one on their Receive page, or leave it empty to pay them with a link.`);
  return out;
}

const SOLANA_RAIL: Rail = { chain: 'solana', batchMax: BATCH_MAX, linksMax: 1, gapMs: GAP_MS, lookEveryMs: 4_000, lookForMs: 4 * 60_000, giveUpMs: GIVE_UP_MS, noApproval: NO_APPROVAL };

/** What tells a payment there from any other. */
type SolanaBatch = Extract<PayrollBatch, { nullifiers: string[] }>;
export type SolanaPayrollDeps = Omit<ChainPayrollDeps, 'rail' | 'openLink' | 'build' | 'send' | 'look'> & {
  build: (asset: string, people: { to: string; amount: bigint; link?: string }[]) => Promise<SolanaTeamBuilt>;
  send: (batch: string) => Promise<SolanaTeamSent>;
  look: (b: SolanaBatch) => Promise<SolanaTeamLooked>;
};

const looked = (d: Pick<SolanaPayrollDeps, 'look'>) => async (b: PayrollBatch) => {
  if (!b.nullifiers) throw new Error('That payment is not from Solana.');
  return d.look(b);
};

export const runSolanaPayroll = (id: string, d: SolanaPayrollDeps): Promise<Payroll> =>
  runChainPayroll(id, {
    ...d,
    rail: SOLANA_RAIL,
    look: looked(d),
    build: async (asset, people) => {
      const b = await d.build(asset, people);
      return b.state === 'built' ? { state: 'built', batch: b.batch, count: people.length, out: { nullifiers: b.nullifiers, blockhash: b.blockhash, message: b.message } } : { state: 'too_big' };
    },
  });

export const leaveOutSolana = (id: string, who: string | 'rest', d: Pick<SolanaPayrollDeps, 'book' | 'unmakeLink' | 'look' | 'landed' | 'now'>): Promise<Payroll> => leaveOutChain(id, who, { ...d, rail: SOLANA_RAIL, look: looked(d) });
