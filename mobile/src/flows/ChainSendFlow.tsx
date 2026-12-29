/**
 * Send or cash out from a Solana or Starknet private account on this phone.
 *
 * The same pages as a payment from the vaults (./LiveSendFlow): how much, who
 * gets it, and a review with the whole address in sight. The two are one Send:
 * the list the money is picked from holds both, and an address only the other
 * kind can pay takes the payment over there (money/sources). Whether they can
 * be paid, and today's price, are asked as soon as the address is in, so the
 * review rarely waits, and its slide stays locked until they answer
 * (src/money/chains/sendForm.ts). Then the real result with its explorer link.
 * Nothing here says a payment went out until the network has it: a failure
 * stays on the review with its reason, and an answer lost after sending says to
 * check the balance before trying again, with no way to slide twice.
 *
 * What is sent comes from the chains engine (scripts/chains/entry.mjs), with
 * the same rules the sheet shows (src/money/chains/rules.ts): Solana's cash-out
 * fee as gloam.trade takes it, Starknet's relay fee from the relay itself.
 *
 * A Starknet cash out can land on another network too (Base, Ethereum and more,
 * ./money/chains/cashOutTo): one Starknet transaction sends it, and the sheet
 * then says it is on its way until it has arrived there. So can USDC and USDT
 * from Solana (./money/chains/solanaOut): the bridge's one-time address is paid
 * instead of a wallet, on a price asked for once the review is up, and the end
 * page and the receipt follow that order until it lands or comes back.
 *
 * On Starknet a payment can also go as a claim link: a one-time private account
 * that whoever opens the link moves into their own. The link is written down
 * on this phone (sealed, ./moves) before anything is sent for it, so a closed
 * app never loses the money in it; it costs the amount and three of Gloam's
 * relay fees (the link's open, the payment into it, and the claimer's move).
 */
import * as Haptics from 'expo-haptics';
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';

import { useAuth } from '@/auth/Auth';
import { Button } from '@/components/Button';
import { FreeInput } from '@/components/FreeInput';
import { Icon } from '@/components/Icon';
import { Keypad, nextAmount, placesFor, TypedAmount, typedOf } from '@/components/Keypad';
import { LinkReady } from '@/components/LinkReady';
import { tokenLogo } from '@/money/tokenLogo';
import { PasteButton } from '@/components/PasteButton';
import { PayeePicks, SavePayee, usePayees } from '@/components/Payees';
import { PayReasonAsk } from '@/components/PayReasonAsk';
import { Press } from '@/components/Press';
import { CAN_SCAN, ScanView } from '@/components/Scan';
import { EndPage } from '@/components/EndPage';
import { Explorer } from '@/components/Explorer';
import { Fact } from '@/components/Facts';
import { NotConfirmed } from '@/components/NotConfirmed';
import { OthersSee } from '@/components/OthersSee';
import { NetworkPage } from '@/components/NetworkPage';
import { CoinOn, Pick, PickIcon, Picks } from '@/components/Picks';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { ReviewPage } from '@/components/ReviewPage';
import { asCash } from '@/data/amounts';
import { networkNamed } from '@/data/networks';
import { CHAIN_ASSETS, CHAIN_NETWORK, type ChainAsset } from '@/money/chains/assets';
import { OUT_CHAINS, looksEvm, outAddressProblem, outChain, outCosts, shownFees, type OutInfo } from '@/money/chains/cashOutTo';
import { useChains, type ChainAccount } from '@/money/chains/ChainsProvider';
import { chains as engine } from '@/money/chains';
import { isChainRequest, readChainRequest } from '@/money/chains/requests';
import { CrossingCard } from '@/flows/CrossingCard';
import { requestCrossChainQuote, type CrossChainDestination, type CrossChainQuote } from '@/money/crossChain';
import { ORDER_EVERY_MS, askKey, quoteSolanaOut, solanaOutAmountProblem, solanaOutDestinations, solanaOutProblem, type SolanaOutAsk } from '@/money/chains/solanaOut';
import { landedUnseen, linkPaid, linkUnsent, moveIdOf, type ChainMoveRecord } from '@/money/chains/moves';
import {
  CASH_OUT_FEE_BPS,
  STELLAR_PRIVATE,
  parseUnits,
  shortAddress,
  solanaAddressProblem,
  solanaCashOutSplit,
  starknetAddressProblem,
  stellarAddressProblem,
  stellarCashOutSplit,
  stellarPrivateProblem,
  unitsInput,
  unitsText,
} from '@/money/chains/rules';
import { heldFirst, sendGate } from '@/money/chains/sendForm';
import { bestOn, bestVault, carryRequest, chainOfAddress, chainPots, noPotFor, paidFromVaults, placeOf, potForRequest, type Carry } from '@/money/sources';
import type { Pot } from '@/money/spend';
import { FromPage, where, type AccountPot } from './FromPage';
import { Face } from './SendFlow';
import type { SolanaLinkPaid, StellarCashedOut, StellarLinkPaid, StellarSent } from '@/money/chains/types';
import { moneyNetwork } from '@/money/config';
import type { PayeeKind } from '@/money/payees';
import { readChainScan, readScanned } from '@/money/scanned';
import { gloamContractProblem } from '@/money/spend';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

export type ChainSendMode = 'send' | 'cashout';

// review and sending are the same page: only its slider and what can be tapped change.
type Step = 'amount' | 'from' | 'to' | 'lands' | 'scan' | 'review' | 'sending' | 'done' | 'unsure';

const COPY = {
  send: { title: 'Send', slide: 'Slide to send', working: 'Sending privately' },
  cashout: { title: 'Cash out', slide: 'Slide to cash out', working: 'Cashing out' },
};
/** `fee`: Starknet's, per move. `outBps`: what Stellar's vault keeps of a cash out. */
type Relay = { on: boolean; funded: boolean; fee: bigint | null; outBps?: number | null };
type Result = {
  explorer: string | null;
  pending: boolean;
  firstPayment?: boolean;
  /** A claim link made: the link to share. */
  link?: string;
  /** Landed on another network: which, what arrives there, and the transaction to follow it by. */
  out?: { chain: string; arrives: bigint; tx: string; sent: bigint; at: number };
  /** The same from Solana, by the bridge's order for it. */
  cross?: { quote: CrossChainQuote; tx: string; sent: bigint; at: number };
};
type Out = Pick<OutInfo, 'on' | 'burnFee' | 'prices'>;
/** What the pool said about an address to pay on Starknet, or the vault's network about one on Stellar (`no`: it can't be, and why), and which address that was. */
type Payee = { to: string; state: 'closed' | 'first' | 'ready' | 'failed' | 'no'; why?: string };

