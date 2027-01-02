"use client";

import { CashOutAddresses } from "./CashOutAddresses";
import { evmRecipients, landedDestination, type CashOutDestination } from "@/lib/evmCashOutRecipients";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { formatUnits, isAddress, type Address, type Hex } from "viem";
import { useConfig, useReadContract, useWriteContract } from "wagmi";
import { writeContract as writeContractNow } from "wagmi/actions";
import { amountTextError, amountChars } from "@/lib/amountText";
import { AmountProblem } from "./AmountProblem";
import { shortAddress } from "@/lib/chain";
import { useAppAccount, useAppTxReceipt, useAppWriteContract, useDemo } from "@/lib/demo";
import { knownTokens, nativeTokenFor, shieldTokensFor } from "@/lib/tokens";
import { useLocalShieldNotes } from "@/hooks/useLocalShieldNotes";
import { useWalletState } from "@/hooks/useWalletState";
import { usePoolDeposited } from "@/hooks/usePoolDeposited";
import { useShieldTree } from "@/hooks/useShieldTree";
import { getRhPublicClient, publicClientFor } from "@/lib/rhClient";
import { stageWalletSpend } from "@/lib/stagedWallet";
import { HASH_SCHEME, dropUnsentNote, gasFor, noteNetworkProblem, SHIELD_GAS_LIMIT, TRANSFER_GAS_LIMIT, type LocalNote, assetDecimals, assetLabel, formatAssetAmount, formatAssetAmountExact, formatAssetLabel, formatFeePercent, isNativeAsset, isShieldDeployed, loadLocalNotes, parseAssetAmount, saveLocalNote, SIGNED_OUT_BALANCE_MESSAGE, shieldPoolAbi, updateLocalNote, withdrawFeeOf } from "@/lib/shield";
import { useAssetUsd, usdText } from "@/hooks/useAssetUsd";
import {
  claimNoteId,
  isClaimedNote,
  isSecuredClaim,
  isUnsecuredClaim,
  secureClaim,
} from "@/lib/claimSweep";
import { secureFailureOf, secureFailureReason, secureNextStep } from "@/lib/secureRetry";
import { readDemo } from "@/lib/demoFlag";
import { syncShieldTree } from "@/lib/treeSync";
import { syncVaultState } from "@/lib/vaultState";
import { buildTransferWitness } from "@/lib/proverTransfer";
import { fieldToBytes32, proveTransferInBrowser } from "@/lib/proveClient";
import { proveCashOut } from "@/lib/cashOutProof";
import { SCREEN_BLOCKED_MESSAGE } from "@/lib/screening";
import { screenWallets } from "@/lib/screeningClient";
import { cashOutTargetProblem } from "@/lib/cashOutTarget";
import { noteCommitmentPoseidon, noteNullifierPoseidon } from "@/lib/notePoseidon";
import { fieldToHex, hexToField } from "@/lib/poseidon";
import type { PoseidonMerklePath } from "@/lib/merklePoseidon";
import { randomNoteSeed, type SweepResult } from "@gloamtrade/sdk";

import {
  buildNotePackage,
  decodeNotePackage,
  encodeNotePackage,
  encodeNotePackageEncrypted,
  isEncryptedPackage,
  isPayToTagSealed,
  paymentCodeIn,
} from "@/lib/notePackage";
import {
  getOrCreateReceiveIdentity,
  isPayableReceiveTag,
  isPostQuantumAddress,
  isReceiveTag,
  isShortAddress,
  isValidReceiveTag,
  encryptTicketForTag,
  resolvePayAddress,
  rotateReceiveIdentity,
  shortTag,
  type ReceiveIdentity,
} from "@/lib/receiveTag";
import { useShortAddress } from "@/hooks/useShortAddress";
import { walletChangeIv } from "@/lib/walletNotes";
import {
  loadContacts,
  upsertContact,
  type GloamContact,
} from "@/lib/contacts";
import {
  fetchPaymentMemos,
  isPayMemoLive,
  payMemoAddress,
  payMemoAbi,
  ticketToMemoBytes,
  type ScannedMemo,
} from "@/lib/payMemo";
import { useNetwork } from "./NetworkProvider";
import { getNetwork, isNetworkKey, networkName, type NetworkKey } from "@/lib/networks";
import {
  relayFor,
  relayMemo,
  relayPreferred,
  relayTransfer,
  relayUnshield,
  setRelayPreferred,
  type RelayNetworkStatus,
} from "@/lib/relay/client";
import { relayMaybeSent, sentOrLanded } from "@/lib/relay/landed";
import { gasHighMessage } from "@/lib/relay/gasCeiling";
import { RelayGasNotice } from "./RelayGasNotice";
import { PaymentRequestBanner, RequestPaymentCard } from "./PaymentRequest";
import { queuePartnerJobs, registerLinkSpend, settlePartnerTx, usePartnerLink } from "@/lib/partnerLinkClient";
import { feeAssetOf, linkFee } from "@/lib/partnerFeeMath";
import { coverProblem, feeAlreadyPaid, feeFlowKey, feeLine, payPartnerFee } from "@/lib/partnerFeeClient";
import {
  claimNetworkProblem,
  isWalletRequest,
  readPaymentRequest,
  requestParamsFrom,
  type PaymentRequest,
} from "@/lib/paymentRequest";
import { PAYMENT_NOTE_MAX, cleanPaymentNote } from "@/lib/paymentNote";
import { NoteGlyph, PaymentNoteLine } from "./PaymentNote";
import { SuccessModal } from "./SuccessModal";
import { PayReasonAsk } from "./PayReasonAsk";
import { Select } from "@/components/ui/Select";
import {
  markPrivatePaid,
  readFirstPaySuggestion,
  type FirstPaySuggestion,
} from "@/lib/firstPayment";
import { DevKeysBanner } from "./DevKeysBanner";
import { PaymentTicketShare } from "./PaymentTicketShare";
import { SentLinks } from "./SentLinks";
import { useShownAccount } from "./AccountScope";
import { makeSentLink, paymentNullifier, type SentLink } from "@/lib/sentLinks";
import { phoneReceipt } from "@/lib/phoneGate";
import { removeSentLink, saveSentLink } from "@/lib/sentLinksStore";
import { surelyNotSent, walletErrorForPeople } from "@/lib/walletErrors";
import {
  cancelCashOut,
  dismissReturnedCashOut,
  feeMoved,
  reconcileCashOuts,
  releaseGoneCashOut,
  returnedCashOutNotes,
  scheduleNoteCashOut,
  scheduledCashOutNotes,
  type CashOutWindow,
} from "@/lib/cashOutLater";
import { freshPath, networkOfNote, spendPlanFor, spendWaitMessage, splitNote } from "@/lib/cashOutSplit";
import { useProverWarm } from "@/hooks/useProverWarm";
import { flowShare, provingLine, shortStatus, stepStatus } from "@/lib/progressCopy";
import { CASH_OUT_EMPTY_HELP, readCashOutAmount } from "@/lib/cashOutAmount";
import {
  findCashOutLink,
  linkMessage,
  piecesFee,
  planPieces,
  recentMoneyIn,
  seededRandom,
} from "@/lib/cashOutPlan";
import {
  cancelledPiece,
  keepPiece,
  moveLooseProofs,
  readPrivatePref,
  runPrivateCashOut,
  savePrivatePref,
  schedulePiece,
  unscheduledPieces,
  type PieceProgress,
} from "@/lib/cashOutPrivately";
import {
  CashOutLinkNote,
  PieceLeftover,
  PiecesCard,
  ScheduledCashOuts,
  aboutTime,
  PrivateCashOutToggle,
} from "./PrivateCashOut";
import { CASH_OUT_LINE, PAY_PRIVATE_LINE, cashOutPrivacyWarnings, depositWallets } from "@/lib/cashOutPrivacy";
import { CashOutPercentChips, CashOutWarnings } from "./CashOutPrivacy";
import { PayFieldsSkeleton } from "./VaultSkeletons";
import { FlowProgress, SentCheck } from "./FlowProgress";
import { BalancePicker } from "./BalancePicker";
import { heldBalance, payCardShows, withHeld } from "@/lib/heldBalance";
import { PrivacyCard } from "./PrivacyCard";
import { countLinkClaimed, countLinkCreated, countLinkOpened, countSendAfterClaim } from "@/lib/funnel";
import { codeFromHash } from "@/lib/claimLink";
import { dropClaimLink, keepClaimLink, keptClaimLink, onForgetClaim, onGoToClaim, setClaimWaiting } from "@/lib/claimLinkStore";
import { countPerson } from "@/lib/people";
import { AccountPrompt } from "./AccountPrompt";
import { WalletMenu } from "./WalletMenu";
import { AfterClaimNext } from "./AfterClaimNext";
import { ClaimSafetyLine } from "./ClaimSafetyLine";
import { ClaimHead } from "./ClaimHead";
import { chainLogoSrc } from "@/lib/chainLogo";
import { useClaimStatus } from "@/hooks/useClaimStatus";
import type { ClaimFields, ClaimState } from "@/lib/claimStatus";
import { claimable } from "@/lib/claimStatusCopy";
import { canSwapAfterClaim, takeFirstClaim } from "@/lib/afterClaim";
import { TokenLogo } from "./TokenLogo";
import { AddTokenToWallet } from "./AddTokenToWallet";
import { CrossChainCashOutStatus, CrossChainPicker, CrossChainQuoteCard } from "./CrossChainCashOut";
import {
  cashOutNet,
  crossChainDestinations,
  crossChainProblem,
  requestCrossChainQuote,
  requoteStillFine,
  type CrossChainQuote,
} from "@/lib/cashOutCrossChain";
import { NEAR_CASH_OUT_LINE, NEAR_HIDE_WALLET_LINE } from "@/lib/nearIntents";
import { checkSweep, sweepVerdict, type SweepCheck, type SweepReader } from "@/lib/sweepCheck";
import { EMBEDDED_CONNECTOR_ID, EMBEDDED_WALLETS, SIGN_IN_WORDS } from "@/lib/embeddedWallet";
import { embeddedAvailability, onEmbeddedAvailability } from "@/lib/turnkeyBridge";
import { moveModeFromParam, searchWithMoveMode } from "@/lib/vaultNav";
import { OWN_GLOAM_ADDRESS_NOTE, cashOutHandoff, classifyPayRecipient, isOwnGloamAddress, isWalletRecipient } from "@/lib/payRecipient";
import { ensNormalizeLoaded, loadEnsNormalize, onEnsNormalizeLoaded } from "@/lib/ensNormalize";
import { useEnsAddress } from "@/hooks/useEnsAddress";
import { lookupGloamName, useGloamName } from "@/hooks/useGloamName";
import { GloamNameCard } from "./GloamNameCard";
import { GLOAM_NAMES_ADDRESS, nameStillPays } from "@/lib/gloamNames";
import { BackupStep, useBackupGate } from "./RecoveryPanel";
import { keepStorage } from "@/lib/backupGate";
import { FitText } from "@/components/ui/FitText";
import {
  appMultiPayDeps,
  multiPayDone,
  planPayment,
  runMultiNotePayment,
  startMultiPayRun,
  type MultiPayRun,
} from "@/lib/multiNotePay";
import { MultiNotePlanCard, MultiNoteProgress, multiNoteShortLine } from "./MultiNotePay";
import { SourcesElsewhere, useSourcesElsewhere } from "./PaySources";

/** How securing a claim ended (lib/claimSweep), or "error" when it threw. */
type SweepStatus = SweepResult["status"] | "error";

type Mode = "send" | "cashout" | "receive";

const TRANSFER_CIRCUITS = ["transfer"] as const;
const CASH_OUT_CIRCUITS = ["transfer", "unshield"] as const;

/**
 * A payment code that can never be claimed: claimed already, carrying no value,
 * or not what the vault holds. The tab stops keeping it (lib/claimLinkStore), so
 * a dead code no longer fills the claim box again after a reload.
 */
class DeadCodeError extends Error {}
/** Direct (pay to sticky tag) vs open bearer ticket */
type PayStyle = "direct" | "bearer";

/** A payment's amount for its claim code: two places on screen, every unit in the text it is shared with. */
type ShareAmount = { shown: string; exact: string };

/**
 * Move = direct pay-to-tag + bearer tickets + cash out.
 * Never uses a public 0x as the private path.
 */
/** The older testnet pools carry no cash-out fee; every other network (Base Sepolia too) must report its fee first. */
const TESTNET_CHAIN_IDS = new Set<number>([46630, 42431]);
/** A cash out's price for another chain, asked for as it starts, still counts as fresh for this long, ms. */
const XQUOTE_EARLY_MS = 20_000;
/**
 * A cash out's price for another chain, asked for as the cash out starts (startCashOut). It
 * stands in for the fresh one asked for before the proof only for that same amount and asset,
 * and while young; its failure is handled there, by asking again.
 */
function earlyQuote(gross: bigint, asset: string, ask: () => Promise<CrossChainQuote>) {
  const at = Date.now();
  const quote = ask();
  quote.catch(() => undefined);
  return {
    quote,
    fits: (g: bigint, a: string) => g === gross && a.toLowerCase() === asset.toLowerCase() && Date.now() - at < XQUOTE_EARLY_MS,
  };
}
/** The longest Pay and Cash out show their shape while this device's note store opens, ms. */
const NOTES_WAIT_MS = 2_000;

/** The relay's answer was lost: what shows while the vault's logs are read for it (lib/relay/landed). */
const LOOKING_ON_CHAIN = "No answer yet. Checking if it went out…";
const CASH_OUT_MAYBE_SENT = "The relay may have sent this cash out. Your balance updates once it lands, so check it in a minute before you try again.";

/** No payments listed: one constant, so the wallet-scoped list starts over on the same empty list. */
const NO_INBOX: { memo: ScannedMemo; label: string; ticket: string; note?: string }[] = [];

/** What the Pay box's To field holds. */
type ToKind = "name" | "gloam" | "wallet";

const TO_KINDS = [
  { value: "name" as const, label: "Name" },
  { value: "gloam" as const, label: "Gloam address" },
  { value: "wallet" as const, label: "Wallet or ENS" },
];

const TO_PLACEHOLDER: Record<ToKind, string> = {
  name: "theirname",
  gloam: "gloamr…",
  wallet: "0x… or name.eth",
};

/**
 * The kind the text itself says, else the one picked. Only text that can be
 * nothing else switches it: a gloamr2 or gloamr1 address, "@name", a full 0x address or
 * an ENS name (it has a dot). "0xsam" could be a name, so the pick stands.
 */
function toKindOf(text: string, picked: ToKind): ToKind {
  const t = text.trim();
  if (isReceiveTag(t)) return "gloam";
  if (t.startsWith("@")) return "name";
  if (/^0x[0-9a-fA-F]{40}$/.test(t) || t.includes(".")) return "wallet";
  return picked;
}

/** What to keep for typed text: a name gets its "@" back, anything that says what it is stays as typed. */
function toValue(text: string, picked: ToKind): string {
  const t = text.trim();
  if (!t) return "";
  return toKindOf(t, picked) === "name" && !t.startsWith("@") ? `@${t}` : t;
}

