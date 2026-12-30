/**
 * The real private balance for a signed-in Gloam wallet.
 *
 * Behind MONEY_LIVE. When on: sign the web's recovery message with the Gloam
 * wallet (no prompt), rebuild the backup key, open the account's backup from
 * gloam.trade, add the notes this phone made or opened (sealed at rest,
 * vault/notes.ts), and count the unspent ones against each vault. Payments found
 * on the board are opened in the money engine and kept. A deposit sent from the
 * phone settles once the vault shows it.
 *
 * Writing the backup and sending anything happen only with MONEY_SEND_LIVE on.
 *
 * No backup is not an error: a person who never turned backup on (or only
 * used a passkey backup) simply has nothing here yet.
 */
import { paymentStore, planPrivateSend, savePayment, resumeSavedPayment, endSavedPayment, openPayments, isMultiSend, type PrivateSendPlan, type PaymentRunView } from './multiSend';
import { unfinished } from './paymentRuns';
import { availableNotes, reservedRelay, scopedPaymentStore, spendRunning, withSpendLock } from './spendReservations';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '@/auth/Auth';
import { notifyArrived } from '@/notify';
import { useSession } from '@/session';
import { ofCoin } from '@/data/amounts';
import { MONEY_SEND_LIVE, MULTI_SEND } from '@/data/flags';
import { MONEY_LIVE } from '@/data/mode';

import type { TrackPoint } from '@/data/balanceLine';
import type { Move } from '@/data/mock';

import type { Address, Hex } from 'viem';

import { matchesReceiveAddress, resolveReceive } from './receiveAddress';
import { syncReceived } from './receivedSync';
import { startBackup } from './backupCreate';
import { absorbOlderBackup } from './absorbBackup';
import { addLinksToBackup, addNotesToBackup, isMoved, markBackupNotes, MovedBackupError, type BackupMark } from './backupWrite';
import { LINK_MOVE, linkFromNote, linkMoves, parseLinks, type SentLinkRecord } from './sentLinks';
import { pricesFor, readHoldings, spendable, tokenOf, type LiveHolding } from './balance';
import { cashOutLink, type CashOutLink } from './cashOutLink';
import type { CrossingEnd } from './crossing';
import { MONEY_NETWORKS, allVaults, moneyNetwork, networkOfNote, oldVaultNetwork, type MoneyToken } from './config';
import type { SwapStop } from './prover/types';
import { bringNameRefundBack, executeNameClaim, finishNameRefunds, heldNameRefund, planNameClaim, quoteName, type NamePlan, type NameQuote, type NameResult } from './nameClaim';
import { clientFor, depositTokens, executeDeposit, planDeposit, vaultAbi, type DepositPlan } from './deposit';
import { engine } from './engine';
import { coinFamily, heldRefundMoves, moneyInMoves, nameMoves, sentMoves, swapMoves } from './history';
import { boardChecks, receivedMoves, resetReceived } from './receivedHistory';
import { scanWalletActivity, walletMoves, type WalletEntry } from './walletActivity';
import { recheckIncoming, resetIncoming, scanIncoming, type Incoming } from './incoming';
import { moveAll, movableGroups, type MoveGroup, type MoveItem } from './move';
import { findMyName } from './names';
import { PasskeyBackupError, passkeyBackupPossible, passkeyKeys, passkeySecret } from './passkey';
import { walletKeys, type JoinedKeys } from './walletKeys';
import { openIncomingPayment } from './receiveOpen';
import {
  relayServer,
  executeCashOut,
  executeSecure,
  executeSend,
  planCashOut,
  planCrossChainCashOut,
  planClaim,
  planLink,
  planTakeBack,
  planSend,
  potsOf,
  finishSends,
  claimStateOf,
  openClaimLink,
  linkNoteFromCode,
  makeRequestLink,
  readRequestLink,
  secureReceived,
  sentLinkState,
  type CashOutPlan,
  type ClaimInfo,
  type ClaimState,
  type OpenedLink,
  type Pot,
  type SecurePlan,
  type SendPlan,
  type SentLink,
  type PaymentRequestInfo,
} from './spend';
import type { PayrollPort } from './payrollPort';
import { createPayrollBook, endedUnsure, PayrollGone } from './payrollBook';
import { payrollKeyStore } from './walletKeyStore';
import { proveFundsFor, provePaymentFor, type FundsProofOut, type PaymentProofOut } from './proofs';
import {
  executeSwap,
  bringRefundBack,
  exitSwap,
  finishHeldRefunds,
  heldRefund,
  planSwap,
  quoteSwapOf,
  swapTokensOn,
  type SwapPlan,
  type SwapQuoteView,
  type SwapResult,
} from './swap';
import type { BridgeLand } from './bridgeIn';
import { planFar, quoteFar, type FarAsk, type FarPlan, type FarPort, type IntoSolana, type SolanaCash, type StarknetCash } from './farBuyPlan';
import { codesIn, codesRideIn, fileCode, heldWith, type CodesHeld, type OwnedCode } from './chains/codesBackup';
import type { ChainKey } from './chains/keys';
import type { SavedPayee } from './payees';
import { bookSlot, syncBook, type BookPorts } from './accountBook';
import { filePayees, markOf, payeesIn, type Owed } from './payeesBackup';
import { fetchBackup, keysFromSecret, openBackup, receiveTagOf, recoveryMessageV2, signatureChoices, findWalletBackup, type BackupIdentity, type BackupNote, type RecoveryKeys } from './recovery';
import { phoneNotesNow } from './vault/lostKey';
import { asyncStorage, combineNotes, createNoteStore, markNote, noteKey, type DeviceNoteStore } from './vault/notes';
import type { PhoneNote } from './vault/seal';
import { balanceTrack } from './balanceTrack';
import { tradesOf, type Trade } from './portfolio';
import { warmVaults } from './vaultState';

/** Whether a vault holds a note (for payments found on the payment boards). */
export type MoneyStatus = 'off' | 'opening' | 'ready' | 'nobackup' | 'error';

