/**
 * Payroll for the whole app: the team, its paydays, and the one being paid.
 * It lives above the pages, so a payday goes on while the person looks at
 * something else, and only one can run. The rules are in money/payroll.
 */
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import type { BookPorts } from '@/money/accountBook';
import { chains as engine } from '@/money/chains';
import { useChains } from '@/money/chains/ChainsProvider';
import { linkPaid, linkUnsent } from '@/money/chains/moves';
import { MONEY_NETWORKS } from '@/money/config';
import { clientFor } from '@/money/deposit';
import { lookupName } from '@/money/names';
import { useMoney } from '@/money/MoneyProvider';
import { isoDay, reminders, type PaydayCalendar } from '@/money/paydayCalendar';
import { sentId } from '@/money/multiSend';
import { approvalOf, askApproval, draftPayroll, leaveOut, payOrder, payrollNotes, payrollRunning, placeAt, placeId, placeName, resolvePeople, runPayroll, runShape, weiOf, type PayOrder, type PayrollStage, type Place } from '@/money/payroll';
import { approverKey, approverLabel, approversNext, approversNow, approverWallet, MAX_APPROVERS, parseApproverInput, readReply, requestLink, runSummary, type ApprovalPolicy, type Approver, type ContractCheck } from '@/money/payrollApproval';
import { finished, NO_TEAM, PayrollGone, type Payroll, type PayrollHead, type PayrollPerson, type PayrollRow, type Team } from '@/money/payrollBook';
import { dollarsAt, draftChainPayroll, landedMoves, linkKept, misfit, type ChainNow, type ChainPayrollDeps } from '@/money/payrollChain';
import { COST_UNREAD, gasServer, tooManyForRelay, type GasQuote } from '@/money/payrollGas';
import { checkSolanaPeople, leaveOutSolana, NO_APPROVAL, runSolanaPayroll, type SolanaPayrollDeps } from '@/money/payrollSolana';
import { checkStarknetPeople, leaveOutStarknet, NO_APPROVAL_STARKNET, runStarknetPayroll, starknetFees, type StarknetPayrollDeps } from '@/money/payrollStarknet';
import { sentLinkState, type SentLinkState } from '@/money/spend';
import { remindPaydays } from '@/notify';

/** Whether the balance covers everyone: null while there is nothing to ask. */
export type Cover = { ok: true } | { ok: false; short: number; /** The network cost is in it. */ withCost?: boolean } | { ok: false; short: 0; /** Null: the network cost itself. */ name: string | null } | { ok: false; short: 0; /** What is in the way, in words. */ why: string };
/** Dollars outside the vaults that a team can be paid from. */
export type Pot = { chainId: number; symbol: string; network: string; usd: number };
/** Where each person is paid, by their id, as it was checked. */
export type Checked = {
  tags: Map<string, string>;
  /** Starknet: who is paid there for the first time, which shows their private account. */
  first?: readonly string[];
  /** Starknet: Gloam's fee for one payment, in base units, and in dollars about what they come to. */
  fee?: { one: string; all: number };
  /** From a vault: what its gas comes to, paid first. Null when it pays none. */
  cost?: { wei: string; decimals: number } | null;
};

/** Where the unfinished payday stands with the person who approves it. */
export type ApprovalState =
  /** Not sent to anyone yet, or it has to be asked again. `why` in words. */
  | { k: 'ask'; why: string | null; back?: boolean }
  | { k: 'waiting'; since: number }
  | { k: 'approved'; by: string; until: number }
  /** Their answer is here and couldn't be checked just now. */
  | { k: 'unread'; why: string };