export function MoveView() {
  const shieldLive = isShieldDeployed();
  const poseidonMode = HASH_SCHEME === "poseidon";
  const { address, isConnected, chainId, connector } = useAppAccount();
  /** The signed-in account once its own private account is bound to this page (lib/accountScope): null before, and signed out. */
  const shownAccount = useShownAccount();
  /** `to` is the Gloam wallet connected now (lib/sweepCheck sweepVerdict: its own sponsored deposits look like a sweep). */
  const ownGloamWallet = (to: string | null | undefined) =>
    Boolean(
      to &&
        address &&
        connector?.id === EMBEDDED_CONNECTOR_ID &&
        connector.type === "turnkey" &&
        to.toLowerCase() === address.toLowerCase()
    );
  const { network } = useNetwork();
  const onProduct = chainId === network.chainId;
  const { open, local: allLocal, unlocked: notesUnlocked, refresh: refreshNotes } = useLocalShieldNotes(address);
  // The note store opens a moment after the page does: until then (at most NOTES_WAIT_MS, as a
  // passkey can hold it), the form's shape shows, not "Nothing in your private balance yet".
  const [notesWaitOver, setNotesWaitOver] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setNotesWaitOver(true), NOTES_WAIT_MS);
    return () => window.clearTimeout(t);
  }, []);
  const notesKnown = notesUnlocked || notesWaitOver;
  const wagmiConfig = useConfig();
  const {
    loading: treeLoading,
    error: treeError,
    matchesChain,
    pathForLeaf,
    leafIndexForCommitment,
    refresh: refreshTree,
  } = useShieldTree();

  // A note's tree path. The page's own tree can be missing (a read that failed or is still
  // loading) or behind a note that just landed, so before giving up read the path fresh
  // from the chain, which retries on its own (lib/cashOutSplit freshPath).
  const notePath = async (n: LocalNote, quiet = false): Promise<PoseidonMerklePath | null> => {
    const known = n.leafIndex != null ? await pathForLeaf(n.leafIndex) : null;
    if (known) return known as PoseidonMerklePath;
    if (!quiet) setStatus("Reading your private balance…");
    const fresh = await freshPath(n.commitment, networkOfNote(n) ?? network).catch(() => null);
    if (fresh) void refreshTree();
    return fresh?.path ?? null;
  };

  // ?mode=receive|cashout opens a specific action (e.g. "Cash out" links).
  const searchParams = useSearchParams();
  const [mode, setMode] = useState<Mode>(() => moveModeFromParam(searchParams.get("mode")));
  // the prover's files on hand before the button is pressed: a send and securing a claim
  // prove a transfer; a cash out an unshield, after a transfer that sets part of a note aside
  useProverWarm(network, mode === "cashout" ? CASH_OUT_CIRCUITS : TRANSFER_CIRCUITS, isConnected);
  // Payment request links (lib/paymentRequest, mode=pay) open Send with the
  // recipient, amount and token filled in. Read once; the payer still sends.
  const [firstRequestParams] = useState(() =>
    typeof window === "undefined" ? null : requestParamsFrom(window.location.search, window.location.hash)
  );
  const [request, setRequest] = useState<PaymentRequest | null>(() =>
    firstRequestParams ? readPaymentRequest(firstRequestParams, network.key) : null
  );
  // A partner's link code (p=): their name from their Gloam account, once the server says the code is live.
  const partnerLink = usePartnerLink(request?.partnerCode ?? null);
  const partnerName = partnerLink.name;
  // The first-payment nudge (FirstPaymentCard) opens Send with a small amount
  // in one stablecoin (?suggest=5&suggestAsset=0x…). A request link wins over
  // it. Read once; the URL is cleaned up below so a refresh starts blank.
  const [suggestion] = useState<FirstPaySuggestion | null>(() =>
    request ? null : readFirstPaySuggestion(searchParams, network.chainId)
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Cash out: how much, when, and to which wallet. The amount (lib/cashOutAmount): null until
  // something is typed or picked, which writes the whole balance into the field; "" is no
  // amount, never the whole balance.
  const [cashOutInput, setCashOutInput] = useState<string | null>(null);
  const cashOutInputRef = useRef<HTMLInputElement>(null);
  const [cashOutWhen, setCashOutWhen] = useState<"now" | CashOutWindow>("now");
  const [cashOutDest, setCashOutDest] = useState<"mine" | "other">("mine");
  const [otherTo, setOtherTo] = useState("");
  // The cash-out address's sweep check (lib/sweepCheck), keyed by network, address and token.
  const [sweepResults, setSweepResults] = useState<Record<string, SweepCheck>>({});
  const [sweepOkFor, setSweepOkFor] = useState<string | null>(null);
  const sweepRuns = useRef(new Map<string, Promise<SweepCheck>>());
  /** Where the last cash out went, for the "see it in your wallet" step after it lands. */
  /** Where a cash out sent now went and what landed there (after the fee), for the success dialog. */
  const [cashedOut, setCashedOut] = useState<{ to: Address; asset: Address; amount: bigint } | null>(null);
  // Cash out to another chain (lib/cashOutCrossChain): where it lands (null: this chain, as
  // always), the live price for it, and the order just sent, for its status.
  const [xDestId, setXDestId] = useState<string | null>(null);
  const [xQuote, setXQuote] = useState<CrossChainQuote | null>(null);
  const [xSent, setXSent] = useState<CrossChainQuote | null>(null);
  /** What was just scheduled: one cash out, or a private cash out's pieces (count, from `at` to `until`). Gone on sign out. */
  const [scheduledNotice, setScheduledNotice] = useWalletState<{ at: number; label: string; count?: number; until?: number } | null>(address, null);
  // Cash out privately (lib/cashOutPrivately): a few pieces over time, the
  // default whenever it is offered, unless this browser chose all at once.
  const [privatePref, setPrivatePref] = useState(() => readPrivatePref().on);
  const [planWindow, setPlanWindow] = useState<CashOutWindow>(() => readPrivatePref().window);
  /** Picks the plan's sizes; "Other sizes" draws again. */
  const [planSeed, setPlanSeed] = useState(() => Math.floor(Math.random() * 2 ** 31));
  /** Each piece to its own address (piece 1 goes to "To"; these are pieces 2 to 4). */
  const [perPiece, setPerPiece] = useState(false);
  const [pieceTo, setPieceTo] = useState<string[]>([]);
  /** The pieces' progress while a private cash out is being set up. */
  const [planRun, setPlanRun] = useState<PieceProgress[] | null>(null);
  /** The note a private cash out started from: the form stays on it while the run spends it. */
  const [runNote, setRunNote] = useState<LocalNote | null>(null);
  /**
   * The note a payment or cash out started from. The form stays on it until the result closes,
   * even once the balance list drops it (lib/heldBalance), so it never falls back to the empty state.
   */
  const [flowNote, setFlowNote] = useState<LocalNote | null>(null);
  /** The piece being scheduled again from its notice. */
  const [leftoverBusy, setLeftoverBusy] = useState<string | null>(null);
  const [sendAmount, setSendAmount] = useState(
    () => request?.amount ?? suggestion?.amount ?? ""
  );
  const sendAmountRef = useRef<HTMLInputElement>(null);
  // Private note that travels inside the payment (lib/paymentNote). A request's
  // note comes along by default; the payer can change or remove it.
  const [payNote, setPayNote] = useState(() => request?.note ?? "");
  const [noteOpen, setNoteOpen] = useState(() => Boolean(request?.note));
  /** The note the last payment carried, for the success message. */
  const [sentNote, setSentNote] = useState<string | null>(null);
  /** What a direct private payment was and who it went to, for the success dialog ("25 USDG to @duke"). */
  const [sentTo, setSentTo] = useState<{ amount: string; to: string } | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shareBlob, setShareBlob] = useState<string | null>(null);
  /** The claim code the sender has copied, downloaded or shared, so the success dialog can let go. */
  const [savedCode, setSavedCode] = useState<string | null>(null);
  const [shareAmountLabel, setShareAmountLabel] = useState<ShareAmount | null>(null);
  const [sendPassphrase, setSendPassphrase] = useState("");
  const [importText, setImportText] = useState("");
  const [importPassphrase, setImportPassphrase] = useState("");
  // A claim's or a secure's result names its amount: it goes on sign out or a switch of account.
  const [importOk, setImportOk] = useWalletState<{
    text: string;
    note?: string;
    /** A claim just secured: what it can do next (AfterClaimNext), full the first time in this browser. */
    next?: { id: string; full: boolean; amount: string; asset: Address };
    tone?: "warn" | "danger";
    /** A claim this says is not secured yet: the message changes once it is (secured with no one asking). */
    pending?: { id: string; label: string; asset?: Address; why?: string };
  } | null>(address, null);
  /** A payment that just became yours (claimed and secured): the "You received" dialog. */
  const [received, setReceived] = useState<{ amount: string; asset: Address; note?: string } | null>(null);
  /** The claimed payment being secured right now (lib/claimSweep). */
  const [securingId, setSecuringId] = useState<string | null>(null);
  const [showSuccess, setShowSuccess] = useState(false);
  const [successTitle, setSuccessTitle] = useState("Done");
  const [busy, setBusy] = useState(false);
  /** A cash out's checks (screening, the live fee) run before busy is set: one click at a time. */
  const cashOutGate = useRef(false);
  const [cashOutChecking, setCashOutChecking] = useState(false);
  /** Opening a claim code (PBKDF2, spent check, tree sync) before it is saved: one at a time. */
  const claimGate = useRef(false);
  /** Before a claim first lands in this browser: the backup step shows in place of the button (lib/backupGate). */
  const backupGate = useBackupGate();
  const [claimBackupAsk, setClaimBackupAsk] = useState(false);
  const [claimOpening, setClaimOpening] = useState(false);
  /** The newest inbox scan: Check now waits for it, and an older one never ends its spinner. */
  const scanRun = useRef(0);
  const [scanning, setScanning] = useState(false);
  const [claimPreview, setClaimPreview] = useState<{ text: string; note?: string } | null>(null);
  /**
   * A claim link opened this page: Receive is only that payment, its amount and one
   * button, until it is claimed or the person asks for the rest. `linkPack` is what
   * the link holds once read, kept through the claim, which empties the box first.
   */
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkPack, setLinkPack] = useState<(ClaimFields & { note?: string }) | null>(null);
  const [payStyle, setPayStyle] = useState<PayStyle>("direct");
  const [recipientTag, setRecipientTag] = useState(() => request?.to ?? "");
  // ENS normalization loads on the first text shaped like a name (lib/ensNormalize): the To
  // field is read again once it is there.
  const ensReady = useSyncExternalStore(onEnsNormalizeLoaded, () => ensNormalizeLoaded() !== null, () => false);
  // A 0x address or an ENS name in the To field is not paid with a note: Pay offers
  // Cash out to that wallet instead (lib/payRecipient). The name is looked up on Ethereum mainnet,
  // for the address it sets for this network (useEnsAddress).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- read again once ENS normalization has loaded (ensReady)
  const payRecipient = useMemo(() => classifyPayRecipient(recipientTag), [recipientTag, ensReady]);
  /**
   * What the To box holds, picked in its dropdown: a Gloam name (typed without "@"),
   * a Gloam address, or a wallet (0x or ENS). Pasting a Gloam (gloamr) or 0x address, or an
   * ENS name, switches it by itself; plain text follows the pick. A name is kept as
   * "@name" underneath, so everything downstream reads it the same way.
   */
  const [pickedToKind, setPickedToKind] = useState<ToKind>(GLOAM_NAMES_ADDRESS ? "name" : "gloam");
  const toKind = toKindOf(recipientTag, pickedToKind);
  const shownTo = toKind === "name" ? recipientTag.replace(/^@/, "") : recipientTag;
  const ensLookup = useEnsAddress(
    payStyle === "direct" && payRecipient.kind === "ens" ? payRecipient.name : null,
    network.chainId
  );
  const payWalletTo: Address | null =
    payStyle !== "direct"
      ? null
      : payRecipient.kind === "address"
        ? payRecipient.address
        : payRecipient.kind === "ens" && ensLookup.status === "found"
          ? ensLookup.address
          : null;
  const payToWallet = payStyle === "direct" && (isWalletRecipient(payRecipient) || payRecipient.kind === "badAddress");
  // "@duke" pays the Gloam address the name points at, read from the registry on Robinhood Chain (lib/gloamNames).
  const [nameRefresh, setNameRefresh] = useState(0);
  const nameLookup = useGloamName(
    payStyle === "direct" && payRecipient.kind === "name" ? payRecipient.name : null,
    nameRefresh
  );
  /** The Gloam address a direct payment is sealed to: the one typed, or the one the name points at. */
  const payTag =
    payRecipient.kind === "name" ? (nameLookup.status === "found" ? nameLookup.record.tag : "") : recipientTag.trim();
  // The signed-in account's own Gloam address: gone on sign out (Duke, 22 Nov 2026: Receive still
  // showed his address and QR after Sign out), and another sign-in reads its own.
  const [myIdentity, setMyIdentity] = useWalletState<ReceiveIdentity | null>(shownAccount, null);
  /** To is the signed-in account's own Gloam address (typed, or behind an @name): still sent, with a note on why it helps. */
  const payingSelf = payStyle === "direct" && !payToWallet && isPayableReceiveTag(payTag) && isOwnGloamAddress(payTag, myIdentity?.tag);
  /** The address Receive shows and shares: its short form once written on Base (NEXT_PUBLIC_SHORT_ADDRESSES), else the full one. */
  const myShortTag = useShortAddress(myIdentity?.tag);
  const [tagCopied, setTagCopied] = useState(false);
  const [tagShownFull, setTagShownFull] = useState(false);
  const [shareLocked, setShareLocked] = useState(false);
  // Payments to this browser's Gloam address, with their amounts: read and listed
  // only while a wallet is connected, and gone on sign out or a switch of account.
  const [inbox, setInbox] = useWalletState<
    { memo: ScannedMemo; label: string; ticket: string; note?: string }[]
  >(address, NO_INBOX);
  const [inboxStatus, setInboxStatus] = useWalletState<string | null>(address, null);
  const [memoPosted, setMemoPosted] = useState(false);
  /** A claim code nobody else will get (no heads-up reached a Gloam address): the sender must keep it. */
  const mustSaveCode = Boolean(shareBlob) && !memoPosted;

  // leaving with an unsaved claim code loses the money in it
  useEffect(() => {
    if (!mustSaveCode || savedCode === shareBlob) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [mustSaveCode, savedCode, shareBlob]);
  // Setting up a private cash out: leaving now stops it after the piece in hand
  // (nothing is lost, but the rest is not scheduled), so ask first.
  const planRunning = planRun != null;
  useEffect(() => {
    if (!planRunning) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [planRunning]);
  const [contacts, setContacts] = useState<GloamContact[]>([]);
  /** Relay: submit proven actions from the Gloam relay so the wallet never shows. */
  const [relayAvailable, setRelayAvailable] = useState(false);
  const [relayOn, setRelayOn] = useState(false);
  /** The relay status has loaded for this network; until then nothing is sent, so a quick click can't go out from the wallet. */
  const [relayChecked, setRelayChecked] = useState(false);
  /** The relay's status on this chain, for its gas ceiling (Ethereum): over it, relayed sends wait. */
  const [relayStatus, setRelayStatus] = useState<RelayNetworkStatus | null>(null);
  const gasHigh = Boolean(relayStatus?.gasHigh);
  const [relayHash, setRelayHash] = useState<Hex | undefined>(undefined);
  /**
   * What the payment or cash out in flight moves ("25.00 USDC"), for the button's "Sent" once the
   * relay or the network has its transaction (txHash below). Never shown before that.
   */
  const [sentLabel, setSentLabel] = useState<string | null>(null);
  /**
   * A payment from more than one balance (lib/multiNotePay): its parts and how each went. It
   * stands in for Pay's review and button until it is closed, so a second tap can't send it again.
   */
  const [multiRun, setMultiRun] = useState<MultiPayRun | null>(null);
  const [multiRunning, setMultiRunning] = useState(false);

  // Drop the nudge's suggestion from the URL once read (it is already in the
  // form), so a refresh or a tab switch does not fill it in again.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("suggest") && !url.searchParams.has("suggestAsset")) return;
    url.searchParams.delete("suggest");
    url.searchParams.delete("suggestAsset");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, []);

  const {
    writeContract,
    data: hash,
    isPending,
    error: writeError,
    reset,
  } = useAppWriteContract();
  // Securing a claim waits on its own transaction, apart from the flow above.
  const { writeContractAsync } = useWriteContract();

  const txHash = relayHash ?? hash;
  const { data: receipt, isLoading: confirming, isSuccess, isError: receiptLost } = useAppTxReceipt({
    hash: txHash,
    chainId: network.chainId,
  });

  // Claim links: /app/vault?tab=move&net=tempo#claim=<code>. The code lives in
  // the URL fragment (never sent to a server) and is cleared once read. It is
  // read the way /claim reads it (lib/claimLink), so a link cut mid-escape is
  // ignored instead of throwing, and read again when another claim link is
  // opened in this tab, which only changes the fragment. This tab keeps it
  // until it is claimed (lib/claimLinkStore), so a reload while the person
  // signs in brings it back (below).
  const { setNetworkKey, networkKey } = useNetwork();
  // Opened from a claim link (or brought back after a reload): go straight to the
  // claim, not the address above it. Its own effect, so the network switch a link
  // makes, which runs the effect below again, can't cancel it: it did for every
  // link on a network other than the saved one, so a phone landed far above the claim.
  const [claimScroll, setClaimScroll] = useState(0);
  // A claim link was read from the address bar on this visit: nothing kept is put back over it.
  const claimFromLink = useRef(false);
  useEffect(() => {
    if (!claimScroll) return;
    const t = window.setTimeout(() => {
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const el = document.getElementById("claim-payment");
      // on its own at the top of the page (linkOpen) it is already in view: nothing jumps
      const top = el?.getBoundingClientRect().top ?? -1;
      if (top >= 0 && top < window.innerHeight / 3) return;
      el?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
    }, 400);
    return () => window.clearTimeout(t);
  }, [claimScroll]);
  useEffect(() => {
    let t = 0;
    const openClaim = () => {
      const code = codeFromHash(window.location.hash);
      if (!code) return;
      const net = new URLSearchParams(window.location.search).get("net");
      window.clearTimeout(t);
      t = window.setTimeout(() => {
        claimFromLink.current = true;
        window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
        if (isNetworkKey(net) && net !== networkKey) setNetworkKey(net);
        countLinkOpened(code, net);
        keepClaimLink(code, isNetworkKey(net) ? net : null);
        setMode("receive");
        setLinkPack(null);
        setLinkOpen(true);
        setImportText(code);
        setClaimScroll((n) => n + 1);
      }, 0);
    };
    openClaim();
    window.addEventListener("hashchange", openClaim);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("hashchange", openClaim);
    };
  }, [networkKey, setNetworkKey]);

  // A claim link this tab opened and hasn't claimed yet, back after a reload
  // (lib/claimLinkStore): signing in with an email sends the person to their
  // mail app for the code, and a phone can reload the tab meanwhile. Once per
  // visit, only on Receive, and never over a link in the address bar or
  // something already in the box.
  const restoredClaim = useRef(false);
  const importTextNow = useRef(importText);
  useEffect(() => {
    importTextNow.current = importText;
  }, [importText]);
  useEffect(() => {
    if (restoredClaim.current) return;
    const t = window.setTimeout(() => {
      if (restoredClaim.current) return;
      restoredClaim.current = true;
      if (claimFromLink.current || codeFromHash(window.location.hash)) return;
      if (moveModeFromParam(new URLSearchParams(window.location.search).get("mode")) !== "receive") return;
      if (importTextNow.current.trim()) return;
      const kept = keptClaimLink();
      if (!kept) return;
      // it fills the box: only now move to its network
      if (kept.on && kept.on !== networkKey) setNetworkKey(kept.on);
      setLinkOpen(true);
      setImportText(kept.code);
      setClaimScroll((n) => n + 1);
    }, 0);
    return () => window.clearTimeout(t);
  }, [networkKey, setNetworkKey]);

  // Signed out or disconnected on purpose (WalletMenu, Settings): the claim box
  // empties with the tab's kept link, so the next person here never sees it.
  useEffect(
    () =>
      onForgetClaim(() => {
        setImportText("");
        setImportPassphrase("");
        setClaimPreview(null);
        setImportOk(null);
        setLinkOpen(false);
        setLinkPack(null);
      }),
    [setImportOk]
  );

  // While a payment waits in the claim box, the new-wallet sheet (EmbeddedWalletFlow)
  // offers to go back to it instead of Add funds, and its button lands here.
  const claimInBox = mode === "receive" && importText.trim().length > 0;
  useEffect(() => {
    setClaimWaiting(claimInBox);
  }, [claimInBox]);
  useEffect(() => () => setClaimWaiting(false), []);
  useEffect(
    () =>
      onGoToClaim(() => {
        // after the sheet has closed and handed focus back
        window.setTimeout(() => {
          const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          document.getElementById("claim-payment")?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
          document.getElementById("claim-submit")?.focus({ preventScroll: true });
        }, 60);
      }),
    []
  );

  // A request that changes under a request already shown: the page that opened this tab can
  // change its fragment without a reload, after the payer read it (30 November sweep). The
  // new one is shown, and Send waits for one deliberate tap on it first.
  const [requestChangedFlag, setRequestChanged] = useState(false);
  const requestChanged = requestChangedFlag && Boolean(request);
  const shownRequest = useRef<PaymentRequest | null>(request);
  useEffect(() => {
    shownRequest.current = request;
  }, [request]);
  // A request link naming an ENS name, read before ENS normalization had loaded, is read
  // again once it has: the name in its normalized form, or left out with its reason, as it
  // always was. Only while that first request is still the one shown.
  const firstRequest = useRef(request);
  useEffect(() => {
    const first = firstRequest.current;
    if (!first || first.toKind !== "ens" || !firstRequestParams || ensNormalizeLoaded()) return;
    let live = true;
    void loadEnsNormalize()
      .then(() => {
        if (!live || shownRequest.current !== first) return;
        const again = readPaymentRequest(firstRequestParams, network.key);
        if (!again || (again.to === first.to && again.toKind === first.toKind && again.problems.join("\n") === first.problems.join("\n"))) return;
        setRequest(again);
        setRecipientTag((tag) => (tag === first.to ? (again.to ?? "") : tag));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // the first request only, once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A request link opened in a tab that already shows Pay only changes the
  // fragment, so pick it up here too.
  useEffect(() => {
    const onHash = () => {
      const r = readPaymentRequest(
        requestParamsFrom(window.location.search, window.location.hash),
        networkKey
      );
      if (!r) return;
      const before = shownRequest.current;
      if (
        before &&
        (before.to !== r.to || before.amount !== r.amount || before.asset?.address.toLowerCase() !== r.asset?.address.toLowerCase() || before.network !== r.network || before.note !== r.note)
      ) {
        setRequestChanged(true);
      }
      requestSwitched.current = false;
      setRequest(r);
      setMode("send");
      setSelectedId(null);
      setRecipientTag(r.to ?? "");
      // a request names who to pay: never turn it into a claim link the tab had chosen before
      if (r.to) {
        setPayStyle("direct");
        setSendPassphrase("");
      }
      setSendAmount(r.amount ?? "");
      setPayNote(r.note ?? "");
      setNoteOpen(Boolean(r.note));
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [networkKey]);

  // Analytics: a request link was opened. Its shape only, never who, how much or the note.
  const trackedRequest = useRef<PaymentRequest | null>(null);
  useEffect(() => {
    if (!request || trackedRequest.current === request) return;
    trackedRequest.current = request;
    const chainId = getNetwork(request.network ?? networkKey).chainId;
    void import("@/lib/track").then(({ track }) => {
      track("payment_request_opened", {
        hasAmount: Boolean(request.amount),
        hasNote: Boolean(request.note),
        chainId,
      });
    });
  }, [request, networkKey]);

  // A request names its network: move there once so the right balance shows.
  // After that the banner offers the switch instead of forcing it again.
  const requestSwitched = useRef(false);
  useEffect(() => {
    const want = request?.network;
    if (!want || want === networkKey || requestSwitched.current) return;
    const t = window.setTimeout(() => {
      requestSwitched.current = true;
      setNetworkKey(want);
    }, 0);
    return () => window.clearTimeout(t);
  }, [request, networkKey, setNetworkKey]);

  useEffect(() => {
    let live = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- each network's relay is checked anew; the button waits until the answer comes back
    setRelayChecked(false);
    void relayFor(network.chainId).then((r) => {
      if (!live) return;
      const ok = Boolean(r?.enabled);
      setRelayStatus(r);
      setRelayAvailable(ok);
      setRelayOn(ok && relayPreferred());
      setRelayChecked(true);
    });
    return () => {
      live = false;
    };
  }, [network.chainId]);

  const handledHash = useRef<string | null>(null);
  const pendingAction = useRef<"send" | "cashout" | "memo" | null>(null);
  /** The change note and Sent link saved just before a send went out. */
  const keptBeforeSend = useRef<{ changeId: string | null; linkId: string | null } | null>(null);
  /** Drops what was kept ahead of a send that surely never went out. */
  const forgetUnsent = () => {
    const kept = keptBeforeSend.current;
    if (!kept) return;
    if (kept.changeId) dropUnsentNote(kept.changeId);
    if (kept.linkId) void removeSentLink(kept.linkId).catch(() => undefined);
    keptBeforeSend.current = null;
  };
  const destination = useRef<CashOutDestination | null>(null);
  const spentNoteId = useRef<string | null>(null);
  /** Change only, never store the payment note on the sender */
  const pendingChange = useRef<LocalNote | null>(null);
  const pendingShare = useRef<{ blob: string; amountLabel: ShareAmount } | null>(
    null
  );
  /**
   * The payment or cash out in flight came from a partner's link: its spend was
   * registered under the link's code before it was sent (by the app, or by the
   * relay with the code it was handed), and it is asked to be counted once it
   * lands (lib/partnerLinkClient). Never waited on.
   */
  const partnerSend = useRef<{ chainId: number } | null>(null);
  /** Analytics for the payment in flight: sent on a request, carrying a note. */
  const payTrack = useRef<{ chainId: number; request: boolean; note: boolean } | null>(null);
  /** The payment's code for Sent links, saved once the payment lands. */
  const phoneCash = useRef<{owner:string|undefined;chainId:number;asset:string;amountWei:string} | null>(null);
  const phoneSender = useRef<string | undefined>(undefined);
  const pendingLink = useRef<SentLink | null>(null);
  /** The saved Sent links record, dropped again if their heads-up posts. */
  const savedLinkId = useRef<string | null>(null);
  /** The payment in flight is a claim link (counted once it lands, lib/funnel). */
  const pendingClaimLink = useRef(false);
  /**
   * After direct pay: post encrypted ticket on-chain (GloamPayMemo). `relay` is
   * the choice made at send time, so turning Hide my wallet off mid-send can't
   * post the heads-up from the wallet that the payment was hidden from.
   */
  const pendingMemo = useRef<{
    paymentCommitment: Hex;
    ticket: string;
    /** The payment went out through the relay: its heads-up must too, never from the wallet. */
    relay: boolean;
    /** The relay was up at send time: a wallet payment's heads-up goes through it first, with no second prompt. */
    relayFirst: boolean;
  } | null>(null);

  // Confirm path: transfer → optional on-chain memo → share UI
  useEffect(() => {
    if (!isSuccess || !txHash) return;
    if (handledHash.current === txHash) return;
    handledHash.current = txHash;

    void (async () => {
      // Memo post finished
      if (pendingAction.current === "memo") {
        pendingAction.current = null;
        pendingMemo.current = null;
        // They got the heads-up, so the payment shows up on their side: no Sent links row needed.
        if (savedLinkId.current) {
          void removeSentLink(savedLinkId.current).catch(() => undefined);
          savedLinkId.current = null;
        }
        setMemoPosted(true);
        if (pendingShare.current) {
          setShareBlob(pendingShare.current.blob);
          setShareAmountLabel(pendingShare.current.amountLabel);
          pendingShare.current = null;
        }
        setSuccessTitle("Paid privately");
        void import("@/lib/track").then(({ track }) => {
          track("private_pay_success");
        });
        void import("@/lib/onboarding").then(({ markOnboardingStep }) => {
          markOnboardingStep("move");
          markOnboardingStep("shield");
        });
        setShowSuccess(true);
        setBusy(false);
        setStatus(null);
        return;
      }

      if (pendingAction.current === "send") {
        // The payment itself has landed (a heads-up, if any, is a second
        // step). Retires the first-payment nudge on this device.
        markPrivatePaid(network.chainId);
        // claim-link counts: a link made, or a claimer's first own payment (lib/funnel)
        if (pendingClaimLink.current) countLinkCreated();
        pendingClaimLink.current = false;
        countSendAfterClaim();
        // someone using Gloam (lib/people): sent later with the day's other actions, never with the payment
        countPerson("send", address, network.testnet);
        if (payTrack.current?.request) countPerson("request", address, network.testnet);
        // The payment landed: keep its code under Sent links, encrypted in this
        // browser, so a lost code is not lost money (removed again if a heads-up posts).
        const link = pendingLink.current;
        pendingLink.current = null;
        pendingClaimLink.current = false;
        if (link) {
          phoneReceipt(phoneSender.current,{id:link.id,chainId:link.chainId,asset:link.asset,amountWei:link.amountWei,createdAt:link.createdAt,kind:"Sent"});
          savedLinkId.current = link.id;
          void saveSentLink(link).catch(() => undefined);
        }
      }

      const dest = destination.current;
      destination.current = null;
      if (pendingAction.current === "cashout" && dest && dest.owner === address && dest.chainId === network.chainId) {
        // Optional history must never interrupt settlement or trigger a retry.
        void (async () => {
          if (landedDestination(dest, receipt)) {
            await evmRecipients(dest.owner, dest.chainId)?.save({ id: txHash, to: dest.to, createdAt: Date.now() });
          }
        })().catch(() => {});
      }
      if (pendingAction.current === "cashout" && phoneCash.current) {
        const {owner,...row} = phoneCash.current;
        phoneCash.current = null;
        phoneReceipt(owner,{...row,id:txHash,createdAt:Date.now(),kind:"Cash out"});
      }
      if (pendingAction.current === "cashout") countPerson("cashout", address, network.testnet);

      // From a partner's link: the server checks this transaction on chain and counts it to the link it was registered under.
      if ((pendingAction.current === "send" || pendingAction.current === "cashout") && partnerSend.current) {
        const ps = partnerSend.current;
        partnerSend.current = null;
        settlePartnerTx({ chainId: ps.chainId, txHash });
      }

      if (pendingAction.current === "send" && payTrack.current) {
        const t = payTrack.current;
        payTrack.current = null;
        void import("@/lib/track").then(({ track }) => {
          if (t.request) track("payment_request_paid", { chainId: t.chainId });
          if (t.note) track("private_note_added", { chainId: t.chainId });
        });
      }

      if (spentNoteId.current) {
        // our own spend: provable even if the sync saw it first (claimSweep markSpentNote)
        updateLocalNote(spentNoteId.current, { status: "recovered", movedBack: false });
        spentNoteId.current = null;
      }

      // The change counts as soon as the payment landed. Its leaf index (read from the
      // chain tree, safe if others inserted mid-flight) is only needed to spend it, and a
      // spend reads the tree when it is missing: looked up after the payment shows as
      // done, not before.
      if (pendingChange.current) {
        const change: LocalNote = { ...pendingChange.current, txHash };
        pendingChange.current = null;
        const saved = saveLocalNote(change);
        // the change note's own network, even if the page switched while the send landed
        const changeNet = networkOfNote(change);
        if (changeNet) {
          void Promise.all([saved, syncShieldTree(publicClientFor(changeNet), changeNet)])
            .then(([, tree]) => {
              const idx = tree?.indexByCommitment.get(change.commitment.toLowerCase());
              if (idx != null) return updateLocalNote(change.id, { leafIndex: idx }).then(refreshNotes);
            })
            .catch(() => {
              /* leafIndex optional, path resolved on next sync */
            });
        }
      }

      refreshNotes();
      void refreshTree();

      // Direct pay + memo board live → second tx posts ciphertext on-chain
      if (
        pendingMemo.current &&
        isPayMemoLive() &&
        payMemoAddress() &&
        pendingAction.current === "send"
      ) {
        const m = pendingMemo.current;
        setStatus("Letting them know privately…");
        pendingAction.current = "memo";
        handledHash.current = null;
        if (m.relay || m.relayFirst) {
          try {
            const h = await relayMemo({
              chainId: network.chainId,
              paymentCommitment: m.paymentCommitment,
              memo: ticketToMemoBytes(m.ticket),
            });
            setRelayHash(h);
            return;
          } catch (e) {
            // A payment sent from the wallet already shows the wallet, so its heads-up can still go
            // from there: the one wallet prompt below. A hidden payment's never does.
            if (!m.relay) {
              writeContract({
                address: payMemoAddress()!,
                abi: payMemoAbi,
                functionName: "postMemo",
                args: [m.paymentCommitment, ticketToMemoBytes(m.ticket)],
                chainId: network.chainId,
              });
              return;
            }
            // Payment already landed; only the heads-up failed. Fall back to the link.
            pendingAction.current = null;
            pendingMemo.current = null;
            if (pendingShare.current) {
              setShareBlob(pendingShare.current.blob);
              setShareAmountLabel(pendingShare.current.amountLabel);
              pendingShare.current = null;
            }
            setError(
              `Payment sent. We could not send their heads-up (${e instanceof Error ? e.message : "relay error"}), so share the claim code below instead.`
            );
            setShowSuccess(true);
            setBusy(false);
            setStatus(null);
          }
          return;
        }
        writeContract({
          address: payMemoAddress()!,
          abi: payMemoAbi,
          functionName: "postMemo",
          args: [m.paymentCommitment, ticketToMemoBytes(m.ticket)],
          chainId: network.chainId,
        });
        return;
      }

      pendingMemo.current = null;
      if (pendingShare.current) {
        setShareBlob(pendingShare.current.blob);
        setShareAmountLabel(pendingShare.current.amountLabel);
        pendingShare.current = null;
      }

      setShowSuccess(true);
      setBusy(false);
      setStatus(null);
    })();
  }, [isSuccess, txHash, receipt, network.chainId, network.testnet, address, refreshNotes, refreshTree, writeContract]);

  // Wallet reject / tx fail: drop ephemeral payment secrets
  useEffect(() => {
    if (!writeError) return;
    // Drop what was kept ahead of the send only when the wallet surely never
    // sent it. A timeout or lost reply may come after it did: then the change
    // and the code stay saved and settle once the chain shows them.
    if (pendingAction.current === "send" && surelyNotSent(writeError)) forgetUnsent();
    keptBeforeSend.current = null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the wallet refused or the write failed: stop the spinner and clear what was kept for that send
    setBusy(false);
    setStatus(null);
    // Only their heads-up failed: the payment already landed, so its code
    // stays on screen (it is under Sent links too) instead of being dropped.
    const landed = pendingAction.current === "memo" ? pendingShare.current : null;
    pendingChange.current = null;
    pendingShare.current = null;
    pendingMemo.current = null;
    pendingLink.current = null;
    pendingClaimLink.current = false;
    destination.current = null;
    spentNoteId.current = null;
    payTrack.current = null;
    // the wallet refused or the write failed: a memo's failure comes after the payment was reported
    partnerSend.current = null;
    setShareBlob(landed?.blob ?? null);
    if (landed) {
      setShareAmountLabel(landed.amountLabel);
      setError(
        "Payment sent, but their heads-up was not. Share the claim code below with them instead. It is also kept under Sent links."
      );
    }
  }, [writeError]);

  // The receipt wait gave up (a busy network). The payment may still land: what
  // it creates is already saved and settles on its own, so stop and say so.
  useEffect(() => {
    if (!receiptLost || !txHash || !busy) return;
    const action = pendingAction.current;
    keptBeforeSend.current = null;
    // it may still land: the report waits for the chain, and counts nothing if it never does
    const ps = partnerSend.current;
    partnerSend.current = null;
    if (ps && (action === "send" || action === "cashout")) settlePartnerTx({ chainId: ps.chainId, txHash });
    pendingChange.current = null;
    pendingShare.current = null;
    pendingMemo.current = null;
    pendingLink.current = null;
    pendingClaimLink.current = false;
    destination.current = null;
    spentNoteId.current = null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the receipt wait gave up on a busy network: stop the spinner and say the payment may still land
    setBusy(false);
    setStatus(null);
    setSentLabel(null);
    const slow =
      action === "cashout"
        ? "Your cash out was sent, but the network is slow to confirm it. Your balance updates once it lands. Check it with the link below."
        : "Your payment was sent, but the network is slow to confirm it. Your change and the payment's code are saved in this browser and show up once it lands.";
    setError(slow);
    // The wait also gives up when the transaction reverted (wagmi throws on a reverted
    // receipt): read it once more and then say plainly that nothing moved (as ShieldView does).
    void publicClientFor(network)
      .getTransactionReceipt({ hash: txHash })
      .then(
        (r) => {
          if (r.status !== "reverted") return;
          const failed =
            action === "cashout"
              ? "The cash out didn't go through on chain, so nothing left your private balance. Try again."
              : "The payment didn't go through on chain, so nothing left your private balance. Try again.";
          setError((cur) => (cur === slow ? failed : cur));
        },
        () => undefined
      );
    const t = window.setTimeout(() => refreshNotes(), 15_000);
    return () => window.clearTimeout(t);
  }, [receiptLost, txHash, busy, refreshNotes, network]);

  // Resolve leafIndex from tree when import left it missing
  const notes = useMemo(() => {
    return open
      .filter(
        (n) =>
          n.bound &&
          n.secret &&
          n.secret !== "0x" &&
          (!poseidonMode || n.scheme === "poseidon" || !n.scheme)
      )
      .map((n) => {
        if (n.leafIndex != null) return n;
        const idx = leafIndexForCommitment(n.commitment);
        return idx != null ? { ...n, leafIndex: idx } : n;
      })
      .filter((n) => n.leafIndex != null);
  }, [open, poseidonMode, leafIndexForCommitment]);

  // Claimed payments the payer could still spend back (lib/claimSweep).
  const unsecured = useMemo(() => open.filter(isUnsecuredClaim), [open]);
  // A claim the message says is not secured yet, secured since with no one asking
  // (lib/claimSweep secureClaimsInBackground): the message says so instead.
  const importShown = useMemo(() => {
    const p = importOk?.pending;
    if (!importOk || !p || !allLocal.some((n) => n.id === p.id && n.secured)) return importOk;
    return {
      text: `Secured ${p.label}. Only you can spend it now, and the person who sent it can no longer take it back.`,
      note: importOk.note,
      tone: undefined,
    };
  }, [importOk, allLocal]);
  // Secured since with no one asking (the relay came back): that is when it became theirs, so say so then.
  const securedLater = importOk?.pending && importShown !== importOk ? importOk.pending : null;
  const celebrated = useRef<string | null>(null);
  useEffect(() => {
    if (!securedLater?.asset || celebrated.current === securedLater.id) return;
    celebrated.current = securedLater.id;
    setReceived({ amount: securedLater.label, asset: securedLater.asset, note: importOk?.note });
  }, [securedLater, importOk?.note]);
  // The last try's reason, said in the one card that offers to finish (not a second message under it).
  const finishWhy =
    importShown?.pending?.why && unsecured.some((n) => n.id === importShown.pending!.id) ? importShown.pending.why : null;

  // For a request, default to a balance in the requested token: the smallest
  // one that covers the amount, else the largest. A manual pick still wins.
  const requestNoteId = useMemo(() => {
    const asset = request?.asset;
    if (!asset) return null;
    const same = notes.filter(
      (n) => n.asset.toLowerCase() === asset.address.toLowerCase()
    );
    if (!same.length) return null;
    const need = request.amount ? parseAssetAmount(request.amount, asset.address) : null;
    const bySize = [...same].sort((a, b) =>
      BigInt(a.amountWei) < BigInt(b.amountWei) ? -1 : 1
    );
    const covering = need ? bySize.find((n) => BigInt(n.amountWei) >= need) : null;
    return (covering ?? bySize[bySize.length - 1]).id;
  }, [request, notes]);

  // The nudge's suggestion picks a balance the same way: the smallest one in
  // its token that covers the amount, else the largest.
  const suggestNoteId = useMemo(() => {
    if (!suggestion) return null;
    const same = notes.filter(
      (n) => n.asset.toLowerCase() === suggestion.asset.toLowerCase()
    );
    if (!same.length) return null;
    const need = parseAssetAmount(suggestion.amount, suggestion.asset);
    const bySize = [...same].sort((a, b) =>
      BigInt(a.amountWei) < BigInt(b.amountWei) ? -1 : 1
    );
    const covering = need ? bySize.find((n) => BigInt(n.amountWei) >= need) : null;
    return (covering ?? bySize[bySize.length - 1]).id;
  }, [suggestion, notes]);

  // A payment or cash out from its start until its result closes: proving, in the wallet, on its
  // way, confirming, the heads-up after it, and the success dialog. The balance it spends stays
  // picked the whole time, even after the list drops it (spent, its change not landed yet).
  // A payment from several balances holds it until its progress card is closed.
  const inFlow = busy || isPending || confirming || (showSuccess && Boolean(txHash)) || multiRun != null;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the flow is over: the next one holds its own balance
    if (!inFlow) setFlowNote(null);
  }, [inFlow]);
  const heldNote = runNote ?? heldBalance(notes, flowNote, inFlow);
  const pickable = withHeld(notes, heldNote);

  const selected =
    heldNote ??
    notes.find((n) => n.id === selectedId) ??
    notes.find((n) => n.id === requestNoteId) ??
    notes.find((n) => n.id === suggestNoteId) ??
    notes[0] ??
    null;

  const maxEth = selected
    ? formatUnits(BigInt(selected.amountWei), assetDecimals(selected.asset))
    : "0";
  // A request for a token the payer holds none of fell back to another balance, its amount
  // still filled in from the link ("1" USDC asked, "1" ETH ready to send): Send waits until
  // they pick a balance themselves (30 November sweep).
  const requestAssetMismatch =
    mode === "send" &&
    Boolean(request?.asset) &&
    Boolean(selected) &&
    !selectedId &&
    !heldNote &&
    String(selected!.asset).toLowerCase() !== request!.asset!.address.toLowerCase();
  const sendTypedWei = sendAmount.trim() && selected ? parseAssetAmount(sendAmount.trim(), selected.asset) : null;
  // More than the balance picked holds: the same asset's balances together, as several private
  // payments (lib/multiNotePay), or why not. Same asset only: nothing is converted.
  const multiPlan =
    mode === "send" && selected && sendTypedWei != null && sendTypedWei > BigInt(selected.amountWei)
      ? planPayment(notes, network, selected.asset, sendTypedWei)
      : null;
  const multiParts = multiPlan?.kind === "multi" ? multiPlan.parts.length : 0;

  const cashOutAsset = selected?.asset as `0x${string}` | undefined;
  const { deposited: poolForCashOut } = usePoolDeposited(
    mode === "cashout" ? cashOutAsset : null
  );
  // The whole balance, written into the field, unless a smaller amount is typed; a smaller
  // one is set aside privately first (lib/cashOutSplit), then cashed out. An empty field is
  // no amount (lib/cashOutAmount).
  const noteWei = selected ? BigInt(selected.amountWei) : 0n;
  const cashOutRead = readCashOutAmount(cashOutInput, noteWei, selected ? assetDecimals(selected.asset) : 18);
  /** The field's text: the whole balance, every unit, until something else is typed. */
  const cashOutText = cashOutRead.text;
  /** Nothing to cash out: the field is empty, or holds something that isn't an amount up to the balance. */
  const cashOutAmountInvalid = cashOutRead.amount === null;
  const cashOutAmount = cashOutRead.amount ?? 0n;
  // Where it goes: the connected wallet, or another address (a fresh one is best).
  const otherToClean = otherTo.trim();
  const cashOutTo: Address | null =
    cashOutDest === "mine" ? ((address as Address | undefined) ?? null) : isAddress(otherToClean) ? (otherToClean as Address) : null;
  // Every wallet's notes in this browser on this chain and vault (allLocal holds only the
  // signed-in wallet's), for the privacy kit's depositing-wallet check (lib/cashOutPrivacy).
  // Read again whenever this wallet's notes change. Deposits read from the chain are left
  // out: they are only ever the signed-in wallet's, which its own warning already names.
  const browserNotes = useMemo(
    () => (allLocal.length ? loadLocalNotes(null, network) : []),
    [allLocal, network]
  );
  const depositWalletSet = useMemo(() => depositWallets(browserNotes, network), [browserNotes, network]);
  // A cash out that lines up with money that came in (lib/cashOutPlan): a calm note under the amount.
  const cashOutLink =
    selected != null && !cashOutAmountInvalid ? findCashOutLink(cashOutAmount, allLocal, selected.asset) : null;
  const scheduledRows = useMemo(
    () => scheduledCashOutNotes(allLocal).sort((a, b) => a.cashOut!.at - b.cashOut!.at),
    [allLocal]
  );
  const returnedRows = useMemo(() => returnedCashOutNotes(allLocal), [allLocal]);
  /** Pieces of a private cash out split off but not scheduled (a relay that was down, a closed tab). */
  const leftoverRows = useMemo(() => unscheduledPieces(allLocal).filter((n) => !n.cashOutPlan?.topUp), [allLocal]);
  // Cash-out fee (mainnet pools). The proof still spends the whole note; the
  // pool keeps the fee and pays the rest. Older pools fail this read: no fee.
  const demoMode = useDemo();
  const { data: feeBpsRead, refetch: refetchFee } = useReadContract({
    address: network.pool ?? undefined,
    abi: shieldPoolAbi,
    functionName: "withdrawFeeBps",
    chainId: network.chainId,
    query: { enabled: Boolean(network.pool) && mode === "cashout" && !demoMode, refetchInterval: 60_000 },
  });
  const liveFeeBps = typeof feeBpsRead === "number" ? feeBpsRead : null;
  const cashOutFeeBps = liveFeeBps ?? 0;
  // On mainnet the fee must be known before anyone confirms: a failed read must
  // not show the full amount when the pool will keep a fee. Testnet pools have no fee.
  const cashOutFeeUnknown =
    mode === "cashout" && !demoMode && !TESTNET_CHAIN_IDS.has(network.chainId) && typeof feeBpsRead !== "number";
  const cashOutFee = withdrawFeeOf(cashOutAmount, cashOutFeeBps);
  // what an amount of ETH, HYPE, BNB or a marked token is worth, read only on Cash out and its result
  const usdOf = useAssetUsd(network, mode === "cashout" || showSuccess);
  const cashOutInventoryShort =
    mode === "cashout" &&
    selected != null &&
    poolForCashOut != null &&
    poolForCashOut < cashOutAmount;

  // Cash out to another chain (lib/cashOutCrossChain): offered for the stablecoins Relay, or
  // NEAR Intents while its flag is on, takes from this chain. Now and all at once only; picking it turns off later and pieces.
  const xDestinations = mode === "cashout" && selected && !demoMode ? crossChainDestinations(network.chainId, selected.asset) : [];
  const xDestination = xDestinations.find((d) => d.id === xDestId) ?? null;
  const xActive = xDestination != null;
  const loadRecipients = useCallback(async () => {
    if (!address || !shownAccount || demoMode) return [];
    return evmRecipients(address, network.chainId)?.load() ?? [];
  }, [address, shownAccount, demoMode, network.chainId]);
  /** What reaches Relay's deposit address: the cash out less the vault's fee. */
  const xNet = cashOutNet(cashOutAmount, cashOutFeeBps);
  /** The price, only while it still fits what is on screen: the amount after the fee, the chain, the wallets. */
  const xPrice =
    xQuote &&
    xDestination &&
    xQuote.destination.id === xDestination.id &&
    xQuote.amountIn === xNet.toString() &&
    address != null &&
    xQuote.refundTo.toLowerCase() === address.toLowerCase() &&
    (xDestination.kind !== "evm" || (cashOutTo != null && xQuote.recipient.toLowerCase() === cashOutTo.toLowerCase()))
      ? xQuote
      : null;
  /** The person's address on the other chain: the To address for an EVM chain, typed in for Solana, Zcash and the rest (in the quote). */
  const xRecipient = xDestination && xDestination.kind !== "evm" ? (xPrice?.recipient ?? null) : cashOutTo;

  // Cash out privately (lib/cashOutPrivately): 2 to 4 round pieces, none
  // matching money that came in, each through cash out later. Offered for a
  // stablecoin above 5 with the relay up, since the relay sends every step.
  const selectedAsset = selected?.asset;
  const cashOutStable =
    selectedAsset != null &&
    shieldTokensFor(network.chainId).some(
      (t) => t.kind === "stablecoin" && t.address.toLowerCase() === selectedAsset.toLowerCase()
    );
  const moneyIn = selectedAsset ? recentMoneyIn(allLocal, selectedAsset) : [];
  // Seeded, so the same amount shows the same pieces on every render until "Other sizes".
  const plan =
    selectedAsset && cashOutStable && !cashOutAmountInvalid && cashOutAmount > 0n
      ? planPieces({
          amount: cashOutAmount,
          decimals: assetDecimals(selectedAsset),
          avoid: moneyIn.map((m) => m.amountWei),
          random: seededRandom(planSeed),
        })
      : null;
  const planOffered = plan != null && relayAvailable && poseidonMode && !xActive;
  const planActive = planOffered && privatePref;
  // Cash out privately, one switch: pieces when the balance can be split, else once at a random later time.
  const privateAvailable = relayAvailable && poseidonMode && !xActive;
  const privateOn = privateAvailable && (planOffered ? planActive : cashOutWhen !== "now");
  const privateWindow: CashOutWindow = !planOffered && cashOutWhen !== "now" ? cashOutWhen : planWindow;
  const privateReason = xActive
    ? "A cash out to another chain goes out at once."
    : !relayAvailable
      ? "Needs the Gloam relay, which is off right now."
      : null;
  // While a run is setting pieces up, the card shows that run (the note it
  // started from is spent part way, so the selection moves on underneath).
  const planPieceList = planRun ? planRun.map((p) => p.amount) : (plan?.pieces ?? []);
  const planTotal = planPieceList.reduce((t, p) => t + p, 0n);
  /** The fee for what will go out: each piece pays the pool's own fee on its amount. */
  const outFee = planActive ? piecesFee(planPieceList, cashOutFeeBps) : cashOutFee;
  const avoiding =
    moneyIn.length === 0
      ? null
      : moneyIn.every((m) => m.kind === "deposit")
        ? "money you added"
        : moneyIn.every((m) => m.kind === "received")
          ? "money you were paid"
          : "money you added or were paid";
  const tiedToYou = (a: string) =>
    depositWalletSet.has(a.toLowerCase()) || (address != null && a.toLowerCase() === address.toLowerCase());
  // The privacy kit (lib/cashOutPrivacy): quiet warnings when the address or the amount
  // ties this cash out back to you. In pieces the whole amount never goes out as one
  // transfer, so only the address counts there.
  const privacyWarnings = selected
    ? cashOutPrivacyWarnings({
        to: xActive ? xRecipient : cashOutTo,
        connected: address,
        amountWei: planActive || cashOutAmountInvalid ? null : cashOutAmount,
        asset: selected.asset,
        chainId: network.chainId,
        pool: network.pool,
        notes: browserNotes,
      })
    : [];
  const addressWarnings = privacyWarnings.filter((w) => w.aboutAddress);
  const amountWarnings = privacyWarnings.filter((w) => !w.aboutAddress);
  /** "Cash out somewhere else": the address field, empty and focused. */
  function cashOutElsewhere() {
    setCashOutDest("other");
    setOtherTo("");
    window.setTimeout(() => document.getElementById("cashout-other")?.focus(), 0);
  }
  /** Where each piece goes: all to "To", or piece 2 on to their own addresses. */
  const pieceTargets: (Address | null)[] = planPieceList.map((_, i) => {
    if (i === 0 || !perPiece) return cashOutTo;
    const v = (pieceTo[i - 1] ?? "").trim();
    return isAddress(v) ? (v as Address) : null;
  });
  const piecesReady = pieceTargets.length > 0 && pieceTargets.every(Boolean);
  // Honest about what splitting can't hide: pieces that meet at one address add up there.
  // Only when it matters: a piece landing at a wallet tied to you can be linked back.
  const whereLine =
    planActive && pieceTargets.some((a) => a && tiedToYou(a)) ? "This wallet is tied to you, so the pieces can be linked back." : null;

  // Does money sent to this address get swept out? Read in the background; a
  // failed read is no warning, never a blocked cash out.
  const sweepKey =
    mode === "cashout" && cashOutTo && selected && !demoMode && !xActive
      ? `${network.chainId}:${cashOutTo.toLowerCase()}:${selected.asset.toLowerCase()}`
      : null;
  function runSweepCheck(key: string, to: Address, asset: Address, chainId: number): Promise<SweepCheck> {
    const known = sweepRuns.current.get(key);
    if (known) return known;
    const run = checkSweep(getRhPublicClient() as unknown as SweepReader, chainId, to, isNativeAsset(asset) ? null : asset).then(
      (result) => {
        setSweepResults((m) => ({ ...m, [key]: result }));
        return result;
      }
    );
    sweepRuns.current.set(key, run);
    return run;
  }
  useEffect(() => {
    if (!sweepKey || !cashOutTo || !selected) return;
    const t = window.setTimeout(() => void runSweepCheck(sweepKey, cashOutTo, selected.asset as Address, network.chainId), 350);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sweepKey]);
  const sweepNow = sweepKey ? (sweepResults[sweepKey] ?? null) : null;
  const sweepSays = sweepVerdict(sweepNow, { ownGloamWallet: ownGloamWallet(cashOutTo) });
  const sweepHold = sweepSays === "swept" && sweepOkFor !== sweepKey;

  /** Privately or all at once, remembered in this browser for next time. */
  function choosePrivately(on: boolean) {
    setPrivatePref(on);
    savePrivatePref({ on });
  }

  /**
   * A partner's interface fee on a flow from its link (lib/partnerFeeMath): set by
   * the partner, paid by the user on top, as one private payment to the partner
   * before the payment or cash out. Shown in the review before anything is sent.
   * `paid`: this browser already sent it for this flow (lib/partnerFeeClient
   * feeAlreadyPaid), so it is never sent again.
   */
  function payLinkCode(): string | null {
    return request?.partnerCode && request.toKind === "gloam" && payStyle === "direct" && payRecipient.kind !== "name" && recipientTag.trim() === request.to
      ? request.partnerCode
      : null;
  }
  function sendLinkFee(amount: bigint | null) {
    const code = payLinkCode();
    if (!selected || !code || amount == null || amount <= 0n) return null;
    const f = linkFee(partnerLink.terms, "private_payment", network, feeAssetOf(network.chainId, selected.asset), amount);
    if (!f) return null;
    // the request's own Gloam address (payLinkCode checked the payee is it)
    const paidKey = feeFlowKey({ chainId: network.chainId, code, kind: "private_payment", asset: selected.asset, payee: recipientTag.trim() });
    return { ...f, code, paidKey, paid: feeAlreadyPaid(paidKey) };
  }
  function cashOutLinkFee(to: Address | null | undefined, amount: bigint) {
    const from = requestPartner(to);
    if (!selected || !from || !to || amount <= 0n) return null;
    const f = linkFee(partnerLink.terms, "cash_out", network, feeAssetOf(network.chainId, selected.asset), amount);
    if (!f) return null;
    const paidKey = feeFlowKey({ chainId: network.chainId, code: from.code, kind: "cash_out", asset: selected.asset, payee: to });
    return { ...f, code: from.code, paidKey, paid: feeAlreadyPaid(paidKey) };
  }

  /** The Cash out privately switch: pieces when offered, else one send at a random later time. */
  function togglePrivate(on: boolean) {
    if (planOffered) {
      choosePrivately(on);
      setCashOutWhen("now");
    } else {
      setCashOutWhen(on ? planWindow : "now");
    }
  }

  function choosePrivateWindow(w: CashOutWindow) {
    setPlanWindow(w);
    savePrivatePref({ window: w });
    if (!planOffered && cashOutWhen !== "now") setCashOutWhen(w);
  }

  /** The cash out button: its checks run before busy is set, so a second click waits for the first. */
  async function startCashOut() {
    if (cashOutGate.current) return;
    cashOutGate.current = true;
    setCashOutChecking(true);
    try {
      await (planActive ? onPrivateCashOut() : onCashOut());
    } finally {
      cashOutGate.current = false;
      setCashOutChecking(false);
    }
  }

  async function onCashOut() {
    if (!selected || !address || !network.pool || !poseidonMode) return;
    // never prove or send a balance of another chain (several vaults share one address)
    const wrongNetwork = noteNetworkProblem(selected, network);
    if (wrongNetwork) {
      setError(wrongNetwork);
      return;
    }
    setError(null);
    setScheduledNotice(null);
    // To another chain: always now, and the vault pays Relay's one-time address from the price shown.
    const xShown = xActive ? xPrice : null;
    const xDest = xActive ? xDestination : null;
    const later = cashOutWhen !== "now" && !xDest;
    const amount = cashOutAmount;
    let to: Address | null = xShown ? (xShown.depositAddress as Address) : cashOutTo;

    if (cashOutAmountInvalid || amount <= 0n || amount > noteWei) {
      setError("Enter an amount up to this balance.");
      return;
    }
    if (xDest && (!xShown || !address)) {
      setError("Wait for the price, then try again.");
      return;
    }
    if (!to) {
      setError("Paste the address to cash out to.");
      return;
    }
    const moving = spendWaitMessage(selected);
    if (moving) {
      setError(moving);
      return;
    }
    if (later && !relayAvailable) {
      setError("Cashing out later needs the Gloam relay, which is off right now. Cash out now instead.");
      return;
    }
    // Over the gas ceiling the relay sends nothing now; a cash out for later still schedules and waits.
    if (!later && relayOn && gasHigh) {
      setError(gasHighMessage(network.label));
      return;
    }
    if (poolForCashOut != null && poolForCashOut < amount) {
      setError(
        `Not enough in the shared vault to cash out right now (${formatAssetLabel(poolForCashOut, selected.asset)} available, ${formatAssetLabel(amount, selected.asset)} needed). It opens up once more of this asset is added.`
      );
      return;
    }
    // Relay's address passes the same checks, but not the sweep check: it is swept on purpose.
    if (!(await checkCashOutTargets([to], selected.asset, to, { sweep: !xDest }))) return;
    const feeNote = await feeMoved(network, liveFeeBps);
    if (feeNote) {
      setError(feeNote);
      void refetchFee();
      return;
    }
    // the partner's fee from this link: the balance must cover the cash out and the fee
    // one already sent for this flow from this browser is never sent again
    const partnerFee = cashOutLinkFee(to, amount);
    const feeDue = partnerFee && !partnerFee.paid ? partnerFee : null;
    const cantCover = feeDue ? coverProblem(selected, amount, feeDue.amount, feeDue.name) : null;
    if (cantCover) {
      setError(cantCover);
      return;
    }

    setBusy(true);
    // the last payment's claim code (kept under Sent links) is not this cash out's success
    setShareBlob(null);
    setMemoPosted(false);
    setFlowNote(selected);
    reset();
    setRelayHash(undefined);
    handledHash.current = null;
    phoneCash.current = { owner:address, chainId:selected.chainId, asset:selected.asset, amountWei:String(amount) };
    pendingAction.current = "cashout";
    pendingChange.current = null;
    setCashedOut(null);
    setXSent(null);
    setSentLabel(null);

    let splitDone = false;
    let feePaid = false;
    // To another chain: the fresh price is asked for now, while the steps before the proof run
    // (the partner's fee, a split, the path), instead of after them. Used below only for that
    // same amount and while it is young; otherwise asked for again there.
    const xEarly =
      xDest && xShown && address
        ? earlyQuote(amount, selected.asset, () =>
            requestCrossChainQuote({
              network: network.key,
              asset: selected.asset,
              amount: cashOutNet(amount, cashOutFeeBps),
              destination: xDest.id,
              recipient: xShown.recipient,
              refundTo: address,
            })
          )
        : null;
    try {
      // The partner's fee first, as its own private payment: the rest comes back as a fresh note.
      let base: LocalNote = selected;
      if (feeDue) {
        const feePath = await notePath(selected);
        if (!feePath) throw new Error("Could not read your private balance. Refresh and try again.");
        base = await payPartnerFee({
          note: selected,
          path: feePath as PoseidonMerklePath,
          fee: feeDue.amount,
          to: feeDue.to,
          code: feeDue.code,
          kind: "cash_out",
          owner: address as Address,
          net: network,
          relayAvailable,
          onStatus: setStatus,
          paidKey: feeDue.paidKey,
        });
        feePaid = true;
        refreshNotes();
      }
      const basePath = async () =>
        base === selected ? await notePath(selected) : ((await freshPath(base.commitment, network))?.path ?? null);
      // A part of the balance: set it aside in its own private note first. A balance that
      // backed a proof of funds moves whole to a fresh note first, so the proof can't point
      // at this cash out, and so does one whose last swap reverted (lib/cashOutSplit spendPlanFor).
      let target: LocalNote = base;
      let path: PoseidonMerklePath | null;
      const plan = spendPlanFor(base, amount);
      if (plan !== "direct") {
        const startPath = await basePath();
        if (!startPath) throw new Error("Could not read your private balance. Refresh and try again.");
        const split = await splitNote({
          note: base,
          amount,
          path: startPath as PoseidonMerklePath,
          owner: address as Address,
          relayOn,
          allowWhole: plan === "move",
          sendWithWallet: async (t) => {
            const staged = await stageWalletSpend(wagmiConfig, {
              chainId: network.chainId,
              pool: network.pool!,
              spend: { functionName: "transfer", args: [t.proof, t.root, t.nullifier, [t.commitments[0], t.commitments[1]]] },
              account: address as Address,
              client: publicClientFor(network),
              onStatus: setStatus,
            });
            if (staged) return writeContractNow(wagmiConfig, { ...staged, chainId: network.chainId as never });
            return writeContractNow(wagmiConfig, {
              address: network.pool!,
              abi: shieldPoolAbi,
              functionName: "transfer",
              args: [t.proof, t.root, t.nullifier, [t.commitments[0], t.commitments[1]]],
              gas: gasFor(network.chainId, TRANSFER_GAS_LIMIT),
              chainId: network.chainId as never,
            });
          },
          onStatus: stepStatus(setStatus, 1, 2),
        });
        target = split.part;
        splitDone = true;
        refreshNotes();
        // read as the split landed: the cash out proves against it without reading the tree again
        path = split.partPath;
      } else {
        path = await basePath();
      }
      if (!path) throw new Error("Could not read your private balance. Refresh and try again.");
      // To another chain: a fresh price for exactly what the vault will pay, right before the
      // proof fixes the address and the amount. A worse price stops here and is shown instead.
      let xOrder: CrossChainQuote | null = null;
      if (xDest && xShown && address) {
        setStatus("Getting a fresh price…");
        const gross = BigInt(target.amountWei);
        const askAgain = () =>
          requestCrossChainQuote({
            network: network.key,
            asset: target.asset,
            amount: cashOutNet(gross, cashOutFeeBps),
            destination: xDest.id,
            recipient: xShown.recipient,
            refundTo: address,
          });
        const fresh =
          xEarly && xEarly.fits(gross, target.asset) ? await xEarly.quote.catch(askAgain)
            : await askAgain();
        if (!requoteStillFine(xShown, fresh)) {
          setXQuote(fresh);
          throw new Error("The price moved. Check the new amount, then cash out again.");
        }
        const binding = { chainId: network.chainId, asset: target.asset, gross, feeBps: cashOutFeeBps, destinationId: xDest.id, recipient: xShown.recipient, refundTo: address };
        const problem = crossChainProblem(fresh, { ...binding, to: fresh.depositAddress });
        if (problem) throw new Error(problem);
        if (!(await checkCashOutTargets([fresh.depositAddress as Address], target.asset as Address, null, { sweep: false }))) {
          throw new Error("The bridge address didn't pass the checks. Nothing was sent.");
        }
        xOrder = fresh;
        to = fresh.depositAddress as Address;
        setXQuote(fresh);
      }
      spentNoteId.current = target.id;
      // after a split, the cash out is its second step
      const cashOutStep = splitDone ? stepStatus(setStatus, 2, 2) : setStatus;
      cashOutStep(provingLine("Proving privately", network.proofSystem));
      const call = await proveCashOut(target, to, path, network.chainId);
      // the proof binds where the money goes and how much: it must be exactly Relay's order
      if (xOrder && address) {
        const problem = crossChainProblem(xOrder, {
          chainId: call.chainId,
          asset: call.asset,
          gross: call.amount,
          feeBps: cashOutFeeBps,
          to: call.to,
          destinationId: xOrder.destination.id,
          recipient: xOrder.recipient,
          refundTo: address,
        });
        if (problem) throw new Error(problem);
      }
      // From a partner's link to the request's own wallet: bound to the link's code before anything is sent.
      const fromLink = requestPartner(to);
      if (later) {
        cashOutStep("Scheduling with the Gloam relay…");
        // Out of the balance while it waits; the chain settles it once it goes out. The
        // address shown is the one the relay holds, not the one asked for (and when this
        // money already has a cash out waiting, the note shows that one).
        // the relay registers it under the code as it schedules it, and counts it as it sends it
        const job = await scheduleNoteCashOut(target, call, cashOutWhen as CashOutWindow, cashOutFeeBps, fromLink ? { partnerCode: fromLink.code } : {});
        spentNoteId.current = null;
        countPerson("cashout", address, network.testnet);
        if (fromLink) queuePartnerJobs(network.chainId, [job.id]);
        setScheduledNotice({ at: job.sendAfter, label: formatAssetLabel(target.amountWei, target.asset) });
        setCashOutInput(null);
        refreshNotes();
        setBusy(false);
        setStatus(null);
        void import("@/lib/track").then(({ track }) => {
          track("unshield_scheduled", { window: cashOutWhen });
        });
        return;
      }
      destination.current = !demoMode && !xOrder && !fromLink && address && call.to.toLowerCase() !== address.toLowerCase()
        ? { owner: address, chainId: call.chainId, pool: target.pool, to: call.to, nullifier: call.nullifier }
        : null;
      partnerSend.current = fromLink ? { chainId: network.chainId } : null;
      setSentLabel(formatAssetLabel(call.amount - withdrawFeeOf(call.amount, cashOutFeeBps), target.asset));
      if (relayOn) {
        cashOutStep("Sending through the Gloam relay…");
        // the relay registers it under the code as it sends it
        const h = await sentOrLanded(
          () => relayUnshield({ ...call, ...(fromLink ? { partnerCode: fromLink.code } : {}) }),
          { client: publicClientFor(network), pool: network.pool, mark: { nullifier: call.nullifier, to: call.to } },
          { onLooking: () => cashOutStep(LOOKING_ON_CHAIN) }
        );
        if (xOrder) setXSent(xOrder);
        else setCashedOut({ to, asset: target.asset as Address, amount: call.amount - withdrawFeeOf(call.amount, cashOutFeeBps) });
        setRelayHash(h);
        setSuccessTitle("Cashed out");
        setCashOutInput(null);
        return;
      }
      // from the wallet: registered under the code now, before the wallet is asked, bound to this cash out's proof
      if (fromLink) registerLinkSpend({ code: fromLink.code, chainId: network.chainId, nullifier: call.nullifier, proof: call.proof });
      cashOutStep("Confirm the cash out in your wallet…");
      // a post-quantum proof too large for one transaction: part of it first (lib/stagedWallet)
      const stagedCashOut = await stageWalletSpend(wagmiConfig, {
        chainId: network.chainId,
        pool: network.pool,
        spend: { functionName: "unshield", args: [call.proof, call.root, call.nullifier, call.asset, call.to, call.amount] },
        account: address as Address,
        client: publicClientFor(network),
        onStatus: setStatus,
      });
      if (stagedCashOut) writeContract({ ...stagedCashOut, chainId: network.chainId });
      else
        writeContract({
          address: network.pool,
          abi: shieldPoolAbi,
          functionName: "unshield",
          args: [call.proof, call.root, call.nullifier, call.asset, call.to, call.amount],
          gas: gasFor(network.chainId, SHIELD_GAS_LIMIT),
          chainId: network.chainId,
        });
      if (xOrder) setXSent(xOrder);
      else setCashedOut({ to, asset: target.asset as Address, amount: call.amount - withdrawFeeOf(call.amount, cashOutFeeBps) });
      setSuccessTitle("Cashed out");
      setCashOutInput(null);
      void import("@/lib/track").then(({ track }) => {
        track(xOrder ? "unshield_xchain" : "unshield_success");
      });
      // cash out is intentional exit, no onboarding mark
    } catch (e) {
      const msg = walletErrorForPeople(e, "The cash out didn't go through. Try again.");
      // No answer and nothing on chain yet: it may still land, so never "didn't go through".
      // The first step landed: the amount is its own note in the balance now.
      setError(
        relayMaybeSent(e)
          ? CASH_OUT_MAYBE_SENT
          : splitDone
          ? `${msg} The amount is set aside in your private balance, so you can cash it out from there.`
          : feePaid
            ? `${msg} The partner fee is paid; the rest is in your private balance, so you can cash out from there.`
            : msg
      );
      setBusy(false);
      setStatus(null);
      refreshNotes();
    }
  }

  /**
   * The partner a cash out counts to: one from a partner's request link (p=) to a
   * wallet, paying the very wallet the link asked for. null otherwise.
   */
  function requestPartner(to: Address | null | undefined): { code: string; chainId: number } | null {
    const code = request?.partnerCode;
    if (!code || !isWalletRequest(request) || handedOffRequest.current !== request || !handedOffTo.current || !to) return null;
    return to.toLowerCase() === handedOffTo.current.toLowerCase() ? { code, chainId: network.chainId } : null;
  }

  /**
   * The checks every cash out passes before anything is proven, for each
   * address it pays: never the vault, the memo board, a token contract, a swap
   * router or the zero address, the sweep check, and screening. A swept
   * `quiet` address (the one under To) stops without a message, since its
   * warning says why and how to go ahead; any other swept address is refused.
   */
  async function checkCashOutTargets(
    targets: Address[],
    asset: Address,
    quiet: Address | null,
    opts: { sweep?: boolean } = {}
  ): Promise<boolean> {
    const unique = targets.filter((t, i) => targets.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i);
    // Never to the vault, the memo board, a token or a swap router: the money would be stuck there.
    for (const t of unique) {
      const problem = cashOutTargetProblem(t, network);
      if (problem) {
        setError(problem);
        return false;
      }
    }
    // Money sent here has been swept out within seconds before: only on purpose.
    // A check still running gets a few seconds; one that fails is no warning.
    if (!demoMode && opts.sweep !== false) {
      for (const t of unique) {
        const key = `${network.chainId}:${t.toLowerCase()}:${asset.toLowerCase()}`;
        if (sweepOkFor === key) continue;
        const result = await Promise.race([
          runSweepCheck(key, t, asset, network.chainId),
          new Promise<null>((r) => window.setTimeout(() => r(null), 4_000)),
        ]);
        // the person's own connected Gloam wallet gets a note under To, not a hold
        if (sweepVerdict(result, { ownGloamWallet: ownGloamWallet(t) }) !== "swept") continue;
        if (quiet && t.toLowerCase() === quiet.toLowerCase()) return false;
        setError(
          `Money sent to ${shortAddress(t, 4)} has been moved out automatically within seconds before, by another account. Use another address for that piece.`
        );
        return false;
      }
    }
    // The wallets it pays, relay or not (on Tempo, also checked against the
    // asset's TIP-403 issuer policy).
    const screen = await screenWallets(unique, { chainId: network.chainId, asset, flow: "cashout" });
    if (!screen.allowed) {
      setError(screen.message ?? SCREEN_BLOCKED_MESSAGE);
      return false;
    }
    return true;
  }

  /**
   * Cash out privately: the pieces, one at a time, each split off, proven and
   * scheduled (lib/cashOutPrivately). Stops at the first problem with every
   * piece either waiting to go out or in the private balance.
   */
  async function onPrivateCashOut() {
    if (!selected || !address || !network.pool || !poseidonMode || !plan) return;
    // never prove or send a balance of another chain (several vaults share one address)
    const wrongNetwork = noteNetworkProblem(selected, network);
    if (wrongNetwork) {
      setError(wrongNetwork);
      return;
    }
    setError(null);
    setScheduledNotice(null);
    const amount = cashOutAmount;
    const pieces = plan.pieces;
    if (cashOutAmountInvalid || amount <= 0n || amount > noteWei) {
      setError("Enter an amount up to this balance.");
      return;
    }
    if (!piecesReady) {
      setError(perPiece ? "Paste an address for each piece." : "Paste the address to cash out to.");
      return;
    }
    if (!relayAvailable) {
      setError("Cashing out privately needs the Gloam relay, which is off right now. Send it all now instead.");
      return;
    }
    if (gasHigh) {
      setError(gasHighMessage(network.label));
      return;
    }
    if (poolForCashOut != null && poolForCashOut < amount) {
      setError(
        `Not enough in the shared vault to cash out right now (${formatAssetLabel(poolForCashOut, selected.asset)} available, ${formatAssetLabel(amount, selected.asset)} needed). It opens up once more of this asset is added.`
      );
      return;
    }
    const targets = pieceTargets as Address[];
    if (!(await checkCashOutTargets(targets, selected.asset, cashOutTo))) return;
    const feeNote = await feeMoved(network, liveFeeBps);
    if (feeNote) {
      setError(feeNote);
      void refetchFee();
      return;
    }

    // From a partner's link: the pieces that pay the request's own wallet carry its code to the relay as they are scheduled.
    const fromLink = requestPartner(cashOutTo);
    const toRequest = (a: Address) => Boolean(fromLink && cashOutTo && a.toLowerCase() === cashOutTo.toLowerCase());
    // the partner's fee from this link, on what the pieces pay the request's wallet
    const linkedOut = pieces.reduce((t, piece, i) => (toRequest(targets[i]!) ? t + piece : t), 0n);
    const partnerFee = fromLink ? cashOutLinkFee(cashOutTo, linkedOut) : null;
    const feeDue = partnerFee && !partnerFee.paid ? partnerFee : null;
    const cantCover = feeDue ? coverProblem(selected, amount, feeDue.amount, feeDue.name) : null;
    if (cantCover) {
      setError(cantCover);
      return;
    }
    let note = selected;
    setBusy(true);
    setShareBlob(null);
    setMemoPosted(false);
    reset();
    setRelayHash(undefined);
    handledHash.current = null;
    phoneCash.current = { owner:address, chainId:selected.chainId, asset:selected.asset, amountWei:String(amount) };
    pendingAction.current = "cashout";
    pendingChange.current = null;
    setCashedOut(null);
    try {
      if (feeDue) {
        const feePath = await notePath(selected);
        if (!feePath) throw new Error("Could not read your private balance. Refresh and try again.");
        note = await payPartnerFee({
          note: selected,
          path: feePath as PoseidonMerklePath,
          fee: feeDue.amount,
          to: feeDue.to,
          code: feeDue.code,
          kind: "cash_out",
          owner: address as Address,
          net: network,
          relayAvailable,
          onStatus: setStatus,
          paidKey: feeDue.paidKey,
        });
        refreshNotes();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "The partner fee did not go out.");
      setBusy(false);
      setStatus(null);
      refreshNotes();
      return;
    }
    setPlanRun(pieces.map((p, i) => ({ amount: p, to: targets[i]!, state: "waiting" })));
    setRunNote(note);
    try {
      const r = await runPrivateCashOut({
        note,
        pieces,
        to: targets,
        window: planWindow,
        owner: address as Address,
        feeBps: cashOutFeeBps,
        onStatus: setStatus,
        onPiece: (i, patch) => setPlanRun((rows) => rows && rows.map((row, j) => (j === i ? { ...row, ...patch } : row))),
        ...(fromLink
          ? { deps: { schedule: (n, c, when, feeBps) => scheduleNoteCashOut(n, c, when, feeBps, toRequest(c.to) ? { partnerCode: fromLink.code } : {}) } }
          : {}),
      });
      if (fromLink) queuePartnerJobs(network.chainId, r.jobs.filter((j) => toRequest(j.to)).map((j) => j.id));
      if (r.jobs.length) {
        // Jobs come back in piece order: the first ones are what was scheduled.
        const times = r.jobs.map((j) => j.sendAfter);
        const out = pieces.slice(0, r.jobs.length).reduce((t, p) => t + p, 0n);
        setScheduledNotice({
          at: Math.min(...times),
          until: Math.max(...times),
          count: r.jobs.length,
          label: formatAssetLabel(out, note.asset),
        });
      }
      if (r.stoppedAt === null) {
        setCashOutInput(null);
        setPieceTo([]);
        setPerPiece(false);
        setPlanSeed((v) => v + 7919);
      } else {
        const k = r.jobs.length;
        const done =
          k === 0
            ? "Nothing was scheduled."
            : `${k} of ${pieces.length} pieces ${k === 1 ? "is" : "are"} scheduled and ${k === 1 ? "goes" : "go"} out as planned.`;
        setError(
          r.maybeSent
            ? `${done} Setting aside the next piece may have gone out. Your money is safe in the vault and shows again once it lands.`
            : `${done} ${r.error ?? ""} The rest is safe in your private balance.`.replace(/\s+/g, " ")
        );
      }
      if (r.jobs.length > 0) countPerson("cashout", address, network.testnet);
      void import("@/lib/track").then(({ track }) => {
        track("unshield_private", {
          window: planWindow,
          pieceCount: pieces.length,
          scheduledCount: r.jobs.length,
          done: r.stoppedAt === null,
        });
      });
    } catch (e) {
      // Refused before anything moved.
      setError(walletErrorForPeople(e, "The cash out didn't go through. Try again."));
    } finally {
      setPlanRun(null);
      setRunNote(null);
      setBusy(false);
      setStatus(null);
      refreshNotes();
    }
  }

  /** A piece that did not get scheduled, scheduled now as it was planned: the same address and window. */
  async function scheduleLeftover(n: LocalNote) {
    const tag = n.cashOutPlan;
    if (!tag || !address) return;
    const wrongNetwork = noteNetworkProblem(n, network);
    if (wrongNetwork) {
      setError(wrongNetwork);
      return;
    }
    setError(null);
    setScheduledNotice(null);
    if (!relayAvailable) {
      setError("Scheduling needs the Gloam relay, which is off right now. Try again shortly.");
      return;
    }
    if (!(await checkCashOutTargets([tag.to], n.asset, null))) return;
    setLeftoverBusy(n.id);
    setBusy(true);
    setStatus(provingLine("Proving privately", network.proofSystem));
    try {
      const job = await schedulePiece(n, {}, liveFeeBps ?? undefined);
      setScheduledNotice({ at: job.sendAfter, label: formatAssetLabel(n.amountWei, n.asset) });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not schedule this piece.");
    } finally {
      setLeftoverBusy(null);
      setBusy(false);
      setStatus(null);
      refreshNotes();
    }
  }

  async function cancelScheduled(note: LocalNote) {
    if (!note.cashOut) return;
    setError(null);
    setScheduledNotice(null);
    const result = await cancelCashOut(note.cashOut.job, note);
    if (result === "cancelled") {
      // Back in the balance as plain money: a cancelled piece is not one still to schedule.
      await cancelledPiece(note.id);
    } else if (result === "over") {
      // It already ended without going out: back in the balance once the chain agrees.
      await reconcileCashOuts().catch(() => false);
    } else if (result === "going") {
      updateLocalNote(note.id, { cashOut: { ...note.cashOut, state: "sent" } });
      setError("It is already going out, so it can't be cancelled. It shows as cashed out once it lands.");
    } else if (result === "gone") {
      if (await releaseGoneCashOut(note).catch(() => false)) keepPiece(note.id);
      else {
        setError("The relay no longer holds this cash out, and the network could not confirm it is unspent. Refresh in a moment.");
      }
    } else {
      setError("The relay could not be reached. Try Cancel again in a moment.");
    }
    refreshNotes();
    // its proof is still good until the note is spent: the note moves now, not at the next sync
    void moveLooseProofs()
      .catch(() => {})
      .finally(refreshNotes);
  }

  /**
   * The Gloam address a direct payment is sealed to, checked now: a mistyped one is caught
   * before anything is proven or sent, a short one (gloamr3) is read from Base and checked, and
   * a name is read again right before sealing (it pays whoever holds it now, not when it was
   * typed). Throws the reason in plain words.
   */
  async function directTagNow(): Promise<string> {
    if (!isPayableReceiveTag(payTag)) {
      throw new Error(
        payRecipient.kind === "name"
          ? nameLookup.status === "blocked"
            ? `@${payRecipient.name} can't be paid on Gloam. Paste their Gloam address instead.`
            : `No one has @${payRecipient.name} yet. Check the spelling, or paste their Gloam address.`
          : "That Gloam address is incomplete or mistyped. Copy it again from their Receive page."
      );
    }
    // a short address (gloamr3) is read from Base and checked now, before anything is proven
    if (isShortAddress(payTag)) return resolvePayAddress(payTag);
    if (payRecipient.kind !== "name") return payTag;
    // a gloamr2 address stays sealed twice: a dropped GloamNamesPQ read is "failed", never gloamr1
    const fresh = await lookupGloamName(payRecipient.name, { strictPostQuantum: isPostQuantumAddress(payTag) });
    if (fresh === "failed") throw new Error(`Could not check @${payRecipient.name} just now. Try again in a moment.`);
    const still = fresh ? nameStillPays(payTag, fresh) : null;
    if (!still) {
      setNameRefresh((n) => n + 1);
      throw new Error(`@${payRecipient.name} just changed. Check who it pays, then try again.`);
    }
    return still;
  }

  async function onPrivateSend() {
    // Whatever an earlier send kept is that send's, landed or not: a failure here must not drop it.
    keptBeforeSend.current = null;
    if (!selected || !address || !network.pool || !poseidonMode) return;
    // never prove or send a balance of another chain (several vaults share one address)
    const wrongNetwork = noteNetworkProblem(selected, network);
    if (wrongNetwork) {
      setError(wrongNetwork);
      return;
    }
    setError(null);
    // Over the gas ceiling the relay sends nothing: say so before proving.
    if (relayOn && gasHigh) {
      setError(gasHighMessage(network.label));
      return;
    }
    setShareBlob(null);
    setBusy(true);
    setFlowNote(selected);
    reset();
    setRelayHash(undefined);
    handledHash.current = null;
    pendingAction.current = "send";
    spentNoteId.current = selected.id;
    pendingLink.current = null;
    pendingClaimLink.current = false;
    savedLinkId.current = null;

    try {
      const amountPay = parseAssetAmount(sendAmount, selected.asset);
      if (amountPay === null || amountPay <= 0n) {
        throw new Error("Enter a valid amount to send.");
      }
      if (amountPay > BigInt(selected.amountWei)) {
        throw new Error("That is more than this balance holds.");
      }
      // Checking a name or short address and reading the input path are
      // independent. Neither can start a proof or a fee payment on its own.
      const [sealTag, selectedPath] = await Promise.all([
        payStyle === "direct" ? directTagNow() : payTag,
        notePath(selected, true),
      ]);

      // From a partner's link: its fee first, as its own private payment; the payment then spends the rest.
      // One already sent for this flow from this browser is never sent again.
      let src: LocalNote = selected;
      const partnerFee = sendLinkFee(amountPay);
      if (partnerFee && !partnerFee.paid) {
        const cantCover = coverProblem(selected, amountPay, partnerFee.amount, partnerFee.name);
        if (cantCover) throw new Error(cantCover);
        const feePath = selectedPath;
        if (!feePath) throw new Error("Could not read your private balance. Refresh and try again.");
        src = await payPartnerFee({
          note: selected,
          path: feePath as PoseidonMerklePath,
          fee: partnerFee.amount,
          to: partnerFee.to,
          code: partnerFee.code,
          kind: "private_payment",
          owner: address as Address,
          net: network,
          relayAvailable,
          onStatus: setStatus,
          paidKey: partnerFee.paidKey,
        });
        spentNoteId.current = src.id;
        refreshNotes();
      }

      const path = src === selected ? selectedPath : ((await freshPath(src.commitment, network))?.path ?? null);
      if (!path) throw new Error("Could not read your private balance. Refresh and try again.");

      setStatus("Proving your payment privately…");
      // The payee's secret is made from a 16-byte seed, so the claim link can be short (lib/claimLink).
      const w = await buildTransferWitness({
        secretHex: src.secret,
        amountIn: BigInt(src.amountWei),
        amountPay,
        asset: src.asset,
        path: path as PoseidonMerklePath,
        paySeed: randomNoteSeed().seed,
      });
      if (w.blocker) throw new Error(w.blocker);

      // From a partner's link, to the request's own Gloam address: bound to the link's code before
      // anything is sent. Through the relay, the code goes with the send. From the wallet, it is
      // registered now, before proving, bound to this payment's new note commitment, which only
      // this send has.
      const linkCode = payLinkCode();
      partnerSend.current = linkCode ? { chainId: network.chainId } : null;
      if (linkCode && !relayOn) {
        registerLinkSpend({
          code: linkCode,
          chainId: network.chainId,
          nullifier: fieldToBytes32(w.publicInputs.nullifier),
          bind: fieldToBytes32(w.publicInputs.newCommitment0),
        });
      }

      // Share package for recipient (shown only after on-chain success).
      // The note rides inside it, so it is sealed or locked with the payment.
      const pack = buildNotePackage({
        pool: network.pool,
        asset: w.paymentNote.asset,
        amountWei: w.paymentNote.amountWei,
        secret: w.paymentNote.secret,
        commitment: w.paymentNote.commitment,
        note: payNote,
        chainId: network.chainId,
        seed: w.paymentNote.seed,
      });
      // These use the witness independently. Do not publish or persist any
      // output until the proof and the recipient's package are both ready.
      const [{ proofBytes }, share, linkNullifier] = await Promise.all([
        proveTransferInBrowser(w.circomInput),
        (async () => {
          if (payStyle !== "direct") {
            return sendPassphrase.trim() ? encodeNotePackageEncrypted(pack, sendPassphrase) : encodeNotePackage(pack);
          }
          if (!isValidReceiveTag(sealTag)) {
            throw new Error("Paste their Gloam address (it starts with gloamr) to pay them privately.");
          }
          const iv = await walletChangeIv(w, { chainId: src.chainId, pool: src.pool });
          return encryptTicketForTag(encodeNotePackage(pack), sealTag, { iv });
        })(),
        // Optional for link status only. A failure shows “Couldn't check”.
        paymentNullifier(pack.secret, pack.commitment).catch(() => undefined),
      ]);
      const locked = payStyle === "direct" || Boolean(sendPassphrase.trim());


      // Change stays with sender only. Payment secret goes solely into share package.
      // eslint-disable-next-line react-hooks/purity -- runs from the Pay button's handler, never during render
      const now = Date.now();
      if (BigInt(w.changeNote.amountWei) > 0n) {
        pendingChange.current = {
          id: `chg-${now}`,
          chainId: network.chainId,
          pool: network.pool,
          asset: src.asset,
          amountWei: w.changeNote.amountWei,
          commitment: w.changeNote.commitment,
          secret: w.changeNote.secret,
          nullifier: w.changeNote.nullifier,
          bound: true,
          scheme: "poseidon",
          from: address,
          createdAt: now,
          status: "open",
          source: "local",
        };
      } else {
        pendingChange.current = null;
      }

      setSentNote(pack.note ?? null);
      setSentTo(
        payStyle === "direct"
          ? {
              amount: formatAssetLabel(w.paymentNote.amountWei, w.paymentNote.asset),
              to: payRecipient.kind === "name" ? `@${payRecipient.name}` : shortTag(payTag, 8, 10),
            }
          : null
      );
      payTrack.current = { chainId: network.chainId, request: Boolean(request), note: Boolean(pack.note) };
      pendingShare.current = {
        blob: share,
        amountLabel: {
          shown: formatAssetLabel(w.paymentNote.amountWei, w.paymentNote.asset),
          // the share text keeps every unit
          exact: `${formatAssetAmountExact(w.paymentNote.amountWei, w.paymentNote.asset)} ${assetLabel(w.paymentNote.asset)}`,
        },
      };
      pendingClaimLink.current = payStyle === "bearer";
      phoneSender.current = address;
      pendingLink.current = makeSentLink({
        code: share,
        chainId: network.chainId,
        pool: network.pool,
        asset: pack.asset,
        symbol: assetLabel(pack.asset),
        amountWei: pack.amountWei,
        nullifier: linkNullifier,
        note: pack.note,
      });
      setShareLocked(locked);
      setShareBlob(null);
      setMemoPosted(false);

      // Payment leaf commitment, for on-chain memo discovery
      if (payStyle === "direct" && isPayMemoLive()) {
        pendingMemo.current = {
          paymentCommitment: fieldToBytes32(w.publicInputs.newCommitment0),
          ticket: share,
          relay: relayOn,
          relayFirst: relayAvailable,
        };
      } else {
        pendingMemo.current = null;
      }

      // The change and the payment's code are money: keep them in this browser
      // before anything is sent. The change waits out of the balance until the
      // chain shows it (lib/claimSweep settles it if this tab never hears back);
      // the code goes under Sent links. A send that surely never went out drops both.
      // A code that can't be kept stops the send, like a change note that can't.
      if (pendingChange.current) await saveLocalNote({ ...pendingChange.current, sweepPending: true });
      keptBeforeSend.current = { changeId: pendingChange.current?.id ?? null, linkId: null };
      if (pendingLink.current) {
        await saveSentLink(pendingLink.current);
        keptBeforeSend.current.linkId = pendingLink.current.id;
      }

      setSentLabel(formatAssetLabel(pack.amountWei, pack.asset));
      if (relayOn) {
        setStatus("Sending through the Gloam relay…");
        const nullifier = fieldToBytes32(w.publicInputs.nullifier);
        const commitments = [fieldToBytes32(w.publicInputs.newCommitment0), fieldToBytes32(w.publicInputs.newCommitment1)] as const;
        const h = await sentOrLanded(
          () =>
            relayTransfer({
              chainId: network.chainId,
              proof: proofBytes,
              root: fieldToBytes32(w.publicInputs.root),
              nullifier,
              commitments,
              ...(linkCode ? { partnerCode: linkCode } : {}),
            }),
          { client: publicClientFor(network), pool: network.pool, mark: { nullifier, commitment: commitments[0] } },
          { onLooking: () => setStatus(LOOKING_ON_CHAIN) }
        );
        setRelayHash(h);
        setSuccessTitle("Sent privately");
        void import("@/lib/track").then(({ track }) => {
          track("private_send_submit", { relay: true });
        });
        return;
      }
      setStatus("Confirm the payment in your wallet…");
      const sendArgs = [
        proofBytes,
        fieldToBytes32(w.publicInputs.root),
        fieldToBytes32(w.publicInputs.nullifier),
        [fieldToBytes32(w.publicInputs.newCommitment0), fieldToBytes32(w.publicInputs.newCommitment1)],
      ] as const;
      // a post-quantum proof too large for one transaction: part of it first (lib/stagedWallet)
      const stagedSend = await stageWalletSpend(wagmiConfig, {
        chainId: network.chainId,
        pool: network.pool,
        spend: { functionName: "transfer", args: sendArgs },
        account: address as Address,
        client: publicClientFor(network),
        onStatus: setStatus,
      });
      if (stagedSend) writeContract({ ...stagedSend, chainId: network.chainId });
      else
        writeContract({
          address: network.pool,
          abi: shieldPoolAbi,
          functionName: "transfer",
          args: sendArgs,
          gas: gasFor(network.chainId, TRANSFER_GAS_LIMIT),
          chainId: network.chainId,
        });
      setSuccessTitle(
        payStyle === "direct" && isPayMemoLive()
          ? "Paid. Confirm the heads-up next"
          : "Sent privately"
      );
      void import("@/lib/track").then(({ track }) => {
        track("private_send_submit");
      });
    } catch (e) {
      // The relay may have sent it (a lost reply, a timeout): keep what was saved,
      // it settles from the chain. Any clear refusal means nothing went out.
      const maybeSent = relayMaybeSent(e);
      if (maybeSent) {
        setError(
          "The relay may have sent this payment. Your change and the payment's code are saved in this browser: they show in your balance and under Sent links once it lands."
        );
      } else {
        forgetUnsent();
        setError(walletErrorForPeople(e, "The payment didn't go through. Try again."));
      }
      keptBeforeSend.current = null;
      setBusy(false);
      setStatus(null);
      pendingChange.current = null;
      pendingShare.current = null;
      pendingMemo.current = null;
      pendingLink.current = null;
      pendingClaimLink.current = false;
      payTrack.current = null;
    }
  }

  /**
   * Pay from more than one balance (lib/multiNotePay): the same checks as one payment, then
   * each part through the Gloam relay, one after another, each from its own balance.
   */
  async function onMultiNoteSend() {
    const plan = multiPlan;
    if (plan?.kind !== "multi" || !selected || !address || !network.pool || !poseidonMode) return;
    const wrongNetwork = noteNetworkProblem(selected, network);
    if (wrongNetwork || multiBlocker) {
      setError(wrongNetwork ?? multiBlocker);
      return;
    }
    setError(null);
    setBusy(true);
    let run: MultiPayRun;
    try {
      const tag = await directTagNow();
      run = startMultiPayRun(plan, {
        net: network,
        asset: selected.asset,
        tag,
        toLabel:
          payRecipient.kind === "name"
            ? `@${payRecipient.name}`
            : (contacts.find((c) => c.tag === tag)?.label ?? shortTag(tag, 8, 10)),
        note: cleanPaymentNote(payNote) || undefined,
        partnerCode: payLinkCode() ?? undefined,
      });
    } catch (e) {
      setBusy(false);
      setError(walletErrorForPeople(e, "The payment didn't go through. Try again."));
      return;
    }
    await sendMultiRun(run, true);
  }

  /** Sends what is left of `run` (all of it the first time) and keeps its progress on screen. */
  async function sendMultiRun(run: MultiPayRun, first = false) {
    // the run's own network: a part's balance and its proof are of that vault only
    if (!address || !network.pool || run.chainId !== network.chainId || run.pool.toLowerCase() !== network.pool.toLowerCase()) {
      setBusy(false);
      setError("This payment is on another network. Switch back to finish it.");
      return;
    }
    setError(null);
    setShareBlob(null);
    setFlowNote(selected);
    setBusy(true);
    setMultiRunning(true);
    setMultiRun(run);
    const owner = address as Address;
    try {
      const end = await runMultiNotePayment(
        run,
        appMultiPayDeps(network, {
          owner,
          noteById: (id) => loadLocalNotes(owner, network).find((n) => n.id === id) ?? null,
          pathFor: note => notePath(note, true),
          onUpdate: setMultiRun,
          onStatus: setStatus,
        })
      );
      setMultiRun(end);
      if (first) {
        void import("@/lib/track").then(({ track }) => {
          track("private_send_submit", { relay: true, parts: end.parts.length });
        });
      }
      if (multiPayDone(end)) {
        // all of it landed: the amount goes, so another tap can't pay it again
        setSendAmount("");
        markPrivatePaid(network.chainId);
        countSendAfterClaim();
        countPerson("send", owner, network.testnet);
        if (request) countPerson("request", owner, network.testnet);
        void import("@/lib/track").then(({ track }) => {
          if (request) track("payment_request_paid", { chainId: network.chainId });
          if (end.note) track("private_note_added", { chainId: network.chainId });
          track("private_pay_success");
        });
        void import("@/lib/onboarding").then(({ markOnboardingStep }) => {
          markOnboardingStep("move");
          markOnboardingStep("shield");
        });
      }
    } finally {
      setMultiRunning(false);
      setBusy(false);
      setStatus(null);
      refreshNotes();
      void refreshTree();
    }
  }

  /** Closes a payment from several balances. The amount goes too, so it is never paid again by a stray tap. */
  function closeMultiRun() {
    const run = multiRun;
    setMultiRun(null);
    setSendAmount("");
    // back on a balance of the same asset, if one is left
    const same = run ? notes.filter((n) => n.asset.toLowerCase() === run.asset.toLowerCase()) : [];
    const largest = same.sort((a, b) => (BigInt(a.amountWei) > BigInt(b.amountWei) ? -1 : 1))[0];
    if (largest) setSelectedId(largest.id);
  }

  /** A part's balance is gone: the rest as a new payment, to review and send again. */
  function payRestOfMultiRun(rest: bigint) {
    const run = multiRun;
    closeMultiRun();
    if (run) setSendAmount(formatUnits(rest, assetDecimals(run.asset)));
  }

  async function scanInbox() {
    // Payments to the signed-in account's own Gloam address: read only once its account is
    // bound, so a signed-out page never lists anyone's payments.
    if (!address || !shownAccount) return;
    if (!isPayMemoLive()) {
      setInboxStatus(
        "Not available on this network yet. Ask the sender for a claim link."
      );
      return;
    }
    // the board, the vault reads and the list below are all of the network shown
    const scanKey = networkKey;
    if (noteNetworkProblem({ chainId: network.chainId, pool: network.pool }, network)) return;
    const run = ++scanRun.current;
    setScanning(true);
    setInboxStatus("Checking for payments to your Gloam address…");
    setInbox([]);
    try {
      const client = publicClientFor(network);
      // the vault's spends and notes are read before any message is opened, the same
      // read whatever the board holds: each payment below is then checked against
      // them in this browser (lib/vaultState), so no message decides what is asked
      const [memos, vault] = await Promise.all([fetchPaymentMemos(client), syncVaultState(client, network)]);
      if (!vault) throw new Error("This network has no vault yet.");
      const hits: { memo: ScannedMemo; label: string; ticket: string; note?: string }[] = [];
      const seen = new Set<string>();
      for (const m of memos) {
        try {
          const pack = await decodeNotePackage(m.ticket, undefined, {
            tryTagDecrypt: true,
          });
          // Anyone who knows your Gloam address can post a message to it, so only
          // a real, unclaimed payment is shown: the code must open the commitment
          // the message names, and that note must be in the vault and unspent.
          const commitment = fieldToHex(
            await noteCommitmentPoseidon(hexToField(pack.secret), BigInt(pack.amountWei), pack.asset)
          ).toLowerCase();
          if (commitment !== m.paymentCommitment.toLowerCase() || seen.has(commitment)) continue;
          // already in this balance: it landed on its own (lib/autoReceive) or was claimed here
          if (loadLocalNotes(address, network).some((n) => n.commitment.toLowerCase() === commitment)) continue;
          if (!network.pool || (pack.pool && pack.pool.toLowerCase() !== network.pool.toLowerCase())) continue;
          if (!vault.commitmentSeen(commitment)) continue;
          if (vault.isSpent(await paymentNullifier(pack.secret, commitment as Hex))) continue;
          seen.add(commitment);
          hits.push({
            memo: m,
            ticket: m.ticket,
            // a part of a payment from several of the payer's balances says which (lib/multiNotePay)
            label: `${formatAssetLabel(pack.amountWei, pack.asset)}${pack.part ? `, part ${pack.part.index} of ${pack.part.count}` : ""}`,
            note: pack.note,
          });
        } catch {
          /* not for us */
        }
      }
      // switched while scanning: these were the other network's payments
      if (shownNetworkKey.current !== scanKey) return;
      setInbox(hits);
      setInboxStatus(
        hits.length
          ? `Found ${hits.length} ${hits.length === 1 ? "payment" : "payments"} for you.`
          : "Nothing waiting. Payments to your Gloam address land in your balance on their own."
      );
    } catch {
      // an RPC error's text names the endpoint and the request: no use to read
      if (shownNetworkKey.current === scanKey) {
        setInboxStatus("Couldn't check for payments right now. Try again in a moment.");
      }
    } finally {
      if (run === scanRun.current) setScanning(false);
    }
  }

  /**
   * Move a claimed payment into a fresh note only this browser knows. Through
   * the relay when it is on; otherwise the wallet signs (and shows as sender).
   */
  async function secureNote(
    note: LocalNote,
    claim?: { claimed: true; note?: string },
    report = true
  ): Promise<SweepStatus> {
    const label = formatAssetLabel(note.amountWei, note.asset);
    const did = claim ? `Claimed ${label}` : `${label} is claimed`;
    const stillOpen = "Until it is secured, the person who sent it can still take it back.";
    // tried again with no one asking while the relay is on (lib/claimSweep secureClaimsInBackground)
    const next = secureNextStep(relayOn);
    const pending = { id: note.id, label, asset: note.asset };
    if (report) {
      setError(null);
      setImportOk(null);
    }
    const wrongNetwork = noteNetworkProblem(note, network);
    if (wrongNetwork) {
      if (report) setError(wrongNetwork);
      return "error";
    }
    setSecuringId(note.id);
    setBusy(true);
    setStatus("Securing this payment…");
    let outcome: SweepStatus = "error";
    try {
      const r = await secureClaim({
        note,
        relay: relayOn,
        sendWithWallet: async ({ pool, args }) => {
          const staged = await stageWalletSpend(wagmiConfig, {
            chainId: network.chainId,
            pool,
            spend: { functionName: "transfer", args: [args[0], args[1], args[2], [args[3][0], args[3][1]]] },
            account: address as Address,
            client: publicClientFor(network),
            onStatus: setStatus,
          });
          if (staged) return writeContractAsync({ ...staged, chainId: network.chainId });
          return writeContractAsync({
            address: pool,
            abi: shieldPoolAbi,
            functionName: "transfer",
            args: [args[0], args[1], args[2], [args[3][0], args[3][1]]],
            gas: gasFor(network.chainId, TRANSFER_GAS_LIMIT),
            chainId: network.chainId,
          });
        },
        onStage: setStatus,
      });
      void import("@/lib/track").then(({ track }) => {
        track("claim_secure", { reason: r.status, relay: relayOn, chainId: network.chainId });
      });
      outcome = r.status;
      if (r.status === "swept") countPerson("claim", address, network.testnet);
      if (r.status === "swept" && r.freshNote) {
        const fresh = loadLocalNotes(address).find(
          (n) => n.commitment.toLowerCase() === r.freshNote!.commitment.toLowerCase()
        );
        if (fresh) setSelectedId(fresh.id);
      }
      if (!report) {
        /* the caller says what happened */
      } else if (r.status === "swept") {
        setReceived({ amount: label, asset: note.asset, note: claim?.note });
        setImportOk({
          text: `${claim ? "Claimed and secured" : "Secured"} ${label}. Only you can spend it now, and the person who sent it can no longer take it back.`,
          note: claim?.note,
          next: claim ? { id: note.id, full: takeFirstClaim(), amount: label, asset: note.asset } : undefined,
        });
      } else if (r.status === "already_spent") {
        setImportOk({
          text: `${label} was claimed somewhere else before it was secured here, so it is not in this balance. If that was not you on another device, check with the person who sent it.`,
          note: claim?.note,
          tone: "danger",
        });
      } else if (r.status === "not_settled") {
        setImportOk({
          text: `${did}, but the payment has not reached the vault yet, so it is not in your balance and cannot be secured. It shows up once it lands; secure it then. ${stillOpen}`,
          note: claim?.note,
          tone: "warn",
          pending,
        });
      } else if (r.status === "unconfirmed" && !r.relayFailure) {
        setImportOk({
          text: `${did}. Securing it was sent and has not confirmed yet. It counts in your balance once it lands.`,
          note: claim?.note,
          tone: "warn",
          pending,
        });
      } else if (r.status === "bad_note") {
        setImportOk({
          text: "The amount in this payment does not match what it holds in the vault, so it cannot be secured.",
          tone: "danger",
        });
      } else if (r.relayFailure) {
        // the relay, not the chain: unreachable, turned it away, or its reply was lost (looked for on the chain first)
        const why = secureFailureReason({ step: "relay", ...r.relayFailure }, network.label);
        setImportOk({
          text: `${did}, but it is not secured yet: ${why}. ${next} ${stillOpen}`,
          note: claim?.note,
          tone: "warn",
          pending: { ...pending, why: `${why}. ${next}` },
        });
      } else {
        const why = /reject|denied|cancel/i.test(r.reason ?? "")
          ? "the wallet prompt was closed"
          : "it did not go through";
        setImportOk({
          text: `${did}, but it is not secured yet: ${why}. ${stillOpen}`,
          note: claim?.note,
          tone: "warn",
          pending: { ...pending, why: `Last try: ${why}.` },
        });
      }
    } catch (e) {
      // Said in terms of the part that failed, after its retries (lib/secureRetry): the chain, the
      // proving files or the connection. Anything else shows its first line only: viem's message
      // carries the whole RPC request (URL, body, call args).
      const failure = secureFailureOf(e);
      const short =
        (e as { shortMessage?: string } | null)?.shortMessage ??
        (e instanceof Error ? e.message.split("\n")[0] : "something went wrong");
      const msg = failure ? `${secureFailureReason(failure, network.label)}. ${next}` : `${short.replace(/\.$/, "")}.`;
      if (report) setImportOk({
        text: `${did}, but it is not secured yet: ${msg} ${stillOpen}`,
        note: claim?.note,
        tone: "warn",
        pending: { ...pending, why: msg },
      });
    }
    refreshNotes();
    void refreshTree();
    setBusy(false);
    setStatus(null);
    setSecuringId(null);
    return outcome;
  }

  /**
   * Claim a payment code into the connected wallet's private balance. Used by
   * Receive > Claim a payment and by Sent links > Take back, so a locked code
   * needs its phrase either way. The note is saved in this browser first (never
   * lost); the caller then secures it with secureNote, because the payer made
   * its secret and could spend it back until it moves. A payment already
   * claimed here is not counted twice, and one still waiting to be secured is
   * picked up again.
   */
  async function claimCode(
    code: string,
    passphrase?: string
  ): Promise<{ label: string; note?: string; local: LocalNote; isNew: boolean; already: boolean; demo: boolean }> {
    if (!network.pool || !address) {
      throw new Error(`${SIGN_IN_WORDS} first.`);
    }
    // A claimed payment lives in this browser: ask it to keep its storage.
    keepStorage();
    // the vault reads below must be of the network shown, where the claim is saved
    const switching = noteNetworkProblem({ chainId: network.chainId, pool: network.pool }, network);
    if (switching) throw new Error(switching);
    const pack = await decodeNotePackage(code, passphrase || undefined, {
      tryTagDecrypt: true,
    });
    const wrongNetwork = claimNetworkProblem(network, pack);
    if (wrongNetwork) throw new Error(wrongNetwork);
    // A locked code takes a moment to open: still on the network shown, and every read below goes to it.
    const stillSwitching = noteNetworkProblem({ chainId: network.chainId, pool: network.pool }, network);
    if (stillSwitching) throw new Error(stillSwitching);
    const claimClient = publicClientFor(network);

    const asset = pack.asset;
    const secret = pack.secret;
    let amount: bigint;
    try {
      amount = BigInt(pack.amountWei);
    } catch {
      throw new DeadCodeError("This payment has no readable amount.");
    }
    if (amount <= 0n) throw new DeadCodeError("This payment carries no value.");
    // The amount must be what the note holds: commitment = Poseidon(secret, amount, asset).
    const commitment = fieldToHex(
      await noteCommitmentPoseidon(hexToField(secret), amount, asset)
    );
    if (
      pack.commitment &&
      pack.commitment !== "0x" &&
      pack.commitment.toLowerCase() !== commitment.toLowerCase()
    ) {
      throw new DeadCodeError(
        "The amount in this payment does not match what it holds in the vault, so it was not claimed."
      );
    }
    const nullifier = fieldToHex(
      await noteNullifierPoseidon(hexToField(secret), hexToField(commitment))
    );
    const label = formatAssetLabel(pack.amountWei, asset);
    const demo = readDemo();
    // Spent before this browser saw it: most often claimed already (on another
    // device, or by whoever had the link), sometimes taken back by the sender.
    const moved =
      "This payment has already been claimed, so there is nothing left here. If you claimed it on another device, it is in your balance there. If not, check with the person who sent it.";

    const known = loadLocalNotes(address, network).find(
      (n) => n.commitment.toLowerCase() === commitment.toLowerCase()
    );
    if (known && !isUnsecuredClaim(known)) {
      if (known.status === "recovered" && !known.secured) throw new DeadCodeError(moved);
      return { label, note: pack.note, local: known, isNew: false, already: true, demo };
    }

    if (!known && !demo) {
      const spent = await claimClient
        .readContract({
          address: network.pool,
          abi: shieldPoolAbi,
          functionName: "isSpent",
          args: [nullifier],
        })
        .catch(() => false);
      if (spent) throw new DeadCodeError(moved);
    }

    const tree = await syncShieldTree(claimClient, network).catch(() => null);
    const idx = tree?.indexByCommitment.get(commitment.toLowerCase());
    // Not in the vault yet (still on its way, or a code nobody paid): kept, but
    // out of the balance until the vault shows it.
    const seenInVault =
      demo || idx != null
        ? true
        : await claimClient
            .readContract({ address: network.pool, abi: shieldPoolAbi, functionName: "commitmentSeen", args: [commitment] })
            .catch(() => false);
    const unfunded = !demo && idx == null && seenInVault !== true;

    const local: LocalNote = known ?? {
      id: claimNoteId(),
      chainId: network.chainId,
      pool: network.pool,
      asset,
      amountWei: pack.amountWei,
      commitment,
      secret,
      nullifier,
      bound: true,
      scheme: "poseidon",
      from: address,
      createdAt: Date.now(),
      status: "open",
      source: "local",
      leafIndex: idx ?? undefined,
      ...(demo ? {} : { unfunded }),
      // The payer's private note, kept with the balance (encrypted at rest).
      ...(pack.note ? { note: pack.note } : {}),
      // Recording demo: the pretend payer cannot take anything back.
      ...(demo ? { secured: true } : {}),
    };
    if (!known) saveLocalNote(local);
    else if (demo) updateLocalNote(known.id, { secured: true });
    setSelectedId(local.id);
    refreshNotes();
    void refreshTree();
    return { label, note: pack.note, local, isNew: !known, already: false, demo };
  }

  /** `afterBackup`: the backup step just finished or was skipped, so it isn't asked again. */
  async function onImportNote(afterBackup = false) {
    if (claimGate.current) return;
    // Nothing is opened or saved yet: a browser with no backup is asked for one first.
    if (!afterBackup && backupGate.needed()) {
      setError(null);
      setClaimBackupAsk(true);
      return;
    }
    claimGate.current = true;
    setClaimOpening(true);
    setError(null);
    setImportOk(null);
    try {
      const r = await claimCode(importText, importPassphrase);
      if (r.isNew) countLinkClaimed(importText);
      // in this browser's balance now: the tab no longer keeps the link
      dropClaimLink();
      setImportText("");
      setImportPassphrase("");
      if (r.already) {
        setImportOk({ text: `You already claimed ${r.label}.`, note: r.note });
        return;
      }
      if (r.demo) {
        setImportOk({
          text: `Claimed and secured ${r.label}. Only you can spend it now.`,
          note: r.note,
          next: { id: r.local.id, full: takeFirstClaim(), amount: r.label, asset: r.local.asset },
        });
        return;
      }
      await secureNote(r.local, { claimed: true, note: r.note });
    } catch (e) {
      // a code that can never be claimed: the tab stops filling the box with it
      if (e instanceof DeadCodeError) dropClaimLink();
      setError(walletErrorForPeople(e, "Couldn't open this payment. Check the code and try again."));
    } finally {
      claimGate.current = false;
      setClaimOpening(false);
    }
  }

  /**
   * Sent links > Take back: the same claim into the sender's own balance, then
   * secured, so the link stops working once the move lands.
   */
  async function takeBackLink(code: string, passphrase?: string): Promise<{ secured: boolean }> {
    const r = await claimCode(code, passphrase);
    if (r.already || r.demo) return { secured: true };
    const outcome = await secureNote(r.local, undefined, false);
    if (outcome === "already_spent") {
      throw new Error("Someone claimed it first, so there is nothing to take back.");
    }
    return { secured: outcome === "swept" };
  }

  /** The banner's button: secure every claimed payment still open to the payer, one at a time. */
  async function secureAll() {
    for (const n of unsecured) {
      if ((await secureNote(n)) !== "swept") return;
    }
  }

  // Sticky receive tag for direct private pay: the signed-in account's own, and none while signed out
  useEffect(() => {
    if (mode !== "receive" && mode !== "send") return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- saved contacts are the signed-in account's; read again each time Send opens
    if (mode === "send") setContacts(shownAccount ? loadContacts() : []);
    if (!shownAccount) return;
    void getOrCreateReceiveIdentity().then(setMyIdentity).catch(() => {
      /* crypto unavailable, or signed out meanwhile */
    });
  }, [mode, shownAccount, setMyIdentity]);

  // Payments found for one network are never listed on another: a switch clears the list.
  const shownNetworkKey = useRef(networkKey);
  useEffect(() => {
    if (shownNetworkKey.current === networkKey) return;
    shownNetworkKey.current = networkKey;
    setInbox([]);
    setInboxStatus(null);
  }, [networkKey, setInbox, setInboxStatus]);

  // Auto-scan inbox when opening Receive (if memo board live), again on a network switch,
  // and once a wallet connects (or another one does: the list starts over for it)
  useEffect(() => {
    if (mode !== "receive" || !isPayMemoLive() || !address || !shownAccount) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- opening Receive scans the payment-message board, which marks the scan as running
    void scanInbox();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- open-tab scan once per enter
  }, [mode, networkKey, address, shownAccount]);

  // Live preview when pasting a ticket (amount only, not a full claim)
  useEffect(() => {
    const t = importText.trim();
    if (!t || mode !== "receive") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- no text to preview: drop the last preview before the debounced check below
      setClaimPreview(null);
      return;
    }
    let cancelled = false;
    const handle = window.setTimeout(() => {
      void (async () => {
        try {
          if (isPayToTagSealed(t)) {
            const pack = await decodeNotePackage(t, undefined, {
              tryTagDecrypt: true,
            });
            if (!cancelled) {
              setLinkPack(pack);
              setClaimPreview({
                text: `A payment of ${formatAssetLabel(pack.amountWei, pack.asset)} for you, ready to claim.`,
                note: pack.note,
              });
            }
            return;
          }
          if (isEncryptedPackage(t) && !importPassphrase.trim()) {
            if (!cancelled) {
              setClaimPreview({ text: "This claim link is locked. Enter the phrase to see it." });
            }
            return;
          }
          const pack = await decodeNotePackage(
            t,
            importPassphrase || undefined
          );
          if (cancelled) return;
          setLinkPack(pack);
          setClaimPreview({
            text: `Looks like a payment of ${formatAssetLabel(pack.amountWei, pack.asset)}.`,
            note: pack.note,
          });
        } catch (e) {
          if (cancelled) return;
          // A wrong phrase keeps the claim screen up, to try again. Anything else has no
          // payment to show there: the whole of Receive comes back, with what is wrong.
          if (!isEncryptedPackage(t) || isPayToTagSealed(t)) setLinkOpen(false);
          setClaimPreview(
            e instanceof Error && e.message.includes("someone else")
              ? { text: e.message }
              : !isEncryptedPackage(t) && /^gloam\d?[a-z]?[.=]/.test(paymentCodeIn(t))
                ? { text: "This link is cut off or damaged. Paste the whole message it came in, or ask the sender to send it again." }
                : null
          );
        }
      })();
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [importText, importPassphrase, mode]);

  // Receive with a claim link: only that payment, through its claim (the box empties as it starts).
  const claimAlone = mode === "receive" && linkOpen && (importText.trim() !== "" || claimOpening);
  const linkCheck = useClaimStatus(claimAlone ? linkPack : null, network);
  const linkLocked = !linkPack && isEncryptedPackage(importText) && !isPayToTagSealed(importText);
  // once the claim has begun, the vault shows it spent by this very claim: never "Already claimed" over it
  const linkState: ClaimState = linkLocked ? "locked" : claimOpening ? "ready" : linkCheck.status;

  const working = busy || isPending || confirming;
  // The relay or the network has the last transaction: say Sent, with what it moves, while it confirms.
  const sentNow = Boolean(working && txHash && confirming && sentLabel);
  // What the spinner and the success note are about, read once per render.
  // eslint-disable-next-line react-hooks/refs -- each handler sets it together with busy, so the render that shows the spinner reads it current
  const busyAction = pendingAction.current;
  // The bar under Pay's and Cash out's buttons: from the tap to the transaction confirmed, full while the result shows.
  const payProgressOn =
    mode === "send" && !multiRun && ((working && (busyAction === "send" || busyAction === "memo")) || (showSuccess && Boolean(txHash)));
  const cashOutProgressOn = mode === "cashout" && ((working && busyAction === "cashout") || (showSuccess && Boolean(txHash)));
  const connectedOk = isConnected && onProduct;
  // Email sign-in (Gloam wallets) is what the wallet menu offers first, while the kit can run here.
  const embeddedState = useSyncExternalStore(onEmbeddedAvailability, embeddedAvailability, () => "starting" as const);
  const signInOffered = EMBEDDED_WALLETS && embeddedState !== "unavailable";
  const memoLive = isPayMemoLive();

  // Payment request: who asked (only a saved contact counts as known) and
  // whether a private balance can cover it on this network.
  const requestContact = request?.to
    ? (contacts.find((c) => c.tag === request.to)?.label ?? null)
    : null;
  const requestHint = ((): { text: string; addHref?: string } | null => {
    const asset = request?.asset;
    // mid-payment the list can drop the balance being spent: no "you have none" while it goes out
    if (!asset || !shieldLive || inFlow) return null;
    if (!requestNoteId) {
      return {
        text: `You have no private ${asset.symbol} on ${network.label} yet. Add some, then open this link again.`,
        addHref: "/app/vault?tab=shield",
      };
    }
    if (!selected) return null;
    if (selected.asset.toLowerCase() !== asset.address.toLowerCase()) {
      return {
        text: `This request is for ${asset.symbol}. The balance picked below holds ${assetLabel(selected.asset)}.`,
      };
    }
    const need = request.amount ? parseAssetAmount(request.amount, asset.address) : null;
    if (need && BigInt(selected.amountWei) < need) {
      // several balances together can pay it (lib/multiNotePay): Pay says how, under the amount
      const plan = planPayment(notes, network, selected.asset, need);
      if (plan.kind === "multi" || plan.kind === "single") return null;
      return {
        text:
          plan.kind === "short"
            ? `Your ${asset.symbol} balances hold ${formatAssetLabel(plan.available.toString(), selected.asset)} in all. Add more to pay it in full.`
            : `This needs more of your ${asset.symbol} balances than one payment can use. Add more to pay it in full.`,
        addHref: "/app/vault?tab=shield",
      };
    }
    return null;
  })();

  /** Why a payment from several balances can't go here (lib/multiNotePay), in plain words, or null. */
  const multiBlocker = ((): string | null => {
    if (multiPlan?.kind !== "multi") return null;
    if (payStyle === "bearer") {
      return `A claim link comes from one balance, and your largest is ${formatAssetLabel(multiPlan.parts[0]!.noteAmount.toString(), multiPlan.parts[0]!.note.asset)}. Pay their Gloam address to use more than one.`;
    }
    const fee = sendLinkFee(sendTypedWei);
    if (fee && !fee.paid) return "This link's partner fee needs one balance that covers the payment and the fee.";
    if (!memoLive) return "Paying from more than one balance needs this network's payment messages, which it doesn't have yet.";
    if (!relayAvailable) return "Paying from more than one balance goes through the Gloam relay, which is off right now.";
    if (!relayOn) return "Paying from more than one balance goes through the Gloam relay. Turn on Hide my wallet below.";
    if (gasHigh) return gasHighMessage(network.label);
    return null;
  })();

  /** Under the amount: why these balances can't pay it, or (a claim link) why not from several. */
  const multiLine = selected
    ? (multiNoteShortLine(multiPlan, selected.asset) ?? (payStyle === "bearer" && multiPlan?.kind === "multi" ? multiBlocker : null))
    : null;

  // The source, said before anything is confirmed: the network, the asset, and what it holds.
  const sourceName = networkName(network);
  const sameAsset = selected ? notes.filter((n) => n.asset.toLowerCase() === selected.asset.toLowerCase()) : [];
  const sameAssetWei = sameAsset.reduce((sum, n) => sum + BigInt(n.amountWei), 0n);
  /** The most these balances can pay when no one source covers the amount: all of them, or as many as one payment takes. */
  const coverable = multiPlan?.kind === "short" ? multiPlan.available : multiPlan?.kind === "too_many" ? multiPlan.most : null;
  // Cash out comes from one balance: another one here that covers the amount typed, if any.
  const cashOutTypedWei =
    mode === "cashout" && selected && cashOutRead.invalid && cashOutText.trim()
      ? parseAssetAmount(cashOutText.trim(), selected.asset)
      : null;
  const cashOutCover =
    cashOutTypedWei != null && cashOutTypedWei > noteWei
      ? (pickable.find((n) => n.id !== selected?.id && n.asset.toLowerCase() === selected!.asset.toLowerCase() && BigInt(n.amountWei) >= cashOutTypedWei) ?? null)
      : null;
  // The same asset on the other networks (this device's own records; nothing is asked or signed).
  const elsewhereSame = useSourcesElsewhere(selected ? assetLabel(selected.asset) : null);
  const elsewhereAny = useSourcesElsewhere(null);

  function selectMode(id: Mode) {
    setMode(id);
    setError(null);
    setStatus(null);
    setImportOk(null);
    setClaimPreview(null);
  }

  /**
   * Pay hands a wallet over to Cash out (nothing else changes): another address,
   * that address, and the amount typed in Pay (Cash out checks it).
   * The URL follows through selectMode (?mode=cashout), as for a tab click.
   */
  function payThisWallet(to: Address) {
    // an ENS name resolves per chain: what was found here is only good on this network
    ensHandoffNet.current = payRecipient.kind === "ens" ? networkKey : null;
    const h = cashOutHandoff(to, sendAmount);
    setCashOutDest(h.dest);
    setOtherTo(h.to);
    // none typed in Pay: the whole balance is written in, as when Cash out opens
    setCashOutInput(h.amount === "" ? null : h.amount);
    selectMode("cashout");
  }

  /**
   * A request link to a 0x address or an ENS name (lib/paymentRequest) takes
   * that same path on its own, once per request: when the address is known
   * (an ENS name once it is found), Cash out opens with the wallet, the amount
   * and the requested token's balance filled in. Nothing is sent: the payer
   * still checks it and presses Cash out. Deferred like a claim link, so the
   * mode reaches the URL after the first render has synced it.
   */
  const handedOffRequest = useRef<PaymentRequest | null>(null);
  /**
   * The network an ENS name was resolved on when Pay handed its wallet to Cash out. A
   * switch of network clears that wallet: the name may point elsewhere there (GHSA-wxv6),
   * so it is looked up again from Pay (30 November sweep).
   */
  const ensHandoffNet = useRef<NetworkKey | null>(null);
  useEffect(() => {
    if (!ensHandoffNet.current || ensHandoffNet.current === networkKey) return;
    ensHandoffNet.current = null;
    handedOffTo.current = null;
    setOtherTo("");
  }, [networkKey]);
  /** The wallet a request was handed off to Cash out with: a cash out from a partner's link counts only when it pays this one. */
  const handedOffTo = useRef<Address | null>(null);
  useEffect(() => {
    if (!request || !isWalletRequest(request) || handedOffRequest.current === request) return;
    if (mode !== "send" || !payWalletTo || recipientTag !== request.to) return;
    const to = payWalletTo;
    const amount = request.amount ?? "";
    const t = window.setTimeout(() => {
      handedOffRequest.current = request;
      handedOffTo.current = to;
      ensHandoffNet.current = payRecipient.kind === "ens" ? networkKey : null;
      const h = cashOutHandoff(to, amount);
      setCashOutDest(h.dest);
      setOtherTo(h.to);
      setCashOutInput(h.amount === "" ? null : h.amount);
      setMode("cashout");
      setError(null);
      setStatus(null);
      setImportOk(null);
      setClaimPreview(null);
    }, 0);
    return () => window.clearTimeout(t);
  }, [request, mode, payWalletTo, recipientTag, setImportOk, networkKey, payRecipient.kind]);

  // The URL and the mode follow each other. The app nav's Pay privately,
  // Receive and Cash out links only change ?mode= on a page already showing
  // Pay, so a new ?mode= switches the mode as a tab click would; and a mode
  // picked here, or by a claim or request link, is written back (fragment
  // kept) so the nav and a reload show the same thing.
  const urlMode = moveModeFromParam(searchParams.get("mode"));
  const modeNow = useRef(mode);
  useEffect(() => {
    modeNow.current = mode;
  }, [mode]);
  useEffect(() => {
    if (urlMode === modeNow.current) return;
    setMode(urlMode);
    setError(null);
    setStatus(null);
    setImportOk(null);
    setClaimPreview(null);
  }, [urlMode, setImportOk]);
  useEffect(() => {
    const next = searchWithMoveMode(window.location.search, mode);
    if (next === null) return;
    // No state object: Next skips a replaceState that carries its own state, and
    // then the nav's useSearchParams would not see the new mode.
    window.history.replaceState(null, "", window.location.pathname + next + window.location.hash);
  }, [mode]);

  /**
   * An action picked after a claim (AfterClaimNext): open that part of Pay with
   * the claimed balance already picked, and bring it into view. "receive" goes
   * to the Gloam address, where getting paid privately starts.
   */
  function afterClaimGo(id: Mode) {
    // Cash out right after a claim opens on the balance just claimed (or the note securing it made).
    const claimed = importOk?.next?.id;
    if (id === "cashout" && claimed) {
      const pick = notes.find((n) => n.id === claimed || n.sweptFrom?.id === claimed);
      if (pick) setSelectedId(pick.id);
      // a fresh cash out of it: no amount typed earlier carries over, the whole balance is written in
      setCashOutInput(null);
    }
    selectMode(id);
    window.setTimeout(() => {
      const el = document.getElementById(id === "receive" ? "gloam-address" : "pay-card");
      if (!el) return;
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
      if (id === "receive") el.focus({ preventScroll: true });
    }, 0);
  }

  // every token the chain knows, so a note a swap brought in (WETH, a stock token) shows its logo too
  const shieldTokens = knownTokens(network.chainId);
  const logoIdFor = (asset: string): string | null => {
    // the chain's own coin: HYPE on Elysium, BNB on BNB Chain, ETH elsewhere
    if (isNativeAsset(asset)) return nativeTokenFor(network.chainId).id;
    return (
      shieldTokens.find((t) => t.address.toLowerCase() === asset.toLowerCase())?.id ??
      asset
    );
  };

  // A cash out just scheduled: said under the form, and in place of it once the whole balance is waiting to go out.
  const scheduledLine = scheduledNotice ? (
    <div className="rounded-[16px] bg-sealed-soft px-4 py-3.5 text-[13px] leading-relaxed text-foreground">
      {scheduledNotice.count && scheduledNotice.count > 1 && scheduledNotice.until
        ? `${scheduledNotice.count} pieces, ${scheduledNotice.label} in all, scheduled to go out between ${aboutTime(scheduledNotice.at)} and ${aboutTime(scheduledNotice.until).replace(/^about /, "")}. You can close Gloam: the relay sends each one then.`
        : `Cash out of ${scheduledNotice.label} scheduled for ${aboutTime(scheduledNotice.at)}. You can close Gloam: the relay sends it then.`}
    </div>
  ) : null;

  const connectPrompt = (action: string) => (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-surface px-4 py-3">
      <p className="text-[14px] text-mute">
        {!isConnected
          ? signInOffered
            ? `Sign in to ${action}.`
            : `Connect a wallet to ${action}.`
          : `Switch to ${network.label} to ${action}.`}
      </p>
      <WalletMenu />
    </div>
  );

  return (
    <>
      <div className="grid items-start gap-6">
        {/* Send, Receive and Cash out are picked in the Vault's own row
            (VaultHub: Pay privately, Receive, Cash out) through ?mode=, so
            the card has no row of its own; the first block sits at the top. */}
        <div id="pay-card" className="gl-card min-w-0 scroll-mt-24 p-5 sm:p-7 [&>*:first-child]:mt-0">
          <DevKeysBanner compact />

          {/* A title with no line under it: the page titles it, and From and To say the rest, as on Add. Receive titles its own parts. */}
          {mode !== "receive" && (
            <h2 className="gl-action-title t-title text-foreground">{mode === "cashout" ? "Cash out" : "Pay privately"}</h2>
          )}

          {!poseidonMode && (
            <p className="mt-5 rounded-xl bg-warn-soft px-4 py-3 text-[13.5px] leading-relaxed text-warn">
              The private vault is not connected right now. Try again shortly.
            </p>
          )}

          {request && (mode === "send" || (mode === "cashout" && isWalletRequest(request))) && (
            <PaymentRequestBanner
              request={request}
              contactLabel={requestContact}
              currentNetwork={networkKey}
              onSwitchNetwork={setNetworkKey}
              onDismiss={() => setRequest(null)}
              balanceHint={requestHint}
              partnerName={partnerName}
            />
          )}
          {request && requestChanged && mode === "send" && (
            <p role="alert" className="mt-3 rounded-xl bg-warn-soft px-4 py-3 text-[13.5px] leading-relaxed text-warn">
              This request just changed. Check who you&apos;re paying and how much before you send.
            </p>
          )}

          {unsecured.length > 0 && poseidonMode && !(claimAlone && claimOpening) && (
            <div className="mt-5 rounded-[18px] border border-line bg-surface px-5 py-4 text-[13.5px] leading-relaxed">
              <p className="flex items-center gap-2 font-medium text-foreground">
                {relayOn && <Spinner />}
                {unsecured.length === 1
                  ? `Finishing your ${formatAssetLabel(unsecured[0]!.amountWei, unsecured[0]!.asset)}`
                  : `Finishing ${unsecured.length} payments you claimed`}
              </p>
              <p className="mt-1 text-soft">
                {unsecured.length === 1
                  ? "It's claimed. One last step moves it into a balance only you hold. Until then, the person who sent it can still take it back."
                  : "They're claimed. One last step moves them into a balance only you hold. Until then, the people who sent them can still take them back."}
                {!relayOn && " With the relay off, your wallet signs this step and shows as the sender."}
              </p>
              {finishWhy && <p className="mt-1.5 text-[12.5px] text-mute">{finishWhy}</p>}
              {isConnected && (onProduct || relayOn) ? (
                <button
                  type="button"
                  onClick={() => void secureAll()}
                  disabled={working}
                  className="btn btn-ink btn-sm mt-3"
                >
                  {securingId ? (
                    <>
                      <Spinner />
                      <span className="truncate">{status ? shortStatus(status) : "Securing…"}</span>
                    </>
                  ) : unsecured.length === 1 ? (
                    "Finish now"
                  ) : (
                    "Finish them now"
                  )}
                </button>
              ) : (
                <div className="mt-3">{connectPrompt("finish it")}</div>
              )}
            </div>
          )}

          {importOk?.next ? (
            <AfterClaimNext
              key={importOk.next.id}
              full={importOk.next.full}
              amountLabel={importOk.next.amount}
              text={importOk.text}
              note={importOk.note}
              swapHref={canSwapAfterClaim(network.chainId, importOk.next.asset, address) ? "/app/vault?tab=swap" : null}
              onSend={() => afterClaimGo("send")}
              onGetPaid={() => afterClaimGo("receive")}
              onCashOut={() => afterClaimGo("cashout")}
            />
          ) : importShown && !finishWhy && (
            <div
              className={`mt-5 flex items-start gap-3 rounded-xl px-4 py-3 text-[13.5px] leading-relaxed text-foreground ${
                importShown.tone === "danger"
                  ? "bg-danger-soft"
                  : importShown.tone === "warn"
                    ? "bg-warn-soft"
                    : "bg-sealed-soft"
              }`}
              role={importShown.tone === "danger" ? "alert" : undefined}
              aria-live="polite"
            >
              <span
                className={`mt-0.5 ${
                  importShown.tone === "danger"
                    ? "text-danger"
                    : importShown.tone === "warn"
                      ? "text-warn"
                      : "text-sealed"
                }`}
                aria-hidden
              >
                {importShown.tone ? <LockIcon size={14} /> : <CheckIcon />}
              </span>
              <span className="min-w-0">
                <span className="block">{importShown.text}</span>
                {importShown.note && (
                  <PaymentNoteLine
                    note={importShown.note}
                    label="Their note"
                    className="mt-1 text-soft"
                  />
                )}
              </span>
            </div>
          )}

          {shieldLive && payCardShows(notes.length, heldNote) === "form" && mode !== "receive" ? (
            <>
              <section className="mt-6">
                <BalancePicker
                  label={`${mode === "cashout" ? "Cash out from" : "Pay from"} ${sourceName}`}
                  value={selected?.id ?? null}
                  onChange={setSelectedId}
                  disabled={Boolean(heldNote)}
                  options={pickable.map((n) => {
                    const exposed = isUnsecuredClaim(n);
                    const kind = exposed
                      ? "Claimed, not secured yet"
                      : isClaimedNote(n) || isSecuredClaim(n) || !n.txHash
                        ? "Claimed"
                        : n.cashOutPlan || n.id.startsWith("co-")
                          ? "Set aside to cash out"
                          : n.id.startsWith("chg-")
                            ? "Change from a payment"
                            : "Added";
                    const day = new Date(n.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" });
                    return {
                      id: n.id,
                      mark: <AssetMark id={logoIdFor(n.asset)} symbol={assetLabel(n.asset)} size={32} />,
                      // two places, cut down, never rounded up: the field and Max keep every unit
                      title: (
                        <>
                          {formatAssetAmount(n.amountWei, n.asset)} <span className="text-mute">{assetLabel(n.asset)}</span>
                        </>
                      ),
                      network: network.label,
                      sub: exposed ? `${kind}, ${day}` : day,
                      warn: exposed,
                      extra: n.note ? <PaymentNoteLine note={n.note} className="mt-0.5 text-[12px] text-soft" /> : undefined,
                    };
                  })}
                />
              {selected && (
                  <p className="tnum mt-2 text-[12.5px] leading-relaxed text-mute">
                    {mode === "send" && sameAsset.length > 1
                      ? `${formatAssetLabel(sameAssetWei, selected.asset)} on ${sourceName} in ${sameAsset.length} balances. One payment can use several of them.`
                      : `${formatAssetLabel(noteWei, selected.asset)} available in this balance on ${sourceName}.`}
                  </p>
                )}
              </section>

              {mode === "send" && (
                <div className="mt-6 space-y-5">
                  {/* Same mental model as public Send: To + Amount. A claim
                      link is the way to pay someone who has never used Gloam,
                      so it sits next to the address, not under the form. */}
                  <div>
                    <p id="pay-to" className="text-[13px] text-mute">
                      To
                    </p>
                    <div
                      role="radiogroup"
                      aria-labelledby="pay-to"
                      className="mt-2 grid grid-cols-1 gap-2 min-[400px]:grid-cols-2"
                    >
                      {(
                        [
                          ["direct", "Gloam address", "They already use Gloam"],
                          ["bearer", "Claim link", "Anyone, even new to Gloam"],
                        ] as const
                      ).map(([style, label, hint]) => {
                        const active = payStyle === style;
                        return (
                          <button
                            key={style}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => {
                              if (style === "bearer") setRecipientTag("");
                              else setSendPassphrase("");
                              setPayStyle(style);
                            }}
                            className={`flex min-h-[60px] min-w-0 items-start gap-3 rounded-[14px] border px-3.5 py-3 text-left transition-colors ${
                              active
                                ? "border-foreground bg-panel"
                                : "border-line hover:border-line-strong hover:bg-surface"
                            }`}
                          >
                            <span
                              aria-hidden
                              className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border transition-colors ${
                                active ? "border-foreground bg-foreground" : "border-line-strong"
                              }`}
                            >
                              {active && <span className="h-2 w-2 rounded-full bg-panel" />}
                            </span>
                            <span className="min-w-0">
                              <span className="block text-[14.5px] leading-snug text-foreground">{label}</span>
                              <span className="mt-0.5 block text-[12px] leading-snug text-mute">{hint}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    {payStyle === "bearer" ? (
                      <div className="mt-3">
                        <p className="text-[12.5px] leading-relaxed text-mute">
                          You get a link to send any way you like. They tap it and
                          claim in Gloam. Anyone with the link can claim it, so add
                          a phrase to lock it and share the phrase separately.
                        </p>
                        <label
                          htmlFor="send-pass"
                          className="mt-4 block text-[13px] text-mute"
                        >
                          Phrase (optional)
                        </label>
                        <input
                          id="send-pass"
                          type="text"
                          autoComplete="off"
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          value={sendPassphrase}
                          onChange={(e) => setSendPassphrase(e.target.value)}
                          placeholder="e.g. coffee-tuesday"
                          className="gl-input mt-2"
                        />
                      </div>
                    ) : (
                    <>
                    <label htmlFor="recv-tag" className="sr-only">
                      {toKind === "name" ? "Their Gloam name" : toKind === "gloam" ? "Their Gloam address" : "Their wallet address or ENS name"}
                    </label>
                    {/* one box: what they're paid at, and what kind it is in a dropdown at its end */}
                    <div className="gl-inputcard mt-3 flex items-center gap-1 rounded-[14px] py-1.5 pl-3.5 pr-1.5">
                      {toKind === "name" && <span className="text-[15px] text-mute">@</span>}
                      <input
                        id="recv-tag"
                        value={shownTo}
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        onChange={(e) => {
                          const v = toValue(e.target.value.trim(), pickedToKind);
                          setRecipientTag(v);
                          if (isReceiveTag(v) || v.startsWith("@")) setPayStyle("direct");
                          else if (v === "") setPayStyle("direct");
                        }}
                        placeholder={TO_PLACEHOLDER[toKind]}
                        className="tnum h-10 min-w-0 flex-1 bg-transparent text-[15px] text-foreground outline-none! placeholder:text-faint"
                      />
                      {GLOAM_NAMES_ADDRESS && (
                        <Select
                          variant="pill"
                          align="end"
                          className="shrink-0"
                          label="Pay to"
                          value={toKind}
                          onChange={(k) => {
                            setPickedToKind(k);
                            const v = toValue(recipientTag.replace(/^@/, ""), k);
                            setRecipientTag(v);
                            if (v.startsWith("@")) setPayStyle("direct");
                          }}
                          options={TO_KINDS}
                        />
                      )}
                    </div>
                    {payToWallet ? (
                      <div
                        id="pay-wallet"
                        className="mt-3 rounded-[14px] border border-line bg-surface px-4 py-3.5"
                      >
                        {payRecipient.kind === "badAddress" ? (
                          <p role="alert" className="text-[12.5px] leading-relaxed text-danger">
                            That 0x address looks mistyped. Check it and paste it again.
                          </p>
                        ) : (
                          <>
                            {payWalletTo && (
                              <p className="text-[14.5px] leading-snug text-foreground">
                                That&apos;s a public wallet
                                {/* the To field shows little of a pasted 0x on a phone: say which one, to check it */}
                                {payRecipient.kind === "address" && (
                                  <span className="tnum text-mute"> · {shortAddress(payWalletTo)}</span>
                                )}
                              </p>
                            )}
                            {payRecipient.kind === "ens" && (
                              <p aria-live="polite" className={`tnum text-[12.5px] leading-snug text-mute ${payWalletTo ? "mt-1" : ""}`}>
                                {ensLookup.status === "found"
                                  ? `${payRecipient.name} · ${shortAddress(ensLookup.address)}`
                                  : ensLookup.status === "none"
                                    ? "No address found for that name."
                                    : ensLookup.status === "unsafe"
                                      ? `${payRecipient.name} · ${shortAddress(ensLookup.address)}`
                                      : "Looking up name…"}
                              </p>
                            )}
                            {ensLookup.status === "found" && ensLookup.source === "mainnet" && (
                              <p className="mt-1 text-[12.5px] leading-relaxed text-mute">
                                This name has no {network.label} address set, so this is its Ethereum address. It&apos;s a
                                regular wallet, so the same owner holds it on {network.label}.
                              </p>
                            )}
                            {ensLookup.status === "unsafe" && (
                              <p role="alert" className="mt-1 text-[12.5px] leading-relaxed text-danger">
                                This name only has an Ethereum address, and it&apos;s a smart account. It may not
                                belong to them on {network.label}. Ask them for their {network.label} address.
                              </p>
                            )}
                            {payWalletTo && (
                              <>
                                <p className="mt-2 text-[12.5px] leading-relaxed text-mute">
                                  Gloam pays it from your private balance. It arrives in their wallet like a normal
                                  transfer, and it doesn&apos;t show which Gloam balance paid it. The amount and their address are public.
                                </p>
                                <button
                                  type="button"
                                  onClick={() => payThisWallet(payWalletTo)}
                                  className="btn btn-ink mt-3"
                                >
                                  Send to public wallet
                                </button>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    ) : isReceiveTag(recipientTag) && !isPayableReceiveTag(recipientTag) ? (
                      <p role="alert" className="mt-2 text-[12.5px] leading-relaxed text-danger">
                        That Gloam address looks incomplete or mistyped. Copy it again from their Receive page.
                      </p>
                    ) : payRecipient.kind === "name" && nameLookup.status !== "off" && nameLookup.status !== "idle" ? (
                      nameLookup.status === "blocked" ? (
                        <p role="alert" className="mt-2 text-[12.5px] leading-relaxed text-danger">
                          @{payRecipient.name} can&apos;t be paid on Gloam. Paste their Gloam address instead.
                        </p>
                      ) : nameLookup.status === "error" ? (
                        <p role="alert" className="mt-2 text-[12.5px] leading-relaxed text-danger">
                          Could not look up @{payRecipient.name} just now. Try again in a moment.
                        </p>
                      ) : nameLookup.status === "none" ? (
                        <p role="alert" className="mt-2 text-[12.5px] leading-relaxed text-danger">
                          No one has @{payRecipient.name} yet. Check the spelling.
                        </p>
                      ) : (
                        <p aria-live="polite" className="tnum mt-2 text-[12.5px] leading-relaxed text-mute">
                          {nameLookup.status === "found"
                            ? `@${nameLookup.record.name} · ${shortTag(nameLookup.record.tag, 8, 14)}`
                            : "Looking up name…"}
                        </p>
                      )
                    ) : null}
                    {/* Paying yourself is allowed and useful: a quiet line, no warning and no extra step. */}
                    {payingSelf && (
                      <p aria-live="polite" className="mt-2 text-[12.5px] leading-relaxed text-mute">
                        {OWN_GLOAM_ADDRESS_NOTE}
                      </p>
                    )}
                    {(contacts.length > 0 || isReceiveTag(recipientTag)) && (
                      <div className="mt-3 flex flex-wrap items-center gap-1.5">
                        {contacts.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            aria-pressed={recipientTag === c.tag}
                            onClick={() => setRecipientTag(c.tag)}
                            className="gl-chip"
                          >
                            {c.label}
                          </button>
                        ))}
                        {isReceiveTag(recipientTag) && (
                          <button
                            type="button"
                            className="gl-chip bg-transparent! text-foreground!"
                            onClick={() => {
                              const label =
                                window.prompt("Save contact as", request?.name ?? "Friend") ?? "";
                              if (!label.trim()) return;
                              upsertContact(label, recipientTag);
                              setContacts(loadContacts());
                            }}
                          >
                            + Save to contacts
                          </button>
                        )}
                      </div>
                    )}
                    </>
                    )}
                  </div>

                  <div>
                    <label htmlFor="pay-amt" className="text-[13px] text-mute">
                      Amount
                    </label>
                    <div className="gl-inputcard mt-2 flex items-center gap-3 rounded-[16px] py-2 pl-4 pr-2">
                      <input
                        id="pay-amt"
                        ref={sendAmountRef}
                        inputMode="decimal"
                        autoComplete="off"
                        value={sendAmount}
                        onChange={(e) => setSendAmount(amountChars(e.target.value))}
                        placeholder="0.00"
                        className="gl-amount-input tnum min-w-0 flex-1 bg-transparent text-[32px] font-light leading-[1.25] tracking-[-0.02em] text-foreground outline-none! placeholder:text-faint"
                      />
                      {selected && (
                        <span className="shrink-0 text-[15px] text-mute">
                          {assetLabel(selected.asset)}
                        </span>
                      )}
                    </div>
                    <AmountProblem value={sendAmount} decimals={selected ? assetDecimals(selected.asset) : undefined} />
                    {selected && (
                      <CashOutPercentChips
                        balance={BigInt(selected.amountWei)}
                        decimals={assetDecimals(selected.asset)}
                        current={sendTypedWei}
                        maxActive={sendTypedWei !== null && sendTypedWei === BigInt(selected.amountWei)}
                        onPick={setSendAmount}
                        onMax={() => setSendAmount(maxEth)}
                        disabled={working}
                      />
                    )}
                    {(() => {
                      const amt = selected ? parseAssetAmount(sendAmount, selected.asset) : null;
                      const f = sendLinkFee(amt);
                      if (!f || !selected || amt == null) return null;
                      if (f.paid)
                        return (
                          <p className="tnum mt-2 text-[13px] text-mute">
                            {feeLine(f.name, f.amount, selected.asset)}: paid on an earlier try, not sent again.
                          </p>
                        );
                      const short = coverProblem(selected, amt, f.amount, f.name);
                      return (
                        <p className={`tnum mt-2 text-[13px] ${short ? "text-warn" : "text-foreground"}`}>
                          {feeLine(f.name, f.amount, selected.asset)}
                          <span className="block text-[12px] text-mute">
                            {short ? "Your balance can't cover the payment and this fee." : `Set by ${f.name} (${f.label}), paid privately before the payment.`}
                          </span>
                        </p>
                      );
                    })()}
                    {selected && !multiRun && !payToWallet && multiLine && (
                      <p role="alert" className="tnum mt-2 text-[13px] leading-relaxed text-warn">
                        {multiLine}
                      </p>
                    )}
                    {/* No one source covers it: change the amount, or pick another network yourself. */}
                    {selected && !multiRun && !payToWallet && coverable != null && (
                      <div className="mt-2">
                        <p className="text-[13px] leading-relaxed text-foreground">
                          No one source covers {formatAssetLabel(sendTypedWei ?? 0n, selected.asset)}. Nothing is moved between networks for you.
                        </p>
                        {coverable > 0n && (
                          <button
                            type="button"
                            onClick={() => setSendAmount(formatUnits(coverable, assetDecimals(selected.asset)))}
                            className="btn btn-quiet btn-sm mt-2 h-10 cursor-pointer bg-surface focus-visible:ring-2 focus-visible:ring-foreground/50"
                          >
                            Pay {formatAssetLabel(coverable, selected.asset)} instead
                          </button>
                        )}
                        <SourcesElsewhere
                          rows={elsewhereSame}
                          verb="Pay"
                          title={`${assetLabel(selected.asset)} on your other networks, each a separate source`}
                        />
                      </div>
                    )}
                  </div>

                  {multiPlan && !multiRun && !payToWallet && !(payStyle === "bearer" && multiPlan.kind === "multi") && (
                    <MultiNotePlanCard
                      plan={multiPlan}
                      blocker={multiBlocker}
                      onUseBalance={setSelectedId}
                      disabled={working}
                    />
                  )}

                  <PayNoteField
                    value={payNote}
                    open={noteOpen}
                    onOpen={setNoteOpen}
                    onChange={setPayNote}
                    fromRequest={Boolean(request?.note) && cleanPaymentNote(payNote) === request?.note}
                    bearer={payStyle === "bearer" && !recipientTag.trim()}
                    locked={Boolean(sendPassphrase.trim())}
                  />

                  {gasHigh && <RelayGasNotice status={relayStatus} label={network.label} />}
                  <PrivacyCard
                    title="Hide my wallet"
                    line={relayOn ? "Gloam sends it for you, so your wallet never shows up next to it." : "Your wallet shows as the sender on the explorer."}
                    on={relayOn}
                    available={relayAvailable}
                    reason="The relay that hides your wallet is offline right now."
                    onToggle={(v) => {
                      setRelayOn(v);
                      setRelayPreferred(v);
                    }}
                    disabled={working}
                  />

                  {multiRun && (
                    <MultiNoteProgress
                      run={multiRun}
                      running={multiRunning}
                      explorerTx={(h) => network.explorerTx(h)}
                      onRetry={() => void sendMultiRun(multiRun)}
                      onPayRest={payRestOfMultiRun}
                      onDone={closeMultiRun}
                    />
                  )}

                  {!connectedOk ? (
                    connectPrompt("pay privately")
                  ) : multiRun && !multiRunning ? null : (
                    <div className="relative">
                    <button
                      type="button"
                      disabled={
                        !isConnected ||
                        !onProduct ||
                        !selected ||
                        matchesChain === false ||
                        treeLoading ||
                        !relayChecked ||
                        working ||
                        payToWallet ||
                        requestAssetMismatch ||
                        (payStyle !== "bearer" && !recipientTag.trim()) ||
                        (payStyle === "direct" && payRecipient.kind === "name" && nameLookup.status !== "found") ||
                        // more than this balance: only as several payments, and only when nothing stands in the way
                        (multiPlan != null && (multiPlan.kind !== "multi" || Boolean(multiBlocker)))
                      }
                      onClick={() => {
                        // a request that changed after it was read: this tap confirms it, the next one sends
                        if (requestChanged) {
                          setRequestChanged(false);
                          return;
                        }
                        if (recipientTag.trim()) setPayStyle("direct");
                        if (multiParts > 0) void onMultiNoteSend();
                        else void onPrivateSend();
                      }}
                      className="btn btn-ink btn-lg btn-block"
                    >
                      {requestChanged && !working ? (
                        "I've checked the new request"
                      ) : requestAssetMismatch && !working ? (
                        `You have no private ${request?.asset?.symbol ?? "balance for this"}`
                      ) : working &&
                      (busyAction === "send" ||
                        busyAction === "memo" ||
                        multiRunning) ? (
                        sentNow && !multiRunning && busyAction === "send" ? (
                          <>
                            <SentCheck />
                            <span className="truncate">Sent {sentLabel}</span>
                          </>
                        ) : (
                          <>
                            <Spinner />
                            <span className="truncate">{shortStatus(status)}</span>
                          </>
                        )
                      ) : treeLoading ? (
                        "Syncing your balance…"
                      ) : payStyle === "bearer" ? (
                        "Make the claim link"
                      ) : !recipientTag.trim() ? (
                        // greyed out for one reason only: say it, as Solana's Pay does
                        "Enter who to pay"
                      ) : multiParts > 0 ? (
                        `Send privately as ${multiParts} payments`
                      ) : (
                        "Send privately"
                      )}
                    </button>
                      <FlowProgress
                        className="pointer-events-none absolute inset-x-6 -bottom-[9px]"
                        active={payProgressOn}
                        share={flowShare({ status, sent: sentNow, done: showSuccess && Boolean(txHash) })}
                      />
                    </div>
                  )}
                  {/* Before the tap: what stays hidden and who makes the proof, in one quiet line (what shows of the wallet is the Hide my wallet card's line) */}
                  {connectedOk && !payToWallet && !(multiRun && !multiRunning) && (
                    <p className="-mt-1 text-center text-[12.5px] text-mute">
                      {payStyle === "bearer" && !recipientTag.trim() ? PAY_PRIVATE_LINE.bearer : PAY_PRIVATE_LINE.direct}
                    </p>
                  )}
                  {treeError && !treeLoading && matchesChain !== false && (
                    <p className="flex flex-wrap items-center justify-center gap-x-2 text-center text-[12.5px] text-warn">
                      Couldn&apos;t read the vault right now. The network may be busy.
                      <button
                        type="button"
                        onClick={() => void refreshTree()}
                        className="font-medium underline underline-offset-4"
                      >
                        Try again
                      </button>
                    </p>
                  )}
                  {matchesChain === false && (
                    <p className="flex flex-wrap items-center justify-center gap-x-2 text-center text-[12.5px] text-warn">
                      Your private balance is out of sync.
                      <button
                        type="button"
                        onClick={() => void refreshTree()}
                        className="font-medium underline underline-offset-4"
                      >
                        Refresh
                      </button>
                    </p>
                  )}
                  {shareBlob && (
                    <PaymentTicketShare
                      code={shareBlob}
                      amountLabel={shareAmountLabel?.shown}
                      shareLabel={shareAmountLabel?.exact}
                      locked={shareLocked}
                      onSaved={() => setSavedCode(shareBlob)}
                    />
                  )}
                </div>
              )}

              {mode === "cashout" && (
                <div className="mt-6 space-y-4">

                  {returnedRows.map((n) => (
                    <div key={n.id} className="rounded-[16px] bg-surface px-4 py-3.5 text-[13px] leading-relaxed">
                      <p className="text-foreground">
                        {`Your cash out of ${formatAssetLabel(n.amountWei, n.asset)} didn't go out, so nothing moved. It moves to a fresh private balance first, so its proof can't be used, then shows in your balance.`}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          dismissReturnedCashOut(n.id);
                          refreshNotes();
                        }}
                        className="mt-2 font-medium underline underline-offset-4"
                      >
                        Got it
                      </button>
                    </div>
                  ))}

                  {leftoverRows.map((n) => (
                    <PieceLeftover
                      key={n.id}
                      note={n}
                      busy={working}
                      scheduling={leftoverBusy === n.id}
                      onSchedule={() => void scheduleLeftover(n)}
                      onKeep={() => {
                        keepPiece(n.id);
                        refreshNotes();
                      }}
                    />
                  ))}

                  {selected && (
                    <div className="gl-inputcard p-[16px] sm:p-5">
                      <label htmlFor="cashout-amt" className="text-[13px] text-mute">
                        Amount
                      </label>
                      <div className="mt-2 flex items-center gap-2">
                        <input
                          id="cashout-amt"
                          inputMode="decimal"
                          autoComplete="off"
                          ref={cashOutInputRef}
                          // The whole balance is real text here until something else is typed. Cleared,
                          // the field is empty and cashes out nothing: a muted 0.00, never a value.
                          value={cashOutText}
                          onChange={(e) => setCashOutInput(amountChars(e.target.value))}
                          placeholder="0.00"
                          aria-describedby={cashOutRead.empty || cashOutRead.invalid ? "cashout-amt-help" : undefined}
                          className="gl-amount-input gl-amount-plain tnum min-w-0 flex-1 bg-transparent text-[32px] font-light leading-[1.25] tracking-[-0.02em] text-foreground outline-none! placeholder:text-faint"
                        />
                        <span className="shrink-0 text-[15px] text-mute">{assetLabel(selected.asset)}</span>
                      </div>
                      {(() => {
                        const usd = cashOutRead.empty || cashOutRead.invalid ? null : usdOf(selected.asset, cashOutAmount);
                        return usd == null ? null : <p className="tnum mt-0.5 text-[14px] text-mute">≈ {usdText(usd)}</p>;
                      })()}
                      {/* only to say what's missing or wrong: a good amount reads for itself, and You get shows what lands */}
                      {(cashOutRead.empty || cashOutRead.invalid) && (
                        <p id="cashout-amt-help" className={`mt-1 text-[12.5px] leading-relaxed ${cashOutRead.invalid ? "text-warn" : "text-mute"}`}>
                          {cashOutRead.empty
                            ? CASH_OUT_EMPTY_HELP
                            : (amountTextError(cashOutText, assetDecimals(selected.asset)) ??
                              `Enter an amount up to ${formatAssetLabel(noteWei, selected.asset)}. A cash out comes from one balance.`)}
                        </p>
                      )}
                      {cashOutCover && (
                        <button
                          type="button"
                          onClick={() => setSelectedId(cashOutCover.id)}
                          className="btn btn-quiet btn-sm mt-2 h-10 cursor-pointer bg-panel focus-visible:ring-2 focus-visible:ring-foreground/50"
                        >
                          Use your {formatAssetLabel(cashOutCover.amountWei, cashOutCover.asset)} balance
                        </button>
                      )}
                      {cashOutTypedWei != null && cashOutTypedWei > noteWei && !cashOutCover && (
                        <SourcesElsewhere
                          rows={elsewhereSame}
                          verb="Cash out"
                          title={`${assetLabel(selected.asset)} on your other networks, each a separate source`}
                        />
                      )}
                      <CashOutPercentChips
                        balance={noteWei}
                        decimals={assetDecimals(selected.asset)}
                        current={cashOutRead.amount}
                        maxActive={cashOutRead.max}
                        onPick={setCashOutInput}
                        // the whole balance written back in, to the last unit
                        onMax={() => setCashOutInput(null)}
                        disabled={working}
                      />
                      {!privateOn && <CashOutWarnings
                        warnings={amountWarnings}
                        scope={selected.id}
                        disabled={working}
                        amountAction={
                          planOffered && !privatePref ? (
                            <button
                              type="button"
                              disabled={working}
                              onClick={() => choosePrivately(true)}
                              className="-my-1.5 inline-flex min-h-10 items-center font-medium underline underline-offset-4 disabled:opacity-50"
                            >
                              Cash out privately instead
                            </button>
                          ) : null
                        }
                      />}
                      {/* the broader note (close amounts, payments received, timing) when the exact-deposit warning has not said it */}
                      {!privateOn && cashOutLink && amountWarnings.length === 0 && (
                        <CashOutLinkNote
                          text={linkMessage(cashOutLink)}
                          action={
                            planOffered && !privatePref ? (
                              <button
                                type="button"
                                onClick={() => choosePrivately(true)}
                                className="font-medium text-foreground underline underline-offset-4"
                              >
                                Cash out privately instead
                              </button>
                            ) : !planOffered ? (
                              relayAvailable ? "Cashing out later, or a different amount, keeps them apart." : "A different amount keeps them apart."
                            ) : null
                          }
                        />
                      )}
                      {xActive && xDestination ? (
                        <div className="mt-4 border-t border-line pt-3">
                          <p className="tnum text-[12.5px] leading-relaxed text-mute">
                            {cashOutFeeBps > 0
                              ? `${formatFeePercent(cashOutFeeBps)} fee: ${formatAssetLabel(cashOutFee, selected.asset)}. ${formatAssetLabel(xNet, selected.asset)} goes out and lands as ${xDestination.token.symbol} on ${xDestination.chain}.`
                              : `${formatAssetLabel(xNet, selected.asset)} goes out and lands as ${xDestination.token.symbol} on ${xDestination.chain}.`}
                          </p>
                        </div>
                      ) : (
                      <div className="mt-4 border-t border-line pt-3">
                        <p className="text-[13px] text-mute">You get</p>
                        <FitText min={16} className="tnum mt-1.5 text-[22px] font-light leading-tight text-foreground">
                          {formatAssetAmount(cashOutAmount - outFee, selected.asset)}{" "}
                          <span className="text-[14px] text-mute">{assetLabel(selected.asset)}</span>
                          {(() => {
                            const usd = usdOf(selected.asset, cashOutAmount - outFee);
                            return usd == null ? null : <span className="text-[14px] text-mute"> · ≈ {usdText(usd)}</span>;
                          })()}
                        </FitText>
                        {cashOutFeeBps > 0 && (
                          <p className="tnum mt-1 text-[12.5px] text-mute">
                            {formatFeePercent(cashOutFeeBps)} fee{planActive ? " in total" : ""}: {formatAssetAmount(outFee, selected.asset)} {assetLabel(selected.asset)}
                          </p>
                        )}
                        {(() => {
                          // the same base the cash out charges it on: in a plan, only the pieces paying the link's wallet
                          const feeBase = planActive
                            ? planPieceList.reduce((t, p, i) => (cashOutTo && pieceTargets[i]?.toLowerCase() === cashOutTo.toLowerCase() ? t + p : t), 0n)
                            : cashOutAmount;
                          const f = cashOutLinkFee(cashOutTo, feeBase);
                          if (!f) return null;
                          if (f.paid)
                            return (
                              <p className="tnum mt-1 text-[13px] text-mute">
                                {feeLine(f.name, f.amount, selected.asset)}: paid on an earlier try, not sent again.
                              </p>
                            );
                          const short = coverProblem(selected, cashOutAmount, f.amount, f.name);
                          return (
                            <p className={`tnum mt-1 text-[13px] ${short ? "text-warn" : "text-foreground"}`}>
                              {feeLine(f.name, f.amount, selected.asset)}
                              <span className="block text-[12px] text-mute">
                                {short ? "Your balance can't cover the cash out and this fee." : `Set by ${f.name} (${f.label}), paid privately from your balance before the cash out.`}
                              </span>
                            </p>
                          );
                        })()}
                      </div>
                      )}
                      {/* Only when the vault really can't pay this out (rare): a balance in
                          the vault is otherwise always covered, so no row says so. */}
                      {cashOutInventoryShort && (
                        <p className="mt-3 border-t border-line pt-3 text-[12.5px] leading-relaxed text-warn">
                          Not enough in the vault to pay this out yet. Cash out
                          opens once more {assetLabel(selected.asset)} is added.{" "}
                          <Link
                            href="/app/vault?tab=shield"
                            className="font-medium underline underline-offset-4"
                          >
                            Add more
                          </Link>
                        </p>
                      )}
                    </div>
                  )}

                  {selected && xDestinations.length > 0 && (
                    <CrossChainPicker
                      chainId={network.chainId}
                      chainLabel={network.label}
                      symbol={assetLabel(selected.asset)}
                      destinations={xDestinations}
                      value={xDestination ? xDestination.id : null}
                      onChange={(id) => {
                        setXDestId(id);
                        setXQuote(null);
                      }}
                      disabled={working}
                    />
                  )}

                  {(!xDestination || xDestination.kind === "evm") && (
                  <div>
                    <p id="cashout-to" className="text-[13px] text-mute">{xDestination ? `To, on ${xDestination.chain}` : "To"}</p>
                    <div role="radiogroup" aria-labelledby="cashout-to" className="mt-2 grid grid-cols-2 gap-2">
                      {(
                        [
                          ["mine", "My wallet", address ? shortAddress(address) : SIGN_IN_WORDS],
                          ["other", "Another address", "A fresh one is best"],
                        ] as const
                      ).map(([dest, label, hint]) => {
                        const active = cashOutDest === dest;
                        return (
                          <button
                            key={dest}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => setCashOutDest(dest)}
                            className={`flex min-h-[60px] min-w-0 items-start gap-3 rounded-[14px] border px-3.5 py-3 text-left transition-colors ${
                              active ? "border-foreground bg-panel" : "border-line hover:border-line-strong hover:bg-surface"
                            }`}
                          >
                            <span
                              aria-hidden
                              className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border transition-colors ${
                                active ? "border-foreground bg-foreground" : "border-line-strong"
                              }`}
                            >
                              {active && <span className="h-2 w-2 rounded-full bg-panel" />}
                            </span>
                            <span className="min-w-0">
                              <span className="block text-[14.5px] leading-snug text-foreground">{label}</span>
                              <span className="mt-0.5 block text-[12px] leading-snug text-mute">{hint}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    {cashOutDest === "other" && (
                      <>
                        <label htmlFor="cashout-other" className="sr-only">
                          Address to cash out to
                        </label>
                        <input
                          id="cashout-other"
                          value={otherTo}
                          autoComplete="off"
                          spellCheck={false}
                          onChange={(e) => setOtherTo(e.target.value.trim())}
                          placeholder="0x… a wallet that never added money to Gloam"
                          className="gl-input tnum mt-3"
                        />
                        {address && shownAccount && !demoMode && (
                          <CashOutAddresses key={address + network.chainId} kind="evm" own={address} value={otherTo}
                            load={loadRecipients} disabled={working} onSelect={setOtherTo} />
                        )}
                        {otherToClean && !isAddress(otherToClean) && (
                          <p className="mt-2 text-[12.5px] text-warn">That isn&apos;t a valid 0x address. Check it and paste it again.</p>
                        )}
                      </>
                    )}
                    {/* "A fresh one is best" is said once, on the choice; a warning shows only when the address ties back to you */}
                    {selected && !privateOn && (
                      <CashOutWarnings warnings={addressWarnings} scope={selected.id} onElsewhere={cashOutElsewhere} disabled={working} />
                    )}
                    {sweepNow?.swept && cashOutTo && sweepSays === "own-wallet" ? (
                      <p className="mt-2 text-[12.5px] leading-relaxed text-mute">
                        Money that reached this Gloam wallet left again soon after, in a transaction another account sent.
                        Adding money privately with the network fee covered looks like that. If you didn&apos;t add
                        money privately, someone else may be moving money out of this wallet: don&apos;t cash out
                        here, and sign out.{" "}
                        <a
                          href={network.explorerTx(sweepNow.swept.evidenceTx)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-foreground underline underline-offset-2"
                        >
                          See it on the explorer
                        </a>
                      </p>
                    ) : sweepNow?.swept && cashOutTo ? (
                      <SweptWarning
                        address={cashOutTo}
                        evidenceHref={network.explorerTx(sweepNow.swept.evidenceTx)}
                        accepted={!sweepHold}
                        onOtherAddress={() => {
                          setCashOutDest("other");
                          setOtherTo("");
                        }}
                        onAccept={() => setSweepOkFor(sweepKey)}
                      />
                    ) : sweepNow?.delegated ? (
                      <p className="mt-2 text-[12.5px] leading-relaxed text-mute">
                        This address hands control to a contract (EIP-7702). Some smart wallets do that on purpose. If you
                        didn&apos;t set it up, cash out to another address.
                      </p>
                    ) : null}
                  </div>
                  )}

                  {xDestination && selected && (
                    <CrossChainQuoteCard
                      key={xDestination.id}
                      networkKey={network.key}
                      chainId={network.chainId}
                      asset={selected.asset}
                      destination={xDestination}
                      netAmount={xNet}
                      evmRecipient={xDestination.kind === "evm" ? cashOutTo : null}
                      refundTo={(address as Address | undefined) ?? null}
                      ready={!cashOutAmountInvalid && !cashOutFeeUnknown && xNet > 0n}
                      quote={xPrice}
                      onQuote={setXQuote}
                      disabled={working}
                    />
                  )}

                  {selected && (
                    <PrivateCashOutToggle
                      on={privateOn}
                      available={privateAvailable}
                      reason={privateReason}
                      onToggle={togglePrivate}
                      window={privateWindow}
                      onWindow={choosePrivateWindow}
                      pieceCount={planOffered ? planPieceList.length : null}
                      hideWallet={{
                        on: relayOn,
                        available: relayAvailable,
                        onChange: (v) => {
                          setRelayOn(v);
                          setRelayPreferred(v);
                        },
                        line: xDestination?.via === "near" ? NEAR_HIDE_WALLET_LINE : undefined,
                      }}
                      disabled={working}
                    >
                  {planActive && plan && selected && (
                    <>
                      <PiecesCard
                        pieces={planPieceList}
                        asset={selected.asset}
                        amount={planTotal}
                        avoiding={avoiding}
                        run={planRun}
                        onReroll={working ? undefined : () => setPlanSeed((v) => v + 1)}
                      />
                      <div>
                        {whereLine && <p className="text-[12.5px] leading-relaxed text-warn">{whereLine}</p>}
                        <button
                          type="button"
                          disabled={working}
                          onClick={() => setPerPiece((v) => !v)}
                          className="-my-1 inline-flex min-h-10 items-center text-[13px] font-medium text-foreground underline underline-offset-4 disabled:opacity-50"
                        >
                          {perPiece ? "One address for all" : "A different address per piece"}
                        </button>
                        {perPiece && (
                          <div className="mt-2 space-y-3">
                            <p className="text-[12.5px] leading-relaxed text-mute">
                              {`Piece 1, ${formatAssetLabel(plan.pieces[0]!, selected.asset)}, goes to the address under To.`}
                            </p>
                            {plan.pieces.slice(1).map((p, k) => {
                              const v = pieceTo[k] ?? "";
                              const ok = isAddress(v);
                              return (
                                <div key={k}>
                                  <label htmlFor={`piece-to-${k + 2}`} className="text-[13px] text-mute">
                                    {`Piece ${k + 2}, ${formatAssetLabel(p, selected.asset)}`}
                                  </label>
                                  <input
                                    id={`piece-to-${k + 2}`}
                                    value={v}
                                    autoComplete="off"
                                    spellCheck={false}
                                    disabled={working}
                                    onChange={(e) => {
                                      const next = [...pieceTo];
                                      next[k] = e.target.value.trim();
                                      setPieceTo(next);
                                    }}
                                    placeholder="0x… another address"
                                    className="gl-input tnum mt-2"
                                  />
                                  {v && !ok ? (
                                    <p className="mt-2 text-[12.5px] text-warn">That isn&apos;t a valid 0x address. Check it and paste it again.</p>
                                  ) : ok && tiedToYou(v) ? (
                                    <p className="mt-2 text-[12.5px] leading-relaxed text-warn">This wallet is tied to you, so this piece can be linked back.</p>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </>
                  )}

                    </PrivateCashOutToggle>
                  )}
                  {gasHigh && <RelayGasNotice status={relayStatus} label={network.label} later />}
                  {!connectedOk ? (
                    connectPrompt("cash out")
                  ) : (
                    <div className="relative">
                    <button
                      type="button"
                      disabled={
                        !isConnected ||
                        !onProduct ||
                        !selected ||
                        matchesChain === false ||
                        treeLoading ||
                        !relayChecked ||
                        working ||
                        cashOutChecking ||
                        selected?.leafIndex == null ||
                        cashOutInventoryShort ||
                        cashOutFeeUnknown ||
                        cashOutAmountInvalid ||
                        (xActive ? !xPrice : !cashOutTo) ||
                        sweepHold ||
                        (planActive ? !piecesReady : cashOutWhen !== "now" && !relayAvailable)
                      }
                      onClick={() => void startCashOut()}
                      className="btn btn-ink btn-lg btn-block"
                    >
                      {working && busyAction === "cashout" ? (
                        sentNow ? (
                          <>
                            <SentCheck />
                            <span className="truncate">Sent {sentLabel}</span>
                          </>
                        ) : (
                          <>
                            <Spinner />
                            <span className="truncate">{shortStatus(status)}</span>
                          </>
                        )
                      ) : cashOutChecking ? (
                        <>
                          <Spinner />
                          <span className="truncate">Checking…</span>
                        </>
                      ) : cashOutInventoryShort ? (
                        "Not enough in the vault yet"
                      ) : cashOutFeeUnknown ? (
                        "Loading the cash-out fee…"
                      ) : sweepHold ? (
                        "Check the address first"
                      ) : xActive && xDestination ? (
                        xPrice ? `Cash out to ${xDestination.chain}` : "Waiting for the price"
                      ) : planActive ? (
                        piecesReady || !perPiece ? "Cash out privately" : "Add an address for each piece"
                      ) : cashOutWhen !== "now" ? (
                        "Schedule the cash out"
                      ) : cashOutDest === "other" ? (
                        "Cash out to this address"
                      ) : (
                        "Cash out to my wallet"
                      )}
                    </button>
                      <FlowProgress
                        className="pointer-events-none absolute inset-x-6 -bottom-[9px]"
                        active={cashOutProgressOn}
                        share={flowShare({ status, sent: sentNow, done: showSuccess && Boolean(txHash) })}
                      />
                    </div>
                  )}
                  {connectedOk && !privateOn && xDestination?.via !== "near" && (
                    <p className="-mt-1 text-center text-[12.5px] text-mute">{CASH_OUT_LINE}</p>
                  )}
                  {connectedOk && xDestination?.via === "near" && (
                    <p className="-mt-1 text-center text-[12.5px] text-mute">{NEAR_CASH_OUT_LINE}</p>
                  )}
                  {planActive && connectedOk && (
                    <div className="-mt-1 text-center">
                      <p className="text-[12.5px] leading-relaxed text-mute">
                        {working
                          ? "Keep this tab open until every piece is scheduled."
                          : "Setting it up takes a few minutes. Keep this tab open until every piece is scheduled."}
                      </p>
                      {!working && (
                        <button
                          type="button"
                          onClick={() => {
                            choosePrivately(false);
                            setCashOutWhen("now");
                          }}
                          className="inline-flex min-h-10 items-center text-[13px] font-medium text-foreground underline underline-offset-4"
                        >
                          Send it all now instead
                        </button>
                      )}
                    </div>
                  )}
                  {selected?.leafIndex == null && (
                    <p className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-warn">
                      This balance is not linked to the vault yet.
                      <button
                        type="button"
                        onClick={() => void refreshTree()}
                        className="font-medium underline underline-offset-4"
                      >
                        Refresh
                      </button>
                    </p>
                  )}

                  {scheduledLine}

                  <ScheduledCashOuts rows={scheduledRows} liveFeeBps={liveFeeBps} gasHigh={gasHigh} onCancel={cancelScheduled} />
                </div>
              )}
            </>
          ) : mode !== "receive" ? (
            <>
            {/* The whole balance can be waiting to go out: what was just scheduled, its rows, and Cancel, still show. */}
            {mode === "cashout" && (scheduledLine || scheduledRows.length > 0) && (
              <div className="mt-6 space-y-4">
                {scheduledLine}
                <ScheduledCashOuts rows={scheduledRows} liveFeeBps={liveFeeBps} gasHigh={gasHigh} onCancel={cancelScheduled} />
              </div>
            )}
            {/* A payment that spent the whole balance: its claim code stays on screen, as it does under the form. */}
            {mode === "send" && shareBlob && mustSaveCode && (
              <div className="mt-6">
                <PaymentTicketShare
                  code={shareBlob}
                  amountLabel={shareAmountLabel?.shown}
                  shareLabel={shareAmountLabel?.exact}
                  locked={shareLocked}
                  onSaved={() => setSavedCode(shareBlob)}
                />
              </div>
            )}
            {isConnected && !notesKnown ? (
              <PayFieldsSkeleton cashout={mode === "cashout"} className="mt-6" />
            ) : !isConnected ? (
              <AccountPrompt description={mode === "cashout"
                ? "Cash out from your private balance. The destination, token and amount are public."
                : "Pay from your private balance without showing the amount or recipient on the public ledger."} />
            ) : (
              <div className="mt-6 rounded-[16px] bg-surface px-5 py-9 text-center">
                <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-panel text-mute shadow-card">
                  <LockIcon />
                </span>
                  <p className="mt-4 text-[15px] text-foreground">
                    {elsewhereAny.length > 0 ? `Nothing to ${mode === "cashout" ? "cash out" : "pay"} from on ${sourceName}` : "Nothing in your private balance yet"}
                  </p>
                  <p className="mx-auto mt-1.5 max-w-[40ch] text-[13.5px] leading-relaxed text-mute">
                    {elsewhereAny.length > 0
                      ? `${mode === "cashout" ? "Cash out" : "Pay"} spends from one network at a time. Your private balance is on another one.`
                      : "Add money first, or open Receive to claim a payment someone sent you."}
                  </p>
                  {elsewhereAny.length > 0 && (
                    <div className="mx-auto max-w-[26rem] text-left">
                      <SourcesElsewhere rows={elsewhereAny} verb={mode === "cashout" ? "Cash out" : "Pay"} title="Your other networks" />
                    </div>
                  )}
                  <div className="mt-5 flex flex-wrap justify-center gap-2">
                    <Link href="/app/vault?tab=shield" className="btn btn-ink">
                      Add money
                    </Link>
                    <button
                      type="button"
                      onClick={() => selectMode("receive")}
                      className="btn btn-quiet"
                    >
                      Receive
                    </button>
                  </div>
              </div>
            )}
            </>
          ) : null}

          {/* Sent links hold live claim codes and their amounts: listed only while a wallet is connected. */}
          {mode === "send" && shieldLive && isConnected && <SentLinks onTakeBack={takeBackLink} />}

          {mode === "receive" && (
            <div className={claimAlone ? "mx-auto mt-2 w-full max-w-[520px]" : "mt-6 grid gap-x-10 gap-y-7 lg:grid-cols-2 [&>*]:min-w-0"}>
              {!claimAlone && <section id="gloam-address" tabIndex={-1} aria-labelledby="gloam-address-title" className="scroll-mt-24 outline-none">
                <h3 id="gloam-address-title" className="text-[15px] font-medium text-foreground">
                  Your Gloam address
                </h3>
                <p className="mt-1 text-[13px] leading-relaxed text-mute">
                  People use it to pay you privately. Back up your account in Settings.
                </p>
                {myIdentity ? (
                  <>
                    <div className="mt-3 rounded-[16px] border border-line p-[16px]">
                      {/* a post-quantum address is about 1,700 characters: its short form once its keys
                          read back from Base (NEXT_PUBLIC_SHORT_ADDRESSES), else its ends; Copy copies what
                          is shown, whole */}
                      <p
                        title={tagShownFull || myShortTag ? undefined : "Copy address copies all of it"}
                        className={`tnum break-all text-[13px] leading-relaxed text-foreground${tagShownFull ? " max-h-[220px] overflow-y-auto" : ""}`}
                      >
                        {tagShownFull ? myIdentity.tag : (myShortTag ?? shortTag(myIdentity.tag, 22, 12))}
                      </p>
                      {myIdentity.tag.length > 60 && (
                        <button
                          type="button"
                          onClick={() => setTagShownFull((v) => !v)}
                          aria-expanded={tagShownFull}
                          className="btn btn-quiet btn-sm -ml-2 mt-1 text-mute"
                        >
                          {tagShownFull ? "Show less" : "Show full address"}
                        </button>
                      )}
                      {/* A new address is rarely needed, so it sits with the full address, not beside the title. */}
                      {(tagShownFull || myIdentity.tag.length <= 60) && (
                        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-2">
                          <button
                            type="button"
                            onClick={() => {
                              void rotateReceiveIdentity().then((id) => {
                                setMyIdentity(id);
                                setTagShownFull(false);
                              });
                            }}
                            className="btn btn-quiet btn-sm -ml-2 text-mute"
                          >
                            Make a new address
                          </button>
                          <span className="text-[12.5px] leading-relaxed text-mute">Your earlier addresses keep working.</span>
                        </div>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(tagShownFull ? myIdentity.tag : (myShortTag ?? myIdentity.tag));
                              setTagCopied(true);
                              setTimeout(() => setTagCopied(false), 2000);
                            } catch {
                              setError("Could not copy your address.");
                            }
                          }}
                          aria-live="polite"
                          className="btn btn-ink"
                        >
                          {tagCopied ? "Copied" : "Copy address"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const el = document.getElementById("req-amount");
                            const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
                            el?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "center" });
                            el?.focus({ preventScroll: true });
                          }}
                          className="btn btn-quiet"
                        >
                          Request a payment
                        </button>
                      </div>
                    </div>
                    {/* a name holds the P-256 key; a post-quantum address adds its ML-KEM half in GloamNamesPQ */}
                    <GloamNameCard tag={myIdentity.tag} />
                    <div className="mt-3">
                      <PaymentTicketShare
                        code={myShortTag ?? myIdentity.tag}
                        amountLabel={null}
                        locked={false}
                      />
                    </div>
                  </>
                ) : !shownAccount ? (
                  <p className="mt-3 rounded-[16px] bg-surface p-[16px] text-[13px] text-mute">
                    {isConnected ? "Opening your private account…" : SIGNED_OUT_BALANCE_MESSAGE}
                  </p>
                ) : (
                  <p className="mt-3 rounded-[16px] bg-surface p-[16px] text-[13px] text-mute">
                    Making your address… This needs a secure browser connection.
                  </p>
                )}
              </section>}

              <section id="claim-payment" className={claimAlone ? "scroll-mt-24" : "scroll-mt-24 max-lg:border-t max-lg:border-line max-lg:pt-6"}>
                {claimAlone ? (
                  <ClaimHead
                    state={linkState}
                    logo={linkPack ? <AssetMark id={logoIdFor(linkPack.asset)} symbol={assetLabel(linkPack.asset)} size={44} /> : undefined}
                    amount={linkPack ? formatAssetLabel(linkPack.amountWei, linkPack.asset) : null}
                    network={{ label: network.label, logo: chainLogoSrc(network.chainId) }}
                    note={linkPack?.note}
                  />
                ) : (
                <>
                <h3 className="text-[15px] font-medium text-foreground">
                  Claim a payment
                </h3>
                <p className="mt-1 text-[13px] leading-relaxed text-mute">
                  Paste the link or code you were sent. It moves into a balance only you hold.
                </p>
                <label htmlFor="claim-code" className="sr-only">
                  Claim link or payment code
                </label>
                <textarea
                  id="claim-code"
                  value={importText}
                  onChange={(e) => {
                    setImportText(e.target.value);
                    dropClaimLink();
                    setLinkOpen(false);
                    setLinkPack(null);
                  }}
                  rows={4}
                  spellCheck={false}
                  className="gl-input tnum mt-3 h-auto min-h-[108px] resize-none py-3 text-[13px] leading-relaxed"
                  placeholder="gloam.trade/c#…, gloam3… or gloam1…"
                />
                {claimPreview && (
                  <div className="mt-2 rounded-xl bg-surface px-3.5 py-2.5 text-[13px] leading-relaxed text-soft" aria-live="polite">
                    <p>{claimPreview.text}</p>
                    {claimPreview.note && (
                      <PaymentNoteLine
                        note={claimPreview.note}
                        label="Their note"
                        className="mt-1 text-foreground"
                      />
                    )}
                  </div>
                )}
                </>
                )}
                {(paymentCodeIn(importText).startsWith("gloam1e.") ||
                  (isEncryptedPackage(importText) &&
                    !isPayToTagSealed(importText))) && (
                  <div className="mt-4">
                    <label htmlFor="recv-pass" className="text-[13px] text-mute">
                      Phrase
                    </label>
                    <input
                      id="recv-pass"
                      type="text"
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={importPassphrase}
                      onChange={(e) => setImportPassphrase(e.target.value)}
                      placeholder="The phrase the sender gave you"
                      className="gl-input mt-2"
                    />
                  </div>
                )}
                <div className="mt-4 space-y-4">
                  {gasHigh && <RelayGasNotice status={relayStatus} label={network.label} />}
                  {!claimAlone && (
                  <PrivacyCard
                    title="Hide my wallet"
                    line={relayOn ? "Gloam claims it for you, so your wallet never shows up next to it." : "Your wallet shows on the explorer when you claim."}
                    on={relayOn}
                    available={relayAvailable}
                    reason="The relay that hides your wallet is offline right now."
                    onToggle={(v) => {
                      setRelayOn(v);
                      setRelayPreferred(v);
                    }}
                    disabled={working}
                  />
                  )}
                  {claimAlone && !claimable(linkState) ? (
                    linkState === "empty" ? (
                      <button type="button" onClick={linkCheck.again} className="btn btn-ink btn-lg btn-block">
                        Check again
                      </button>
                    ) : (
                      <Link href="/app" className="btn btn-ink btn-lg btn-block">
                        See your balance
                      </Link>
                    )
                  ) : !isConnected ? (
                    connectPrompt("claim it")
                  ) : claimBackupAsk && backupGate.route ? (
                    <BackupStep
                      route={backupGate.route}
                      onDone={() => {
                        setClaimBackupAsk(false);
                        void onImportNote(true);
                      }}
                      onSkip={() => {
                        backupGate.skip();
                        setClaimBackupAsk(false);
                        void onImportNote(true);
                      }}
                    />
                  ) : (
                    <button
                      id="claim-submit"
                      type="button"
                      onClick={() => void onImportNote()}
                      disabled={!importText.trim() || !isConnected || working || claimOpening}
                      className="btn btn-ink btn-lg btn-block"
                    >
                      {securingId ? (
                        <>
                          <Spinner />
                          <span className="truncate">{status ? shortStatus(status) : "Securing…"}</span>
                        </>
                      ) : claimOpening ? (
                        <>
                          <Spinner />
                          <span className="truncate">Opening the payment…</span>
                        </>
                      ) : !importText.trim() ? (
                        "Paste a link or code to claim"
                      ) : claimAlone ? (
                        linkPack ? `Claim ${formatAssetLabel(linkPack.amountWei, linkPack.asset)}` : "Claim it"
                      ) : (
                        "Claim and secure"
                      )}
                    </button>
                  )}
                  {claimAlone && claimOpening && <FlowProgress active share={flowShare({ status })} label="Claiming" />}
                  {relayChecked && !(claimAlone && !claimable(linkState)) && <ClaimSafetyLine free={relayAvailable && relayOn} centered={claimAlone} />}
                  {claimAlone && !claimOpening && (
                    <div className="text-center">
                      <button type="button" onClick={() => setLinkOpen(false)} className="btn btn-quiet btn-sm text-mute">
                        More options
                      </button>
                    </div>
                  )}
                </div>
              </section>

              {myIdentity && !claimAlone && (
                <section className="border-t border-line pt-6 lg:col-span-2">
                  <h3 className="text-[15px] font-medium text-foreground">
                    Request a payment
                  </h3>
                  <p className="mt-1 text-[13px] leading-relaxed text-mute">
                    A link with the amount and a note, like an invoice.
                  </p>
                  <RequestPaymentCard tag={myShortTag ?? myIdentity.tag} />
                </section>
              )}

              {!claimAlone && <section className="border-t border-line pt-6 lg:col-span-2">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-[15px] font-medium text-foreground">
                    Payments to you
                  </h3>
                  {shownAccount && (
                    <button
                      type="button"
                      onClick={() => void scanInbox()}
                      disabled={scanning}
                      // rare: payments land on their own, so a quiet action, like New address above
                      className="btn btn-quiet btn-sm -my-2 -mr-2 text-mute"
                    >
                      {scanning ? (
                        <>
                          <Spinner />
                          Checking…
                        </>
                      ) : (
                        "Check now"
                      )}
                    </button>
                  )}
                </div>
                {!memoLive && (
                  <p className="mt-1 text-[13px] leading-relaxed text-mute">
                    Not on this network yet. Paste the claim link under Claim a payment.
                  </p>
                )}
                {!address && memoLive && <p className="mt-3 text-[13px] text-soft">{SIGNED_OUT_BALANCE_MESSAGE}</p>}
                {inboxStatus && (
                  <p className="mt-3 text-[13px] text-soft" aria-live="polite">
                    {inboxStatus}
                  </p>
                )}
                {inbox.length > 0 && (
                  <ul className="mt-3 divide-y divide-line overflow-hidden rounded-[16px] border border-line">
                    {inbox.map((row) => (
                      <li
                        key={row.memo.paymentCommitment}
                        className="flex min-h-14 items-center justify-between gap-3 px-4 py-2"
                      >
                        <span className="flex min-w-0 items-center gap-3">
                          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sealed-soft text-sealed">
                            <LockIcon size={13} />
                          </span>
                          <span className="min-w-0">
                            <span className="tnum block truncate text-[15px] text-foreground">
                              {row.label}
                            </span>
                            {row.note ? (
                              <PaymentNoteLine
                                note={row.note}
                                className="text-[12px] text-soft"
                              />
                            ) : (
                              <span className="block text-[12px] text-mute">
                                Private payment
                              </span>
                            )}
                          </span>
                        </span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm shrink-0"
                          onClick={() => {
                            setImportText(row.ticket);
                            dropClaimLink();
                            setLinkOpen(false);
                            setClaimPreview({
                              text: `Selected ${row.label} from your payments.`,
                              note: row.note,
                            });
                          }}
                        >
                          Select
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>}

            </div>
          )}

          {(error || writeError) && (
            <p
              role="alert"
              className="mt-5 break-words rounded-xl bg-danger-soft px-4 py-3 text-[13.5px] leading-relaxed text-danger"
            >
              {error || walletErrorForPeople(writeError)}
            </p>
          )}
          {txHash && !isSuccess && (
            <p className="mt-4 flex items-center justify-center gap-2 text-[13.5px] text-mute">
              Submitted.
              <a
                href={network.explorerTx(txHash)}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-foreground underline-offset-4 hover:underline"
              >
                View transaction
              </a>
            </p>
          )}
        </div>


      </div>

      <SuccessModal
        open={Boolean(received)}
        title="You received"
        amount={received?.amount}
        logo={received ? <AssetMark id={logoIdFor(received.asset)} symbol={assetLabel(received.asset)} size={56} /> : undefined}
        body={
          <>
            It&apos;s in your private balance. Only you can see or spend it.
            {received?.note && <PaymentNoteLine note={received.note} label="Their note" className="mt-2 text-[13px] text-soft" />}
          </>
        }
        primaryLabel="Pay privately"
        onPrimary={() => {
          setReceived(null);
          afterClaimGo("send");
        }}
        onClose={() => setReceived(null)}
      />

      <SuccessModal
        open={showSuccess && Boolean(txHash)}
        title={successTitle}
        // A claim link to save: one screen, the amount, the link, nothing else.
        compact={mustSaveCode}
        amount={mustSaveCode ? shareAmountLabel?.shown : undefined}
        hold={mustSaveCode && savedCode !== shareBlob ? "Copy or share to finish" : null}
        detail={
          mustSaveCode && shareBlob ? (
            <PaymentTicketShare
              code={shareBlob}
              amountLabel={shareAmountLabel?.shown}
              shareLabel={shareAmountLabel?.exact}
              locked={shareLocked}
              stacked
              onSaved={() => setSavedCode(shareBlob)}
            />
          ) : undefined
        }
        body={
          mustSaveCode ? (
            sentNote ? (
              <p className="break-words">
                Note: <span className="text-foreground">{sentNote}</span>
              </p>
            ) : null
          ) : busyAction === "send" ||
          busyAction === "memo" ||
          shareBlob ? (
            <>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-sealed-soft px-3 py-1 text-[13px] font-medium text-sealed">
                <LockIcon size={11} />
                Private payment
              </span>
              {sentTo && memoPosted && (
                <p className="tnum mt-3">
                  <span className="text-foreground">{sentTo.amount}</span> to <span className="text-foreground">{sentTo.to}</span>
                </p>
              )}
              {sentNote && (
                <p className="mt-3 break-words">
                  Note: <span className="text-foreground">{sentNote}</span>
                </p>
              )}
            </>
          ) : (
            // A cash out sent now is public. Scheduled private ones don't end here.
            <>
              <span className="inline-flex items-center rounded-full bg-surface px-3 py-1 text-[13px] text-soft">Public cash out</span>
              {cashedOut && !xSent && (
                <p className="tnum mt-3">
                  <span className="text-foreground">
                    {formatAssetAmount(cashedOut.amount, cashedOut.asset)} {assetLabel(cashedOut.asset)}
                  </span>
                  {(() => {
                    const usd = usdOf(cashedOut.asset, cashedOut.amount);
                    return usd == null ? null : ` (≈ ${usdText(usd)})`;
                  })()}{" "}
                  to <span className="text-foreground">{shortAddress(cashedOut.to)}</span>
                </p>
              )}
            </>
          )
        }
        primaryHref={txHash ? network.explorerTx(txHash) : undefined}
        primaryLabel="View on explorer"
        secondaryLabel="Done"
        footer={
          successTitle === "Cashed out" && xSent ? (
            <CrossChainCashOutStatus quote={xSent} fromChain={network.label} fromChainId={network.chainId} />
          ) : successTitle === "Cashed out" && cashedOut ? (
            <AddTokenToWallet chainId={network.chainId} asset={cashedOut.asset} to={cashedOut.to} />
          ) : undefined
        }
        // a payment, not a cash out; a claim link is saved first
        after={successTitle === "Paid privately" && !(mustSaveCode && savedCode !== shareBlob) ? <PayReasonAsk testnet={network.testnet} /> : undefined}
        onClose={() => {
          setShowSuccess(false);
          setStatus(null);
        }}
      />
    </>
  );
}

/**
 * Pay → Note: an optional private note that travels inside the payment
 * (lib/paymentNote), like "Invoice 042". One quiet button until it is wanted.
 */
/**
 * Money sent to this address was moved out within seconds before, by another
 * account (lib/sweepCheck): the wallet's key is likely in someone else's hands.
 * The cash out waits until they pick another address or go ahead on purpose.
 */
function SweptWarning({
  address,
  evidenceHref,
  accepted,
  onOtherAddress,
  onAccept,
}: {
  address: Address;
  evidenceHref: string;
  accepted: boolean;
  onOtherAddress: () => void;
  onAccept: () => void;
}) {
  return (
    <div role="alert" className="mt-3 rounded-[14px] bg-warn-soft px-4 py-3.5 text-[13px] leading-relaxed text-foreground">
      <p className="font-medium text-warn">Check this address first</p>
      <p className="mt-1">
        Money sent to {shortAddress(address, 4)}{" "}
        has been moved out automatically within seconds before, by another account. If you didn&apos;t set that up, this wallet may be compromised and your cash out could be taken the
        same way.{" "}
        <a href={evidenceHref} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
          See it on the explorer
        </a>
      </p>
      {accepted ? (
        <p className="mt-2 text-[12.5px] text-mute">You chose to cash out to this address anyway.</p>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={onOtherAddress} className="btn btn-ink btn-sm">
            Use another address
          </button>
          <button type="button" onClick={onAccept} className="btn btn-ghost btn-sm">
            Cash out anyway
          </button>
        </div>
      )}
    </div>
  );
}

function PayNoteField({
  value,
  open,
  onOpen,
  onChange,
  fromRequest,
  bearer,
  locked,
}: {
  value: string;
  open: boolean;
  onOpen: (open: boolean) => void;
  onChange: (value: string) => void;
  /** The note is the one the payment request asked for. */
  fromRequest: boolean;
  /** Paying with a claim link rather than to a Gloam address. */
  bearer: boolean;
  /** The claim link is locked with a phrase. */
  locked: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  // Where focus goes once the field opens or closes, so it is never dropped.
  const focusNext = useRef<"input" | "add" | null>(null);
  const shown = open || value.length > 0;
  useEffect(() => {
    const next = focusNext.current;
    if (!next) return;
    focusNext.current = null;
    (next === "input" ? inputRef : addRef).current?.focus();
  }, [shown]);

  if (!shown) {
    return (
      <div>
        <button
          ref={addRef}
          type="button"
          onClick={() => {
            focusNext.current = "input";
            onOpen(true);
          }}
          className="-my-2 inline-flex min-h-10 items-center gap-2 text-[13px] text-mute transition-colors hover:text-foreground"
        >
          <NoteGlyph size={14} />
          Add a note
        </button>
      </div>
    );
  }

  const length = Array.from(value).length;
  const hint = bearer
    ? locked
      ? "It is locked inside the claim link with your phrase, so only the person you pay can read it."
      : "It rides inside the claim link, so whoever has the link can read it. Add a phrase below to lock both."
    : "Only the person you pay can read it. It travels sealed inside the payment.";
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor="pay-note" className="text-[13px] text-mute">
          Note <span className="text-faint">(optional)</span>
        </label>
        <button
          type="button"
          onClick={() => {
            focusNext.current = "add";
            onChange("");
            onOpen(false);
          }}
          className="-my-2 -mr-2 inline-flex min-h-10 items-center rounded-full px-2 text-[13px] text-mute transition-colors hover:text-foreground"
        >
          Remove note
        </button>
      </div>
      <input
        ref={inputRef}
        id="pay-note"
        type="text"
        autoComplete="off"
        maxLength={PAYMENT_NOTE_MAX}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="e.g. Invoice 042"
        aria-describedby="pay-note-hint"
        className="gl-input mt-2"
      />
      <p
        id="pay-note-hint"
        className="mt-2 flex items-start gap-2 text-[12.5px] leading-relaxed text-mute"
      >
        <span className="mt-[3px] shrink-0 text-sealed" aria-hidden>
          <LockIcon size={12} />
        </span>
        <span className="min-w-0 flex-1">
          {fromRequest ? "From their request. " : ""}
          {hint}
        </span>
        {length > PAYMENT_NOTE_MAX - 20 && (
          <span className="tnum shrink-0 text-faint">
            {length}/{PAYMENT_NOTE_MAX}
          </span>
        )}
      </p>
    </div>
  );
}

function AssetMark({
  id,
  symbol,
  size = 28,
}: {
  id: string | null;
  symbol: string;
  size?: number;
}) {
  if (!id) return <EthMark size={size} />;
  return <TokenLogo id={id} symbol={symbol} size={size} />;
}

/** ETH's real mark, the same one Portfolio and every token list show. */
function EthMark({ size = 28 }: { size?: number }) {
  return <TokenLogo id="eth" symbol="ETH" size={size} />;
}

function LockIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M5 12.5l4.5 4.5L19 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Spinner() {
  return (
    <span
      className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent opacity-80 motion-reduce:animate-none"
      aria-hidden
    />
  );
}

