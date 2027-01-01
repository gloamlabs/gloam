/**
 * Sending and cashing out with real money on. The phone picks the note, makes
 * the proof and dry-runs the vault call before the slide unlocks, so the review
 * says whether it goes through. A private send starts sealing as soon as who
 * and how much are settled, before Next. Review opens at once, for a send or
 * a cash out, with the slider locked until the proof is back (a cash out is
 * not sealed early: its dry run shows a node the address, and a cross-chain one
 * opens a Relay order). The vault's tree is read as the flow opens, so the proof
 * waits for less, and one that doesn't come back in a minute is given up.
 * Sending happens only with MONEY_SEND_LIVE on; otherwise the flow ends saying it
 * checked out and nothing moved.
 *
 * Send: to an @name or a Gloam address, privately, no Gloam fee.
 * Cash out: to a wallet address, with the vault's fee read live. A stablecoin
 * Relay takes from its chain can land on another chain instead (Solana, Base,
 * Ethereum, Arbitrum, BNB Chain), priced by gloam.trade (money/crossChain).
 *
 * The money can also come from a private account on Solana or Starknet: it is on
 * the same list, and an address only such an account can pay moves the payment to
 * it. Those pages are ./ChainSendFlow, the same steps on that chain's own engine.
 *
 * Since the post-quantum move (money/pq) a send or cash out from the new vault
 * takes a post-quantum proof, which the phone makes (a few seconds, the first
 * time longer while the files load). Money left in an old vault cashes out from
 * there, and is moved to the new vault before it can be sent privately.
 */
import { isMultiSend, type PrivateSendPlan, type PaymentRunView } from '@/money/multiSend';
import { PaymentRecovery } from './PaymentRecovery';