export type PayrollApi = {
  /** This account can pay a team from this phone. */
  on: boolean;
  loading: boolean;
  /** The saved team can't be opened on this phone any more. */
  gone: boolean;
  problem: string | null;
  team: Team;
  heads: PayrollHead[];
  /** The payday being paid, or the one that isn't finished. */
  current: Payroll | null;
  /** Who is being paid now, and how far that is. */
  now: { row: string; /** Everyone in the same payment, where one pays several. */ rows?: readonly string[]; stage: PayrollStage | ChainNow['stage'] } | null;
  /** Dollars on Solana and Starknet, where there are any. */
  pots: readonly Pot[];
  running: boolean;
  /** It stops once the person being paid now is. */
  stopping: boolean;
  saveTeam: (team: Team) => Promise<void>;
  startOver: () => Promise<void>;
  cover: (people: PayrollPerson[], chainId: number, symbol: string) => Promise<Cover>;
  /** Where each person is paid, checked now. Throws in words, with their name. */
  check: (people: PayrollPerson[], chainId: number, symbol: string) => Promise<Checked>;
  /** Writes the payday down and starts paying. Resolves once it is written. */
  start: (people: PayrollPerson[], checked: Checked, chainId: number, symbol: string, /** The day of the calendar it is for. */ covers?: string) => Promise<string>;
  carryOn: () => void;
  stop: () => void;
  /** Leaves one person out of the unfinished payday, or ends it for everyone left. */
  leave: (who: string | 'rest') => Promise<void>;
  /** Who approves a payday before it is paid. Nobody: the payer alone. */
  approvers: { now: Approver[]; next: Approver[]; changesAt: number | null };
  /** Adds someone by @name or wallet. Resolves to why not, or null. */
  addApprover: (typed: string) => Promise<string | null>;
  removeApprover: (a: Approver) => Promise<void>;
  /** Drops a change that waits. */
  keepApprovers: () => Promise<void>;
  /** The unfinished payday's approval. Null when nobody has to approve it, or while that is read. */
  approval: ApprovalState | null;
  /** The link to send the approver. With `each`, it shows every payment. */
  approvalLink: (each: boolean) => string | null;
  /** Asks again, from new: no earlier answer counts. */
  askAgain: () => Promise<void>;
  /** Looks at their answer again, after it couldn't be checked. */
  recheck: () => void;
  /** Takes the answer they sent back. */
  takeAnswer: (text: string) => Promise<{ ok: boolean; message: string }>;
  open: (id: string) => Promise<Payroll | null>;
  /** How the file for the books was set last time, and where a change is kept (money/payrollBooks). */
  books: string | null;
  saveBooks: (next: (raw: string | null) => string) => Promise<void>;
  /** When the team is paid, and what day it is now. */
  calendar: PaydayCalendar | null;
  today: string;
  saveCalendar: (calendar: PaydayCalendar | null) => Promise<void>;
  /** All of it that a copy carries (money/accountBook). Null while the account is still opening. */
  book: BookPorts['payroll'] | null;
  /** The claim link one person was paid with, and whether it was used. Null until it is known here. */
  link: (row: PayrollRow, of: Payroll) => Promise<{ url: string; state: SentLinkState } | null>;
};

const no = () => Promise.reject(new Error('Your private balance is still opening.'));
const OFF: PayrollApi = {
  on: false, loading: false, gone: false, problem: null, team: NO_TEAM, heads: [], current: null, now: null, pots: [], running: false, stopping: false,
  saveTeam: no, startOver: no, cover: no, check: no, start: no, carryOn: () => {}, stop: () => {}, leave: no, open: async () => null, link: async () => null,
  approvers: { now: [], next: [], changesAt: null }, addApprover: no, removeApprover: no, keepApprovers: no, approval: null, approvalLink: () => null, askAgain: no, recheck: () => {}, takeAnswer: no, books: null, saveBooks: no, calendar: null, today: '2026-01-01', saveCalendar: no, book: null,
};
export const PayrollCtx = createContext<PayrollApi>(OFF);
export const usePayroll = () => useContext(PayrollCtx);

