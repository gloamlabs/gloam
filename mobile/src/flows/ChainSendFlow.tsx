/**
 * Send or cash out from a Solana or Starknet private account on this phone.
 *
 * One sheet: the amount, who gets it, then what it costs and a slide to confirm
 * right under them, with the whole address in sight. There is no Review to tap
 * and wait for: whether they can be paid, and today's price, are asked as soon
 * as the address is in, and the slide stays locked until they answer
 * (src/money/chains/sendForm.ts). Then the real result with its explorer link.
 * Nothing here says a payment went out until the network has it: a failure
 * stays on the sheet with its reason, and an answer lost after sending says to
 * check the balance before trying again, with no way to slide twice.
 *
 * What is sent comes from the chains engine (scripts/chains/entry.mjs), with
 * the same rules the sheet shows (src/money/chains/rules.ts): Solana's cash-out
 * fee as gloam.trade takes it, Starknet's relay fee from the relay itself.
 *
 * A Starknet cash out can land on another network too (Base, Ethereum and more,
 * ./money/chains/cashOutTo): one Starknet transaction sends it, and the sheet
 * then says it is on its way until it has arrived there.
 *
 * On Starknet a payment can also go as a claim link: a one-time private account
 * that whoever opens the link moves into their own. The link is written down
 * on this phone (sealed, ./moves) before anything is sent for it, so a closed
 * app never loses the money in it; it costs the amount and three of Gloam's
 * relay fees (the link's open, the payment into it, and the claimer's move).
 */
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Linking, ScrollView, TextInput, View, type TextInputInstance } from 'react-native';

import { useAuth } from '@/auth/Auth';
import { BIO_NAME } from '@/data/platform';
import { Button } from '@/components/Button';
import { FreeInput } from '@/components/FreeInput';
import { Icon } from '@/components/Icon';
import { LinkCopyShare } from '@/components/LinkCopyShare';
import { PasteButton } from '@/components/PasteButton';
import { PayeePicks, SavePayee, usePayees } from '@/components/Payees';
import { PayReasonAsk } from '@/components/PayReasonAsk';
import { Press } from '@/components/Press';
import { CAN_SCAN, ScanView } from '@/components/Scan';
import { Seal } from '@/components/Sealing';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { useKeyboardHeight } from '@/components/useKeyboardLift';
import { networkNamed } from '@/data/networks';
import { CHAIN_ASSETS, CHAIN_NETWORK, type ChainAsset } from '@/money/chains/assets';
import { OUT_CHAINS, looksEvm, outAddressProblem, outChain, outCosts, shownFees, type OutInfo } from '@/money/chains/cashOutTo';
import { useChains, type ChainAccount } from '@/money/chains/ChainsProvider';
import { chains as engine } from '@/money/chains';
import { landedUnseen, linkPaid, linkUnsent, type ChainMoveRecord } from '@/money/chains/moves';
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
import type { SolanaLinkPaid, StellarCashedOut, StellarLinkPaid, StellarSent } from '@/money/chains/types';
import { moneyNetwork } from '@/money/config';
import type { PayeeKind } from '@/money/payees';
import { readChainScan } from '@/money/scanned';
import { gloamContractProblem } from '@/money/spend';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

export type ChainSendMode = 'send' | 'cashout';

// form and sending are the same sheet: only its slider and what can be tapped change.
type Step = 'form' | 'lands' | 'scan' | 'sending' | 'done' | 'unsure';
/** `fee`: Starknet's, per move. `outBps`: what Stellar's vault keeps of a cash out. */
type Relay = { on: boolean; funded: boolean; fee: bigint | null; outBps?: number | null };
type Result = {
  explorer: string | null;
  pending: boolean;
  firstPayment?: boolean;
  /** A claim link made: the link to share. */
  link?: string;
  /** Landed on another network: which, what arrives there, and the transaction to follow it by. */
  out?: { chain: string; arrives: bigint; tx: string };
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
  999: require('../../assets/chains/hyperevm.png'),
};