import * as Haptics from 'expo-haptics';
import { useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { formatUnits, isAddress, parseUnits } from 'viem';

import { Button } from '@/components/Button';
import { OnTheWebNotice } from '@/components/OnTheWebNotice';
import { Icon } from '@/components/Icon';
import { Keypad, nextAmount, placesFor, TypedAmount, typedOf } from '@/components/Keypad';
import { FreeInput } from '@/components/FreeInput';
import { PasteButton } from '@/components/PasteButton';
import { PayeePicks, SavePayee, usePayees } from '@/components/Payees';
import { PayReasonAsk } from '@/components/PayReasonAsk';
import { CAN_SCAN, ScanView } from '@/components/Scan';
import { Waiting } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { AmountSkeleton } from '@/components/AmountSkeleton';
import { DoneGlass } from '@/components/DoneGlass';
import { FlatPage } from '@/components/EndPage';
import { CoinLine, LinkReady } from '@/components/LinkReady';
import { CrossingCard } from '@/flows/CrossingCard';
import { Fact } from '@/components/Facts';
import { NetworkPage } from '@/components/NetworkPage';
import { CoinOn, Pick, PickIcon, Picks } from '@/components/Picks';
import { OthersSee } from '@/components/OthersSee';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { CheckedNotSent, NotConfirmed } from '@/components/NotConfirmed';
import { Tray } from '@/components/Tray';
import { asCash, commas, exact, ofCoin } from '@/data/amounts';
import { MONEY_SEND_LIVE, MULTI_SEND } from '@/data/flags';
import { BIO_NAME } from '@/data/platform';
import { networkNamed } from '@/data/networks';
import { useActivity } from '@/activity';
import { crossChainDestinations, looksSolana, validCrossChainRecipient } from '@/money/crossChain';
import { MONEY_NETWORKS } from '@/money/config';
import { engine } from '@/money/engine';
import { PQ_COPY, onTheWeb } from '@/money/pq';
import { UNREAD, useMoney } from '@/money/MoneyProvider';
import { notConfirmed } from '@/money/landing';
import { classifyRecipient, feePercent, poolOf, readFeeBps, type CashOutPlan, type Pot } from '@/money/spend';
import { clientFor } from '@/money/deposit';
import { lookupName } from '@/money/names';
import { shortTag } from '@/money/tag';
import { CHAIN_NETWORK, chainList, chainNamed } from '@/money/chains/assets';
import { useChains } from '@/money/chains/ChainsProvider';
import { isChainRequest, readChainRequest } from '@/money/chains/requests';
import { askedFor, bestOn, carryRequest, carryTo, chainOfAddress, chainPotKey, chainPots, noPotFor, potForRequest, potKey, type Carry } from '@/money/sources';
import { readScanned } from '@/money/scanned';
import { tokenLogo } from '@/money/tokenLogo';
import { personLabel, usePeople } from '@/people';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

import { ChainSendFlow } from './ChainSendFlow';
import { FromPage, where, type AccountPot } from './FromPage';
import { Face, NothingToSpend } from './SendFlow';

type Mode = 'send' | 'cashout';
type Step = 'amount' | 'from' | 'to' | 'scan' | 'lands' | 'checking' | 'review' | 'sending' | 'checked' | 'unsure' | 'done';

const COPY = {
  send: { title: 'Send', placeholder: '@name or address', slide: 'Slide to send', confirm: 'Confirm this payment', sending: 'Sending privately', done: 'Sent' },
  cashout: { title: 'Cash out', placeholder: 'Wallet address', slide: 'Slide to cash out', confirm: 'Confirm this cash out', sending: 'Sending', done: 'Sent' },
};

const short = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** Who a payment goes to, as Review shows it before the proof is back: the words the finished plan uses. */
function draftWho(raw: string): string {
  const r = classifyRecipient(raw);
  if (r.kind === 'name') return `@${r.name}`;
  if (r.kind === 'gloam') return shortTag(r.tag);
  return short(raw);
}

/** How long a proof sealed early stays good to use; past this, Next makes it again. */
const EARLY_FRESH_MS = 45_000;
/** Past this the slider says it is taking longer; past the next, the proof is given up and the person can try again. */
const SLOW_MS = 10_000;
const TOO_LONG_MS = 60_000;
const TOO_LONG = 'This took too long, so it was stopped. Nothing was sent. Try again.';
type Early = { key: string; job: Promise<PrivateSendPlan | CashOutPlan>; done: number | null; failed: boolean };
/** An early proof still usable for this payment: same inputs, didn't fail, still sealing or sealed recently. */
const usable = (e: Early | null, key: string): e is Early => e !== null && e.key === key && !e.failed && (e.done === null || Date.now() - e.done < EARLY_FRESH_MS);

type LiveSendProps = {
  mode: Mode;
  onClose: () => void;
  /** A payment request link to pay: the flow opens on it and reads it once the balance is in. */
  start?: string;
  /** Who it goes to, already known (a scanned Gloam address or @name): filled in, and checked like a typed one. */
  to?: string;
  /** Opens Add money, offered when there is nothing to spend. */
  onAdd?: (network?: string) => void;
  /** Opens the move to the new vault, offered when the only money to send is in an old vault. */
  onMove?: () => void;
};

export function LiveSendFlow(props: LiveSendProps) {
  const { depositAddress } = useMoney();
  return <AnySendFlow key={depositAddress ?? 'closed'} {...props} />;
}

/** A private send goes from the new vault only: the old one's money moves first. */
const spendableIn = (mode: Mode, list: Pot[]) => {
  const ready = list.filter((x) => x.largestWei > 0n);
  return mode === 'cashout' ? ready : ready.filter((x) => x.net.vault === 'new');
};

type Place = { chain: AccountPot | null; mode: Mode; vaults: Pot[] | null; carry?: Carry; at?: string };

/** One Send for all the money there is: the vaults' pages, or the same ones on a chain of its own, whichever the money sits on. */
function AnySendFlow(props: LiveSendProps) {
  const { pots: readPots } = useMoney();
  const { view } = useSession();
  const { accounts } = useChains();
  const others = useMemo(() => chainPots(accounts), [accounts]);
  // Home on Solana or Starknet starts there; a request link says where it is paid, and a known Gloam payee is paid from the vaults.
  const home = chainNamed(view);
  const [place, setPlace] = useState<Place>(() => ({ chain: home && !props.start && !props.to ? bestOn(others, home, '0') : null, mode: props.mode, vaults: null }));
  const { chain, mode, vaults } = place;
  const unread = chain !== null && vaults === null;
  useEffect(() => {
    if (!unread || !readPots) return;
    let live = true;
    // Without them the list still has every account.
    readPots().then((list) => live && setPlace((was) => (was.vaults ? was : { ...was, vaults: spendableIn(was.mode, list) })), () => {});
    return () => {
      live = false;
    };
  }, [unread]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!chain && !place.carry && props.start && isChainRequest(props.start)) {
    return <PayChainRequest text={props.start} others={others} onPot={(pot, carry) => setPlace({ ...place, chain: pot, carry })} onAdd={props.onAdd} onClose={props.onClose} />;
  }
  if (!chain) {
    return (
      <AccountSendFlow
        {...props}
        // Once the money was picked elsewhere, what was filled in since is what counts.
        start={place.carry ? undefined : props.start}
        to={place.carry ? undefined : props.to}
        mode={mode}
        others={others}
        have={vaults}
        at={place.at}
        carry={place.carry}
        onOther={(pot, carry, from, m, list) => setPlace({ chain: pot, mode: m, vaults: list, carry: from ? carryTo(carry, from, pot.asset) : carry })}
      />
    );
  }
  return (
    <ChainSendFlow
      key={chainPotKey(chain)}
      account={chain.account}
      coin={chain.asset.id}
      mode={mode}
      carry={place.carry}
      pots={others}
      vaults={vaults ?? undefined}
      onClose={props.onClose}
      onAccount={(pot, carry, from) => setPlace({ ...place, chain: pot, carry: carryTo(carry, from, pot.asset) })}
      onVault={(pot, carry, from) => setPlace({ ...place, chain: null, at: potKey(pot), carry: carryTo(carry, from, { symbol: pot.token.symbol, stable: pot.stable }) })}
    />
  );
}

/** A request on Solana or Starknet that opened the app: on to its payment once the money there is known, or what is missing. */
function PayChainRequest({ text, others, onPot, onAdd, onClose }: { text: string; others: readonly AccountPot[]; onPot: (pot: AccountPot, carry: Carry) => void; onAdd?: (network?: string) => void; onClose: () => void }) {
  const chains = useChains();
  const read = useMemo(() => readChainRequest(text), [text]);
  const ask = read?.ok ? read.request : null;
  const loading = ask !== null && (!chains.settled || chains.unread.includes(ask.chain));
  const failed = ask !== null && chains.failed.some((f) => f.chain === ask.chain);
  const pot = ask && !loading ? potForRequest(others, ask) : null;
  useEffect(() => {
    if (pot && ask) onPot(pot, carryRequest(ask, '0', null));
  }, [pot, ask]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ask) return <FlatPage stepKey="request" title="This request can’t be read" sub={read && !read.ok ? read.why : undefined} onClose={onClose} />;
  const net = CHAIN_NETWORK[ask.chain];
  if (loading || pot) {
    return (
      <Tray page title="Pay a request" stepKey="request" onClose={onClose}>
        <View style={{ marginTop: 18 }}>
          <Waiting label={`Reading your ${net} balance`} />
        </View>
      </Tray>
    );
  }
  return (
    <FlatPage
      stepKey="request"
      title={failed ? `${net} didn’t answer` : `You need ${ask.asset.symbol} on ${net}`}
      sub={failed ? `They ask for ${askedFor(ask)}. Your balance there couldn’t be read.` : `They ask for ${askedFor(ask)}. Add some there, then open the link again.`}
      onClose={onClose}
      footer={
        failed || onAdd ? (
          <View style={{ gap: 6 }}>
            <Button label={failed ? 'Try again' : 'Add money'} large onPress={failed ? chains.refresh : () => onAdd?.(net)} />
            <Button label="Not now" kind="quiet" onPress={onClose} />
          </View>
        ) : undefined
      }
    />
  );
}

type FromVaults = LiveSendProps & {
  /** The private accounts' money, on the same list. */
  others: readonly AccountPot[];
  /** Already read (the money was picked from an account's pages), with the one picked and what was filled in. */
  have: Pot[] | null;
  at?: string;
  carry?: Carry;
  onOther: (pot: AccountPot, carry: Carry, from: { symbol: string; stable: boolean } | null, mode: Mode, vaults: Pot[]) => void;
};

function AccountSendFlow({ mode: opened, onClose, start, to: known, onAdd, onMove, others, have, at: picked, carry, onOther }: FromVaults) {
  const p = usePalette();
  // A wallet address typed into Send turns it into a cash out (the button under the field), keeping the amount.
  const [mode, setMode] = useState<Mode>(opened);
  const c = COPY[mode];
  const money = useMoney();
  const { prefs, startNetwork, hidden } = useSession();
  const { moves } = useActivity();
  const people = usePeople();
  const [step, setStep] = useState<Step>(start || (carry && carry.step !== 'amount') ? 'to' : 'amount');
  const [pots, setPots] = useState<Pot[] | null>(have);
  const chains = useChains();
  // A private send goes from the new vault only: money left in an old vault is moved first, so the flow can say so.
  const [oldOnly, setOldOnly] = useState(false);
  // The words of a refusal that has to happen on gloam.trade: shown with the way there while it is the problem shown.
  const [webProblem, setWebProblem] = useState<string | null>(null);
  const [readError, setReadError] = useState(false);
  // Bumped by Try again, so the balance is read once more.
  const [readTry, setReadTry] = useState(0);
  const [at, setAt] = useState(() => Math.max(0, have?.findIndex((x) => potKey(x) === picked) ?? 0));
  const [typed, setTyped] = useState(carry?.typed ?? '0');
  const [shake, setShake] = useState(0);
  const [to, setTo] = useState(start ?? carry?.to ?? known ?? '');
  // An @name typed into Send, looked up as you type: who it pays, or that no one has it.
  const [named, setNamed] = useState<{ name: string; state: 'checking' | 'found' | 'none' | 'failed'; tag?: string } | null>(null);
  const typedName = (() => {
    if (mode !== 'send') return null;
    const r = classifyRecipient(to.trim());
    return r.kind === 'name' ? r.name : null;
  })();
  useEffect(() => {
    if (!typedName) return;
    let live = true;
    const t = setTimeout(() => {
      setNamed({ name: typedName, state: 'checking' });
      lookupName(typedName).then(
        (rec) => live && setNamed(rec === 'failed' ? { name: typedName, state: 'failed' } : rec ? { name: typedName, state: 'found', tag: rec.tag } : { name: typedName, state: 'none' }),
        () => live && setNamed({ name: typedName, state: 'failed' }),
      );
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [typedName]);
  // Bumped whenever code (not typing) puts text in the address field, so the field mounts again holding it.
  const [toSet, setToSet] = useState(0);
  const putTo = (v: string) => {
    setTo(v);
    setToSet((n) => n + 1);
  };
  const [problem, setProblem] = useState<string | null>(null);
  const [plan, setPlan] = useState<PrivateSendPlan | CashOutPlan | null>(null);
  const [savedRuns, setSavedRuns] = useState<PaymentRunView[]>([]);
  const [recovery, setRecovery] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const loadRuns = async () => {
    if (!money.listPayments) return;
    const runs = await money.listPayments();
    setSavedRuns(runs);
    if (runs.length) setRecovery(true);
  };
  const canReadPayments = Boolean(money.listPayments);
  useEffect(() => {
    let live = true;
    if (mode === 'send' && money.listPayments) money.listPayments().then(runs => {
      if (live) { setSavedRuns(runs); setRecovery(runs.length > 0); }
    }, () => { if (live) setRecoveryError('Could not open saved payments. Reopen Send before making a payment.'); });
    return () => { live = false; };
  }, [canReadPayments, money.depositAddress, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const [denied, setDenied] = useState(0);
  // The proof is taking longer than it should.
  const [slow, setSlow] = useState(false);
  // Bumped when a send fails, so the slider comes back to the start for another try.
  const [sendFails, setSendFails] = useState(0);
  // A payment from several balances: how many of its parts have landed so far.
  const [partsLanded, setPartsLanded] = useState(0);
  const [savedNow, setSavedNow] = useState(false);
  const [asLink, setAsLink] = useState(carry?.asLink ?? false);
  /** Its row in history, and when it left: a cash out to another network is followed from there. */
  const [sentId, setSentId] = useState<string | undefined>(undefined);
  const [sentAt, setSentAt] = useState(0);
  const [payNote, setPayNote] = useState<string | undefined>(undefined);
  const [readingRequest, setReadingRequest] = useState(false);
  // Cash out only: the destination id when it lands on another chain, null for this chain.
  const [land, setLand] = useState<string | null>(null);
  // Set from the address rather than picked, so another address takes it back.
  const [landedBy, setLandedBy] = useState<'address' | 'pick'>('pick');
  const { pots: readPots, planSend, planLink, planCashOut, send, cashOut, readRequest } = money;

  // What there is to spend, read once when the flow opens. `pots` is rebuilt on every balance refresh
  // (coming back from another app causes one), so the read follows whether it exists, not which copy:
  // a pick made here stays, and the done screen isn't replaced once the last note is spent.
  const canReadPots = Boolean(readPots);
  useEffect(() => {
    if (!readPots || (have && !readTry)) return;
    let live = true;
    readPots().then(
      (list) => {
        if (!live) return;
        const usable = spendableIn(mode, list);
        setOldOnly(spendableIn('cashout', list).length > usable.length);
        setPots(usable);
        // Starts on the network Home is on (else your default) when there is money there.
        const i = usable.findIndex((x) => x.net.name === startNetwork);
        setAt(Math.max(0, i));
      },
      () => live && setReadError(true),
    );
    return () => {
      live = false;
    };
  }, [canReadPots, readTry]); // eslint-disable-line react-hooks/exhaustive-deps

  const pot = pots?.[at] ?? null;
  // Nothing in the vaults, and money on Solana or Starknet: the same pages, on that.
  const only = pots && !pots.length && !start ? (others[0] ?? null) : null;
  useEffect(() => {
    if (only) onOther(only, { typed, to: to.trim(), asLink, step: 'amount' }, null, mode, []);
  }, [only]); // eslint-disable-line react-hooks/exhaustive-deps
  // The vault's cash out fee, read when a cash out opens on a network, so the amount screen can say it up front.
  const [cashBps, setCashBps] = useState<{ pool: string; bps: number } | null>(null);
  const feePool = mode === 'cashout' ? pot?.net.pool : undefined;
  useEffect(() => {
    if (!feePool || !pot) return;
    let live = true;
    readFeeBps(clientFor(pot.net), feePool).then((bps) => live && setCashBps({ pool: feePool, bps }), () => {});
    return () => {
      live = false;
    };
  }, [feePool]); // eslint-disable-line react-hooks/exhaustive-deps
  // The tree of the vault the money is in, read while the amount is typed.
  const treePool = pot?.net.pool;
  useEffect(() => {
    if (pot) engine.readTree(poolOf(pot.net)).catch(() => {});
  }, [treePool]); // eslint-disable-line react-hooks/exhaustive-deps
  const dests = mode === 'cashout' && pot ? crossChainDestinations(pot.net.chainId, pot.token.address) : [];
  const dest = dests.find((d) => d.id === land) ?? null;
  // Cash out: wallets saved with a name, and the ones used most, for the kind of network it lands on.
  const payeeKind = dest?.kind === 'svm' ? 'solana' : 'evm';
  const payees = usePayees(payeeKind, money.depositAddress);
  const amount = (() => {
    if (!pot) return 0n;
    try {
      return parseUnits(typed, pot.token.decimals);
    } catch {
      return 0n;
    }
  })();

  const planInputs = () =>
    pot ? { chainId: pot.net.chainId, symbol: pot.token.symbol, amountWei: amount, to: to.trim(), vault: pot.net.vault, ...(payNote ? { payNote } : {}), ...(dest ? { land: dest.id } : {}) } : null;
  type PlanInputs = NonNullable<ReturnType<typeof planInputs>>;
  const keyOf = (q: PlanInputs) => JSON.stringify([mode, asLink, q.chainId, q.symbol, q.vault, q.amountWei.toString(), asLink ? '' : q.to, q.payNote ?? '', q.land ?? '']);
  const makePlan = (q: PlanInputs) => (mode === 'cashout' ? planCashOut?.(q) : asLink ? planLink?.(q) : planSend?.(q));

  // A private send seals before Next. Once who and how much are settled (an @name found, a Gloam
  // address, or a link) and stay put for a moment, the phone starts the proof while the person is still
  // on the screen, the way a photo uploads while the caption is typed. Nothing leaves the phone until
  // the slide. A proof whose inputs changed is not used, and one left too long is made again.
  const early = useRef<Early | null>(null);
  const earlyKey = (() => {
    if (mode !== 'send' || step !== 'to' || readingRequest) return null;
    const q = planInputs();
    if (!q || q.amountWei <= 0n) return null;
    if (!asLink) {
      const r = classifyRecipient(q.to);
      if (!(r.kind === 'gloam' || (r.kind === 'name' && named?.name === r.name && named.state === 'found'))) return null;
    }
    return keyOf(q);
  })();
  useEffect(() => {
    if (!earlyKey) return;
    if (usable(early.current, earlyKey)) return;
    const t = setTimeout(() => {
      const q = planInputs();
      const job = q ? makePlan(q) : undefined;
      if (!job) return;
      const entry: Early = { key: earlyKey, job, done: null, failed: false };
      early.current = entry;
      job.then(
        () => {
          entry.done = Date.now();
        },
        () => {
          entry.failed = true;
          entry.done = Date.now();
        },
      );
    }, 450);
    return () => clearTimeout(t);
  }, [earlyKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Proving and the dry run happen once per "Next", unless the proof was already sealed early for exactly this payment.
  useEffect(() => {
    if (step !== 'checking' || !pot) return;
    let live = true;
    const q = planInputs();
    if (!q) return;
    const e = early.current;
    const made = mode === 'send' && usable(e, keyOf(q)) ? e.job : makePlan(q);
    if (!made) {
      // Nothing to do it with just now: said, and never waited for behind a locked page.
      const t = setTimeout(() => {
        setProblem(UNREAD);
        setStep('to');
      }, 0);
      return () => clearTimeout(t);
    }
    const late = setTimeout(() => setSlow(true), SLOW_MS);
    const stop = setTimeout(() => {
      live = false;
      early.current = null;
      setProblem(TOO_LONG);
      setStep('to');
    }, TOO_LONG_MS);
    made.then(
      (pl) => {
        if (!live) return;
        setPlan(pl);
        setProblem(pl.dryRun.ok ? null : (pl.dryRun.detail ?? 'The network says this would fail.'));
        setStep('review');
      },
      (e) => {
        if (!live) return;
        const msg = e instanceof Error ? e.message : String(e);
        setWebProblem(onTheWeb(e) ? msg : null);
        setProblem(msg);
        setStep('to');
      },
    );
    return () => {
      live = false;
      clearTimeout(late);
      clearTimeout(stop);
      setSlow(false);
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'sending' || !plan) return;
    let live = true;
    const going = mode === 'send' ? send?.(plan as PrivateSendPlan, (landed) => live && setPartsLanded(landed)) : cashOut?.(plan as CashOutPlan);
    if (!going) {
      // Nothing to do it with just now: said, and never waited for behind a locked page.
      const t = setTimeout(() => {
        setProblem(UNREAD);
        setSendFails((n) => n + 1);
        setStep('review');
      }, 0);
      return () => clearTimeout(t);
    }
    going.then(
      (out) => {
        if (!live) return;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        if (mode === 'send' && 'payee' in plan && plan.payee.tag) people.markPaid(plan.payee.tag);
        if ('payment' in out && out.payment?.memosPending) { void loadRuns().catch(() => setRecoveryError('Could not reload saved payments. Reopen Send.')); setRecovery(true); }
        else {
          if ('id' in out) setSentId(out.id);
          setSentAt(Date.now());
          setStep('done');
        }
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setSendFails((n) => n + 1);
        const inParts = mode === 'send' && isMultiSend(plan as PrivateSendPlan);
        if (inParts) { void loadRuns().catch(() => setRecoveryError('Could not reload saved payments. Reopen Send.')); setRecovery(true); }
        setStep(!inParts && notConfirmed(e) ? 'unsure' : 'review');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  // A payment request link fills in who, the coin, the amount and the note.
  const fillFromRequest = async (link: string) => {
    if (!readRequest || !pots) return;
    setProblem(null);
    setReadingRequest(true);
    try {
      const info = await readRequest(link);
      const i = pots.findIndex((x) => x.net.chainId === info.net.chainId && x.token.address.toLowerCase() === info.token.address.toLowerCase());
      if (i < 0) throw new Error(`This request is for ${info.token.symbol} on ${info.net.name}, and you have no private ${info.token.symbol} there.`);
      if (info.amountWei !== null && info.amountWei > (MULTI_SEND ? (pots[i].multiWei ?? pots[i].largestWei) : pots[i].largestWei)) {
        throw new Error(`This request asks for ${ofCoin(info.amountWei, info.token.decimals, info.token.symbol)} ${info.token.symbol}, more than one send can take from your ${info.net.name} balance.`);
      }
      setAt(i);
      // The exact amount asked for; the screens still show it cut to two decimals.
      if (info.amountWei !== null) setTyped(formatUnits(info.amountWei, info.token.decimals));
      putTo(info.to);
      setPayNote(info.note);
      // A request that names no amount, opened before one was typed, asks for it first.
      setStep(info.amountWei === null && amount === 0n ? 'amount' : 'checking');
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setReadingRequest(false);
    }
  };

  // Opened from a request link, or brought one from an account's pages: read it once, as soon as the balance is in.
  const started = useRef(false);
  useEffect(() => {
    const link = start ?? (carry && readScanned(carry.to).kind === 'request' ? carry.to : undefined);
    if (!link || started.current || !pots) return;
    started.current = true;
    void fillFromRequest(link);
  }, [pots]); // eslint-disable-line react-hooks/exhaustive-deps

  if (mode === 'send' && recoveryError) return <FlatPage stepKey="recovery-error" title="Couldn't read your saved payments" sub={recoveryError} onClose={onClose} />;
  if (mode === 'send' && recovery) return <PaymentRecovery key={money.depositAddress} runs={savedRuns} initialProblem={problem} reload={loadRuns} onClose={onClose} onNew={() => { setRecovery(false); setStep('amount'); setPlan(null); setReadTry(n => n + 1); }} />;

  // Money there, but all of it in an old vault: it moves to the new vault before it can be sent privately.
  if (pots && !pot && oldOnly && !only && !chains.unread.length) {
    return (
      <FlatPage
        stepKey="old"
        title="Move it to the new vault first"
        sub={PQ_COPY.sendOld}
        onClose={onClose}
        footer={
          onMove ? (
            <View style={{ gap: 6 }}>
              <Button label="Move to the new vault" large onPress={onMove} />
              <Button label="Not now" kind="quiet" onPress={onClose} />
            </View>
          ) : undefined
        }
      />
    );
  }
  // An account that couldn't be read may hold money: that isn't nothing.
  const missed = pots && !pot && !only ? chains.failed.map((f) => f.chain) : [];
  if (pots && !pot && !only && !chains.unread.length && !missed.length) return <NothingToSpend mode={mode} onClose={onClose} onAdd={onAdd} />;
  if (!pots || !pot) {
    return (
      <Tray page title={c.title} stepKey="amount" onClose={onClose}>
        {readError || (missed.length && !chains.unread.length) ? (
          <View style={{ marginTop: 26, gap: 16 }}>
            <T size={14} tone="danger" announce>
              {readError ? "Couldn't read your balance. Check your connection and try again." : `Couldn't read your ${chainList(missed)} balance. Check your connection and try again.`}
            </T>
            <Button
              label="Try again"
              kind="secondary"
              onPress={() => {
                if (missed.length) chains.refresh();
                setReadError(false);
                setReadTry((n) => n + 1);
              }}
            />
          </View>
        ) : (
          <AmountSkeleton />
        )}
      </Tray>
    );
  }

  const sym = pot.token.symbol;
  const logo = tokenLogo(sym);
  const raw = to.trim();

  if (step === 'amount') {
    const limit = mode === 'send' && MULTI_SEND ? (pot.multiWei ?? pot.largestWei) : pot.largestWei;
    const over = amount > limit;
    const places = placesFor(pot.token.decimals, pot.stable);
    const most = typedOf(limit, pot.token.decimals, places);
    // Private payments use at most five notes; links and cash outs use one.
    const atMost = amount > 0n && amount === parseUnits(most, pot.token.decimals) && limit < pot.totalWei;
    const overText = amount > pot.totalWei ? 'More than your balance' : `Up to ${ofCoin(limit, pot.token.decimals, pot.token.symbol)} in one ${mode === 'send' ? 'send' : 'cash out'}`;
    const enough = amount > 0n && !over;
    const chosen = asLink ? 'link' : raw ? 'someone' : null;
    const go = () => {
      if (!enough) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        setShake((s) => s + 1);
        return;
      }
      setProblem(null);
      // Raised past what one link can carry: the next screen says so, and starts with no one chosen.
      if (amount > pot.largestWei) setAsLink(false);
      setStep('to');
    };
    return (
      <Tray
        page
        title={c.title}
        stepKey="amount"
        onClose={onClose}
        footer={
          <View style={{ gap: 10 }}>
            <Keypad
              onKey={(k) => {
                const n = nextAmount(typed, k, places);
                if (n === null) {
                  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                  setShake((s) => s + 1);
                } else setTyped(n);
              }}
            />
            <Button label="Next" large kind={enough ? 'primary' : 'secondary'} onPress={go} />
          </View>
        }>
        <View style={{ paddingTop: 22 }}>
          <TypedAmount value={typed} shakeKey={shake} prefix={pot.stable ? '$' : ''} left />
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 32 }}>
            <T size={14} tone={over ? 'danger' : 'soft'} style={{ flexShrink: 1 }}>
              {over
                ? overText
                : atMost
                  ? `Most one ${mode === 'send' ? 'send' : 'cash out'} can take`
                  : amount > 0n && (mode === 'send' || cashBps?.pool === pot.net.pool)
                    ? mode === 'send'
                      ? 'Free to send'
                      : cashBps && cashBps.bps > 0
                        ? `Fee ${feePercent(cashBps.bps)}`
                        : 'No fee'
                    : oldOnly
                      ? 'Money in the old vault sends once you move it.'
                      : mode === 'send'
                        ? 'Only they see who paid, and how much'
                        : 'To any wallet or exchange'}
            </T>
            <Press haptic="select" hitSlop={8} accessibilityLabel="Use the most you can" onPress={() => setTyped(most)} style={{ paddingHorizontal: 14, height: 32, borderRadius: 16, justifyContent: 'center', backgroundColor: p.surface }}>
              <T size={13} weight="medium">
                Max
              </T>
            </Press>
          </View>
          <View style={{ marginTop: 18 }}>
          <Picks>
            <Pick
              first
              picture={<CoinOn logo={logo} badge={networkNamed(pot.net.name).logo} />}
              title={sym}
              sub={hidden ? `On ${where(pot.net)}` : `${ofCoin(pot.totalWei, pot.token.decimals, pot.token.symbol)} on ${where(pot.net)}`}
              spoken={`From ${sym} on ${where(pot.net)}`}
              onPress={pots.length + (payNote || start ? 0 : others.length) > 1 ? () => setStep('from') : undefined}
            />
            <Pick
              picture={
                chosen === 'someone' ? (
                  <Face to={raw} size={36} />
                ) : (
                  <PickIcon name={chosen === 'link' ? 'link' : mode === 'send' ? 'person' : 'wallet'} />
                )
              }
              title={chosen === 'link' ? 'A claim link' : chosen ? (personLabel(raw) ?? raw) : 'Who to'}
              sub={chosen === 'link' ? 'For whoever opens it' : chosen ? 'Tap to change' : mode === 'send' ? 'A name, an address or a link' : 'A wallet or exchange address'}
              spoken={chosen === 'link' ? 'To a claim link' : chosen ? `To ${personLabel(raw)}` : 'Who to'}
              onPress={() => {
                setProblem(null);
                setStep('to');
              }}
              right={
                !chosen && CAN_SCAN ? (
                  <Press haptic="select" hitSlop={6} onPress={() => setStep('scan')} accessibilityLabel="Scan a code" style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name="scan" size={19} color={p.text} />
                  </Press>
                ) : undefined
              }
            />
          </Picks>
          </View>
        </View>
      </Tray>
    );
  }

  const from = { symbol: sym, stable: pot.stable };
  // Someone's request names a Gloam address, which only the vaults can pay.
  const elsewhere = payNote || start ? [] : others;
  /** The account money that can pay `text` when no vault can: a Solana or Starknet address. */
  const otherFor = (text: string): AccountPot | null => {
    const chain = chainOfAddress(text);
    // A cash out from a vault lands on Solana by itself.
    if (!chain || (mode === 'cashout' && dests.some((d) => d.kind === 'svm') && chain === 'solana')) return null;
    return bestOn(elsewhere, chain, typed);
  };
  /** Cashing out to a Solana address lands there, with nothing to pick first; a 0x address after it is this network again. */
  const landOn = (text: string) => {
    const sol = dests.find((d) => d.kind === 'svm');
    if (sol && dest?.kind !== 'svm' && validCrossChainRecipient(sol, text.trim())) {
      setLand(sol.id);
      setLandedBy('address');
    } else if (dest?.kind === 'svm' && landedBy === 'address' && /^0x/i.test(text.trim())) setLand(null);
  };

  if (step === 'from') {
    return (
      <FromPage
        title={mode === 'send' ? 'Send from' : 'Cash out from'}
        vaults={pots}
        accounts={elsewhere}
        chosen={potKey(pot)}
        onVault={(x) => {
          setAt(pots.indexOf(x));
          setStep('amount');
        }}
        onAccount={(x) => onOther(x, { typed, to: chainOfAddress(to) === x.account.chain ? to.trim() : '', asLink, step: 'amount' }, from, mode, pots)}
        onClose={onClose}
        onBack={() => setStep('amount')}
      />
    );
  }

  const shown = pot.stable ? asCash(amount, pot.token.decimals) : `${exact(amount, pot.token.decimals, sym)} ${sym}`;
  // A link is one private balance, so it can carry less than a send that draws on several.
  const linkOver = mode === 'send' && amount > pot.largestWei;

  if (step === 'lands') {
    // This chain first, then every chain Relay can take it to.
    return (
      <NetworkPage<string | null>
        title="Lands on"
        ask={'Where should\nit land?'}
        stepKey="lands"
        groups={[
          { label: 'Where it is now', rows: [{ id: null, name: pot.net.name, logo: networkNamed(pot.net.name).logo, coin: sym }] },
          { label: 'Brought over for you', rows: dests.map((d) => ({ id: d.id, name: d.chain, logo: d.logo, coin: d.token.symbol })) },
        ]}
        value={dest?.id ?? null}
        onPick={(id) => {
          // A Solana address can't stay when the money goes to a 0x chain, and the reverse.
          const next = dests.find((d) => d.id === id) ?? null;
          if ((next?.kind === 'svm') !== (dest?.kind === 'svm')) putTo('');
          setLand(id);
          setLandedBy('pick');
          setProblem(null);
          setStep('to');
        }}
        onClose={onClose}
        onBack={() => setStep('to')}
      />
    );
  }

  if (step === 'scan') {
    // A code read by the camera fills the field the way Paste does; the field's own checks still apply.
    const took = (text: string) => {
      const s = readScanned(text);
      setAsLink(false);
      setPayNote(undefined);
      setProblem(null);
      if (s.kind === 'claim') setProblem("That's a claim link. Open it from Receive, under Claim a link.");
      else if (s.kind === 'request' && mode !== 'send') setProblem("That's a payment request. Pay it from Send.");
      else if (s.kind === 'unknown') setProblem("That code isn't an address or a Gloam link.");
      else if (s.kind === 'to' && s.chainId && mode === 'cashout' && pot && s.chainId !== (dest?.chainId ?? pot.net.chainId)) {
        // An exchange's code can name its network. Paying that address on another one can lose the money, so it isn't filled in.
        const named = dests.find((d) => d.chainId === s.chainId)?.chain ?? MONEY_NETWORKS.find((n) => n.chainId === s.chainId)?.name;
        const here = dest?.chain ?? pot.net.name;
        setProblem(
          named
            ? `That code is for ${named}, and this cash out lands on ${here}.${dests.some((d) => d.chainId === s.chainId) ? ` Pick ${named} under Lands on, then scan again.` : ''}`
            : `That code is for another network, and this cash out lands on ${here}.`,
        );
      } else {
        landOn(s.text);
        putTo(s.text);
      }
      setStep('to');
    };
    return (
      <Tray page title="Scan a code" stepKey="scan" onClose={onClose} onBack={() => setStep(amount > 0n ? 'to' : 'amount')}>
        <ScanView
          hint={mode === 'send' ? 'A Gloam address, an @name or a payment request.' : dest?.kind === 'svm' ? 'A Solana address.' : 'A wallet address.'}
          onCode={took}
        />
      </Tray>
    );
  }

  if (step === 'to') {
    // What the field holds, checked as you type: a wallet address belongs in Cash out, and the reverse.
    const r = mode === 'send' ? classifyRecipient(raw) : null;
    // A Solana or Starknet address: paid from the account there, when there is money in one.
    // A request to be paid there names the coin too.
    const ask = mode === 'send' && !asLink ? readChainRequest(raw) : null;
    const asked = ask?.ok ? ask.request : null;
    const other = asked ? potForRequest(others, asked) : raw && !asLink ? otherFor(raw) : null;
    const theirs = raw && !other ? chainOfAddress(raw) : null;
    const lone = theirs && (mode === 'send' || theirs !== 'solana') ? CHAIN_NETWORK[theirs] : null;
    // With none there, a Solana address can still be cashed out to from here.
    const toSolana = mode === 'send' && theirs === 'solana' ? crossChainDestinations(pot.net.chainId, pot.token.address).find((d) => d.kind === 'svm') : undefined;
    const loneWhy = !lone
      ? null
      : elsewhere !== others
        ? `That is a ${lone} address. This request is paid to a Gloam address.`
        : chains.unread.includes(theirs!)
          ? `That is a ${lone} address. Your ${lone} balance is still loading.`
          : chains.failed.some((f) => f.chain === theirs)
            ? `That is a ${lone} address, and your ${lone} balance didn’t load.`
            : `That is a ${lone} address, and you have no private money on ${lone}.${toSolana ? ' You can cash out to it, which is public.' : ''}`;
    // A payment request link pasted here fills in who, the coin and the amount.
    const isRequest = mode === 'send' && !ask && readScanned(raw).kind === 'request';
    const hint = other || isRequest
      ? null
      : ask
        ? asked ? noPotFor(asked, chains) : ask.ok ? null : ask.why
      : loneWhy
        ? loneWhy
        : mode === 'send'
        ? r?.kind === 'address'
          ? 'That is a wallet address. Sending there is a cash out, which is public.'
          : r?.kind === 'bad' && raw.length > 3
            ? r.why
            : null
        : readScanned(raw).kind === 'request'
          ? 'That is a payment request. Use Send to pay it.'
        : raw.startsWith('gloamr') || raw.startsWith('@')
          ? 'That is a Gloam address. Use Send to pay it privately.'
          : dest?.kind === 'svm'
            ? raw.startsWith('0x') && raw.length >= 42
              ? 'That is a 0x address. Paste the Solana address that gets the USDC.'
              : raw.length >= 32 && !validCrossChainRecipient(dest, raw)
                ? "That isn't a Solana address. Check it and paste it again."
                : null
            : looksSolana(raw) && !raw.startsWith('0x')
              ? dests.some((d) => d.kind === 'svm')
                ? 'That is a Solana address. Pick Solana under Lands on.'
                : `That is a Solana address. A cash out on ${pot.net.name} needs a 0x address.`
              : raw && !isAddress(raw) && raw.length >= 42
                ? "That address doesn't check out. Copy it again."
                : null;
    const nameNow = r?.kind === 'name' && named?.name === r.name ? named : null;
    const ready = other ? true : mode === 'send' ? asLink || isRequest || r?.kind === 'gloam' || (r?.kind === 'name' && nameNow?.state !== 'none' && nameNow?.state !== 'checking') : dest ? validCrossChainRecipient(dest, raw) : isAddress(raw);
    const recent: string[] = [];
    for (const m of moves) {
      if (recent.length >= 5) break;
      if (m.kind !== 'out' || !m.to?.startsWith('@')) continue;
      if (!people.has(m.to) && !recent.some((x) => x.toLowerCase() === m.to!.toLowerCase())) recent.push(m.to);
    }
    // Trust signals: someone already paid, or a first payment that deserves a second look.
    const lower = raw.toLowerCase();
    // Vouched by the address the name points at now, never by the name alone (a lapsed name can pass to someone else).
    // A name paid before whose address this phone didn't keep says neither.
    const paidBefore = r?.kind === 'name' && !!nameNow?.tag && people.paidTo(nameNow.tag);
    const nameUsedBefore = r?.kind === 'name' && (people.has(`@${r.name}`) || moves.some((m) => m.kind === 'out' && m.to?.toLowerCase() === `@${r.name}`));
    const cashAddressOk = mode === 'cashout' && !!raw && (dest ? validCrossChainRecipient(dest, raw) : isAddress(raw));
    const cashedHereBefore = cashAddressOk && (payees.usedBefore(raw) || moves.some((m) => m.kind === 'cashout' && m.to?.toLowerCase() === lower));
    const cashName = cashAddressOk ? payees.nameOf(raw) : null;
    const alike = cashAddressOk ? payees.alike(raw) : null;
    const next = () => {
      if (!ready || readingRequest) return;
      if (other && asked) return onOther(other, carryRequest(asked, typed, from), null, mode, pots);
      if (other) return onOther(other, { typed, to: raw, asLink: false, step: amount > 0n ? 'review' : 'amount' }, from, mode, pots);
      if (isRequest) {
        void fillFromRequest(raw);
        return;
      }
      setProblem(null);
      // Who was picked first: how much comes next, with them already in place.
      setStep(amount > 0n ? 'checking' : 'amount');
    };
    return (
      <Tray
        page
        title={ask || (isRequest && amount === 0n) ? 'Pay a request' : amount > 0n ? `${c.title} ${shown} to` : `${c.title} to`}
        stepKey="to"
        onClose={onClose}
        onBack={() => setStep('amount')}
        footer={readingRequest ? <Waiting inline label="Reading the request" /> : <Button label="Next" large kind={ready ? 'primary' : 'secondary'} onPress={next} />}>
        <View style={{ paddingTop: 14, gap: 16 }}>
          <View style={{ height: 56, borderRadius: 18, backgroundColor: p.surface, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 10 }}>
            <FreeInput
              key={toSet}
              text={to}
              onChangeText={(v) => {
                setTo(v);
                landOn(v);
                setAsLink(false);
                setPayNote(undefined);
                setProblem(null);
              }}
              placeholder={dest?.kind === 'svm' ? 'Solana address' : dest ? `Wallet address on ${dest.chain}` : c.placeholder}
              placeholderTextColor={p.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              returnKeyType="next"
              onSubmitEditing={next}
              style={{ flex: 1, fontFamily: font.regular, fontSize: 16, color: p.text }}
            />
            {!raw ? (
              <PasteButton
                onText={(got) => {
                  setAsLink(false);
                  setPayNote(undefined);
                  setProblem(null);
                  landOn(got);
                  putTo(got);
                }}
              />
            ) : null}
            {!raw && CAN_SCAN ? (
              <Press haptic="select" hitSlop={8} onPress={() => setStep('scan')} accessibilityLabel="Scan a code" style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="scan" size={18} color={p.text} />
              </Press>
            ) : null}
            {raw ? (
              <Press
                haptic="select"
                hitSlop={8}
                onPress={() => {
                  putTo('');
                  setPayNote(undefined);
                  setProblem(null);
                }}
                accessibilityLabel="Clear the address"
                style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="close" size={14} color={p.textSoft} />
              </Press>
            ) : null}
          </View>
          {problem && problem === webProblem ? (
            <OnTheWebNotice title="Do this one on gloam.trade" sub={problem} />
          ) : problem || (hint && !asLink) ? (
            <T size={14} tone="danger" announce>
              {problem ?? hint}
            </T>
          ) : other ? (
            <T size={14} tone="soft" announce>
              {`${asked ? `They ask for ${askedFor(asked)}, paid` : mode === 'send' ? 'Paid' : 'Cashed out'} from your ${other.asset.symbol} on ${CHAIN_NETWORK[other.account.chain]}.`}
            </T>
          ) : r?.kind === 'name' && !asLink ? (
            nameNow?.state === 'found' && nameNow.tag ? (
              <T size={14} tone="soft" announce>{`@${r.name} · ${nameNow.tag.slice(0, 14)}…${nameNow.tag.slice(-4)}${paidBefore ? ' · Paid before' : nameUsedBefore ? '' : ' · First time'}`}</T>
            ) : nameNow?.state === 'none' ? (
              <T size={14} tone="danger" announce>{`No one has @${r.name} yet. Check the spelling, or paste their Gloam address.`}</T>
            ) : nameNow?.state === 'failed' ? (
              <T size={14} tone="soft" announce>{`Couldn't check @${r.name} just now. Next tries again.`}</T>
            ) : (
              <T size={14} tone="soft">{`Checking @${r.name}…`}</T>
            )
          ) : cashAddressOk ? (
            <T size={14} tone={alike ? 'danger' : 'soft'} announce>
              {alike ?? (cashName ? `Saved as ${cashName}.` : cashedHereBefore ? 'You cashed out here before. A fresh address is more private.' : 'First cash out to this address. Check every character.')}
            </T>
          ) : null}
          {mode === 'cashout' && !raw ? <PayeePicks payees={payees} onPick={(picked) => { setProblem(null); putTo(picked); }} /> : null}
          {toSolana && !other ? (
            <Button
              kind="secondary"
              label="Cash out to this address"
              onPress={() => {
                setProblem(null);
                setAsLink(false);
                setMode('cashout');
                setLand(toSolana.id);
                setLandedBy('address');
              }}
            />
          ) : null}
          {mode === 'send' && r?.kind === 'address' ? (
            <Button kind="secondary" label="Cash out to this address" onPress={() => { setProblem(null); setAsLink(false); setMode('cashout'); }} />
          ) : null}
          {mode === 'send' ? (
            <>
              <Press
                haptic="select"
                disabled={linkOver}
                accessibilityState={{ disabled: linkOver, selected: asLink }}
                onPress={() => {
                  putTo('');
                  setProblem(null);
                  setAsLink(true);
                }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64 }}>
                <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.sealSoft, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="link" size={20} color={p.text} />
                </View>
                <View style={{ flex: 1 }}>
                  <T size={15} weight="medium" tone={linkOver ? 'faint' : undefined}>
                    Send as a link
                  </T>
                  <T size={13} tone="soft">
                    {linkOver ? `One link can carry up to ${pot.stable ? asCash(pot.largestWei, pot.token.decimals) : `${ofCoin(pot.largestWei, pot.token.decimals, sym)} ${sym}`}` : 'They don’t need Gloam yet'}
                  </T>
                </View>
                {asLink ? <Icon name="check" size={18} color={p.text} /> : null}
              </Press>
              <People list={[...people.saved, ...recent]} chosen={raw} onPick={(r) => { setAsLink(false); setProblem(null); putTo(r); }} />
            </>
          ) : mode === 'cashout' ? (
            <Picks>
              <Pick
                first
                picture={<CoinOn logo={dest ? tokenLogo(dest.token.symbol) : logo} badge={dest?.logo ?? networkNamed(pot.net.name).logo} />}
                title={dest?.chain ?? pot.net.name}
                sub={`Lands there as ${dest?.token.symbol ?? sym}`}
                spoken={`Lands on ${dest?.chain ?? pot.net.name} as ${dest?.token.symbol ?? sym}`}
                onPress={dests.length ? () => setStep('lands') : undefined}
              />
            </Picks>
          ) : null}
          {isRequest && !problem ? (
            <T size={14} tone="soft">
              A payment request. Next fills in who, the coin and the amount.
            </T>
          ) : null}
        </View>
      </Tray>
    );
  }

  // Review opens the moment Next is tapped, for sends and cash outs. The amount and who are already known; the
  // proof may still be sealing (a send may have sealed early, while the name was on screen), and the slider
  // unlocks once it is back. What only the plan knows (a cash out's exact fee, the bridge price) fills in then.
  const view = step === 'checking' ? null : plan;
  const cashing = mode !== 'send';
  if (step === 'review' || step === 'sending' || step === 'checking') {
    const order = view && 'fee' in view ? (view.crossChain ?? null) : null;
    const who = view ? ('payee' in view ? (view.link ? 'a claim link' : view.payee.label) : short(order?.recipient ?? view.to)) : asLink ? 'a claim link' : draftWho(raw);
    const cash = view && 'fee' in view ? view : null;
    const linkNow = view ? 'link' in view && !!view.link : asLink;
    const parts = view && 'runId' in view ? view : null;
    // What this cash out gives away, if anything: said in the line that otherwise says what stays hidden.
    const tied = cashing ? (money.cashOutLink?.({ chainId: pot.net.chainId, symbol: sym, vault: pot.net.vault, amountWei: amount, to: raw }) ?? null) : null;
    const instead = tied?.insteadWei ?? null;
    const rows: [string, string][] = [];
    if (payNote) rows.push(['For', payNote]);
    if (cash) rows.push(['Fee', `${ofCoin(cash.fee.fee, pot.token.decimals, pot.token.symbol)} ${sym} (${feePercent(cash.fee.bps)})`]);
    else if (!cashing) rows.push(['Fee', 'Free']);
    else if (cashBps?.pool === pot.net.pool) rows.push(['Fee', cashBps.bps > 0 ? feePercent(cashBps.bps) : 'No fee']);
    if (order) rows.push(['Network fee', `About $${order.feeUsd.toFixed(2)}`]);
    if (order) rows.push(['They get', `About ${ofCoin(BigInt(order.receive.amountRaw), order.destination.decimals, order.destination.symbol)} ${order.destination.symbol}`]);
    else if (cash) rows.push(['They get', `${ofCoin(cash.fee.receives, pot.token.decimals, pot.token.symbol)} ${sym}`]);
    return (
      <Tray
        page
        title="Review"
        stepKey="review"
        onClose={onClose}
        onBack={step === 'sending' ? undefined : () => setStep('to')}
        locked={step === 'sending'}
        footer={
          <View style={{ gap: 12 }}>
            {problem ? (
              <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
                {problem}
              </T>
            ) : denied > 0 ? (
              <T size={14} tone="danger" announce key={denied} style={{ textAlign: 'center' }}>
                {`Not confirmed with ${BIO_NAME}. Slide again to try.`}
              </T>
            ) : null}
            {!view || view.dryRun.ok ? (
              <SlideToConfirm
                key={`${denied}-${sendFails}`}
                label={c.slide}
                sealing={view ? false : slow ? 'Still sealing. Nothing sent yet' : true}
                working={step === 'sending' ? (parts ? `Sending ${Math.min(partsLanded + 1, parts.parts.length)} of ${parts.parts.length}` : c.sending) : undefined}
                onDone={async () => {
                  if (!plan) return;
                  if (prefs.faceId && !(await confirmWithBiometrics(c.confirm))) {
                    setDenied((d) => d + 1);
                    return;
                  }
                  setProblem(null);
                  // A proof is used once: the next payment from this sheet seals its own.
                  early.current = null;
                  setStep(MONEY_SEND_LIVE ? 'sending' : 'checked');
                }}
              />
            ) : (
              <Button label="Back" kind="secondary" large onPress={() => setStep('to')} />
            )}
          </View>
        }>
        <View style={{ paddingTop: 18 }}>
          {linkNow || cashing ? (
            <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name={linkNow ? 'link' : 'up'} size={22} color={p.text} />
            </View>
          ) : (
            <Face to={raw} size={52} />
          )}
          <T size={46} weight="medium" tight tnum={false} adjustsFontSizeToFit numberOfLines={1} style={{ marginTop: 14, marginLeft: -2, letterSpacing: -1.2 }}>
            {shown}
          </T>
          <T size={14} tone="soft" style={{ marginTop: 4 }}>
            {`${sym} on ${where(pot.net)}, ${linkNow ? 'as' : 'to'} ${who}${order ? ` on ${order.destination.chain}` : !view && dest ? ` on ${dest.chain}` : ''}`}
          </T>
          <View style={{ marginTop: 26 }}>
            <OthersSee
              front={cashing ? `${shown} to ${short(order?.recipient ?? cash?.to ?? raw)}` : undefined}
              says={
                cashing
                  ? (tied?.text ?? 'The amount and address are public. Which deposit it came from is not.')
                  : linkNow
                    ? 'That a payment was made. Only you and whoever opens the link can see more.'
                    : parts
                      ? `That payments were made. Not who paid, who was paid, or how much. The parts, sent close together, may be linked on chain.`
                      : 'That a payment was made. Not who paid, who was paid, or how much.'
              }
            />
          </View>
          {instead !== null && step !== 'sending' ? (
            <Press
              haptic="select"
              hitSlop={6}
              // Only once this amount's proof is back: a new amount starts its own.
              disabled={step !== 'review'}
              accessibilityLabel={`Cash out ${ofCoin(instead, pot.token.decimals, pot.token.symbol)} ${sym} instead`}
              onPress={() => {
                setProblem(null);
                setTyped(formatUnits(instead, pot.token.decimals));
                setStep('checking');
              }}
              style={{ alignSelf: 'flex-start', height: 36, paddingHorizontal: 16, borderRadius: 18, justifyContent: 'center', backgroundColor: p.surface, marginTop: 12, opacity: step === 'review' ? 1 : 0.5 }}>
              <T size={14} weight="medium">
                {`Use ${pot.stable ? asCash(instead, pot.token.decimals) : ofCoin(instead, pot.token.decimals, sym)} instead`}
              </T>
            </Press>
          ) : null}
          <View style={{ marginTop: 16 }}>
            {/* A failed check already shows its reason below, so these keep to what the person is agreeing to. */}
            {cashing ? (
              <View style={{ paddingVertical: 12, gap: 4 }}>
                <T size={14} tone="soft">
                  Destination address
                </T>
                <T size={14} weight="medium">
                  {order?.recipient ?? cash?.to ?? raw}
                </T>
              </View>
            ) : null}
            {rows.map(([label, value], i) => (
              <Fact key={label} label={label} value={value} first={i === 0 && !cashing} />
            ))}
            {parts ? (
              <>
                <Fact label="Exact amount" value={`${commas(formatUnits(parts.amountWei, parts.token.decimals))} ${sym}`} />
                <Fact label="Sent in" value={`${parts.parts.length} parts`} />
                <T size={13} tone="soft">
                  It comes from more than one balance, so it goes in parts. If it stops partway, you can finish it from Home.
                </T>
              </>
            ) : null}
            {order ? (
              <T size={13} tone="soft" style={{ marginTop: 6 }}>
                {`At least ${ofCoin(BigInt(order.receive.minimumRaw), order.destination.decimals, order.destination.symbol)} ${order.destination.symbol} arrives. If it can't land, the ${sym} comes back to your wallet, publicly.`}
              </T>
            ) : null}
          </View>
        </View>
      </Tray>
    );
  }

  if (!plan) return null;
  const order = 'fee' in plan ? (plan.crossChain ?? null) : null;
  const who = 'payee' in plan ? (plan.link ? 'a claim link' : plan.payee.label) : short(order?.recipient ?? plan.to);

  if (step === 'checked') {
    return (
      <CheckedNotSent
        onClose={onClose}
        text={
          order
            ? `The proof was made on this phone, the move to ${order.destination.chain} was priced, and ${pot.net.name} accepted it in a dry run. Sending is off in this build, so nothing moved.`
            : `The proof was made on this phone and ${pot.net.name} accepted it in a dry run. Sending is off in this build, so nothing moved.`
        }
      />
    );
  }

  if (step === 'unsure') return <NotConfirmed text={problem} onClose={onClose} />;

  const canSave = mode === 'send' && who.startsWith('@') && (savedNow || !people.has(who));
  const coins = `${exact(plan.amountWei, pot.token.decimals, sym)} ${sym}`;
  if ('link' in plan && plan.link) {
    return <LinkReady amount={shown} coins={coins} symbol={sym} network={pot.net.name} link={plan.link.url} hidden={Boolean(hidden)} onClose={onClose} />;
  }
  return (
    <Tray
      page
      bare
      stepKey="done"
      onClose={onClose}
      footer={<Button label="Done" large onPress={onClose} />}>
      <DoneGlass height={order ? 200 : undefined}>
        {mode === 'cashout' ? (
          <CoinOn logo={tokenLogo(sym)} badge={networkNamed(pot.net.name).logo} size={order ? 72 : 92} on={p.bg} />
        ) : (
          <Face to={who} size={92} />
        )}
      </DoneGlass>
      <View style={{ marginTop: 22, gap: 4 }}>
        <T size={42} weight="medium" tight tnum={false} adjustsFontSizeToFit numberOfLines={1}>
          {hidden ? '••••' : shown}
        </T>
        <T size={15} tone="soft">
          {order ? `Sent to ${who} on ${order.destination.chain}, after the fees` : 'fee' in plan ? `Sent to ${who}, after the fee` : `Sent to ${who}, privately`}
        </T>
        {order ? null : (
          <View style={{ marginTop: 10 }}>
            <CoinLine text={hidden ? sym : coins} symbol={sym} network={pot.net.name} />
          </View>
        )}
      </View>
      {order && 'fee' in plan ? (
        <View style={{ marginTop: 18 }}>
          <CrossingCard
            crossing={{ chain: order.destination.chain, order: order.requestId, address: order.depositAddress, symbol: order.destination.symbol, got: order.receive.amountRaw, decimals: order.destination.decimals }}
            from={{ symbol: pot.token.symbol, network: pot.net.name, usd: Number(plan.amountWei) / 10 ** pot.token.decimals }}
            to={who}
            at={sentAt}
            moveId={sentId}
            sealed={Boolean(hidden)}
          />
        </View>
      ) : null}
      {canSave ? (
        <Press
          haptic="select"
          disabled={savedNow}
          onPress={() => {
            people.add(who);
            setSavedNow(true);
          }}
          style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14, height: 40, paddingHorizontal: 16, borderRadius: 20, backgroundColor: p.surface }}>
          <Icon name={savedNow ? 'check' : 'plus'} size={16} color={p.text} />
          <T size={14} weight="medium">
            {savedNow ? 'Saved' : `Save ${who}`}
          </T>
        </Press>
      ) : null}
      {mode === 'cashout' ? (
        <View style={{ marginTop: 14 }}>
          <SavePayee kind={payeeKind} to={order?.recipient ?? ('to' in plan ? plan.to : '')} />
        </View>
      ) : null}
      {mode === 'send' ? <PayReasonAsk /> : null}
    </Tray>
  );
}

/** People paid before, saved ones first: a face, a name, one tap. */
function People({ list, chosen, onPick }: { list: string[]; chosen: string; onPick: (to: string) => void }) {
  const p = usePalette();
  if (list.length === 0) return null;
  return (
    <View style={{ marginTop: -8 }}>
      {list.map((r) => {
        const on = chosen.toLowerCase() === r.toLowerCase();
        return (
          <Press key={r} haptic="select" scaleTo={0.985} onPress={() => onPick(r)} accessibilityLabel={`Pay ${personLabel(r)}`} accessibilityState={{ selected: on }} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60 }}>
            <Face to={r} size={40} />
            <T size={15} weight="medium" numberOfLines={1} style={{ flex: 1 }}>
              {personLabel(r)}
            </T>
            {on ? <Icon name="check" size={18} color={p.text} /> : null}
          </Press>
        );
      })}
    </View>
  );
}