export type Money = {
  status: MoneyStatus;
  autoReceive: boolean;
  setAutoReceive: (enabled: boolean) => void;
  holdings: LiveHolding[];
  /** Verified receive address from this backup, short when published. */
  receiveTag: string | null;
  receiveForms?: string[];
  /** The account's @name from the names registry, when one points at this Gloam address. */
  name: string | null;
  /** Money in from the backup, plus payments on their way, newest first. */
  moves: Move[];
  /** Every change to the balance in the vaults, for Home's chart (./balanceTrack). Null until it is worked out. */
  track: TrackPoint[] | null;
  /** The Gloam wallet's public address: where a deposit from a wallet or exchange goes first. */
  depositAddress: string | null;
  /** Coins bought and sold here, for Invest (./portfolio), oldest first. */
  trades?: Trade[];
  /** When the web last saved the backup (ms). */
  savedAt: number | null;
  /**
   * The backup-code secrets (hex) for each chain that the backup carries: in one keyed
   * by a passkey only. They open this person's private accounts there (money/chains).
   */
  backupCodes?: CodesHeld;
  /**
   * Puts the code of a private account on its own chain in the backup (./chains/codesBackup). Resolves to the code the
   * backup holds for that owner once saved, which may be one that was already there. Null where the backup carries none.
   */
  fileCode: ((chain: ChainKey, code: OwnedCode) => Promise<string>) | null;
  /** The saved addresses the open backup carries, which backup it is, and the account (lower case) it was read for (./payeesBackup). */
  backupPayees?: { owner: string; mark: string; list: SavedPayee[] };
  /** Writes saved addresses changed on this phone to that same backup. Null while none is open, or sending is off. */
  filePayees: ((to: { owner: string; mark: string }, owed: Owed) => Promise<void>) | null;
  /** One round with the copy of everything besides the money (./accountBook), filed beside that same backup. Null as above. */
  syncAccountBook: ((to: { owner: string; mark: string }, ports: BookPorts) => Promise<void>) | null;
  /** When this phone last finished reading the balance (ms), success or not; 0 before the first read. */
  readAt: number;
  error: string | null;
  refresh: () => void;
  /**
   * Adding money privately from the Gloam wallet: checks, note, proof, calls and
   * their simulation, read only. Null until the account is open.
   */
  planAdd: ((chainId: number, symbol: string, amountWei: bigint) => Promise<DepositPlan>) | null;
  /** Sends a planned add. Refuses while MONEY_SEND_LIVE is off. */
  sendAdd: ((plan: DepositPlan) => Promise<{ hash: Hex }>) | null;
  /** What there is to spend, per network and coin, read fresh. Null until the account is open. */
  pots: (() => Promise<Pot[]>) | null;
  /** A private payment, proved and dry-run, read only. */
  planSend: ((p: { chainId: number; symbol: string; amountWei: bigint; to: string; payNote?: string }) => Promise<PrivateSendPlan>) | null;
  /** A payment as a claim link anyone can open, proved and dry-run, read only. Sent with `send`. */
  planLink: ((p: { chainId: number; symbol: string; amountWei: bigint; payNote?: string }) => Promise<SendPlan>) | null;
  /** Sends a planned payment or link. Refuses while MONEY_SEND_LIVE is off. */
  /** `progress`: how many parts of a payment from several balances have landed. */
  send: ((plan: PrivateSendPlan, progress?: (landed: number, count: number) => void) => Promise<{ hash?: Hex; payment?: PaymentRunView }>) | null;
  listPayments: (() => Promise<PaymentRunView[]>) | null;
  resumePayment: ((id: string, progress?: (landed: number, count: number) => void) => Promise<PaymentRunView>) | null;
  /** Lets the rest of a payment sent partway go: what landed stays sent, the other balances are free again. */
  stopPayment: ((id: string) => Promise<void>) | null;
  cancelPayment: ((id: string) => Promise<void>) | null;
  /**
   * Looks for a deposit in its vault now. "in": it is there, and counts from the next read. "gone": it isn't, so it
   * leaves the list; it is still looked for, and comes back if it lands. Throws when the vault can't be read.
   */
  letGoOfAdd: ((moveId: string) => Promise<'in' | 'gone'>) | null;
  /** Puts the money of a swap or name claim that didn't go through back in the balance. "no-room": the vault can't take it now. */
  bringBack: ((moveId: string) => Promise<'back' | 'no-room'>) | null;
  /** Or takes a swap's out to the account's own wallet, in the clear, with how much of the coin arrived. */
  takeOut: ((moveId: string) => Promise<{ hash: Hex; amount: string; symbol: string }>) | null;
  /** What a payday needs of this account (./payroll, run by @/payroll). Null until the account is open. */
  payroll: PayrollPort | null;
  /** A cash out to a wallet, with the vault's fee read live, proved and dry-run, read only. */
  /** `land`: to another chain through Relay (money/crossChain), with `to` the address there. */
  /** `vault`: 'old' for money left in the vault the network moved from (the only cash out the phone can prove now). */
  planCashOut: ((p: { chainId: number; symbol: string; amountWei: bigint; to: string; land?: string; vault?: 'new' | 'old' }) => Promise<CashOutPlan>) | null;
  /** A stand-in for checking how the flows look (MoneyPreview): nothing in it is real, so nothing about it is counted. */
  preview?: boolean;
  /** Whether a cash out could be tied back to the person, from the notes on this phone (./cashOutLink). Null when nothing lines up. */
  cashOutLink: ((p: { chainId: number; symbol: string; amountWei: bigint; to: string; vault?: 'new' | 'old' }) => CashOutLink | null) | null;
  /** Sends a planned cash out. Refuses while MONEY_SEND_LIVE is off. */
  cashOut: ((plan: CashOutPlan) => Promise<{ hash: Hex; id: string }>) | null;
  /** Writes down how a cash out to another network ended, so it isn't asked again. `moveId` is its history id. */
  crossed: ((moveId: string, end: CrossingEnd, tx?: string) => Promise<void>) | null;
  /** What this phone can move out of each network's old vault, with the old vault's fee read live, read only. */
  movable: (() => Promise<MoveGroup[]>) | null;
  /**
   * Moves those notes into the new vault, one after another (web moveAll),
   * reporting each as it goes. Refuses while MONEY_SEND_LIVE is off.
   */
  moveToNew: ((groups: MoveGroup[], onItem: (item: MoveItem, index: number) => void) => Promise<MoveItem[]>) | null;
  /** What a claim link says by itself, read on the phone: its payment, network and note. Works before the balance opens. */
  openClaim: ((text: string) => Promise<OpenedLink>) | null;
  /** Where an opened link stands in its vault, read only. Works before the balance opens. */
  claimState: ((link: OpenedLink) => Promise<ClaimState>) | null;
  /** Proves claiming a link into this account, and dry-runs it, read only. */
  planClaim: ((info: ClaimInfo) => Promise<SecurePlan>) | null;
  /** Claims a planned link, or takes back a sent one. Refuses while MONEY_SEND_LIVE is off. */
  claim: ((plan: SecurePlan) => Promise<{ hash: Hex }>) | null;
  /** The claim link behind a sent move (its history id), and whether it was claimed. */
  sentLink: ((moveId: string) => Promise<SentLink | null>) | null;
  /** Proves taking back a sent link nobody claimed, and dry-runs it, read only. */
  planTakeBack: ((link: SentLink) => Promise<SecurePlan>) | null;
  /** A payment request link for this account's Gloam address. */
  makeRequest: ((r: { network: string; symbol?: string; amount?: string; note?: string }) => Promise<string>) | null;
  /** A pasted request link, read back for Send. */
  readRequest: ((text: string) => Promise<PaymentRequestInfo>) | null;
  /** A proof of payment for a move (its history id), for one named reader until an expiry. */
  provePayment: ((moveId: string, p: { verifier: string; expiresAt: number; reveal: boolean; minAmountWei?: bigint }) => Promise<PaymentProofOut>) | null;
  /** A proof of funds: at least `thresholdWei` of a coin on a network, for one named reader until an expiry. */
  proveFunds: ((q: { chainId: number; symbol: string; thresholdWei: bigint; verifier: string; expiresAt: number }) => Promise<FundsProofOut>) | null;
  /** The coins a private swap can go between on a network (none where swaps are off). */
  swapCoins: ((chainId: number) => Promise<MoneyToken[]>) | null;
  /** What a swap gives now, or why it would stop, read only. */
  quoteSwap: ((q: { chainId: number; from: string; to: string; amountWei: bigint }) => Promise<{ quote: SwapQuoteView; stop: null } | { quote: null; stop: SwapStop }>) | null;
  /** A private swap, proved and dry-run (a larger note is split first, at send time), read only. */
  planSwap: ((q: { chainId: number; from: string; to: string; amountWei: bigint; quote: SwapQuoteView }) => Promise<SwapPlan>) | null;
  /** Sends a planned swap. Refuses while MONEY_SEND_LIVE is off. */
  swap: ((plan: SwapPlan) => Promise<SwapResult>) | null;
  /** About what cash on another network buys, or why it would stop, read only (./farBuyPlan). */
  quoteFar: ((q: FarRequest) => ReturnType<typeof quoteFar>) | null;
  /** The same, priced for real and proved up to the slide. The bridge opens an address for it; nothing is sent. */
  planFar: ((q: FarRequest) => Promise<FarPlan>) | null;
  /** What such a buy does with this account, one step at a time (./FarBuyProvider). */
  far: FarPort | null;
  /** Whether a @name is free for this account and what it takes, read only. */
  quoteName: ((name: string, years: number) => Promise<NameQuote>) | null;
  /** A private name claim, proved and dry-run (a larger GLOAM note is split first, at send time), read only. */
  planName: ((quote: NameQuote) => Promise<NamePlan>) | null;
  /** Sends a planned name claim. Refuses while MONEY_SEND_LIVE is off. */
  claimName: ((plan: NamePlan) => Promise<NameResult>) | null;
  /** What opened the backup: a passkey (only the person can), or the Gloam wallet's signature (Turnkey could too). */
  backupKey: 'passkey' | 'signature' | null;
  /** The backup opened with keys gloam.trade handed this phone ("Add this phone"): the same wallet as the browser. */
  joined?: boolean;
  /** Joined, and the phone knows which wallet gloam.trade was signed in with: its deposits and cash outs are listed. */
  webWallet?: boolean;
  /** With no backup: this wallet's signature backup was folded into its wallet on gloam.trade. Only "Add this phone" brings it here. */
  moved?: boolean;
  /** Keeps a wallet's keys from "Add this phone" and opens that wallet. Notes this phone made go into it first. */
  joinWallet: ((j: JoinedKeys) => Promise<void>) | null;
  /** This phone can make or open a passkey backup. */
  passkeyBackup: boolean;
  /**
   * With no backup yet: "create" makes a Gloam recovery passkey and starts the
   * backup with it; "use" opens the backup of a passkey made before (here or on
   * gloam.trade). Switching from a wallet backup requires its web receive address.
   */
  backUpWithPasskey: ((mode: 'create' | 'use', expected?: string) => Promise<void>) | null;
  /** With no backup and no passkey backup possible: starts one with the wallet's signature, which Turnkey could open. */
  backUpWithSignature: (() => Promise<void>) | null;
};