/** How long an open sheet keeps looking for an arrival, and how often. */
const LOOK_FOR_MS = 10 * 60_000;
const LOOK_EVERY_MS = 3_000;
/** How often the price to another network is read again while it shows, and how soon after a read that failed. */
const PRICE_EVERY_MS = 20_000;
const PRICE_AGAIN_MS = 3_000;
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
/** A whole payment link for Stellar: gloam.trade's Pay with its body in the fragment. */
const STELLAR_REQUEST = /#xlmreq=\w{40,}\s*$/;
/** When this phone saw a move land (called from the slide's handler, never while drawing). */
const landedAt = () => Date.now();
const percent = (bps: number) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : bps % 10 === 0 ? 1 : 2)}%`;

export function ChainSendFlow({ account, mode, onClose }: { account: ChainAccount; mode: ChainSendMode; onClose: () => void }) {
  const p = usePalette();
  const chains = useChains();
  const { prefs, hidden } = useSession();
  const net = CHAIN_NETWORK[account.chain];
  const solana = account.chain === 'solana';
  const starknet = account.chain === 'starknet';
  const stellar = account.chain === 'stellar';
  const held = useMemo(() => heldFirst(CHAIN_ASSETS[account.chain], account.balances), [account]);
  const [assetId, setAssetId] = useState(held[0]?.id ?? CHAIN_ASSETS[account.chain][0].id);
  const asset: ChainAsset = CHAIN_ASSETS[account.chain].find((x) => x.id === assetId) ?? CHAIN_ASSETS[account.chain][0];
  const balance = account.balances[asset.id] ?? 0n;
  const [amount, setAmount] = useState('');
  const [to, setTo] = useState('');
  // Bumped when the address is set from code (Paste, clearing it), so the field mounts again holding it.
  const [toKey, setToKey] = useState(0);
  const [typingTo, setTypingTo] = useState(false);
  const amountField = useRef<TextInputInstance>(null);
  const toField = useRef<TextInputInstance>(null);
  const keyboardUp = useKeyboardHeight() > 0;
  const [step, setStep] = useState<Step>('form');
  const [problem, setProblem] = useState<string | null>(null);
  // Bumped when a slide didn't go through, so the slider comes back to the start.
  const [round, setRound] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  // Send as a claim link instead of to an account.
  const [asLink, setAsLink] = useState(false);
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
  const dests = elsewhere && out?.on ? OUT_CHAINS.filter((c) => out.prices[c.chainId]) : [];
  const dest = elsewhere ? outChain(land) : null;
  const arrived = useArrived(result?.out?.tx);
  // The price moves, so once a network is picked it is read again, and then every so often while it shows.
  const [priced, setPriced] = useState<number | null>(null);
  const pricing = dest && step === 'form' ? dest.chainId : null;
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
  const fees = link ? 3n * fee : dest ? fee + (out?.burnFee ?? 0n) : fee;
  const spendable = balance > fees ? balance - fees : 0n;
  const value = parseUnits(amount, asset.decimals);
  const toText = to.trim();
  const outNet = dest ? moneyNetwork(dest.chainId) : undefined;
  // Stellar: a payment link pasted or scanned here fills in who asks and how much. What they wrote only shows.
  const [asks, setAsks] = useState<{ to: string; note: string } | null>(null);
  const takeTo = (text: string) => {
    if (!stellar || mode !== 'send' || !STELLAR_REQUEST.test(text)) return putTo(text);
    setProblem(null);
    chains.act(account.id, () => engine.stellar.readRequest(account.id, text), false).then(
      (r) => {
        putTo(r.to);
        if (r.amount !== null) setAmount(unitsInput(BigInt(r.amount), asset.decimals));
        setAsks({ to: r.to, note: r.note });
      },
      (e) => setProblem(e instanceof Error ? e.message : String(e)),
    );
  };
  const addressProblem = !toText
    ? null
    : solana
      ? solanaAddressProblem(toText, account.address)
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
  const price = dest ? out?.prices[dest.chainId] : undefined;
  const costs = dest && value && price && out ? outCosts(value, price, fee, out.burnFee) : null;
  const outBps = solana ? CASH_OUT_FEE_BPS : (relay?.outBps ?? null);
  const split = mode !== 'cashout' || !value ? null : solana ? solanaCashOutSplit(value, toText) : stellar && outBps !== null ? stellarCashOutSplit(value, outBps) : null;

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
    amount,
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
    out: dest ? { name: dest.name, price: priced !== dest.chainId ? 'reading' : !price ? 'off' : value && !costs ? 'short' : 'ok' } : null,
  });

  const send = async () => {
    if (!value || !gate.ready) {
      // Something moved under the slide (a price, the balance): the sheet says what, and the slide goes back.
      setRound((n) => n + 1);
      return;
    }
    if (prefs.faceId && !(await confirmWithBiometrics(link ? 'Confirm the link' : mode === 'send' ? 'Confirm the payment' : 'Confirm the cash out'))) {
      setProblem(`Not confirmed with ${BIO_NAME}. Slide again to try.`);
      setRound((n) => n + 1);
      return;
    }
    setProblem(null);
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
          const got = await chains.act(account.id, () => engine.solana.cashOut(account.id, toText, asset.id, value));
          r = { explorer: got.explorer, pending: got.state !== 'landed' };
          // What left the private balance: what reached the address, and the fee if it went out.
          const out = BigInt(got.out);
          const taken = BigInt(got.fee);
          kept = { ...base, tx: got.signature, amount: (out + taken).toString(), got: out.toString(), fee: taken.toString(), at: landedAt(), explorer: got.explorer, ...(r.pending ? { pending: { blockhash: got.blockhash } } : {}) };
        }
      } else if (stellar) {
        const sent = mode === 'send';
        const got = await chains.act<StellarSent | StellarCashedOut>(account.id, () => (sent ? engine.stellar.pay(account.id, toText, asset.id, value) : engine.stellar.cashOut(account.id, toText, asset.id, value, outBps!)));
        const took = 'fee' in got ? BigInt(got.fee) : 0n;
        r = { explorer: got.explorer, pending: false };
        // Landed, but which transaction it was isn't known: the vault's own history shows it.
        kept = got.txHash ? { ...base, tx: got.txHash, amount: value.toString(), got: (value - took).toString(), fee: took.toString(), at: landedAt(), explorer: got.explorer } : null;
      } else if (dest && costs) {
        const got = await chains.act(account.id, () =>
          engine.starknet.cashOutTo(account.id, { chainId: dest.chainId, to: toText, amount: value, maxFee: relay?.fee ?? undefined, maxSpent: costs.spent, arrives: costs.arrives }),
        );
        r = { explorer: got.explorer, pending: false, out: { chain: dest.name, arrives: BigInt(got.arrives), tx: got.txHash } };
        kept = { ...base, tx: got.txHash, amount: value.toString(), got: BigInt(got.arrives).toString(), fee: BigInt(got.fee).toString(), at: landedAt(), explorer: got.explorer, net: dest.chainId };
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
      setRound((n) => n + 1);
      // An answer lost after the send: it may still land, so no second slide.
      setStep(/may still go through/i.test(message) ? 'unsure' : 'form');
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
      setStep(/may still go through/i.test(message) ? 'unsure' : 'form');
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
      setStep(/may still go through/i.test(message) ? 'unsure' : 'form');
    }
  };

  const logo = networkNamed(net).logo;
  const shown = value ? `${unitsText(value, asset.decimals, asset.stable)} ${asset.symbol}` : `0 ${asset.symbol}`;
  const title = mode === 'send' ? `Send on ${net}` : `Cash out from ${net}`;

  if (step === 'done' && result) {
    return (
      <Tray bare stepKey="done" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 12 }}>
          <Seal done size={76} />
          <T size={14} tone="soft">
            {result.out ? (arrived ? `Arrived on ${result.out.chain}` : `On its way to ${result.out.chain}`) : result.link && !result.pending ? 'Link ready' : result.pending ? 'Sent, confirming' : 'Sent'}
          </T>
          <T size={36} weight="medium">
            {hidden ? '••••' : result.out ? `${unitsText(result.out.arrives, asset.decimals, asset.stable)} ${asset.symbol}` : shown}
          </T>
          <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
            {result.link
              ? 'Anyone with the link can claim it. Take it back from its receipt while nobody has.'
              : mode === 'send'
                ? `To ${short(toText)}, privately`
                : result.out || (split && split.fee > 0n)
                  ? `To ${short(toText)}, after the ${result.out ? 'fees' : 'fee'}`
                  : `To ${short(toText)}`}
          </T>
          {result.out && !arrived ? (
            <T size={13} tone="faint" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
              Usually a minute or two. You can close this.
            </T>
          ) : null}
          {result.pending ? (
            <T size={13} tone="faint" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
              {net} hasn’t confirmed it yet. The balance updates when it does.
            </T>
          ) : null}
        </View>
        {result.link ? null : (
          <View style={{ marginTop: 14 }}>
            <SavePayee kind={kind} to={toText} />
          </View>
        )}
        {mode === 'send' && !result.link && !result.pending ? <PayReasonAsk /> : null}
        <View style={{ marginTop: 20, gap: 10 }}>
          {result.link ? <LinkCopyShare link={result.link} /> : null}
          {result.explorer && !result.link ? <Button label="View on the explorer" kind="secondary" icon="external" onPress={() => void Linking.openURL(result.explorer!)} /> : null}
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  if (step === 'unsure') {
    return (
      <Tray bare stepKey="unsure" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 10 }}>
          <T size={20} weight="bold">
            Not confirmed yet
          </T>
          <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }} announce>
            {problem ?? 'It may still go through. Check the balance before sending again.'}
          </T>
        </View>
        <View style={{ marginTop: 20 }}>
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  if (step === 'lands') {
    const options = [{ id: null as number | null, name: net as string, logo }, ...dests.map((c) => ({ id: c.chainId, name: c.name, logo: OUT_LOGO[c.chainId]! }))];
    return (
      <Tray title="Lands on" stepKey="lands" onClose={onClose} onBack={() => setStep('form')}>
        <ScrollView style={{ maxHeight: 440, marginTop: 8 }} showsVerticalScrollIndicator={false}>
          {options.map((o, i) => (
            <Press
              key={o.name}
              haptic="select"
              accessibilityRole="button"
              accessibilityLabel={o.name}
              accessibilityState={{ selected: o.id === (dest?.chainId ?? null) }}
              onPress={() => {
                // An address for the other kind of network can't stay.
                if (toText && looksEvm(toText) !== (o.id !== null)) putTo('');
                setLand(o.id);
                setProblem(null);
                setStep('form');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: p.line }}>
              <Image source={o.logo} style={{ width: 34, height: 34, borderRadius: 10 }} />
              <T size={16} style={{ flex: 1 }}>
                {o.name}
              </T>
              {o.id === (dest?.chainId ?? null) ? <Icon name="check" size={20} color={p.text} /> : null}
            </Press>
          ))}
        </ScrollView>
      </Tray>
    );
  }

  if (step === 'scan') {
    const took = (text: string) => {
      const got = readChainScan(account.chain, text, dest, dests);
      setProblem('to' in got ? null : got.problem);
      if ('to' in got) takeTo(got.to);
      setStep('form');
    };
    return (
      <Tray title="Scan a code" stepKey="scan" onClose={onClose} onBack={() => setStep('form')}>
        <ScanView hint={mode === 'send' ? `A ${net} private account.` : `A ${dest?.name ?? net} address.`} onCode={took} />
      </Tray>
    );
  }

  const sending = step === 'sending';
  const money = (units: bigint) => `${unitsText(units, asset.decimals, asset.stable)} ${asset.symbol}`;
  const rows: [string, string][] = [];
  if (link) {
    rows.push(fees > 0n ? ['Fees', money(fees)] : ['Fee', 'Free']);
    if (fees > 0n) rows.push(['Leaves your balance', money((value ?? 0n) + fees)]);
  } else if (mode === 'send') {
    rows.push(['Fee', fee > 0n ? money(fee) : 'Free']);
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
        ? 'Your private account, the address and the amount are public.'
        : 'The amount and address are public. Which private account it came from is not.'
      : solana
        ? 'Both private accounts show on chain. The amount and token do not.'
        : stellar
          ? 'Who paid, who was paid and the amount don’t show. It is theirs once they accept it.'
          : them?.state === 'first'
            ? 'A first payment to them shows their private account on chain. The amount does not.'
            : 'Only you and they can see this payment.';

  // Half an address typed by hand isn't wrong yet.
  const toWrong = typingTo && toText.length < 30 ? null : gate.to;
  const toHint = toText
    ? dest && wallet && toText.toLowerCase() === wallet.toLowerCase()
      ? 'Your own wallet. A fresh address is more private.'
      : known
        ? `Saved as ${known}.`
        : null
    : mode === 'send'
      ? `Another Gloam private account on ${net}.`
      : solana
        ? 'Any Solana wallet address.'
        : stellar
          ? 'Any Stellar wallet with USDC added. Not an exchange: a cash out can’t carry a memo.'
        : dest
          ? `Any address on ${dest.name}.`
          : dests.length
            ? 'Any Starknet address. For another network, change Lands on.'
            : 'Any Starknet address, not an Ethereum or Base one.';
  // With the keyboard up there is no room for the costs and the slide: Next puts it away, or goes to what is missing.
  const sliding = sending || (gate.complete && !keyboardUp);
  const failed = them?.state === 'failed';
  const wrong = problem ?? gate.stuck ?? (sliding && failed ? (them.why ?? null) : null);
  const next = () => {
    if (gate.missing === 'amount' || gate.amount) return amountField.current?.focus();
    if (gate.missing === 'to' || gate.to) return toField.current?.focus();
    Keyboard.dismiss();
  };
  const several = chains.accounts.filter((a) => a.chain === account.chain).length > 1;

  return (
    <Tray title={title} stepKey="form" onClose={onClose} locked={sending}>
      <View style={{ paddingTop: 10, gap: 14 }}>
        {several ? (
          <T size={13} tone="soft">
            From {short(account.address)}
          </T>
        ) : null}

        {held.length > 1 ? (
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            {held.map((x) => (
              <Press
                key={x.id}
                haptic="select"
                disabled={sending}
                onPress={() => {
                  setAssetId(x.id);
                  setAmount('');
                  setProblem(null);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: x.id === asset.id }}
                style={{
                  paddingHorizontal: 14,
                  height: 36,
                  borderRadius: 18,
                  justifyContent: 'center',
                  backgroundColor: x.id === asset.id ? p.surface : 'transparent',
                  borderWidth: 1,
                  borderColor: x.id === asset.id ? p.surface : p.line,
                }}>
                <T size={14} weight={x.id === asset.id ? 'medium' : 'regular'}>
                  {x.symbol}
                </T>
              </Press>
            ))}
          </View>
        ) : null}

        <View style={{ alignItems: 'center' }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
            <TextInput
              ref={amountField}
              maxFontSizeMultiplier={1.2}
              value={amount}
              editable={!sending}
              onChangeText={(v) => {
                setAmount(v.replace(',', '.'));
                setProblem(null);
              }}
              placeholder="0"
              placeholderTextColor={p.textFaint}
              keyboardType="decimal-pad"
              autoFocus={!amount}
              accessibilityLabel={`Amount in ${asset.symbol}`}
              style={{
                fontFamily: font.medium,
                fontSize: 44,
                color: p.text,
                minWidth: 40,
                textAlign: 'center',
              }}
            />
            <T size={20} tone="soft">
              {asset.symbol}
            </T>
          </View>
          {gate.amount ? (
            <T size={13} tone="danger" announce style={{ marginTop: 6, paddingVertical: 6, textAlign: 'center' }}>
              {gate.amount}
            </T>
          ) : (
            <Press
              haptic="select"
              disabled={sending}
              onPress={() => {
                setAmount(unitsInput(spendable, asset.decimals));
                setProblem(null);
              }}
              accessibilityRole="button"
              accessibilityLabel={`Use the most you can ${mode === 'send' ? 'send' : 'cash out'}`}
              style={{ marginTop: 6, paddingHorizontal: 12, paddingVertical: 6 }}>
              <T size={13} tone="soft">
                {hidden ? '•••• ' : `${money(balance)} private · `}
                <T size={13} weight="medium">
                  Max
                </T>
              </T>
            </Press>
          )}
        </View>

        {elsewhere ? (
          <Press
            haptic="select"
            disabled={dests.length === 0 || sending}
            onPress={() => setStep('lands')}
            accessibilityRole="button"
            accessibilityLabel={`Lands on ${dest?.name ?? net}${dests.length ? '. Change where it lands' : ''}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, borderRadius: 16, paddingHorizontal: 16, backgroundColor: p.surface }}>
            <T size={15} tone="soft" style={{ flex: 1 }}>
              Lands on
            </T>
            <Image source={dest ? OUT_LOGO[dest.chainId] : logo} style={{ width: 22, height: 22, borderRadius: 7 }} />
            <T size={15} weight="medium" numberOfLines={1}>
              {dest?.name ?? net}
            </T>
            {dests.length ? <Icon name="chevron" size={14} color={p.textFaint} /> : null}
          </Press>
        ) : null}

        {link ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, borderRadius: 16, backgroundColor: p.surface, paddingLeft: 16, paddingRight: 8 }}>
            <Icon name="link" size={18} color={p.text} />
            <T size={15} style={{ flex: 1 }}>
              As a claim link
            </T>
            <Clear label="Send to an account instead" disabled={sending} onPress={() => setAsLink(false)} />
          </View>
        ) : stellar && mode === 'send' && STELLAR_PRIVATE.test(toText) ? (
          // Too long to read (it carries a post-quantum key), so its ends stand for it.
          <View style={{ gap: 6 }}>
            <View
              accessible={false}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, borderRadius: 16, backgroundColor: p.surface, paddingLeft: 16, paddingRight: 8 }}>
              <Icon name="seal" size={18} color={p.text} />
              <View style={{ flex: 1 }}>
                <T size={15}>{known ?? 'Private address'}</T>
                <T size={13} tone="soft">
                  {short(toText)}
                </T>
              </View>
              <Clear label="Clear the address" disabled={sending} onPress={() => putTo('')} />
            </View>
            {gate.to || alike || (asks?.to === toText && asks.note) ? (
              <T size={13} tone={gate.to || alike ? 'danger' : 'faint'} announce={Boolean(gate.to || alike)} style={{ paddingHorizontal: 4 }}>
                {gate.to ?? alike ?? `They wrote: ${asks?.note}`}
              </T>
            ) : null}
          </View>
        ) : (
          <View style={{ gap: 6 }}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                minHeight: 56,
                borderRadius: 16,
                backgroundColor: p.surface,
                paddingLeft: 16,
                paddingRight: 8,
                paddingVertical: 8,
              }}>
              <FreeInput
                key={toKey}
                ref={toField}
                text={to}
                editable={!sending}
                // The whole address stays in sight: it is what the slide confirms.
                multiline
                submitBehavior="blurAndSubmit"
                returnKeyType="done"
                onFocus={() => setTypingTo(true)}
                onBlur={() => setTypingTo(false)}
                onChangeText={(v) => {
                  setProblem(null);
                  if (stellar && STELLAR_REQUEST.test(v)) takeTo(v);
                  else setTo(v);
                }}
                placeholder={mode === 'send' ? `${net} private account` : `${dest?.name ?? net} address`}
                placeholderTextColor={p.textFaint}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                importantForAutofill="no"
                spellCheck={false}
                accessibilityLabel={mode === 'send' ? `${net} private account to pay` : `${dest?.name ?? net} address to cash out to`}
                style={{
                  flex: 1,
                  fontFamily: font.regular,
                  fontSize: 15,
                  color: p.text,
                  paddingTop: 0,
                  paddingBottom: 0,
                }}
              />
              {to ? (
                <Clear label="Clear the address" disabled={sending} onPress={() => putTo('')} />
              ) : (
                <>
                  <PasteButton
                    onText={(t) => {
                      takeTo(t);
                      // Next is the amount, or the slide.
                      if (value) Keyboard.dismiss();
                      else amountField.current?.focus();
                    }}
                  />
                  {CAN_SCAN ? (
                    <Press
                      haptic="select"
                      hitSlop={8}
                      disabled={sending}
                      onPress={() => {
                        Keyboard.dismiss();
                        setProblem(null);
                        setStep('scan');
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="Scan a code"
                      style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
                      <Icon name="scan" size={18} color={p.text} />
                    </Press>
                  ) : null}
                </>
              )}
            </View>
            {toWrong || alike || toHint ? (
              <T size={13} tone={toWrong || alike ? 'danger' : 'faint'} announce={Boolean(toWrong || alike)} style={{ paddingHorizontal: 4 }}>
                {toWrong ?? alike ?? toHint}
              </T>
            ) : null}
            {!toText ? (
              <View style={{ marginTop: 6 }}>
                <PayeePicks
                  payees={payees}
                  disabled={sending}
                  onPick={(picked) => {
                    putTo(picked);
                    if (value) Keyboard.dismiss();
                    else amountField.current?.focus();
                  }}
                />
              </View>
            ) : null}
          </View>
        )}

        {linkable && !link && !toText ? (
          <Press
            haptic="select"
            onPress={() => {
              setAsLink(true);
              setProblem(null);
              if (value) Keyboard.dismiss();
            }}
            accessibilityRole="button"
            accessibilityLabel="Send as a link instead. Anyone can claim it, no app needed"
            style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 40 }}>
            <Icon name="link" size={16} color={p.text} />
            <T size={14} weight="medium">
              Send as a link instead
            </T>
          </Press>
        ) : null}

        {sliding ? (
          <View style={{ borderRadius: 20, backgroundColor: p.surface, paddingHorizontal: 16 }}>
            {rows.map(([label, v], i) => (
              <Line key={label} label={label} value={v} last={i === rows.length - 1} />
            ))}
          </View>
        ) : null}
        {sliding ? (
          <T size={13} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
            {privacy}
          </T>
        ) : null}
        {wrong ? (
          <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
            {wrong}
          </T>
        ) : null}

        {!sliding ? (
          <Button label="Next" kind={gate.complete ? 'primary' : 'secondary'} onPress={next} />
        ) : gate.stuck || failed ? (
          <Button
            label="Try again"
            kind="secondary"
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
                setRelayTry((n) => n + 1);
              }
            }}
          />
        ) : (
          <SlideToConfirm
            key={round}
            label={link ? 'Slide to make the link' : mode === 'send' ? 'Slide to send' : 'Slide to cash out'}
            sealing={gate.ready || sending ? false : 'Checking'}
            working={sending ? (link ? 'Making the link' : mode === 'send' ? 'Sending privately' : 'Cashing out') : undefined}
            onDone={() => void send()}
          />
        )}
      </View>
    </Tray>
  );
}

/** Empties a field, where its Paste button was. */
function Clear({ label, onPress, disabled }: { label: string; onPress: () => void; disabled: boolean }) {
  const p = usePalette();
  return (
    <Press haptic="select" hitSlop={8} disabled={disabled} onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name="close" size={14} color={p.textSoft} />
    </Press>
  );
}

function Line({ label, value, last }: { label: string; value: string; last?: boolean }) {
  const p = usePalette();
  return (
    <View
      style={{
        flexDirection: 'row',
        justifyContent: 'space-between',
        gap: 12,
        paddingVertical: 14,
        borderBottomWidth: last ? 0 : 1,
        borderBottomColor: p.line,
      }}>
      <T size={14} tone="soft">
        {label}
      </T>
      <T size={14} style={{ flexShrink: 1, textAlign: 'right' }}>
        {value}
      </T>
    </View>
  );
}