type Loaded = { account: string; team: Team; heads: PayrollHead[]; policy: ApprovalPolicy | null; books: string | null; calendar: PaydayCalendar | null; current: Payroll | null; problem: string | null; gone: boolean };
const AWAKE = 'gloam-payday';
/** A smart wallet's signature (a Safe, say), checked on the payday's own network. */
const contractCheck: ContractCheck = async ({ typed, text, signature, signer, chainId }) => {
  const net = MONEY_NETWORKS.find((n) => n.chainId === chainId);
  if (!net) return false;
  const c = clientFor(net);
  return (await c.verifyTypedData({ address: signer, ...typed, signature }).catch(() => false)) || c.verifyMessage({ address: signer, message: text, signature }).catch(() => false);
};
/** The network cost of so many payments, asked again once it is half a minute old: the team page and the last look read the same one. */
const asked = new Map<string, { at: number; quote: Promise<GasQuote> }>();
function costOf(chainId: number, asset: string, people: number): Promise<GasQuote> {
  const key = `${chainId}:${asset}:${people}`;
  const had = asked.get(key);
  if (had && Date.now() - had.at < 30_000) return had.quote;
  const quote = gasServer.quote({ chainId, asset, people });
  asked.set(key, { at: Date.now(), quote });
  quote.catch(() => asked.delete(key));
  return quote;
}
const say = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong.');
const NO_POTS: readonly Pot[] = [];
const PLACES: readonly Place[] = ['solana', 'starknet'];
const REFUSES: Record<Place, string> = { solana: NO_APPROVAL, starknet: NO_APPROVAL_STARKNET };
const opening = (place: Place) => `Your ${placeName(place)} account is still opening.`;
const PAUSED = 'Private payments on Starknet are paused for a moment. Try again later.';
/** Just paid, a link can read as empty until Starknet's index has it. */
const SETTLING_MS = 2 * 60_000;