const OFF: Money = {
  autoReceive: false,
  setAutoReceive: () => {},
  status: 'off',
  holdings: [],
  receiveTag: null,
  name: null,
  moves: [],
  track: null,
  depositAddress: null,
  savedAt: null,
  readAt: 0,
  error: null,
  refresh: () => {},
  planAdd: null,
  sendAdd: null,
  pots: null,
  planSend: null,
  planLink: null,
  send: null,
  listPayments: null,
  resumePayment: null,
  stopPayment: null,
  cancelPayment: null,
  letGoOfAdd: null,
  bringBack: null,
  takeOut: null,
  payroll: null,
  planCashOut: null,
  cashOutLink: null,
  cashOut: null,
  crossed: null,
  movable: null,
  moveToNew: null,
  openClaim: null,
  claimState: null,
  planClaim: null,
  claim: null,
  sentLink: null,
  planTakeBack: null,
  makeRequest: null,
  readRequest: null,
  quoteFar: null,
  planFar: null,
  far: null,
  provePayment: null,
  proveFunds: null,
  swapCoins: null,
  quoteSwap: null,
  planSwap: null,
  swap: null,
  quoteName: null,
  planName: null,
  claimName: null,
  backupKey: null,
  passkeyBackup: false,
  joinWallet: null,
  backUpWithPasskey: null,
  backUpWithSignature: null,
  filePayees: null,
  fileCode: null,
  syncAccountBook: null,
};

/** Writes notes to the backup when sending is on; otherwise they wait on the phone (sealed) for the next pass. */
async function backUp(keys: RecoveryKeys, notes: PhoneNote[]) {
  if (!MONEY_SEND_LIVE || !notes.length) return;
  await addNotesToBackup(keys, notes).catch(() => undefined);
}

/** Puts the claim links this phone sent in the backup's links, so the web and a new phone can take back one nobody claimed. Sending on only. */
async function backUpLinks(keys: RecoveryKeys, notes: PhoneNote[]) {
  if (!MONEY_SEND_LIVE) return;
  const links = notes.flatMap((n) => {
    const net = networkOfNote({ chainId: n.chainId, pool: n.pool ?? '' });
    const symbol = net ? tokenOf(net, n.asset)?.token.symbol : undefined;
    const r = n.link && symbol ? linkFromNote(n, symbol) : null;
    return r ? [r] : [];
  });
  if (links.length) await addLinksToBackup(keys, links).catch(() => undefined);
}

/** Puts what this phone learned (landed, proven) on the backup's own copies, so the web and a new phone see it too. Sending on only. */
async function markInBackup(keys: RecoveryKeys, marks: BackupMark[]) {
  if (!MONEY_SEND_LIVE || !marks.length) return;
  await markBackupNotes(keys, marks).catch(() => undefined);
}

/** Ends a payday this phone can't carry on any more. A team that can't be opened has none. */
async function endPayday(address: string): Promise<void> {
  const book = createPayrollBook(address, payrollKeyStore(address), asyncStorage());
  try {
    const p = await book.current();
    // One from Solana doesn't go by the journal that was lost: it carries on.
    if (p && !p.account) await book.put(endedUnsure(p));
  } catch (e) {
    if (!(e instanceof PayrollGone)) throw e;
  }
}

/** Said when a slide finds the balance being read again: a failed read closes every action until the next one. */
export const UNREAD = 'Gloam couldn’t read your balance just now, so nothing was sent. Try again in a moment.';

/** How long a deposit or move the vault never showed is still read for before it is left alone. */
const WAITING_READ_MS = 14 * 24 * 60 * 60_000;

const Ctx = createContext<Money>(OFF);

// The same functions for the app's whole run: reading a link needs no account, so it doesn't wait for the balance.
const openClaim = (text: string) => openClaimLink(text, engine);
const claimState = (link: OpenedLink) => claimStateOf(link);

/** How often an open app reads the vaults again. */
const EVERY_MS = 60_000;

/** A buy whose cash is on another network: in a vault there, or in a private account on Solana. */
type FarRequest = { amountWei: bigint; land: BridgeLand; coin: string; name: string; sale?: true; into?: IntoSolana } & ({ chainId: number; symbol: string } | { solana: SolanaCash } | { starknet: StarknetCash });

type State = Omit<Money, 'syncAccountBook' | 'autoReceive' | 'setAutoReceive' | 'listPayments' | 'resumePayment' | 'stopPayment' | 'cancelPayment' | 'letGoOfAdd' | 'bringBack' | 'takeOut' | 'payroll' | 'refresh' | 'depositAddress' | 'name' | 'moves' | 'track' | 'planAdd' | 'sendAdd' | 'pots' | 'planSend' | 'planLink' | 'send' | 'planCashOut' | 'cashOutLink' | 'cashOut' | 'crossed' | 'movable' | 'moveToNew' | 'openClaim' | 'claimState' | 'planClaim' | 'claim' | 'sentLink' | 'planTakeBack' | 'makeRequest' | 'readRequest' | 'provePayment' | 'proveFunds' | 'swapCoins' | 'quoteSwap' | 'planSwap' | 'swap' | 'quoteFar' | 'planFar' | 'far' | 'quoteName' | 'planName' | 'claimName' | 'passkeyBackup' | 'joinWallet' | 'backUpWithPasskey' | 'backUpWithSignature' | 'filePayees' | 'fileCode'> & { history: Move[] };

/** A payment on its way as a row: no amount until it is secured and opened. */
function arrivingMove(i: Incoming): Move {
  const net = MONEY_NETWORKS.find((n) => n.chainId === i.chainId);
  const symbol = net ? tokenOf(net, i.asset)?.token.symbol : undefined;
  return {
    id: `rx-${i.commitment}`,
    kind: 'in',
    who: 'Private payment',
    at: i.at,
    usd: 0,
    state: 'arriving',
    eta: 'Waiting to be secured',
    hiddenAmount: true,
    coin: (symbol && coinFamily(symbol)) || 'USDC',
    network: i.network,
    ...(symbol ? { symbol } : {}),
    ...(i.note ? { note: i.note } : {}),
  };
}