const OUT_LOGO: Record<number, number> = {
  8453: require('../../assets/chains/base.png'),
  1: require('../../assets/chains/ethereum.png'),
  42161: require('../../assets/chains/arbitrum.png'),
  10: require('../../assets/chains/optimism.png'),
  137: require('../../assets/chains/polygon.png'),
  43114: require('../../assets/chains/avalanche.png'),
  130: require('../../assets/chains/unichain.png'),
  480: require('../../assets/chains/world.png'),
  59144: require('../../assets/chains/linea.png'),
  143: require('../../assets/chains/monad.png'),
  999: require('../../assets/chains/hyperliquid.png'),
};

/** How long an open sheet keeps looking for an arrival, and how often. */
const LOOK_FOR_MS = 10 * 60_000;
const LOOK_EVERY_MS = 3_000;
/** How often the price to another network is read again while it shows, and how soon after a read that failed. */
const PRICE_EVERY_MS = 20_000;
const PRICE_AGAIN_MS = 3_000;
const WAIT = 'Usually a minute or two. You can close this.';
/** An address typed by hand is asked about once the typing stops. */
const TYPED_MS = 350;

/** Whether a cash out to another network has arrived, looked at while the sheet that asks is open. */
function useArrived(tx: string | undefined): boolean {
  const [arrived, setArrived] = useState<string | null>(null);
  useEffect(() => {
    if (!tx) return;
    let live = true;
    const until = Date.now() + LOOK_FOR_MS;
    void (async () => {
      while (live && Date.now() < until) {
        const got = await engine.starknet.delivery(tx).catch(() => null);
        if (!live) return;
        if (got?.state === 'arrived') {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setArrived(tx);
          return;
        }
        await new Promise((r) => setTimeout(r, LOOK_EVERY_MS));
      }
    })();
    return () => {
      live = false;
    };
  }, [tx]);
  return Boolean(tx) && arrived === tx;
}