export function PayrollProvider({ children }: { children: ReactNode }) {
  const { payroll: port } = useMoney();
  const account = port?.account ?? null;
  const [kept, setKept] = useState<Loaded | null>(null);
  const [now, setNow] = useState<PayrollApi['now']>(null);
  /** The account whose payday is being paid. */
  const [busy, setBusy] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const wantStop = useRef(false);
  const going = useRef(false);
  // The newest port, for work that outlives a render: its stores and keys are read through it each time.
  const latest = useRef(port);
  useEffect(() => {
    latest.current = port;
  });
  // The accounts on Solana and Starknet, read the same way.
  const chains = useChains();
  const there = useRef(chains);
  useEffect(() => {
    there.current = chains;
  });
  const { accounts } = chains;
  const pots = useMemo<readonly Pot[]>(() => {
    const out = PLACES.flatMap((place) =>
      dollarsAt(place).flatMap((a) => {
        const most = accounts.reduce((m, x) => (x.chain === place && (x.balances[a.id] ?? 0n) > m ? x.balances[a.id]! : m), 0n);
        return most > 0n ? [{ chainId: placeId(place), symbol: a.symbol, network: placeName(place), usd: Number(most) / 10 ** a.decimals }] : [];
      }),
    );
    return out.length ? out : NO_POTS;
  }, [accounts]);
  /** The account there a team is paid from: the one with the most of that coin. */
  const payer = useCallback((place: Place, symbol: string) => {
    const asset = dollarsAt(place).find((a) => a.symbol === symbol);
    const mine = there.current.accounts.filter((x) => x.chain === place && x.address).map((x) => ({ id: x.id, address: x.address, balance: (asset && x.balances[asset.id]) ?? 0n }));
    return mine.sort((a, b) => (a.balance === b.balance ? 0 : a.balance > b.balance ? -1 : 1))[0] ?? null;
  }, []);
  /** Gloam's fee for one payment on Starknet now, in base units. Throws in words while there is none to pay. */
  const starknetFee = useCallback(async (id: string, symbol: string) => {
    const relay = await there.current.act(id, () => engine.starknet.relay(id), false);
    const fee = relay.fees[dollarsAt('starknet').find((a) => a.symbol === symbol)!.id];
    if (!relay.on || !relay.funded || fee == null) throw new Error(PAUSED);
    return BigInt(fee);
  }, []);
  /** What a payday from either does in the account it was agreed for: opened again first if the page lost it, with what the account learned kept. */
  const deps = useCallback((place: Place, id: string) => {
    const act = <T,>(job: () => Promise<T>) => there.current.act(id, job, false);
    const keep = async (asset: string, amount: bigint, made: { url: string; address: string }) => {
      await there.current.remember(id, linkKept(place, asset, amount, made, Date.now()));
      return made.address;
    };
    const both = {
      linkAt: async (to) => (await there.current.linkAt(id, to))?.url ?? null,
      unmakeLink: (to) => there.current.edit(id, (l) => linkUnsent(l, to)),
      landed: async (p, rows, tx) => {
        const { links, out } = landedMoves(p, rows, tx, Date.now());
        for (const x of links) await there.current.edit(id, (l) => linkPaid(l, x.to, x.paid));
        if (out) await there.current.remember(id, out);
      },
    } satisfies Partial<ChainPayrollDeps>;
    const solana: Omit<SolanaPayrollDeps, 'book' | 'currentAccount'> = {
      ...both,
      build: (asset, people) => act(() => engine.solana.teamBuild(id, asset, people)),
      send: (batch) => act(() => engine.solana.teamSend(id, batch)),
      drop: (batch) => act(() => engine.solana.teamDrop(id, batch)),
      look: (b) => act(() => engine.solana.teamLook(id, b)),
      makeLink: async (asset, amount) => keep(asset, amount, await act(() => engine.solana.linkStart(id, asset, amount))),
    };
    const starknet: Omit<StarknetPayrollDeps, 'book' | 'currentAccount'> = {
      ...both,
      build: (asset, people, maxFee) => act(() => engine.starknet.teamBuild(id, asset, people, maxFee)),
      send: (batch) => act(() => engine.starknet.teamSend(id, batch)),
      drop: (batch) => act(() => engine.starknet.teamDrop(id, batch)),
      look: (b, asset) => act(() => engine.starknet.teamLook(id, asset, b)),
      makeLink: async (asset, amount) => keep(asset, amount, await act(() => engine.starknet.teamLink(id, asset, amount))),
      openLink: (link) => act(() => engine.starknet.teamLinkOpen(id, link)),
    };
    return { solana, starknet };
  }, []);
  const patch = useCallback((who: string, f: (k: Loaded) => Loaded) => setKept((k) => (k && k.account === who ? f(k) : k)), []);

  const run = useCallback(
    async (id: string) => {
      const at = latest.current;
      if (!at || going.current) return;
      going.current = true;
      wantStop.current = false;
      setStopping(false);
      setBusy(at.account);
      patch(at.account, (k) => ({ ...k, problem: null }));
      // The phone going to sleep would only pause it, but nobody wants to find it half done.
      await activateKeepAwakeAsync(AWAKE).catch(() => undefined);
      try {
        // A quiet pass over an older payday may still be sending a message: it ends by itself.
        for (let i = 0; i < 120 && payrollRunning(at.account); i++) await new Promise((r) => setTimeout(r, 500));
        const from = (await at.book.get(id))?.account;
        const watched = {
          book: at.book,
          shouldStop: () => wantStop.current,
          onChange: (p: Payroll, n: PayrollApi['now']) => {
            patch(at.account, (k) => ({ ...k, current: p }));
            setNow(n);
          },
        };
        const out = from
          ? await there.current.act(from.id, () => {
              const on = deps(from.chain, from.id);
              const more = { ...watched, currentAccount: at.deps.currentAccount };
              return from.chain === 'starknet' ? runStarknetPayroll(id, { ...on.starknet, ...more }) : runSolanaPayroll(id, { ...on.solana, ...more });
            })
          : await runPayroll(id, { ...at.deps, ...watched, contractCheck, gas: gasServer, runs: at.runs, notes: () => at.notes() });
        patch(at.account, (k) => ({ ...k, current: out }));
      } catch (e) {
        const why = say(e);
        patch(at.account, (k) => ({ ...k, problem: why }));
      } finally {
        going.current = false;
        setBusy(null);
        setNow(null);
        setStopping(false);
        void deactivateKeepAwake(AWAKE).catch(() => undefined);
        const f = await at.book.read().catch(() => null);
        if (f) patch(at.account, (k) => ({ ...k, ...f }));
        latest.current?.refresh();
      }
    },
    [patch, deps],
  );

  // Read once per account. A payday the app was closed in the middle of is shown as it stands, and waits for the person.
  useEffect(() => {
    if (!account) return;
    const at = latest.current;
    if (!at) return;
    let live = true;
    (async () => {
      const current = await at.book.current();
      const f = await at.book.read();
      const { heads } = f;
      if (!live) return;
      setKept({ account, ...f, current, problem: null, gone: false });
      // Someone paid whose message didn't get through: sent now, quietly. It moves no money.
      const owed = (await at.runs.list()).find((r) => r.payroll && !r.settled && !r.cancelled && heads.some((h) => h.id === r.payroll!.id && finished(h.status)));
      if (live && owed?.payroll && !going.current) await runPayroll(owed.payroll.id, { ...at.deps, book: at.book, runs: at.runs, notes: () => at.notes() }).catch(() => undefined);
    })().catch((e: unknown) => {
      if (live) setKept({ account, team: NO_TEAM, heads: [], policy: null, books: null, calendar: null, current: null, problem: say(e), gone: e instanceof PayrollGone });
    });
    return () => {
      live = false;
    };
  }, [account]);

  // What the approver's word is worth right now: read again when the payday, the rule or the hour changes.
  const [clock, setClock] = useState(() => Date.now());
  // One from Solana or Starknet can't be approved: it is refused where someone has to (money/payrollChain).
  const unpaid = kept?.account === account && kept.current && !kept.current.account && !finished(kept.current.status) ? kept.current : null;
  const policy = kept?.account === account ? kept.policy : null;
  const calendar = kept?.account === account ? kept.calendar : null;
  const dated = Boolean(policy || calendar);
  useEffect(() => {
    if (!dated) return;
    const id = setInterval(() => setClock(Date.now()), 60_000);
    // Opened again after a night away: the day may be another one.
    const back = AppState.addEventListener('change', (s) => s === 'active' && setClock(Date.now()));
    return () => {
      clearInterval(id);
      back.remove();
    };
  }, [dated]);
  const today = isoDay(clock);
  // The phone's reminders are what the calendar says, put right whenever it is read or the day turns.
  // A team that couldn't be read says nothing about them, so they stay.
  const known = Boolean(kept && kept.account === account && (calendar || !kept.problem));
  const someone = Boolean(kept?.team.people.length);
  useEffect(() => {
    if (known) void remindPaydays(reminders(someone ? calendar : null, Date.now()));
  }, [known, someone, calendar, today]);
  const [judged, setJudged] = useState<{ of: Payroll; policy: ApprovalPolicy | null; state: ApprovalState | null } | null>(null);
  useEffect(() => {
    if (!unpaid || !account) return;
    let live = true;
    void approvalOf(unpaid, account, policy, { contractCheck }).then((got) => {
      if (!live) return;
      const state: ApprovalState | null = !got
        ? null
        : got.ok
          ? { k: 'approved', by: approverLabel(got.approver), until: got.reply.expiresAt * 1000 }
          : got.code === 'missing'
            ? unpaid.approval
              ? { k: 'waiting', since: unpaid.approval.askedAt }
              : { k: 'ask', why: null }
            : got.code === 'name_failed'
              ? { k: 'unread', why: got.message }
              : { k: 'ask', why: got.message, back: got.code === 'rejected' };
      setJudged({ of: unpaid, policy, state });
    });
    return () => {
      live = false;
    };
  }, [unpaid, policy, account, clock]);
  const approval = judged && judged.of === unpaid && judged.policy === policy ? judged.state : null;

  const value = useMemo<PayrollApi>(() => {
    if (!port || !account) return OFF;
    const mine = kept?.account === account ? kept : null;
    const running = busy === account;
    const again = async () => {
      const f = await port.book.read();
      patch(account, (k) => ({ ...k, ...f, problem: null, gone: false }));
    };
    const rule = mine?.policy ?? null;
    const inForce = approversNow(rule, clock);
    /** The payday that isn't finished, as it is written down now. */
    const unfinishedNow = async () => {
      if (running || going.current) throw new Error('This payday is running. Stop it first.');
      const p = await port.book.current();
      if (!p || finished(p.status)) throw new Error('That payday is over.');
      return p;
    };
    const keep = async (p: Payroll) => {
      await port.book.put(p);
      patch(account, (k) => ({ ...k, current: p }));
    };
    return {
      on: true,
      loading: !mine,
      gone: mine?.gone ?? false,
      problem: mine?.problem ?? null,
      team: mine?.team ?? NO_TEAM,
      heads: mine?.heads ?? [],
      current: mine?.current ?? null,
      now: running ? now : null,
      pots,
      running,
      stopping,
      saveTeam: async (team) => {
        await port.book.saveTeam(team);
        await again();
      },
      startOver: async () => {
        await port.book.startOver();
        await again();
      },
      cover: async (people, chainId, symbol) => {
        const no = (why: string): Cover => ({ ok: false, short: 0, why });
        const place = placeAt(chainId);
        if (place) {
          const from = payer(place, symbol);
          if (!from && there.current.unread.includes(place)) return no(opening(place));
          if (inForce.length) return no(REFUSES[place]);
          const wrong = misfit(people, place, from?.address);
          if (wrong) return no(wrong);
          const { decimals } = dollarsAt(place).find((a) => a.symbol === symbol)!;
          const links = people.filter((x) => !x.to.trim()).length;
          let need = people.reduce((s, x) => s + (weiOf(x.amount, decimals) ?? 0n), 0n);
          // The least the fees can be: who is paid for the first time is asked when it is reviewed.
          if (place === 'starknet' && from && people.length) {
            const one = await starknetFee(from.id, symbol).catch((e: unknown) => say(e));
            if (typeof one === 'string') return no(one);
            need += starknetFees({ ready: people.length - links, first: 0, links }, one);
          }
          const have = from?.balance ?? 0n;
          return need > have ? { ok: false, short: Number(need - have) / 10 ** decimals } : { ok: true };
        }
        const wrong = misfit(people, null);
        if (wrong) return no(wrong);
        const { net, token } = port.find(chainId, symbol);
        const rows = people.map((x) => ({ id: x.id, amountWei: weiOf(x.amount, token.decimals) ?? 0n, link: !x.to.trim() })).filter((r) => r.amountWei > 0n);
        // Not read just now: the last look reads it again, and nothing starts without it.
        const quote = await costOf(chainId, token.address, people.length).catch(() => null);
        if (quote && quote.most !== null && people.length > quote.most) return no(tooManyForRelay(quote.most, net.name));
        const cost = BigInt(quote?.amount ?? '0');
        const got: PayOrder = payOrder(rows, payrollNotes(await port.notes(), net, token), token.address, cost);
        if (got.ok) return { ok: true };
        return 'row' in got ? { ok: false, short: 0, name: got.row === null ? null : (people.find((x) => x.id === got.row)?.name ?? 'someone') } : { ok: false, short: Number(got.shortWei) / 10 ** token.decimals, withCost: cost > 0n };
      },
      check: async (people, chainId, symbol) => {
        const place = placeAt(chainId);
        if (!place) {
          const { net, token } = port.find(chainId, symbol);
          const [tags, quote] = await Promise.all([
            resolvePeople(people),
            costOf(chainId, token.address, people.length).catch(() => {
              throw new Error(COST_UNREAD);
            }),
          ]);
          if (quote.most !== null && people.length > quote.most) throw new Error(tooManyForRelay(quote.most, net.name));
          return { tags, cost: quote.amount === null ? null : { wei: quote.amount, decimals: token.decimals } };
        }
        const from = payer(place, symbol);
        if (!from) throw new Error(`${opening(place)} Try again in a moment.`);
        const act = <T,>(job: () => Promise<T>) => there.current.act(from.id, job, false);
        if (place === 'solana') return { tags: await checkSolanaPeople(people, from.address, (owners) => act(() => engine.solana.canPay(from.id, owners))) };
        const { id: asset, decimals } = dollarsAt(place).find((a) => a.symbol === symbol)!;
        const one = await starknetFee(from.id, symbol);
        const { tags, first } = await checkStarknetPeople(people, from.address, (owners) => act(() => engine.starknet.canPay(from.id, asset, owners)));
        const all = starknetFees({ ready: tags.size - first.length, first: first.length, links: people.length - tags.size }, one);
        return { tags, first, fee: { one: one.toString(), all: Number(all) / 10 ** decimals } };
      },
      start: async (people, { tags, first, fee, cost }, chainId, symbol, covers) => {
        if (going.current) throw new Error('A payday is already running.');
        const last = await port.book.current();
        if (last && !finished(last.status)) throw new Error('The last payday isn’t finished. Carry on with it, or end it first.');
        const place = placeAt(chainId);
        if (place) {
          if (approversNow((await port.book.read()).policy, Date.now()).length) throw new Error(REFUSES[place]);
          const from = payer(place, symbol);
          if (!from) throw new Error(`${opening(place)} Try again in a moment.`);
          const one = fee ? BigInt(fee.one) : null;
          const all = one === null ? 0n : starknetFees({ ready: tags.size - (first?.length ?? 0), first: first?.length ?? 0, links: people.length - tags.size }, one);
          const p = draftChainPayroll({ place, people, tags, account: from, symbol, balance: from.balance, covers, ...(one === null ? {} : { fee: { one, all } }) });
          await port.book.put(p);
          patch(account, (k) => ({ ...k, current: p, problem: null }));
          void run(p.id);
          return p.id;
        }
        const { net, token } = port.find(chainId, symbol);
        const drawn = draftPayroll({ people, tags, net, token, notes: await port.notes(), covers, cost: cost?.wei });
        // Someone has to approve it: written down and waiting, with nothing of it made.
        const asks = approversNow((await port.book.read()).policy, Date.now()).length > 0;
        const p = asks ? askApproval(drawn) : drawn;
        await port.book.put(p);
        patch(account, (k) => ({ ...k, current: p, problem: null }));
        if (!asks) void run(p.id);
        return p.id;
      },
      carryOn: () => {
        if (mine?.current) void run(mine.current.id);
      },
      stop: () => {
        wantStop.current = true;
        setStopping(true);
      },
      leave: async (who) => {
        if (!mine?.current) return;
        const from = mine.current.account;
        const { id } = mine.current;
        const out = !from
          ? await leaveOut(id, who, { ...port.deps, book: port.book, runs: port.runs })
          : from.chain === 'starknet'
            ? await leaveOutStarknet(id, who, { ...deps('starknet', from.id).starknet, book: port.book })
            : await leaveOutSolana(id, who, { ...deps('solana', from.id).solana, book: port.book });
        const f = await port.book.read();
        patch(account, (k) => ({ ...k, ...f, current: out }));
        port.refresh();
      },
      open: (id) => port.book.get(id),
      calendar: mine?.calendar ?? null,
      today,
      saveCalendar: async (next) => {
        await port.book.saveCalendar(next);
        await again();
      },
      book: mine ? { read: () => port.book.kept(), put: (f) => port.book.takeIn(f).then(again) } : null,
      books: mine?.books ?? null,
      saveBooks: async (next) => {
        await port.book.saveBooks(next);
        const f = await port.book.read();
        patch(account, (k) => ({ ...k, books: f.books }));
      },
      approvers: { now: inForce, next: approversNext(rule, clock), changesAt: rule?.pending && clock < rule.pending.at ? rule.pending.at : null },
      addApprover: async (typed) => {
        const got = parseApproverInput(typed);
        if ('error' in got) return got.error;
        let a: Approver;
        if (got.kind === 'name') {
          const r = await lookupName(got.name);
          if (r === 'failed') return `Couldn't read @${got.name}. Try again in a moment.`;
          if (!r) return `Nobody holds @${got.name}.`;
          a = { kind: 'name', name: got.name, holder: r.holder as `0x${string}` };
        } else a = got;
        const wallet = approverWallet(a).toLowerCase();
        if (wallet === account) return 'That is you. It has to be someone else.';
        let why: string | null = null;
        await port.book.saveApprovers((was) => {
          const list = approversNext(was, Date.now());
          why = list.some((x) => approverWallet(x).toLowerCase() === wallet) ? `${approverLabel(a)} is already on the list.` : list.length >= MAX_APPROVERS ? `Up to ${MAX_APPROVERS} people can approve.` : null;
          return why ? null : [...list, a];
        });
        await again();
        return why;
      },
      removeApprover: async (a) => {
        await port.book.saveApprovers((was) => approversNext(was, Date.now()).filter((x) => approverKey(x) !== approverKey(a)));
        await again();
      },
      keepApprovers: async () => {
        await port.book.saveApprovers((was) => approversNow(was, Date.now()));
        await again();
      },
      approval: inForce.length ? approval : null,
      approvalLink: (each) => {
        const p = mine?.current;
        if (!p?.approval) return null;
        const shape = runShape(p, account);
        return requestLink({ v: 1, run: runSummary(shape, p.approval.salt), ...(each ? { lines: [...shape.rows], salt: p.approval.salt } : {}) });
      },
      recheck: () => setClock(Date.now()),
      askAgain: async () => keep(askApproval(await unfinishedNow())),
      takeAnswer: async (text) => {
        const reply = readReply(text);
        if (!reply) return { ok: false, message: 'That isn’t an answer to an approval. Copy the whole link they sent.' };
        const p = await unfinishedNow().catch(() => null);
        if (!p?.approval || p.id !== reply.run.id) return { ok: false, message: 'That answer is for a payday that isn’t waiting on this phone.' };
        const next: Payroll = { ...p, why: undefined, approval: { ...p.approval, reply } };
        const got = await approvalOf(next, account, (await port.book.read()).policy, { contractCheck });
        if (got && !got.ok && got.code === 'changed') return { ok: false, message: 'That answer is for an earlier request. Send them the new link.' };
        if (got && !got.ok && got.code !== 'rejected') return { ok: false, message: got.message };
        await keep(next);
        return got && !got.ok ? { ok: false, message: got.message } : { ok: true, message: got ? `Approved by ${approverLabel(got.approver)}.` : 'Approved.' };
      },
      link: async (row, of) => {
        if (of.account) {
          const kept = row.linkTo ? await there.current.linkAt(of.account.id, row.linkTo) : null;
          if (!kept) return null;
          const { url, used } = kept;
          if (used) return { url, state: used };
          if (of.account.chain === 'starknet') {
            const r = await engine.starknet.readLink(url).catch(() => null);
            const state: SentLinkState = !r || r.locked ? 'unknown' : BigInt(r.balance) > 0n ? 'open' : r.open && row.paidAt && Date.now() - row.paidAt > SETTLING_MS ? 'claimed' : 'unknown';
            return { url, state };
          }
          const r = await engine.solana.readLink(url).catch(() => null);
          const state: SentLinkState = !r || r.locked ? 'unknown' : Object.values(r.unspent).some((v) => BigInt(v) > 0n) ? 'open' : r.notes > 0 ? 'claimed' : 'unknown';
          return { url, state };
        }
        const note = (await port.notes()).find((n) => n.id === sentId(row.runId, 0) && n.link);
        const got = note ? await sentLinkState(note) : null;
        return got ? { url: got.url, state: got.state } : null;
      },
    };
  }, [port, account, kept, busy, now, stopping, patch, run, clock, today, approval, pots, payer, starknetFee, deps]);

  return <PayrollCtx.Provider value={value}>{children}</PayrollCtx.Provider>;
}

/** The networks and coins a team can be paid from: dollars only. */
export function payFrom(chainId: number, symbol: string): boolean {
  const place = placeAt(chainId);
  return place ? dollarsAt(place).some((a) => a.symbol === symbol) : MONEY_NETWORKS.some((n) => n.chainId === chainId && n.stables.some((t) => t.symbol === symbol));
}
/** What the network a payday is paid from is called. */
export function payNetwork(chainId: number): string | null {
  const place = placeAt(chainId);
  return place ? placeName(place) : (MONEY_NETWORKS.find((n) => n.chainId === chainId)?.name ?? null);
}