export function MoneyProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const on = MONEY_LIVE && auth.live && auth.signedIn === true && Boolean(auth.address) && auth.signMessage !== null;
  const activeAccount = useRef<string | null>(null);
  activeAccount.current = on ? auth.address : null;
  const [state, setState] = useState<State>({ ...OFF, history: [] });
  const [name, setName] = useState<{ tag: string; name: string | null } | null>(null);
  const [incoming, setIncoming] = useState<Incoming[]>([]);
  const [track, setTrack] = useState<TrackPoint[] | null>(null);
  const [tick, setTick] = useState(0);
  const keys = useRef<{ address: string; keys: RecoveryKeys; source: 'passkey' | 'signature'; joined?: boolean; from?: string } | null>(null);
  // Deposits and cash outs the vaults show for this account's wallets (./walletActivity), kept between reads.
  const walletRows = useRef<WalletEntry[]>([]);
  // Payments to this account found on the payment boards (./receivedHistory), and the ids the scans last added to history.
  const boardRows = useRef<Move[]>([]);
  const scanIds = useRef<Set<string>>(new Set());
  // Every payment to this account the boards showed (checked), so an "Arriving" copy of one isn't listed beside it.
  const boardSeen = useRef<Set<string>>(new Set());
  // Payments the boards still show that were spent since: never "Arriving", and not checked again.
  const spentSince = useRef<Set<string>>(new Set());
  // One history scan at a time: the first one reads every network's whole copy and can outlast the 60 s refresh.
  const scanning = useRef(false);
  const generation = useRef(0);
  const walletChoices = useRef<{ address: string; choices: RecoveryKeys[] } | null>(null);
  const notes = useRef<BackupNote[]>([]);
  /** Every note the account has: the backup's, then the phone's own. */
  const allNotes = useRef<PhoneNote[]>([]);
  /** The backup's claim links this phone didn't send, for their receipts. */
  const otherLinks = useRef<SentLinkRecord[]>([]);
  const securing = useRef(false);
  const finishing = useRef(false);
  // A balance refresh alone cannot authorize an on-chain sweep. This choice
  // belongs to the active wallet and expires on sign-out or process exit.
  const [receiveFor, setReceiveFor] = useState<string | null>(null);
  const autoReceive = Boolean(MONEY_SEND_LIVE && on && receiveFor && receiveFor === auth.address);
  const receiveOwner = useRef<string | null>(null);
  receiveOwner.current = autoReceive ? receiveFor : null;
  // Payments in (Settings): read when a scan lands, without making the open effect depend on it.
  const { prefs } = useSession();
  const notifyOn = useRef(prefs.notify);
  useEffect(() => {
    notifyOn.current = prefs.notify;
  }, [prefs.notify]);
  const warmed = useRef(false);
  const store = useRef<{ address: string; store: DeviceNoteStore } | null>(null);
  const storeFor = useCallback((address: string) => {
    if (store.current?.address !== address) store.current = { address, store: createNoteStore(address) };
    return store.current.store;
  }, []);
  // The name registry uses the original P-256 point for all address forms.
  const registryKey = useRef<{ tag: string; classic: string } | null>(null);
  const nameTried = useRef<string | null>(null);

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  // What every vault has spent and holds is read as the app opens, the same vaults for everyone, so the
  // balance waits for its last blocks only (./vaultState).
  useEffect(() => {
    if (on && auth.address) void warmVaults(allVaults());
  }, [on, auth.address]);

  useEffect(() => {
    if (!on || !auth.address || !auth.signMessage) return;
    let mounted = true;
    const epoch = generation.current;
    const live = () => mounted && generation.current === epoch && activeAccount.current === address;
    const address = auth.address;
    const sign = auth.signMessage;
    (async () => {
      try {
        setState((s) => (s.status === 'ready' ? s : { ...s, status: 'opening', error: null }));
        // Keep requests local until the backup authenticates for this exact session.
        const cached = keys.current?.address === address ? keys.current : null;
        // The wallet gloam.trade handed this phone comes first: it is the browser's own backup.
        const joined = cached ? null : await walletKeys.get(address);
        if (!live()) return;
        const kept = cached || joined ? null : await passkeyKeys.get(address);
        if (!live()) return;
        let selected = cached ?? (joined
          ? { address, keys: joined.keys, source: joined.source === 'passkey' ? ('passkey' as const) : ('signature' as const), joined: true, ...(joined.from ? { from: joined.from } : {}) }
          : kept ? { address, keys: keysFromSecret(kept), source: 'passkey' as const } : null);
        kept?.fill(0);
        let remote = selected ? await fetchBackup(selected.keys.id) : null;
        if (!live()) return;
        if (!remote && selected?.joined) {
          // never fall back to another backup: that would be another wallet
          throw new Error('Your wallet’s backup wasn’t found. Check backup is on at gloam.trade, then add this phone again.');
        }
        if (!remote && selected?.source === 'passkey') {
          throw new Error('Passkey backup unavailable. Refresh to try again.');
        }
        if (!remote) {
          // Retry lookups without asking the signer for another signature every minute.
          if (walletChoices.current?.address !== address) {
            const sig = await sign(recoveryMessageV2(address));
            if (!live()) return;
            walletChoices.current = { address, choices: signatureChoices(sig) };
          }
          const found = await findWalletBackup(walletChoices.current.choices);
          if (!live()) return;
          if (!found) {
            keys.current = null;
            allNotes.current = []; otherLinks.current = []; walletRows.current = []; boardRows.current = []; scanIds.current = new Set(); boardSeen.current = new Set(); spentSince.current = new Set();
            notes.current = [];
            setIncoming([]);
            setState({ status: 'nobackup', holdings: [], receiveTag: null, savedAt: null, readAt: Date.now(), error: null, history: [], backupKey: null });
            return;
          }
          selected = { address, keys: found.keys, source: 'signature' };
          remote = found.remote;
        }
        if (!selected) throw new Error('Backup unavailable');
        const payload = openBackup(selected.keys, remote.c);
        if (isMoved(payload)) {
          // the wallet lives on gloam.trade now; this copy is only a pointer to it
          if (selected.joined || selected.source === 'passkey') throw new MovedBackupError();
          keys.current = null;
          allNotes.current = []; otherLinks.current = []; walletRows.current = []; boardRows.current = []; scanIds.current = new Set(); boardSeen.current = new Set(); spentSince.current = new Set();
          notes.current = [];
          setIncoming([]);
          setState({ status: 'nobackup', moved: true, holdings: [], receiveTag: null, savedAt: null, readAt: Date.now(), error: null, history: [], backupKey: null });
          return;
        }
        keys.current = selected;
        walletChoices.current = null;
        notes.current = payload.notes;
        const phoneNotes = storeFor(address);
        let mine: PhoneNote[] = [];
        let phoneProblem: string | null = null;
        try {
          mine = await phoneNotesNow({ notes: phoneNotes, runs: paymentStore(address), endPayday: () => endPayday(address) });
        } catch (e) {
          phoneProblem = e instanceof Error ? e.message : String(e);
        }
        // A deposit or move counts once the vault shows its commitment: every note still waiting, the
        // phone's and the backup's (one saved from another device, or from this phone before a reinstall).
        const settled: PhoneNote[] = [];
        const now = Date.now();
        for (const n of combineNotes(payload.notes, mine)) {
          if (!live()) return;
          if (!n.sweepPending || n.status === 'recovered' || now - n.createdAt > WAITING_READ_MS) continue;
          // Read from the vault the note is in: the new one, or the old one for a note from before the move.
          const net = networkOfNote(n);
          if (!net) continue;
          const seen = await clientFor(net)
            .readContract({ address: net.pool, abi: vaultAbi, functionName: 'commitmentSeen', args: [n.commitment as Hex] })
            .catch(() => false);
          if (!live()) return;
          if (!seen) continue;
          if (!phoneProblem) await markNote(phoneNotes, n, { sweepPending: false, refundHeld: undefined, sendFailed: undefined }).catch(() => undefined);
          settled.push({ ...n, sweepPending: false, refundHeld: undefined, sendFailed: undefined });
        }
        if (settled.length && !phoneProblem) mine = await phoneNotes.list().catch(() => mine);
        const marks = settled.map((n) => ({ chainId: n.chainId, commitment: n.commitment, landed: { txHash: n.txHash } }));
        if (!live()) return;
        const backupKeys = selected.keys;
        if (MONEY_SEND_LIVE && !phoneProblem) {
          void syncReceived({
            owner: address, keys: backupKeys, remote: payload, local: mine, store: phoneNotes,
            active: () => live() && keys.current?.keys.id === backupKeys.id,
          }).catch(() => { /* Kept in encrypted storage for the next refresh. */ });
        }
        void backUp(backupKeys, settled).then(() => markInBackup(backupKeys, marks)).then(() => backUpLinks(backupKeys, mine));
        // Settled here even when the phone's store can't be written: this read already saw them land.
        const landed = new Set(settled.map(noteKey));
        const all = combineNotes(payload.notes, mine).map((n) => (landed.has(noteKey(n)) && n.sweepPending ? { ...n, sweepPending: false, refundHeld: undefined } : n));

        const counted = all.filter((n) => !n.sweepPending);
        const prices = await pricesFor(all);
        const holdings = await readHoldings(counted, prices);
        if (!live()) return;
        allNotes.current = all;
        const classic = receiveTagOf(payload);
        const current = payload.receive?.current;
        const receive = current ? await resolveReceive(current, clientFor(moneyNetwork(8453)!)).catch(() => null) : null;
        const tag = receive?.tag ?? null;
        if (!live()) return;
        registryKey.current = tag && classic ? { tag, classic } : null;
        if (current && !tag) phoneProblem = 'Could not verify the receive address in this backup.';
        // Claim links the web (or another phone) sent: listed once, beside this phone's own.
        const mineCodes = new Set(mine.flatMap((n) => (n.link ? [n.link.slice(n.link.indexOf('#') + 1)] : [])));
        const links = parseLinks((payload as { links?: unknown }).links);
        otherLinks.current = links.filter((l) => !mineCodes.has(l.code));
        // What the notes already list: a deposit by its note, anything this phone sent by its transaction.
        const seenOnChain = {
          commitments: new Set(all.map((n) => n.commitment?.toLowerCase()).filter((x): x is string => Boolean(x))),
          txs: new Set(all.map((n) => (n as { txHash?: string }).txHash?.toLowerCase()).filter((x): x is string => Boolean(x))),
        };
        const fromNotes = moneyInMoves(all, prices, now);
        const noteIds = new Set(fromNotes.map((m) => m.id));
        const history = [
          ...fromNotes,
          ...sentMoves(mine, prices),
          ...linkMoves(links, mineCodes, prices),
          ...walletMoves(walletRows.current, seenOnChain, prices, coinFamily),
          ...boardRows.current.filter((m) => !(m.id.startsWith('rx-') && seenOnChain.commitments.has(m.id.slice(m.id.lastIndexOf('-') + 1))) && !noteIds.has(m.id)),
          ...swapMoves(mine, prices),
          ...heldRefundMoves(all, prices),
          ...nameMoves(mine, prices),
        ].sort((a, b) => b.at - a.at);
        setState({ status: 'ready', holdings, receiveTag: tag, receiveForms: receive?.forms, savedAt: payload.savedAt ?? remote.t, readAt: Date.now(), error: phoneProblem, history, trades: tradesOf(mine), backupKey: selected.source, joined: Boolean(selected.joined), webWallet: Boolean(selected.joined && selected.from), backupCodes: codesIn(payload), backupPayees: { owner: address.toLowerCase(), mark: markOf(selected.keys), list: payeesIn(payload) } });
        // How the balance got here, for the chart: after it, never in its way. A pass that can't tell keeps the last one.
        void balanceTrack(all, prices).then((t) => live() && setTrack(t), () => undefined);
        // Payments sent from here whose answer, or whose message to the payee, was lost: finished before anything else.
        // It moves no money, so it holds no lock; one being sent this moment is left to its own sheet.
        if (MONEY_SEND_LIVE && !phoneProblem && !finishing.current && !spendRunning(address) && AppState.currentState === 'active') {
          finishing.current = true;
          finishSends({ store: phoneNotes })
            .then((done) => done > 0 && live() && refresh())
            .catch(() => undefined)
            .finally(() => {
              finishing.current = false;
            });
        }
        // Payments received here move to a note only this account knows, as on the web (sending on only).
        if (autoReceive && !phoneProblem && !securing.current && AppState.currentState === 'active') {
          securing.current = true;
          const passDeps = { store: phoneNotes, keys: selected.keys, engine,
            relay: reservedRelay(paymentStore(address), relayServer, () => AppState.currentState === 'active' ? receiveOwner.current : null) };
          // Received payments move to fresh notes; swap and name refunds waiting at an escrow come back.
          // Every note, not only the phone's: the one a refund was made from may be the backup's.
          withSpendLock(address, async () => {
            const usable = await availableNotes(paymentStore(address), all);
            let moved = await secureReceived(usable, address as Address, passDeps);
            if (usable.some(heldRefund)) moved += await finishHeldRefunds(usable, passDeps);
            if (usable.some(heldNameRefund)) moved += await finishNameRefunds(usable, passDeps);
            return moved;
          })
            .then((moved) => moved > 0 && refresh())
            .catch(() => undefined)
            .finally(() => {
              securing.current = false;
            });
        }
        // The rest is slower and optional: the @name, and payments the web hasn't saved yet.
        // The name is read once per Gloam address (again only after a failed read).
        if (tag && classic && nameTried.current !== tag) {
          nameTried.current = tag;
          findMyName(classic)
            .then((n) => live() && setName({ tag, name: n }))
            .catch(() => {
              nameTried.current = null;
            });
        }
        const ids: BackupIdentity[] = [payload.receive?.current, ...(payload.receive?.previous ?? [])].filter((k): k is BackupIdentity => Boolean(k?.privateJwk));
        // The whole history: the wallet's own deposits and cash outs, and those of the wallet gloam.trade added this
        // phone from, then every payment made to this account's addresses, spent or not. Rows the notes list stay out.
        if (!scanning.current) {
          scanning.current = true;
          scanWalletActivity([address, ...(selected.from ? [selected.from] : [])])
            .then(async ({ entries, messages }) => {
              if (!live()) return;
              walletRows.current = entries;
              const seenOnBoard = new Set<string>();
              const received = await receivedMoves(messages, ids, seenOnChain.commitments, prices, coinFamily, {
                open: (secret, amountWei, asset) => engine.openNote(secret, amountWei, asset),
                ...(await boardChecks(messages)),
              }, undefined, seenOnBoard).catch(() => null);
              if (!live()) return;
              if (received) {
                boardRows.current = received;
                boardSeen.current = seenOnBoard;
              }
              const rows = [...walletMoves(entries, seenOnChain, prices, coinFamily), ...boardRows.current];
              const before = scanIds.current;
              setState((s) => {
                if (s.status !== 'ready') return s;
                // The last scan's rows give way to this one's; a row the notes list (same id) stays and wins.
                const rest = s.history.filter((m) => !before.has(m.id));
                const restIds = new Set(rest.map((m) => m.id));
                const fresh = rows.filter((m) => !restIds.has(m.id));
                scanIds.current = new Set(fresh.map((m) => m.id));
                return { ...s, history: [...rest, ...fresh].sort((a, b) => b.at - a.at) };
              });
            })
            .catch(() => {})
            .finally(() => {
              scanning.current = false;
            });
        }
        const known = new Set([...all.map((n) => n.commitment).filter(Boolean), ...spentSince.current]);
        scanIncoming(ids, known)
          .then(async (list) => {
            // Each payment that checks out in the engine becomes a note (the web's imp-rx- note); the rest stay "Arriving".
            const opened: PhoneNote[] = [];
            for (const item of list) {
              const note = await openIncomingPayment(item, address, engine).catch(() => null);
              if (!live()) return;
              if (note === 'spent') spentSince.current.add(item.commitment.toLowerCase());
              else if (note) opened.push(MONEY_SEND_LIVE ? { ...note, pendingBackupId: backupKeys.id } : note);
            }
            if (!live()) return;
            const added = opened.length && !phoneProblem ? await phoneNotes.add(opened).catch(() => 0) : 0;
            if (!live()) return;
            const openedSet = new Set(opened.map((n) => n.commitment.toLowerCase()));
            setIncoming(list.filter((i) => !openedSet.has(i.commitment.toLowerCase()) && !spentSince.current.has(i.commitment.toLowerCase())));
            if (added) {
              // The refresh below drains the durable queue, also after a restart.
              // One quiet heads-up per scan: never the amount, never who.
              if (notifyOn.current) void notifyArrived();
              refresh();
            }
          })
          .catch(() => {})
          // Then, quietly, the boards' last days from the chain itself, for a message gloam.trade's copy left out.
          .then(() => (live() ? recheckIncoming(ids) : 0))
          .then((added) => added > 0 && live() && refresh())
          .catch(() => {});
      } catch (e) {
        if (!live()) return;
        setState((s) => ({ ...s, status: s.status === 'ready' ? 'ready' : 'error', readAt: Date.now(), error: e instanceof Error ? e.message : String(e) }));
      }
    })();
    return () => {
      mounted = false;
    };
  }, [on, auth.address, auth.signMessage, tick, storeFor, refresh, autoReceive]);

  // Once the balance is open, the circuit files load in the background so the first send or add doesn't wait
  // for them: the post-quantum ones (about 7 MB), and the old vault's (about 7 MB more) only with money left there.
  useEffect(() => {
    if (state.status !== 'ready' || warmed.current) return;
    const t = setTimeout(() => {
      // A cancelled timer must leave the next ready state free to retry.
      warmed.current = true;
      const old = allNotes.current.some((n) => spendable(n) && networkOfNote(n)?.vault === 'old');
      engine.warm({ old }).catch(() => {
        warmed.current = false;
      });
    }, 1_000);
    return () => clearTimeout(t);
  }, [state.status]);

  // Signed out: the key and the notes leave memory.
  useEffect(() => {
    if (!on || walletChoices.current?.address !== auth.address) walletChoices.current = null;
    if (on && keys.current?.address === auth.address) return;
    keys.current = null;
    notes.current = [];
    allNotes.current = []; otherLinks.current = []; walletRows.current = []; boardRows.current = []; scanIds.current = new Set(); boardSeen.current = new Set(); spentSince.current = new Set();
    registryKey.current = null;
    store.current = null;
    resetIncoming();
    resetReceived();
    nameTried.current = null;
  }, [on, auth.address]);

  // Read again while the app is open, and when it comes back to the front.
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => {
      if (AppState.currentState === 'active') refresh();
    }, EVERY_MS);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') refresh();
    });
    return () => {
      clearInterval(t);
      sub.remove();
    };
  }, [on, refresh]);

  // Signing out (or switching accounts) drops what was shown in the same render; the
  // key is rebuilt for the new address (keys.current carries the address it belongs to).
  const [was, setWas] = useState(on ? auth.address : null);
  const now = on ? auth.address : null;
  if (was !== now) {
    generation.current++;
    setWas(now);
    setReceiveFor(null);
    setState({ ...OFF, history: [] });
    setName(null);
    setIncoming([]);
    setTrack(null);
  }

  const sendTx = auth.sendTransaction;
  const sponsorTx = auth.sendSponsored;
  const value = useMemo<Money>(() => {
    if (!on) return OFF;
    const { history, ...rest } = state;
    const moves = [...incoming.filter((i) => !boardSeen.current.has(i.commitment.toLowerCase())).map(arrivingMove), ...history];
    const address = auth.address as Address;
    const ready = state.status === 'ready' && !state.error;
    const planAdd = ready
      ? (chainId: number, symbol: string, amountWei: bigint) => {
          const net = MONEY_NETWORKS.find((n) => n.chainId === chainId);
          const token = net ? depositTokens(net).find((t) => t.symbol === symbol) : undefined;
          if (!net || !token) return Promise.reject(new Error(`${symbol} can't be added on that network`));
          return planDeposit(net, token, amountWei, address, engine);
        }
      : null;
    const sendAdd =
      ready && sendTx
        ? async (plan: DepositPlan) => {
            const k = keys.current?.keys;
            if (!k || keys.current?.address !== address || activeAccount.current !== address) throw new Error('Your private balance is still opening');
            const out = await executeDeposit(plan, { store: storeFor(address), keys: k, sendTx, sendSponsored: sponsorTx });
            refresh();
            return out;
          }
        : null;
    // The network's new vault, or with vault 'old' the one it moved from.
    const tokenOn = (chainId: number, symbol: string, vault: 'new' | 'old' = 'new') => {
      const home = moneyNetwork(chainId);
      const net = home && vault === 'old' ? oldVaultNetwork(home) : home;
      const token = net ? [...net.stables, ...net.priced].find((t) => t.symbol === symbol) : undefined;
      if (!net || !token) throw new Error(`${symbol} isn't on that network`);
      return { net, token };
    };
    const runs = scopedPaymentStore(paymentStore(address), () => activeAccount.current);
    const usableNotes = () => availableNotes(runs, allNotes.current);
    const deps = (ownRun?: string) => {
      const k = keys.current?.keys;
      if (!k || keys.current?.address.toLowerCase() !== address.toLowerCase() || activeAccount.current?.toLowerCase() !== address.toLowerCase()) throw new Error('Your private balance is still opening');
      return { store: storeFor(address), keys: k, engine, relay: reservedRelay(runs, relayServer, () => activeAccount.current, ownRun) };
    };
    const after = <T,>(p: Promise<T>) =>
      p.finally(() => {
        refresh();
      });
    const transact = <T,>(job: () => Promise<T>) => after(withSpendLock(address, job));
    const pots = ready ? async () => potsOf(await usableNotes()) : null;
    const planSendFn = ready
      ? async (q: { chainId: number; symbol: string; amountWei: bigint; to: string; payNote?: string }) => {
          const { net, token } = tokenOn(q.chainId, q.symbol);
          return (MULTI_SEND ? planPrivateSend : planSend)({ notes: await usableNotes(), net, token, amountWei: q.amountWei, to: q.to, payNote: q.payNote, owner: address, engine });
        }
      : null;
    const planLinkFn = ready
      ? async (q: { chainId: number; symbol: string; amountWei: bigint; payNote?: string }) => {
          const { net, token } = tokenOn(q.chainId, q.symbol);
          return planLink({ notes: await usableNotes(), net, token, amountWei: q.amountWei, payNote: q.payNote, owner: address, engine });
        }
      : null;
    const resume = (id: string, progress?: (landed: number, count: number) => void) => resumeSavedPayment(runs, id, deps(id), () => activeAccount.current, progress);
    const send = ready ? (plan: PrivateSendPlan, progress?: (landed: number, count: number) => void) => transact(async () => {
      if (!isMultiSend(plan)) return executeSend(plan, deps());
      const id = await savePayment(plan, runs, deps());
      return { payment: await resume(id, progress) };
    }) : null;
    const listPayments = ready ? async () => openPayments(await runs.list()) : null;
    const resumePayment = ready ? (id: string, progress?: (landed: number, count: number) => void) => transact(() => resume(id, progress)) : null;
    const endPayment = (kind: 'cancel' | 'stop') => (id: string) => transact(async () => {
      await endSavedPayment(runs, id, kind, deps().store);
    });
    const cancelPayment = ready ? endPayment('cancel') : null;
    const letGoOfAdd = ready
      ? async (moveId: string) => {
          const note = allNotes.current.find((n) => n.id === moveId);
          const net = note ? networkOfNote(note) : null;
          if (!note || !net) throw new Error("This one isn't on this phone any more. Pull down on Home to read it again.");
          if (!note.sweepPending) return 'in' as const;
          const seen = await clientFor(net)
            .readContract({ address: net.pool, abi: vaultAbi, functionName: 'commitmentSeen', args: [note.commitment as Hex] })
            .catch(() => {
              throw new Error(`Couldn't reach ${net.name} just now, so nothing changed. Try again in a moment.`);
            });
          if (!seen) await markNote(storeFor(address), note, { sendFailed: true });
          refresh();
          return seen ? ('in' as const) : ('gone' as const);
        }
      : null;
    const stopPayment = ready ? endPayment('stop') : null;
    /** Every note as it is on this phone now, then the backup's: the one a refund was made from may be there. */
    const everyNote = async () => combineNotes(notes.current, await storeFor(address).list());
    const bringBack = ready
      ? (moveId: string) => transact(async () => (moveId.startsWith('nmr-') ? bringNameRefundBack : bringRefundBack)(moveId, await everyNote(), deps()))
      : null;
    const takeOut = ready
      ? (moveId: string) =>
          transact(async () => {
            const note = (await everyNote()).find((n) => n.id === moveId);
            const token = note ? [...(networkOfNote(note)?.stables ?? []), ...(networkOfNote(note)?.priced ?? [])].find((t) => t.address.toLowerCase() === note.asset.toLowerCase()) : undefined;
            if (!note || !token) throw new Error("This one isn't on this phone any more. Pull down on Home to read it again.");
            const out = await exitSwap(note, address as Address, deps());
            return { hash: out.hash, amount: ofCoin(out.amountWei, token.decimals, token.symbol), symbol: token.symbol };
          })
      : null;
    const payroll: PayrollPort | null = ready
      ? {
          account: address.toLowerCase(),
          book: createPayrollBook(address, payrollKeyStore(address), asyncStorage()),
          runs,
          find: (chainId, symbol) => tokenOn(chainId, symbol),
          // Read from the phone each time: the change of the payment before is among them.
          notes: async () => availableNotes(runs, combineNotes(notes.current, await storeFor(address).list())),
          deps: {
            owner: address,
            engine,
            currentAccount: () => activeAccount.current,
            spend: (runId) => deps(runId),
            // Money coming in is moved between two people's payments: a payday waits for that, it doesn't fail on it.
            lock: async (job) => {
              for (let i = 0; i < 240 && spendRunning(address); i++) await new Promise((r) => setTimeout(r, 500));
              return withSpendLock(address, job);
            },
          },
          refresh,
        }
      : null;
    const planCashOutFn = ready
      ? async (q: { chainId: number; symbol: string; amountWei: bigint; to: string; land?: string; vault?: 'new' | 'old' }) => {
          const { net, token } = tokenOn(q.chainId, q.symbol, q.vault);
          if (q.land) {
            return planCrossChainCashOut({ notes: await usableNotes(), net, token, amountWei: q.amountWei, destination: q.land, recipient: q.to, owner: address, engine });
          }
          return planCashOut({ notes: await usableNotes(), net, token, amountWei: q.amountWei, to: q.to, owner: address, engine });
        }
      : null;
    const cashOutLinkFn = ready
      ? (q: { chainId: number; symbol: string; amountWei: bigint; to: string; vault?: 'new' | 'old' }) => {
          const { net, token } = tokenOn(q.chainId, q.symbol, q.vault);
          return cashOutLink({ notes: allNotes.current, chainId: net.chainId, asset: token.address, decimals: token.decimals, stable: net.stables.includes(token), amountWei: q.amountWei, to: q.to, owner: address });
        }
      : null;
    const cashOut = ready ? (plan: CashOutPlan) => transact(() => executeCashOut(plan, address, deps())) : null;
    const crossed = ready
      ? async (moveId: string, end: CrossingEnd, tx?: string) => {
          const store = storeFor(address);
          const sent = (await store.list()).find((n) => n.id === moveId)?.sent;
          if (sent?.cross && !sent.cross.end) await store.update(moveId, { sent: { ...sent, cross: { ...sent.cross, end, ...(tx ? { tx } : {}) } } });
        }
      : null;
    const movable = ready ? async () => movableGroups(await usableNotes(), MONEY_NETWORKS) : null;
    const moveToNew = ready ? (groups: MoveGroup[], onItem: (item: MoveItem, index: number) => void) => transact(() => moveAll(groups, { ...deps(), owner: address }, onItem)) : null;
    const planClaimFn = ready ? (info: ClaimInfo) => planClaim(info, address, engine) : null;
    // The received payment is kept first, so history shows it and an interrupted claim is finished by the next pass.
    const claim = ready
      ? (plan: SecurePlan) =>
          transact(
            async () => {
              const d = deps();
              await d.store.add([plan.received]).catch(() => 0);
              return executeSecure(plan, d);
            },
          )
      : null;
    const sentLink = ready
      ? async (moveId: string) => {
          if (moveId.startsWith(LINK_MOVE)) {
            const r = otherLinks.current.find((l) => `${LINK_MOVE}${l.id}` === moveId);
            const note = r ? await linkNoteFromCode(r, address, engine) : null;
            return note ? sentLinkState(note) : null;
          }
          const note = allNotes.current.find((n) => n.id === moveId);
          return note ? sentLinkState(note) : null;
        }
      : null;
    const planTakeBackFn = ready ? (link: SentLink) => planTakeBack(link, address, engine) : null;
    const tag = state.receiveTag;
    const makeRequest =
      ready && tag
        ? async (r: { network: string; symbol?: string; amount?: string; note?: string }) => {
            const net = MONEY_NETWORKS.find((n) => n.name === r.network) ?? MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
            const token = net.stables.find((t) => t.symbol === r.symbol) ?? net.stables[0];
            if (!token) throw new Error(`No stablecoin listed on ${net.name}`);
            return makeRequestLink({ to: tag, net, token, amount: r.amount, note: r.note }, engine);
          }
        : null;
    const readRequest = ready ? (text: string) => readRequestLink(text, engine) : null;
    const provePayment = ready
      ? async (moveId: string, p: { verifier: string; expiresAt: number; reveal: boolean; minAmountWei?: bigint }) => {
          const note = allNotes.current.find((n) => n.id === moveId);
          if (!note) throw new Error('This payment is not on this phone.');
          return provePaymentFor(note, p, engine);
        }
      : null;
    const netOf = (chainId: number) => {
      const net = MONEY_NETWORKS.find((n) => n.chainId === chainId);
      if (!net) throw new Error("That network isn't in the app yet");
      return net;
    };
    const swapCoins = ready ? (chainId: number) => swapTokensOn(netOf(chainId), engine) : null;
    const quoteSwap = ready
      ? async (q: { chainId: number; from: string; to: string; amountWei: bigint }) => {
          const from = tokenOn(q.chainId, q.from);
          const to = tokenOn(q.chainId, q.to);
          return quoteSwapOf({ net: from.net, from: from.token, to: to.token, amountWei: q.amountWei }, engine);
        }
      : null;
    const farAsk = (q: FarRequest): FarAsk => ({ ...('solana' in q ? { solana: q.solana } : 'starknet' in q ? { starknet: q.starknet } : tokenOn(q.chainId, q.symbol)), amountWei: q.amountWei, land: q.land, coin: q.coin, name: q.name, ...(q.sale ? { sale: true as const } : {}), ...(q.into ? { into: q.into } : {}) });
    const quoteFarFn = ready ? (q: FarRequest) => quoteFar(farAsk(q), engine) : null;
    const planFarFn = ready
      ? async (q: FarRequest) =>
          planFar(farAsk(q), { notes: await usableNotes(), owner: address, engine })
      : null;
    const farPort: FarPort | null =
      ready && sendAdd
        ? {
            account: address,
            engine,
            notes: async () => availableNotes(runs, await everyNote()),
            store: () => storeFor(address),
            leave: (plan) => transact(() => executeCashOut(plan, address, deps())),
            add: sendAdd,
            swap: (plan) => transact(() => executeSwap(plan, deps())),
          }
        : null;
    const planSwapFn = ready
      ? async (q: { chainId: number; from: string; to: string; amountWei: bigint; quote: SwapQuoteView }) => {
          const from = tokenOn(q.chainId, q.from);
          const to = tokenOn(q.chainId, q.to);
          return planSwap({ notes: await usableNotes(), net: from.net, from: from.token, to: to.token, amountWei: q.amountWei, quote: q.quote, owner: address, engine });
        }
      : null;
    const swap = ready ? (plan: SwapPlan) => transact(() => executeSwap(plan, deps())) : null;
    const proveFundsFn = ready
      ? async (q: { chainId: number; symbol: string; thresholdWei: bigint; verifier: string; expiresAt: number }) => {
          const { net, token } = tokenOn(q.chainId, q.symbol);
          const k = keys.current?.keys;
          // The notes it used are marked here and in the backup, and the balance reads again with the marks on.
          return after(
            proveFundsFor(
              { notes: allNotes.current, net, token, threshold: q.thresholdWei, verifier: q.verifier, expiresAt: q.expiresAt },
              { engine, store: storeFor(address), ...(k ? { backup: (marks: BackupMark[]) => markInBackup(k, marks) } : {}) },
            ),
          );
        }
      : null;
    const quoteNameFn = ready ? (name: string, years: number) => quoteName(name, years, address) : null;
    const planName =
      ready && tag
        ? async (quote: NameQuote) => {
            const identity = registryKey.current;
            if (!identity || identity.tag !== tag || activeAccount.current !== address) throw new Error('Refresh your private address.');
            return planNameClaim({ notes: await usableNotes(), quote, tag: identity.classic, owner: address, engine });
          }
        : null;
    const claimName = ready ? (plan: NamePlan) => transact(() => executeNameClaim(plan, deps())) : null;
    // A wallet backup may already be open when the user chooses their web passkey.
    const noBackup = state.status === 'nobackup';
    const switching = ready && state.backupKey === 'signature' && !state.joined;
    const backUpWithPasskey = noBackup || switching
      ? async (mode: 'create' | 'use', expected?: string) => {
          let epoch = generation.current;
          const check = () => {
            if (activeAccount.current !== address || generation.current !== epoch) throw new Error('Account changed');
          };
          check();
          if (switching && (mode !== 'use' || !expected)) throw new Error('Use an existing passkey');
          const secret = await passkeySecret(mode);
          try {
            check();
            const k = keysFromSecret(secret);
            if (mode === 'use') {
              const backup = await fetchBackup(k.id);
              if (!backup) throw new PasskeyBackupError('No backup found. Choose the recovery passkey you used on gloam.trade.', 'failed');
              const payload = openBackup(k, backup.c);
              if ((switching || expected !== undefined) && !matchesReceiveAddress(payload.receive?.current, expected ?? '')) {
                throw new PasskeyBackupError('That passkey and address don’t match. Your backup is unchanged.', 'failed');
              }
            } else {
              if (!MONEY_SEND_LIVE || keys.current) throw new Error('Backup creation unavailable');
              await startBackup(k);
            }
            await withSpendLock(address, async () => {
              check();
              if (switching || expected !== undefined) {
                // Invalidate unfinished scans before checking this wallet's local records.
                epoch = ++generation.current;
                // A wallet's local records must never be copied to a different backup.
                const local = await storeFor(address).list();
                const payments = await paymentStore(address).list();
                if (local.length || payments.length || receiveOwner.current || securing.current) {
                  throw new PasskeyBackupError('This phone has local payment records. Keep the backups separate and use your passkey on gloam.trade.', 'failed');
                }
              }
              check();
              await passkeyKeys.set(address, secret);
              check();
              generation.current++;
              walletChoices.current = null;
              keys.current = { address, keys: k, source: 'passkey' };
              notes.current = [];
              allNotes.current = []; otherLinks.current = []; walletRows.current = []; boardRows.current = []; scanIds.current = new Set(); boardSeen.current = new Set(); spentSince.current = new Set();
              resetIncoming();
              resetReceived();
              registryKey.current = null;
              nameTried.current = null;
              setName(null);
              setIncoming([]);
              setReceiveFor(null);
              setState({ ...OFF, status: 'opening', history: [] });
              refresh();
            });
          } catch (error) {
            if (switching && activeAccount.current === address) refresh();
            throw error;
          } finally {
            secret.fill(0);
          }
        }
      : null;
    const joinWallet = state.status !== 'off'
      ? async (j: JoinedKeys) => {
          let epoch = generation.current;
          const check = () => {
            if (activeAccount.current !== address || generation.current !== epoch) throw new Error('Account changed');
          };
          await withSpendLock(address, async () => {
            check();
            epoch = ++generation.current;
            if (receiveOwner.current || securing.current) throw new Error('A payment is being secured. Try again in a minute.');
            const payments = await paymentStore(address).list();
            if (payments.some(unfinished)) throw new Error('Finish or cancel the payment in progress first. Open Send to see it.');
            // The older backup this phone opened with the wallet's signature: its notes and receive keys
            // go into the joined wallet, so payments to that address still open here, then it is marked moved.
            const older = keys.current?.address === address && keys.current.source === 'signature' && !keys.current.joined ? keys.current.keys : null;
            if (older && MONEY_SEND_LIVE) await absorbOlderBackup(older, j.keys);
            check();
            // One wallet: what this phone made or opened goes into the wallet it joins, nothing stays behind.
            const local = await storeFor(address).list();
            if (local.length && MONEY_SEND_LIVE) await addNotesToBackup(j.keys, local);
            check();
            await walletKeys.set(address, j);
            check();
            generation.current++;
            walletChoices.current = null;
            keys.current = { address, keys: j.keys, source: j.source === 'passkey' ? 'passkey' : 'signature', joined: true, ...(j.from ? { from: j.from } : {}) };
            notes.current = [];
            allNotes.current = []; otherLinks.current = []; walletRows.current = []; boardRows.current = []; scanIds.current = new Set(); boardSeen.current = new Set(); spentSince.current = new Set();
            resetIncoming();
            resetReceived();
            registryKey.current = null;
            nameTried.current = null;
            setName(null);
            setIncoming([]);
            setReceiveFor(null);
            setState({ ...OFF, status: 'opening', history: [] });
            refresh();
          });
        }
      : null;
    const backUpWithSignature =
      noBackup && MONEY_SEND_LIVE && auth.signMessage
        ? async () => {
            const sig = await auth.signMessage!(recoveryMessageV2(address));
            const choices = signatureChoices(sig);
            const found = await findWalletBackup(choices);
            const k = found?.keys ?? choices[0];
            if (found && isMoved(openBackup(k, found.remote.c))) throw new MovedBackupError();
            else {
              const again = await auth.signMessage!(recoveryMessageV2(address));
              if (signatureChoices(again)[0].id !== k.id) throw new Error('Use a recovery passkey with this wallet.');
              if (activeAccount.current !== address) throw new Error('Account changed');
              await startBackup(k);
            }
            if (activeAccount.current !== address) throw new Error('Account changed');
            keys.current = { address, keys: k, source: 'signature' };
            refresh();
          }
        : null;
    return {
      ...rest,
      autoReceive,
      setAutoReceive: (enabled) => {
        if (MONEY_SEND_LIVE && activeAccount.current === address && (!enabled || ready)) {
          if (!enabled) receiveOwner.current = null;
          setReceiveFor(enabled ? address : null);
        }
      },
      moves,
      track,
      name: name && name.tag === state.receiveTag ? name.name : null,
      depositAddress: auth.address,
      refresh,
      planAdd,
      sendAdd,
      pots,
      planSend: planSendFn,
      planLink: planLinkFn,
      send,
      listPayments,
      resumePayment,
      stopPayment,
      cancelPayment,
      letGoOfAdd,
      bringBack,
      takeOut,
      payroll,
      planCashOut: planCashOutFn,
      cashOutLink: cashOutLinkFn,
      cashOut,
      crossed,
      movable,
      moveToNew,
      openClaim,
      claimState,
      planClaim: planClaimFn,
      claim,
      sentLink,
      planTakeBack: planTakeBackFn,
      makeRequest,
      readRequest,
      provePayment,
      swapCoins,
      quoteSwap,
      planSwap: planSwapFn,
      swap,
      quoteFar: quoteFarFn,
      planFar: planFarFn,
      far: farPort,
      proveFunds: proveFundsFn,
      quoteName: quoteNameFn,
      planName,
      claimName,
      passkeyBackup: passkeyBackupPossible(),
      joinWallet,
      backUpWithPasskey,
      backUpWithSignature,
      filePayees:
        ready && MONEY_SEND_LIVE
          ? async (to: { owner: string; mark: string }, owed: Owed) => {
              const k = keys.current;
              if (!k || k.address.toLowerCase() !== to.owner || markOf(k.keys) !== to.mark) throw new Error('Account changed');
              await filePayees(k.keys, owed);
            }
          : null,
      fileCode:
        ready && MONEY_SEND_LIVE && codesRideIn(state.backupKey)
          ? async (chain: ChainKey, code: OwnedCode) => {
              const k = keys.current;
              if (!k || k.address !== address) throw new Error('Account changed');
              const holds = await fileCode(k.keys, k.source, chain, code);
              if (activeAccount.current === address) setState((s) => (s.status === 'ready' ? { ...s, backupCodes: heldWith(s.backupCodes, chain, { owner: code.owner, secret: holds }) } : s));
              return holds;
            }
          : null,
      syncAccountBook:
        ready && MONEY_SEND_LIVE
          ? async (to: { owner: string; mark: string }, ports: BookPorts) => {
              const its = () => {
                const k = keys.current;
                return k && k.address.toLowerCase() === to.owner && markOf(k.keys) === to.mark ? k.keys : null;
              };
              const mine = its();
              if (!mine) throw new Error('Account changed');
              const at = bookSlot(to.owner);
              await syncBook({ keys: mine, ports, still: () => its() !== null, memory: { get: () => asyncStorage().get(at), set: (v) => asyncStorage().set(at, v) } });
            }
          : null,
    };
  }, [on, autoReceive, state, incoming, track, name, auth.address, auth.signMessage, refresh, sendTx, sponsorTx, storeFor]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * Development only: the flows rendered against a stand-in for the money layer
 * (src/app/dev-flows), for checking how they look. Nothing in it reaches a chain.
 */
export function MoneyPreview({ value, children }: { value: Partial<Money>; children: ReactNode }) {
  return <Ctx.Provider value={{ ...OFF, status: 'ready', preview: true, ...value }}>{children}</Ctx.Provider>;
}

export function useMoney() {
  return useContext(Ctx);
}