const short = shortAddress;
/** A network a cash out can land on, as the sheet needs it: its name, and the coin there, whose own contract is never paid. */
type Landing = { chainId: number; name: string; usdc: string };
const landingOf = (d: CrossChainDestination): Landing => ({ chainId: d.chainId, name: d.chain, usdc: d.token.address });
/** What an order brings, in the coin it lands as (18 decimals on BNB Chain). */
const arrivesText = (q: CrossChainQuote, which: 'amountRaw' | 'minimumRaw' = 'amountRaw') => `${unitsText(BigInt(q.receive[which]), q.destination.decimals, true)} ${q.destination.symbol}`;
const crossingOf = (q: CrossChainQuote) => ({ chain: q.destination.chain, order: q.requestId, address: q.depositAddress, symbol: q.destination.symbol, got: q.receive.amountRaw, decimals: q.destination.decimals });
/** A whole payment link for Stellar: gloam.trade's Pay with its body in the fragment. */
const STELLAR_REQUEST = /#xlmreq=\w{40,}\s*$/;
/** When this phone saw a move land (called from the slide's handler, never while drawing). */
const landedAt = () => Date.now();
const percent = (bps: number) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : bps % 10 === 0 ? 1 : 2)}%`;

type Props = {
  account: ChainAccount;
  mode: ChainSendMode;
  onClose: () => void;
  /** Which coin it opens on, else the one held most. */
  coin?: string;
  /** What was already filled in when the money was picked from here. */
  carry?: Carry;
  /** The other money there is: every account's, and the vaults'. Without them only this account's coins are offered. */
  pots?: readonly AccountPot[];
  vaults?: readonly Pot[];
  /** Takes the payment, as filled in so far, to that money. */
  onAccount?: (pot: AccountPot, carry: Carry, from: ChainAsset) => void;
  onVault?: (pot: Pot, carry: Carry, from: ChainAsset) => void;
  /** Asks for the price to another network from Solana (the development screens hand in a made-up one). */
  quote?: typeof requestCrossChainQuote;
};

export function ChainSendFlow({ account, mode, onClose, coin, carry, pots: all, vaults = [], onAccount, onVault, quote = requestCrossChainQuote }: Props) {
  const p = usePalette();
  const chains = useChains();
  const { prefs, hidden } = useSession();
  const net = CHAIN_NETWORK[account.chain];
  const solana = account.chain === 'solana';
  const starknet = account.chain === 'starknet';
  const stellar = account.chain === 'stellar';
  const held = useMemo(() => heldFirst(CHAIN_ASSETS[account.chain], account.balances), [account]);
  const [assetId, setAssetId] = useState(coin ?? held[0]?.id ?? CHAIN_ASSETS[account.chain][0].id);
  const asset: ChainAsset = CHAIN_ASSETS[account.chain].find((x) => x.id === assetId) ?? CHAIN_ASSETS[account.chain][0];
  const balance = account.balances[asset.id] ?? 0n;
  const own = useMemo(() => chainPots([account]), [account]);
  const pots = all ?? own;
  const [typed, setTyped] = useState(carry?.typed ?? '0');
  const [shake, setShake] = useState(0);
  const [to, setTo] = useState(carry?.to ?? '');
  // Bumped when the address is set from code (Paste, clearing it), so the field mounts again holding it.
  const [toKey, setToKey] = useState(0);
  const [typingTo, setTypingTo] = useState(false);
  const [step, setStep] = useState<Step>(carry?.step ?? 'amount');
  const [problem, setProblem] = useState<string | null>(null);
  // Bumped when a slide didn't go through, so the slider comes back to the start.
  const [round, setRound] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  // Send as a claim link instead of to an account.
  const [asLink, setAsLink] = useState(carry?.asLink ?? false);
  const [denied, setDenied] = useState(0);
  const linkable = mode === 'send';
  const link = linkable && asLink;

  // Starknet and Stellar: Gloam's relay sends every move. Starknet's takes its fee from the private balance;
  // Stellar's is free, and the vault keeps its cut of a cash out.
  const [relay, setRelay] = useState<Relay | null>(null);
  const [relayTry, setRelayTry] = useState(0);
  useEffect(() => {
    if (solana) return;
    let live = true;
    if (stellar) {
      chains.act(account.id, () => engine.stellar.relay(account.id), false).then(
        (r) => live && setRelay({ on: r.on, funded: r.funded, fee: 0n, outBps: r.cashOutFeeBps }),
        () => live && setRelay({ on: false, funded: false, fee: null }),
      );
      return () => {
        live = false;
      };
    }
    chains
      .act(account.id, () => engine.starknet.relay(account.id), false)
      .then((r) => {
        if (!live) return;
        const raw = r.fees[asset.id];
        setRelay({
          on: r.on,
          funded: r.funded,
          fee: raw == null ? null : BigInt(raw),
        });
      })
      .catch(() => live && setRelay({ on: false, funded: false, fee: null }));
    return () => {
      live = false;
    };
    // the relay is read once per sheet, and on Try again; the asset list on Starknet is USDC only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.id, solana, stellar, relayTry]);

  // Starknet cash out only: the network it lands on (null: Starknet), and what the others cost now.
  const elsewhere = starknet && mode === 'cashout';
  const { address: wallet } = useAuth();
  const [land, setLand] = useState<number | null>(null);
  const [out, setOut] = useState<Out | null>(null);
  useEffect(() => {
    if (!elsewhere) return;
    let live = true;
    // A read that fails is tried again: one lost answer shouldn't hide the other networks.
    void (async () => {
      for (let i = 0; live && i < 4; i++) {
        const o = await engine.starknet.outFees().catch(() => null);
        if (live && o) setOut(o);
        if (o?.on) return;
        await new Promise((r) => setTimeout(r, 3_000));
      }
    })();
    return () => {
      live = false;
    };
  }, [elsewhere]);
  // Solana cash out only: the coin and network it lands on (null: Solana).
  const [landAs, setLandAs] = useState<string | null>(null);
  const crossings = solana && mode === 'cashout' ? solanaOutDestinations(asset.id) : [];
  const crossing = crossings.find((d) => d.id === landAs) ?? null;
  const dests: readonly Landing[] = crossings.length ? crossings.map(landingOf) : elsewhere && out?.on ? OUT_CHAINS.filter((c) => out.prices[c.chainId]) : [];
  /** Starknet's, which Circle carries. */
  const burnTo = elsewhere ? outChain(land) : null;
  const dest: Landing | null = crossing ? landingOf(crossing) : burnTo;
  /** What it is once it is there: USDT on BNB Chain can come from USDC here. */
  const landsAs = crossing?.token.symbol ?? asset.symbol;
  const arrived = useArrived(result?.out?.tx);
  // The price moves, so once a network is picked it is read again, and then every so often while it shows.
  const [priced, setPriced] = useState<number | null>(null);
  const pricing = burnTo && (step === 'to' || step === 'review') ? burnTo.chainId : null;
  useEffect(() => {
    if (pricing === null) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = () =>
      engine.starknet.outFees().then(
        (o) => {
          if (!live) return;
          setOut(o);
          setPriced(pricing);
          timer = setTimeout(read, PRICE_EVERY_MS);
        },
        () => {
          if (live) timer = setTimeout(read, PRICE_AGAIN_MS);
        },
      );
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [pricing, relayTry]);

  const fee = solana ? 0n : (relay?.fee ?? 0n);
  // A Starknet link pays three of Gloam's fees: its open, the payment into it, and the claimer's move. Solana's and Stellar's are free.
  // To another network, the burn there has a fee of its own.
  const fees = link ? 3n * fee : burnTo ? fee + (out?.burnFee ?? 0n) : fee;
  const spendable = balance > fees ? balance - fees : 0n;
  const value = parseUnits(typed, asset.decimals);
  const toText = to.trim();
  const outNet = dest ? moneyNetwork(dest.chainId) : undefined;
  // A payment link pasted or scanned here fills in who asks and how much. What they wrote only shows.
  const [asks, setAsks] = useState<{ to: string; note: string } | null>(carry?.note ? { to: carry.to, note: carry.note } : null);
  const takeTo = (text: string) => {
    const read = mode === 'send' ? readChainRequest(text) : null;
    if (read) {
      const pot = read.ok ? potForRequest(pots, read.request, account.id) : null;
      const next = read.ok ? carryRequest(read.request, typed, asset) : null;
      if (pot && next && pot.account.id !== account.id && onAccount) return onAccount(pot, next, pot.asset);
      putTo(pot && next ? next.to : text);
      if (!pot || !next) return setProblem(read.ok ? noPotFor(read.request, chains) : read.why);
      setAssetId(pot.asset.id);
      setTyped(next.typed);
      setAsks({ to: next.to, note: next.note ?? '' });
      return;
    }
    if (!stellar || mode !== 'send' || !STELLAR_REQUEST.test(text)) return putTo(text);
    setProblem(null);
    chains.act(account.id, () => engine.stellar.readRequest(account.id, text), false).then(
      (r) => {
        putTo(r.to);
        if (r.amount !== null) setTyped(unitsInput(BigInt(r.amount), asset.decimals));
        setAsks({ to: r.to, note: r.note });
      },
      (e) => setProblem(e instanceof Error ? e.message : String(e)),
    );
  };
  const addressProblem = !toText
    ? null
    : solana
      ? dest
        ? (outAddressProblem(dest, toText) ?? (outNet ? gloamContractProblem(outNet, toText) : null))
        : dests.length && looksEvm(toText)
          ? 'Not a Solana address. Pick its network under Lands on.'
          : solanaAddressProblem(toText, account.address)
      : stellar
        ? mode === 'send'
          ? stellarPrivateProblem(toText, account.address)
          : stellarAddressProblem(toText)
        : dest
          ? (outAddressProblem(dest, toText) ?? (outNet ? gloamContractProblem(outNet, toText) : null))
        : dests.length && looksEvm(toText)
          ? 'Not a Starknet address. Pick its network under Lands on.'
          : starknetAddressProblem(toText, account.address);
  const kind: PayeeKind = mode === 'send' ? `${account.chain}-private` : dest ? 'evm' : account.chain;
  const payees = usePayees(kind, account.address);
  const known = toText && !addressProblem ? payees.nameOf(toText) : null;
  const alike = toText && !addressProblem ? payees.alike(toText) : null;
  const price = burnTo ? out?.prices[burnTo.chainId] : undefined;
  const costs = burnTo && value && price && out ? outCosts(value, price, fee, out.burnFee) : null;
  const outBps = solana ? CASH_OUT_FEE_BPS : (relay?.outBps ?? null);
  const split = mode !== 'cashout' || !value ? null : solana ? solanaCashOutSplit(value, toText) : stellar && outBps !== null ? stellarCashOutSplit(value, outBps) : null;

  // From Solana to another network: the bridge's price and one-time address, asked for once the review is up
  // and again while it shows. Each answer is one order, for exactly this amount and address.
  const outTooMuch = crossing && value ? solanaOutAmountProblem(value) : null;
  const ask: SolanaOutAsk | null = crossing && split && toText && !addressProblem && !outTooMuch ? { asset: asset.id, out: split.out, dest: crossing, recipient: toText, account: account.address } : null;
  const askFor = ask ? askKey(ask) : null;
  const [order, setOrder] = useState<{ for: string; quote: CrossChainQuote | null; why?: string } | null>(null);
  const asking = step === 'review' ? askFor : null;
  useEffect(() => {
    if (!asking || !ask) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = () =>
      quoteSolanaOut(ask, quote).then(
        (q) => {
          if (!live) return;
          setOrder({ for: asking, quote: q });
          timer = setTimeout(read, ORDER_EVERY_MS);
        },
        (e) => {
          if (!live) return;
          // One answer lost while a good price shows: that one still holds for a while.
          setOrder((o) => (o?.for === asking && o.quote && ask && !solanaOutProblem(o.quote, ask) ? o : { for: asking, quote: null, why: e instanceof Error ? e.message : String(e) }));
          timer = setTimeout(read, ORDER_EVERY_MS);
        },
      );
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // The ask is what its key says; a new one with the same key is the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asking, relayTry]);
  const ordered = order && order.for === askFor ? order : null;

  // Whether they can be paid, asked as soon as the address is in: on Starknet whether they have a private account yet,
  // on Stellar whether it is a whole private address, or a public account that takes USDC and needs no memo.
  const asked = (stellar || (starknet && mode === 'send')) && !link && toText && !addressProblem ? toText : null;
  const [payee, setPayee] = useState<Payee | null>(null);
  const [payeeTry, setPayeeTry] = useState(0);
  useEffect(() => {
    if (!asked) return;
    let live = true;
    const timer = setTimeout(() => {
      chains
        .act(
          account.id,
          async (): Promise<Payee> => {
            if (!stellar) return { to: asked, state: (await engine.starknet.payee(account.id, asked, asset.id)).state };
            const why = await engine.stellar.destination(account.id, asked, mode === 'send' ? 'pay' : 'cashout');
            return why ? { to: asked, state: 'no', why } : { to: asked, state: 'ready' };
          },
          false,
        )
        .then(
          (got) => live && setPayee(got),
          (e) => live && setPayee({ to: asked, state: 'failed', why: e instanceof Error ? e.message : String(e) }),
        );
    }, TYPED_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, payeeTry]);
  const them = asked && payee?.to === asked ? payee : null;

  const gate = sendGate({
    asset,
    amount: typed,
    value,
    balance,
    fees,
    manyFees: link || dest !== null,
    // A Stellar cash out waits for the vault's fee too: the review shows it, and more than that is never taken.
    relay: solana ? null : !relay ? 'reading' : relay.on && relay.funded && relay.fee !== null && (!stellar || mode === 'send' || outBps !== null) ? 'on' : 'off',
    link,
    to: toText,
    toProblem: addressProblem ?? (them?.state === 'no' ? (them.why ?? 'That address can’t be paid.') : null),
    payee: !asked ? null : !them ? 'reading' : them.state === 'closed' ? 'closed' : them.state === 'failed' ? 'failed' : 'ok',
    out: crossing
      ? { name: crossing.chain, price: !ordered ? 'reading' : ordered.quote ? 'ok' : 'off', why: ordered?.why, amount: outTooMuch }
      : burnTo
        ? { name: burnTo.name, price: priced !== burnTo.chainId ? 'reading' : !price ? 'off' : value && !costs ? 'short' : 'ok' }
        : null,
  });

  const send = async () => {
    if (!value || !gate.ready) {
      // Something moved under the slide (a price, the balance): the sheet says what, and the slide goes back.
      setRound((n) => n + 1);
      return;
    }
    // The order on the review, read again: one that has aged (the app was away) is asked for again, never paid.
    const paying = ask && ordered?.quote ? { ask, quote: ordered.quote } : null;
    const aged = crossing ? (paying ? solanaOutProblem(paying.quote, paying.ask) : 'The price for the other network changed. Check it and try again.') : null;
    if (aged) {
      setProblem(aged);
      setOrder(null);
      setRelayTry((n) => n + 1);
      setRound((n) => n + 1);
      return;
    }
    if (prefs.faceId && !(await confirmWithBiometrics(link ? 'Confirm the link' : mode === 'send' ? 'Confirm the payment' : 'Confirm the cash out'))) {
      setDenied((n) => n + 1);
      return;
    }
    setProblem(null);
    setDenied(0);
    setStep('sending');
    if (link) return void (starknet ? sendLink(value) : sendFreeLink(value));
    try {
      let r: Result;
      let kept: ChainMoveRecord | null;
      const base = { v: 1 as const, chain: account.chain, kind: mode === 'send' ? ('out' as const) : ('cashout' as const), asset: asset.id, to: toText, usd: null };
      if (solana) {
        if (mode === 'send') {
          const got = await chains.act(account.id, () => engine.solana.pay(account.id, toText, asset.id, value));
          r = { explorer: got.explorer, pending: got.state !== 'landed' };
          kept = { ...base, tx: got.signature, amount: value.toString(), got: value.toString(), fee: '0', at: landedAt(), explorer: got.explorer, ...(r.pending ? { pending: { blockhash: got.blockhash } } : {}) };
        } else {
          const q = paying?.quote;
          const got = await chains.act(account.id, () => engine.solana.cashOut(account.id, q?.depositAddress ?? toText, asset.id, value));
          r = { explorer: got.explorer, pending: got.state !== 'landed', ...(q ? { cross: { quote: q, tx: got.signature, sent: value, at: landedAt() } } : {}) };
          // What left the private balance: what reached the address, and the fee if it went out.
          const out = BigInt(got.out);
          const taken = BigInt(got.fee);
          kept = { ...base, tx: got.signature, amount: (out + taken).toString(), got: out.toString(), fee: taken.toString(), at: landedAt(), explorer: got.explorer, ...(r.pending ? { pending: { blockhash: got.blockhash } } : {}) };
          if (q) kept.cross = { land: q.destination.chain, order: q.requestId, address: q.depositAddress, symbol: q.destination.symbol, got: q.receive.amountRaw, decimals: q.destination.decimals };
        }
      } else if (stellar) {
        const sent = mode === 'send';
        const got = await chains.act<StellarSent | StellarCashedOut>(account.id, () => (sent ? engine.stellar.pay(account.id, toText, asset.id, value) : engine.stellar.cashOut(account.id, toText, asset.id, value, outBps!)));
        const took = 'fee' in got ? BigInt(got.fee) : 0n;
        r = { explorer: got.explorer, pending: false };
        // Landed, but which transaction it was isn't known: the vault's own history shows it.
        kept = got.txHash ? { ...base, tx: got.txHash, amount: value.toString(), got: (value - took).toString(), fee: took.toString(), at: landedAt(), explorer: got.explorer } : null;
      } else if (burnTo && costs) {
        const got = await chains.act(account.id, () =>
          engine.starknet.cashOutTo(account.id, { chainId: burnTo.chainId, to: toText, amount: value, maxFee: relay?.fee ?? undefined, maxSpent: costs.spent, arrives: costs.arrives }),
        );
        r = { explorer: got.explorer, pending: false, out: { chain: burnTo.name, arrives: BigInt(got.arrives), tx: got.txHash, sent: value, at: landedAt() } };
        kept = { ...base, tx: got.txHash, amount: value.toString(), got: BigInt(got.arrives).toString(), fee: BigInt(got.fee).toString(), at: landedAt(), explorer: got.explorer, net: burnTo.chainId };
      } else {
        const got = await chains.act(account.id, () =>
          mode === 'send'
            ? engine.starknet.pay(account.id, toText, asset.id, value, relay?.fee ?? undefined)
            : engine.starknet.cashOut(account.id, toText, asset.id, value, relay?.fee ?? undefined),
        );
        r = {
          explorer: got.explorer,
          pending: false,
          firstPayment: got.firstPayment,
        };
        kept = { ...base, tx: got.txHash, amount: value.toString(), got: value.toString(), fee: BigInt(got.fee).toString(), at: landedAt(), explorer: got.explorer, ...(got.firstPayment ? { first: true } : {}) };
      }
      // Written down for Activity; a write that fails never turns a sent move into an error.
      if (kept) await chains.remember(account.id, kept).catch(() => {});
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setResult(r);
      setStep('done');
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      const message = e instanceof Error ? e.message : String(e);
      setProblem(message);
      // The price may be what stopped it: the slide waits for the one that holds now.
      setPriced(null);
      setOrder(null);
      setRound((n) => n + 1);
      // An answer lost after the send: it may still land, so no second slide.
      setStep(/may still go through/i.test(message) ? 'unsure' : 'review');
    }
  };

  /** Puts an address in from code: the field isn't controlled, so it mounts again holding it. */
  const putTo = (text: string) => {
    setTo(text);
    setToKey((n) => n + 1);
    setProblem(null);
  };

  /**
   * A Starknet claim link: the engine hands the link over before anything is
   * sent, it is sealed away here, and only then is it paid. A link this phone
   * could not keep is never paid.
   */
  const sendLink = async (v: bigint) => {
    try {
      const started = await chains.act(account.id, () => engine.starknet.linkStart(account.id, v, relay?.fee ?? undefined), false);
      const kept: ChainMoveRecord = {
        v: 1,
        chain: 'starknet',
        tx: started.address,
        kind: 'link',
        asset: asset.id,
        amount: v.toString(),
        got: v.toString(),
        fee: (3n * fee).toString(),
        to: started.address,
        at: landedAt(),
        explorer: null,
        usd: null,
        link: started.url,
      };
      try {
        await chains.remember(account.id, kept);
      } catch {
        await engine.starknet.linkStop(started.pending).catch(() => {});
        throw new Error('This phone couldn’t keep the link, so nothing was sent.');
      }
      const made = await chains.act(account.id, () => engine.starknet.linkGo(account.id, started.pending));
      const paid = { tx: made.txHash, fee: (BigInt(made.cost) - v).toString(), explorer: made.explorer, at: landedAt() };
      await chains.edit(account.id, (l) => linkPaid(l, started.address, paid)).catch(() => {});
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setResult({ explorer: made.explorer, pending: false, link: made.url });
      setStep('done');
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      const message = e instanceof Error ? e.message : String(e);
      setProblem(message);
      setRound((n) => n + 1);
      setStep(/may still go through/i.test(message) ? 'unsure' : 'review');
    }
  };

  /** The same on Solana and Stellar: made, sealed away here, then paid. One that surely never went out leaves the list again. */
  const sendFreeLink = async (v: bigint) => {
    try {
      const made = await chains.act(account.id, () => (stellar ? engine.stellar.linkStart(account.id, v) : engine.solana.linkStart(account.id, asset.id, v)), false);
      const kept: ChainMoveRecord = {
        v: 1,
        chain: account.chain,
        tx: made.address,
        kind: 'link',
        asset: asset.id,
        amount: v.toString(),
        got: v.toString(),
        fee: '0',
        to: made.address,
        at: landedAt(),
        explorer: null,
        usd: null,
        link: made.url,
      };
      try {
        await chains.remember(account.id, kept);
      } catch {
        throw new Error('This phone couldn’t keep the link, so nothing was sent.');
      }
      const got = await chains.act<StellarLinkPaid | SolanaLinkPaid>(account.id, () => (stellar ? engine.stellar.linkGo(account.id, made.url) : engine.solana.linkGo(account.id, made.url)));
      if (got.state === 'not_sent') {
        await chains.edit(account.id, (l) => linkUnsent(l, made.address)).catch(() => {});
        throw new Error(got.message);
      }
      const pending = got.state !== 'landed';
      const tx = 'signature' in got ? got.signature : (got.txHash ?? landedUnseen(made.address));
      const paid = { tx, fee: '0', explorer: got.explorer, at: landedAt(), ...('blockhash' in got && pending ? { pending: { blockhash: got.blockhash } } : {}) };
      await chains.edit(account.id, (l) => linkPaid(l, made.address, paid)).catch(() => {});
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setResult({ explorer: got.explorer, pending, link: made.url });
      setStep('done');
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      const message = e instanceof Error ? e.message : String(e);
      setProblem(message);
      setRound((n) => n + 1);
      setStep(/may still go through/i.test(message) ? 'unsure' : 'review');
    }
  };

  const logo = networkNamed(net).logo;
  const money = (units: bigint) => `${unitsText(units, asset.decimals, asset.stable)} ${asset.symbol}`;
  const shown = money(value ?? 0n);
  /** The same as people say it: dollars as dollars. */
  const cents = (value ?? 0n) % 10n ** BigInt(asset.decimals - 2) === 0n;
  // A payment link can ask for less than a cent more: never shown as less than what goes.
  const said = !asset.stable ? shown : cents ? asCash(value ?? 0n, asset.decimals) : `$${unitsInput(value ?? 0n, asset.decimals)}`;
  const c = COPY[mode];
  const here = pots.find((x) => x.account.id === account.id && x.asset.id === asset.id);
  const place = here ? placeOf(here, pots, short) : net;

  if (step === 'done' && result) {
    const coins = shown;
    if (result.link) {
      return (
        <LinkReady
          amount={said}
          coins={coins}
          symbol={asset.symbol}
          network={net}
          link={result.link}
          hidden={Boolean(hidden)}
          note={result.pending ? `${net} hasn’t confirmed it yet. You can share it now, and take it back from Activity until someone opens it.` : undefined}
          onClose={onClose}
        />
      );
    }
    // To another network: the coin as it is there, over a shorter glass, so the steps of the crossing are in sight.
    const landed = result.cross ? { symbol: result.cross.quote.destination.symbol, logo: crossings.find((d) => d.id === result.cross!.quote.destination.id)?.logo } : result.out ? { symbol: asset.symbol, logo: burnTo ? OUT_LOGO[burnTo.chainId] : undefined } : null;
    return (
      <EndPage
        front={<CoinOn logo={tokenLogo(landed?.symbol ?? asset.symbol)} badge={landed?.logo ?? logo} size={landed ? 72 : 92} on={p.bg} />}
        glass={landed ? 200 : undefined}
        big
        title={hidden ? '••••' : result.cross ? arrivesText(result.cross.quote) : result.out ? money(result.out.arrives) : shown}
        sub={
          <View style={{ gap: 4 }}>
            <T size={15} tone="soft" announce>
              {result.out || result.cross
                ? `Sent to ${short(toText)} on ${result.out?.chain ?? result.cross!.quote.destination.chain}, after the fees`
                : `Sent to ${short(toText)} on ${net}${mode === 'send' ? ', privately' : split && split.fee > 0n ? ', after the fee' : ''}`}
            </T>
            {result.pending ? (
              <T size={13} tone="soft">
                {net} hasn’t confirmed it yet. The balance updates when it does.
              </T>
            ) : null}
          </View>
        }
        onClose={onClose}>
          <>
            {result.out ? (
              <View style={{ marginTop: 18 }}>
                <CrossingCard
                  crossing={{ chain: result.out.chain, symbol: asset.symbol, got: result.out.arrives.toString(), decimals: asset.decimals }}
                  from={{ symbol: asset.symbol, network: net, usd: Number(result.out.sent) / 10 ** asset.decimals }}
                  to={short(toText)}
                  at={result.out.at}
                  sealed={Boolean(hidden)}
                  arrived={arrived}
                  wait={WAIT}
                />
              </View>
            ) : null}
            {result.cross ? (
              <View style={{ marginTop: 18 }}>
                <CrossingCard
                  crossing={crossingOf(result.cross.quote)}
                  from={{ symbol: asset.symbol, network: net, usd: Number(result.cross.sent) / 10 ** asset.decimals }}
                  to={short(toText)}
                  at={result.cross.at}
                  moveId={moveIdOf({ chain: 'solana', tx: result.cross.tx })}
                  wait={WAIT}
                  sealed={Boolean(hidden)}
                />
              </View>
            ) : null}
            {result.explorer ? <Explorer url={result.explorer} /> : null}
            <SavePayee kind={kind} to={toText} />
          </>
        {mode === 'send' && !result.pending ? <PayReasonAsk /> : null}
      </EndPage>
    );
  }

  if (step === 'unsure') return <NotConfirmed text={problem ?? 'It may still go through. Check the balance before sending again.'} onClose={onClose} />;

  if (step === 'lands') {
    return (
      <NetworkPage<string | null>
        title="Lands on"
        ask={'Where should\nit land?'}
        stepKey="lands"
        groups={[
          { label: 'Where it is now', rows: [{ id: null, name: net, logo, coin: asset.symbol }] },
          { label: 'Brought over for you', rows: crossings.length ? crossings.map((d) => ({ id: d.id, name: d.chain, logo: d.logo, coin: d.token.symbol })) : dests.map((c) => ({ id: String(c.chainId), name: c.name, logo: OUT_LOGO[c.chainId]!, coin: asset.symbol })) },
        ]}
        value={crossing?.id ?? (burnTo ? String(burnTo.chainId) : null)}
        onPick={(id) => {
          // An address for the other kind of network can't stay.
          if (toText && looksEvm(toText) !== (id !== null)) putTo('');
          if (solana) setLandAs(id);
          else setLand(id === null ? null : Number(id));
          setProblem(null);
          setStep('to');
        }}
        onClose={onClose}
        onBack={() => setStep('to')}
      />
    );
  }

  const mainRequest = (text: string) => mode === 'send' && !isChainRequest(text) && readScanned(text).kind === 'request';
  /** Where a payment to `text` has to come from, when it isn't from here: the main balance, or another chain's account. */
  const carried = (text: string, next: Carry['step']): (() => void) | null => {
    const go: Carry = { typed, to: text.trim(), asLink: false, step: next };
    const chain = chainOfAddress(text);
    if (chain && chain !== account.chain && !dest) {
      const pot = onAccount ? bestOn(pots, chain, typed) : null;
      return pot ? () => onAccount!(pot, go, asset) : null;
    }
    // A request for the main balance is read there: it names who, the coin and the amount.
    const link = mainRequest(text);
    const mine = mode === 'send' ? link || paidFromVaults(text) : !dests.length && !dest && looksEvm(text.trim());
    const pot = mine && onVault ? bestVault(vaults, typed) : null;
    return pot ? () => onVault!(pot, link ? { ...go, step: 'to' } : go, asset) : null;
  };
  /** An address put in whole: pasted, scanned or picked. */
  const entered = (text: string) => {
    setAsLink(false);
    takeTo(text);
  };

  if (step === 'scan') {
    const took = (text: string) => {
      const got = readChainScan(account.chain, text, dest, dests);
      setStep('to');
      if (isChainRequest(text)) return mode === 'send' ? entered(text) : setProblem("That's a payment request. Pay it from Send.");
      if ('to' in got) return entered(got.to);
      // An @name or a Gloam address is paid from the main balance, and the page says so.
      if (carried(text, 'to')) return entered(text.trim());
      setProblem(got.problem);
    };
    return (
      <Tray page title="Scan a code" stepKey="scan" onClose={onClose} onBack={() => setStep(value ? 'to' : 'amount')}>
        <ScanView hint={mode === 'send' ? `A ${net} private account.` : `A ${dest?.name ?? net} address.`} onCode={took} />
      </Tray>
    );
  }

  if (step === 'from') {
    return (
      <FromPage
        title={mode === 'send' ? 'Send from' : 'Cash out from'}
        vaults={onVault ? vaults : []}
        accounts={pots}
        chosen={`${account.id}:${asset.id}`}
        onVault={(pot) => onVault?.(pot, { typed, to: paidFromVaults(toText) ? toText : '', asLink: link, step: 'amount' }, asset)}
        onAccount={(pot) => {
          if (pot.account.id !== account.id) return onAccount?.(pot, { typed, to: pot.account.chain === account.chain ? toText : '', asLink: link, step: 'amount' }, asset);
          if (asset.stable !== pot.asset.stable || (!asset.stable && asset.id !== pot.asset.id)) setTyped('0');
          setAssetId(pot.asset.id);
          setProblem(null);
          setStep('amount');
        }}
        onClose={onClose}
        onBack={() => setStep('amount')}
      />
    );
  }

  const sending = step === 'sending';
  // What the review can't go on without is asked for on its own page.
  const page = step !== 'review' ? step : gate.to || gate.missing === 'to' ? 'to' : gate.amount || gate.missing ? 'amount' : 'review';

  if (page === 'amount') {
    const places = placesFor(asset.decimals, asset.stable);
    const enough = Boolean(value) && !gate.amount;
    const chosen = link ? 'link' : toText ? 'someone' : null;
    const costsNow = mode === 'send' ? (fee > 0n ? `Fee ${money(fee)}` : 'Free to send') : outBps !== null ? `Fee ${percent(outBps)}` : fee > 0n ? `Fee ${money(fee)}` : 'No fee';
    const nope = () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      setShake((n) => n + 1);
    };
    const count = pots.length + (onVault ? vaults.length : 0);
    return (
      <Tray
        page
        title={c.title}
        stepKey="amount"
        onClose={onClose}
        footer={
          <View style={{ gap: 10 }}>
            <Keypad
              onKey={(key) => {
                const n = nextAmount(typed, key, places);
                if (n === null) nope();
                else {
                  setTyped(n);
                  setProblem(null);
                }
              }}
            />
            <Button
              label="Next"
              large
              kind={enough ? 'primary' : 'secondary'}
              onPress={() => {
                if (!enough) return nope();
                setProblem(null);
                setStep('to');
              }}
            />
          </View>
        }>
        <View style={{ paddingTop: 22 }}>
          <TypedAmount value={typed} shakeKey={shake} prefix={asset.stable ? '$' : ''} left />
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 32 }}>
            <T size={14} tone={gate.amount ? 'danger' : 'soft'} announce={Boolean(gate.amount)} style={{ flexShrink: 1 }}>
              {gate.amount ??
                (value && (solana || relay)
                  ? costsNow
                  : mode === 'send'
                    ? solana
                      ? 'Only they see how much'
                      : 'Only they see who paid, and how much'
                    : starknet || crossings.length
                      ? 'To any wallet or exchange'
                      : `To any ${net} wallet`)}
            </T>
            <Press haptic="select" hitSlop={8} disabled={!solana && !relay} accessibilityLabel="Use the most you can" onPress={() => setTyped(typedOf(spendable, asset.decimals, places))} style={{ paddingHorizontal: 14, height: 32, borderRadius: 16, justifyContent: 'center', backgroundColor: p.surface }}>
              <T size={13} weight="medium" tone={!solana && !relay ? 'faint' : undefined}>
                Max
              </T>
            </Press>
          </View>
          <View style={{ marginTop: 18 }}>
            <Picks>
              <Pick
                first
                picture={<CoinOn logo={tokenLogo(asset.symbol)} badge={logo} />}
                title={asset.symbol}
                sub={hidden ? `On ${place}` : `${unitsText(balance, asset.decimals, asset.stable)} on ${place}`}
                spoken={`From ${asset.symbol} on ${place}`}
                onPress={count > 1 ? () => setStep('from') : undefined}
              />
              <Pick
                picture={chosen === 'someone' ? <Face to={toText} size={36} /> : <PickIcon name={chosen === 'link' ? 'link' : mode === 'send' ? 'person' : 'wallet'} />}
                title={chosen === 'link' ? 'A claim link' : chosen ? (known ?? short(toText)) : 'Who to'}
                sub={chosen === 'link' ? 'For whoever opens it' : chosen ? 'Tap to change' : mode === 'send' ? (onVault && vaults.length ? 'A name, an address or a link' : 'An address or a link') : 'A wallet or exchange address'}
                spoken={chosen === 'link' ? 'To a claim link' : chosen ? `To ${known ?? short(toText)}` : 'Who to'}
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

  if (page === 'to') {
    // Half an address typed by hand isn't wrong yet.
    const half = typingTo && toText.length < 30;
    const other = toText && !link ? carried(toText, value ? 'review' : 'amount') : null;
    const wrong = half || other ? null : (problem ?? gate.to ?? alike);
    const ready = Boolean(other) || (!gate.to && gate.missing !== 'to');
    const chain = other ? chainOfAddress(toText) : null;
    const theirs = chain ? bestOn(pots, chain, typed) : null;
    const mine = other && !theirs ? bestVault(vaults, typed) : null;
    const paid = mode === 'send' ? 'Paid' : 'Cashed out';
    const line = mine && mainRequest(toText)
      ? 'A payment request. Next fills in who, the coin and the amount.'
      : mine
      ? `${paid} from your ${mine.token.symbol} on ${where(mine.net)}.`
      : theirs
        ? `${paid} from your ${theirs.asset.symbol} on ${CHAIN_NETWORK[theirs.account.chain]}.`
        : !toText || half
          ? null
          : dest && wallet && toText.toLowerCase() === wallet.toLowerCase()
            ? 'Your own wallet. A fresh address is more private.'
            : known
              ? `Saved as ${known}.`
              : asked && !them
                ? 'Checking the address…'
                : them?.state === 'failed'
                  ? 'Couldn’t check the address just now. Next tries again.'
                  : asks?.to === toText && asks.note
                    ? `They wrote: ${asks.note}`
                    : payees.usedBefore(toText)
                      ? mode === 'send'
                        ? 'You paid this account before.'
                        : 'You cashed out here before. A fresh address is more private.'
                      : mode === 'send'
                        ? 'First payment to this account. Check every character.'
                        : 'First cash out to this address. Check every character.';
    const next = () => {
      if (!ready) return;
      setProblem(null);
      if (other) return other();
      if (them?.state === 'failed') {
        setPayee(null);
        setPayeeTry((n) => n + 1);
      }
      setStep(value && !gate.amount ? 'review' : 'amount');
    };
    const long = stellar && STELLAR_PRIVATE.test(toText);
    return (
      <Tray page title={value ? `${c.title} ${said} to` : `${c.title} to`} stepKey="to" onClose={onClose} onBack={() => setStep('amount')} footer={<Button label="Next" large kind={ready ? 'primary' : 'secondary'} onPress={next} />}>
        <View style={{ paddingTop: 14, gap: 16 }}>
          <View style={{ height: 56, borderRadius: 18, backgroundColor: p.surface, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 10 }}>
            {long ? (
              // Too long to read (it carries a post-quantum key), so its ends stand for it.
              <T size={16} numberOfLines={1} style={{ flex: 1 }}>
                {known ?? short(toText)}
              </T>
            ) : (
              <FreeInput
                key={toKey}
                text={to}
                onFocus={() => setTypingTo(true)}
                onBlur={() => setTypingTo(false)}
                onChangeText={(v) => {
                  setProblem(null);
                  setAsLink(false);
                  if ((stellar && STELLAR_REQUEST.test(v)) || (mode === 'send' && isChainRequest(v))) takeTo(v);
                  else setTo(v);
                }}
                placeholder={mode === 'cashout' ? (dest ? `Wallet address on ${dest.name}` : `${net} address`) : onVault && vaults.length ? '@name or address' : `Private account on ${net}`}
                placeholderTextColor={p.textFaint}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                importantForAutofill="no"
                spellCheck={false}
                returnKeyType="next"
                onSubmitEditing={next}
                accessibilityLabel={mode === 'send' ? 'Who to pay' : `${dest?.name ?? net} address to cash out to`}
                style={{ flex: 1, fontFamily: font.regular, fontSize: 16, color: p.text }}
              />
            )}
            {!to ? <PasteButton onText={entered} /> : null}
            {!to && CAN_SCAN ? (
              <Press haptic="select" hitSlop={8} onPress={() => setStep('scan')} accessibilityLabel="Scan a code" style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="scan" size={18} color={p.text} />
              </Press>
            ) : null}
            {to ? (
              <Press haptic="select" hitSlop={8} onPress={() => putTo('')} accessibilityLabel="Clear the address" style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="close" size={14} color={p.textSoft} />
              </Press>
            ) : null}
          </View>
          {!link && (wrong ?? line) ? (
            <T size={14} tone={wrong ? 'danger' : 'soft'} announce>
              {wrong ?? line}
            </T>
          ) : null}
          {!toText && !link ? <PayeePicks payees={payees} onPick={entered} /> : null}
          {linkable ? (
            <Press
              haptic="select"
              accessibilityState={{ selected: link }}
              onPress={() => {
                putTo('');
                setAsLink(true);
              }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64 }}>
              <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.sealSoft, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="link" size={20} color={p.text} />
              </View>
              <View style={{ flex: 1 }}>
                <T size={15} weight="medium">
                  Send as a link
                </T>
                <T size={13} tone="soft">
                  They don’t need Gloam yet
                </T>
              </View>
              {link ? <Icon name="check" size={18} color={p.text} /> : null}
            </Press>
          ) : (
            <Picks>
              <Pick
                first
                picture={<CoinOn logo={tokenLogo(landsAs)} badge={crossing?.logo ?? (dest ? OUT_LOGO[dest.chainId] : logo)} />}
                title={dest?.name ?? net}
                sub={`Lands there as ${landsAs}`}
                spoken={`Lands on ${dest?.name ?? net} as ${landsAs}`}
                onPress={dests.length ? () => setStep('lands') : undefined}
              />
            </Picks>
          )}
        </View>
      </Tray>
    );
  }

  const rows: [string, string][] = [];
  if (link) {
    rows.push(fees > 0n ? ['Fees', money(fees)] : ['Fee', 'Free']);
    if (fees > 0n) rows.push(['Leaves your balance', money((value ?? 0n) + fees)]);
  } else if (mode === 'send') {
    rows.push(['Fee', fee > 0n ? money(fee) : 'Free']);
  } else if (crossing) {
    if (split) rows.push(['Fee', `${money(split.fee)} (${percent(CASH_OUT_FEE_BPS)})`]);
    if (ordered?.quote) rows.push(['They get', `About ${arrivesText(ordered.quote)}`]);
  } else if (dest) {
    if (costs) {
      rows.push(['Fees', money(shownFees(costs, asset.decimals))]);
      rows.push(['They get', `About ${money(costs.arrives)}`]);
      rows.push(['Leaves your balance', money(costs.spent)]);
    }
  } else if (split) {
    rows.push(['Fee', split.fee > 0n ? `${money(split.fee)} (${percent(outBps ?? 0)})` : 'No fee']);
    rows.push(['They get', money(split.out)]);
  } else {
    rows.push(['Fee', fee > 0n ? money(fee) : 'No fee']);
    rows.push(['They get', shown]);
  }
  const privacy = link
    ? solana
      ? 'Anyone with the link can claim it. Your private account and the link’s one-time account show on chain. The amount and token do not.'
      : stellar
        ? 'Anyone with the link can claim it. Who paid, who claims it and the amount don’t show.'
        : 'Anyone with the link can claim it. Paying it shows the link’s one-time account on chain, never yours.'
    : mode === 'cashout'
      ? solana
        ? crossing
          ? `Your private account, the amount and the address on ${crossing.chain} are public.`
          : 'Your private account, the address and the amount are public.'
        : 'The amount and address are public. Which private account it came from is not.'
      : solana
        ? 'Both private accounts show on chain. The amount and token do not.'
        : stellar
          ? 'Who paid, who was paid and the amount don’t show. It is theirs once they accept it.'
          : them?.state === 'first'
            ? 'A first payment to them shows their private account on chain. The amount does not.'
            : 'Only you and they can see this payment.';

  const front = link
    ? solana
      ? 'Your account and the link’s own'
      : stellar
        ? undefined
        : 'The link’s one-time account'
    : mode === 'cashout'
      ? `${shown} to ${short(toText)}`
      : solana
        ? 'Your private account and theirs'
        : !stellar && them?.state === 'first'
          ? 'Their private account'
          : undefined;

  const failed = them?.state === 'failed';
  const stuck = gate.stuck ?? (failed ? (them.why ?? 'Couldn’t check the address just now.') : null);
  const who = link ? 'a claim link' : (known ?? short(toText));
  return (
    <ReviewPage
      onClose={onClose}
      onBack={sending ? undefined : () => setStep('to')}
      locked={sending}
      picture={
        link || mode === 'cashout' ? (
          <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={link ? 'link' : 'up'} size={22} color={p.text} />
          </View>
        ) : (
          <Face to={toText} size={52} />
        )
      }
      amount={said}
      sub={`${asset.symbol} on ${place}, ${link ? 'as' : 'to'} ${who}${dest ? ` on ${dest.name}` : ''}`}
      problem={problem ?? stuck ?? (sending ? null : alike)}
      denied={denied}
      action={
        stuck ? (
          <Button
            label="Try again"
            kind="secondary"
            large
            onPress={() => {
              setProblem(null);
              if (failed) {
                setPayee(null);
                setPayeeTry((n) => n + 1);
              }
              if (gate.stuck) {
                // Whichever of the two said no is asked again; the slide waits for both.
                setRelay(null);
                setPriced(null);
                setOrder(null);
                setRelayTry((n) => n + 1);
              }
            }}
          />
        ) : (
          <SlideToConfirm
            key={`${round}-${denied}`}
            label={link ? 'Slide to make the link' : c.slide}
            sealing={gate.ready || sending ? false : 'Checking'}
            working={sending ? (link ? 'Making the link' : c.working) : undefined}
            onDone={() => void send()}
          />
        )
      }>
      <OthersSee front={front} says={privacy} />
      <View>
        {link ? null : (
          <View style={{ paddingVertical: 12, gap: 4 }}>
            <T size={14} tone="soft">
              {mode === 'send' ? 'Their private account' : 'Destination address'}
            </T>
            <T size={14} weight="medium">
              {stellar && mode === 'send' ? short(toText) : toText}
            </T>
          </View>
        )}
        {!link && asks?.to === toText && asks.note ? (
          <View style={{ paddingVertical: 12, gap: 4 }}>
            <T size={14} tone="soft">
              They wrote
            </T>
            <T size={14} weight="medium">
              {asks.note}
            </T>
          </View>
        ) : null}
        {rows.map(([label, v], i) => (
          <Fact key={label} label={label} value={v} first={i === 0 && link} />
        ))}
        {crossing && ordered?.quote ? (
          <T size={13} tone="soft" style={{ marginTop: 6 }}>
            {`At least ${arrivesText(ordered.quote, 'minimumRaw')} arrives. If it can’t land, the ${asset.symbol} comes back to your Solana address, publicly.`}
          </T>
        ) : null}
      </View>
    </ReviewPage>
  );
}
