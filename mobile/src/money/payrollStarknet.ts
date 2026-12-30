/**
 * A payday from a private account on Starknet (./payrollChain), as gloam.trade pays one
 * (app/src/lib/starknetPrivacy/payroll): one proof pays several people, by address or by
 * link, and how many fit is only known once it is made. Gloam's relay takes a fee for each
 * proof, agreed to before the payday starts. A higher one stops it until it is agreed to.
 *
 * All storage and network come in from outside: scripts/selftest-payroll-starknet.mts.
 */
import type { StarknetTeamBuilt, StarknetTeamLooked, StarknetTeamSent } from './chains/types';
import { payeeKey } from './payroll';
import type { Payroll, PayrollBatch, PayrollPerson } from './payrollBook';
import { leaveOutChain, misfit, runChainPayroll, type ChainPayrollDeps, type Rail } from './payrollChain';
import { SpendRefused } from './spend';

export const NO_APPROVAL_STARKNET = 'Someone has to approve your paydays, and that doesn’t work from Starknet yet. Pay this one from another network.';
/** The most people tried in one proof, and the most links: each link is a first payment. */
export const PROOF_PEOPLE = 28;
export const PROOF_LINKS = 8;
/** What a proof has room for besides its own steps, and what a payment takes of it: two, or seven the first time someone is paid. */
const ROOM = 56;
const TAKES = { ready: 2, first: 7 } as const;
/** A proof can land for about a quarter of an hour, so an hour says all there is to say. */
const GIVE_UP_MS = 60 * 60_000;

export type Reach = 'closed' | 'first' | 'ready';
/** About what Gloam's fees come to: `fee` for each proof, and two more for each link (its account, and the claim to come). */
export function starknetFees(p: { ready: number; first: number; links: number }, fee: bigint): bigint {
  let proofs = 0;
  let room = 0;
  for (const takes of [...Array<number>(p.first).fill(TAKES.first), ...Array<number>(p.ready).fill(TAKES.ready)]) {
    if (room < takes) {
      proofs++;
      room = ROOM;
    }
    room -= takes;
  }
  return fee * BigInt(proofs + Math.ceil(p.links / PROOF_LINKS) + 2 * p.links);
}

const noAccount = (name: string) => `${name} has no private account at that Starknet address. Ask for the one on their Receive page, or leave it empty to pay them with a link.`;

/** Where each person is paid, by their id, and who for the first time. Throws with their name when one has no private account there. */
export async function checkStarknetPeople(people: PayrollPerson[], own: string, canPay: (owners: string[]) => Promise<Record<string, Reach>>): Promise<{ tags: Map<string, string>; first: string[] }> {
  const wrong = misfit(people, 'starknet', own);
  if (wrong) throw new SpendRefused(wrong);
  const tags = new Map(people.filter((p) => p.to.trim()).map((p) => [p.id, p.to.trim()]));
  if (!tags.size) return { tags, first: [] };
  const reach = await canPay([...new Set(tags.values())]);
  const at = (p: PayrollPerson) => (tags.has(p.id) ? reach[tags.get(p.id)!] : 'ready');
  const not = people.find((p) => at(p) !== 'first' && at(p) !== 'ready');
  if (not) throw new SpendRefused(noAccount(not.name));
  return { tags, first: people.filter((p) => at(p) === 'first').map((p) => p.id) };
}

const STARKNET_RAIL: Rail = { chain: 'starknet', batchMax: PROOF_PEOPLE, linksMax: PROOF_LINKS, gapMs: 0, lookEveryMs: 5_000, lookForMs: 6 * 60_000, giveUpMs: GIVE_UP_MS, sameAgain: true, noApproval: NO_APPROVAL_STARKNET };

/** What tells a payment there from any other. */
type StarknetBatch = Extract<PayrollBatch, { spends: string[] }>;
export type StarknetPayrollDeps = Omit<ChainPayrollDeps, 'rail' | 'openLink' | 'build' | 'send' | 'look'> & {
  openLink: NonNullable<ChainPayrollDeps['openLink']>;
  build: (asset: string, people: { to: string; amount: bigint; link?: string; openedAt?: number }[], maxFee: bigint) => Promise<StarknetTeamBuilt>;
  send: (batch: string) => Promise<StarknetTeamSent>;
  look: (b: StarknetBatch, asset: string) => Promise<StarknetTeamLooked>;
};

const looked = (d: Pick<StarknetPayrollDeps, 'look'>) => async (b: PayrollBatch, asset: string) => {
  if (!b.spends) throw new Error('That payment is not from Starknet.');
  return d.look(b, asset);
};
const usd = (units: string, decimals: number) => `$${(Number(units) / 10 ** decimals).toFixed(2)}`;

export const runStarknetPayroll = (id: string, d: StarknetPayrollDeps): Promise<Payroll> =>
  runChainPayroll(id, {
    ...d,
    rail: STARKNET_RAIL,
    look: looked(d),
    build: async (asset, people, fee = '0') => {
      const b = await d.build(asset, people, BigInt(fee));
      if (b.state === 'too_big') return b;
      if (b.state === 'built') return { state: 'built', batch: b.batch, count: b.count, out: { spends: b.spends, change: b.change, provedAt: b.provedAt, pays: b.pays, fee: b.fee, ...(b.first ? { first: true as const } : {}) } };
      const p = (await d.book.get(id))!;
      if (b.state === 'fee') return { state: 'stop', why: `Gloam’s fee on Starknet is ${usd(b.fee, p.decimals)} for each payment now, not ${usd(fee, p.decimals)}. Carry on to agree to it.`, fee: b.fee };
      if (b.state === 'short') return { state: 'stop', why: `You are ${Number(BigInt(b.need) - BigInt(b.have)) / 10 ** p.decimals} ${p.symbol} short on Starknet, with Gloam’s fee. Add some, then carry on.` };
      const who = p.rows.find((r) => r.tag && payeeKey(r.tag) === payeeKey(b.to[0] ?? ''));
      return { state: 'stop', why: noAccount(who?.name ?? 'Someone') };
    },
  });

export const leaveOutStarknet = (id: string, who: string | 'rest', d: Pick<StarknetPayrollDeps, 'book' | 'unmakeLink' | 'look' | 'landed' | 'now'>): Promise<Payroll> => leaveOutChain(id, who, { ...d, rail: STARKNET_RAIL, look: looked(d) });
