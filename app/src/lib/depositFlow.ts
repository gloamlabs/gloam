/**
 * The decisions in an Add privately (components/app/ShieldView), kept apart
 * from the view so they can be checked (scripts/selftest-add-privately.mts).
 */
import { TransactionNotFoundError, type Address, type Hex } from "viem";
import { allNetworks, networkName, type GloamNetwork } from "./networks";
import { isContractCode } from "./payRecipient";
import { isNativeAsset, type LocalNote } from "./shield";

export type DepositCall = {
  address: Address;
  functionName: "shieldBound" | "shield";
  args: readonly [Address, bigint, Hex, Hex] | readonly [Address, bigint, Hex];
  /** Sent with the call: the amount for native ETH, nothing for a token the vault pulls. */
  value: bigint | undefined;
};

/**
 * The vault call that deposits `note`, built from the note alone (its chain,
 * vault, asset, amount and commitment), never from what the form shows by the
 * time it goes out: an asset picked again while the approval was mined would
 * otherwise send this note's proof with another asset, and the vault reverts
 * it. Null when the page is on another chain or vault by then: send nothing.
 * `proofBytes` is the shield proof (shieldBound), or null for a pool that takes
 * plain shield().
 */
export function depositCall(
  note: Pick<LocalNote, "chainId" | "pool" | "asset" | "amountWei" | "commitment">,
  net: { chainId: number; pool: Address | null },
  proofBytes: Hex | null
): DepositCall | null {
  if (!net.pool || note.chainId !== net.chainId || note.pool.toLowerCase() !== net.pool.toLowerCase()) return null;
  const amount = BigInt(note.amountWei);
  const value = isNativeAsset(note.asset) ? amount : undefined;
  return proofBytes
    ? { address: note.pool, functionName: "shieldBound", args: [note.asset, amount, note.commitment, proofBytes], value }
    : { address: note.pool, functionName: "shield", args: [note.asset, amount, note.commitment], value };
}

/**
 * Why a deposit stopped before it went out: the page is on another network
 * than the note's by then. It names the deposit's network, the one to go back
 * to, whichever network the wallet is on.
 */
export function networkMovedMessage(noteChainId: number, page: Pick<GloamNetwork, "chainId" | "label" | "testnet" | "family">): string {
  const from = allNetworks().find((n) => n.chainId === noteChainId);
  if (page.chainId === noteChainId) return "The vault changed before your deposit went out, so nothing was deposited. Reload the page and try again.";
  return `The page moved to ${networkName(page)} before your deposit went out, so nothing was deposited. Switch back to ${from ? networkName(from) : "the network you started on"} and try again.`;
}

/**
 * After the wait for an approval's receipt gave up: go on to the deposit only
 * when it was the last approval, the deposit is still wanted, and the
 * allowance read now covers it. Otherwise stop and say so; the approval is
 * never offered again on a stale read.
 */
export function depositAfterLostApproval(s: {
  depositWanted: boolean;
  amount: bigint | null;
  approvalsLeft: number;
  allowance: bigint | undefined;
}): boolean {
  return s.depositWanted && s.amount !== null && s.approvalsLeft === 0 && s.allowance !== undefined && s.allowance >= s.amount;
}

/**
 * Longest a deposit's note is waited on to save in this browser before the
 * wallet is asked: a minute (a save is a local write, well under a second).
 * Self-tests shorten it.
 */
export const NOTE_SAVE_TIMEOUT = { ms: 60_000 };

/** A deposit's note didn't save in time: the deposit was not sent. */
export class NoteSaveTimeoutError extends Error {
  constructor() {
    super("Saving your private deposit in this browser took too long, so it was not sent.");
    this.name = "NoteSaveTimeoutError";
  }
}

/** `save`, or a NoteSaveTimeoutError once `ms` passed first. The caller drops the note (lib/shield dropUnsentNote). */
export function saveWithin(save: Promise<void>, ms = NOTE_SAVE_TIMEOUT.ms): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NoteSaveTimeoutError()), ms);
  });
  return Promise.race([save, late]).finally(() => clearTimeout(timer));
}

/** Preparing a deposit took too long: its post-quantum proof (lib/pq/client PqProveTimeoutError) or its note save. */
export function isDepositTimeout(e: unknown): boolean {
  return e instanceof Error && (e.name === "PqProveTimeoutError" || e.name === "NoteSaveTimeoutError");
}

/**
 * What the form says then: nothing was sent, and Add starts it again. A token
 * deposit's approval is done by the time its proof and note are made, and Add
 * reads the allowance from the chain first, so it skips the approval.
 */
export function depositTimedOutMessage(token: boolean): string {
  return `Preparing your private deposit took too long. It was not sent and nothing moved. Press Add again${token ? ". Your approval is already done, so it is skipped" : ""}.`;
}

/**
 * Which of the form's transactions a hash is: the deposit's own receipt is the
 * only one whose lost wait means "your deposit was sent". The wallet hands the
 * hash back after the write is made, so the kind is noted at the write.
 */
export function createTxLog() {
  let writing: "approve" | "shield" | null = null;
  let deposit: string | null = null;
  return {
    /** Called right before a write goes to the wallet. */
    writing(kind: "approve" | "shield") {
      writing = kind;
    },
    /** Called when the wallet hands back a hash. */
    handed(hash: string | undefined) {
      if (hash && writing === "shield") deposit = hash;
    },
    /** A new deposit starts. */
    clear() {
      writing = null;
      deposit = null;
    },
    isDeposit(hash: string | undefined): boolean {
      return Boolean(hash) && hash === deposit;
    },
  };
}

// ------------------------------------------------------------------ a hash the network never got

/**
 * How long a transaction the wallet handed back is given to show up at the
 * network's RPC before the form says it never got there: 3 minutes, where a
 * block comes every few seconds. Self-tests shorten it.
 */
export const UNSEEN_TX_TIMEOUT = { ms: 180_000 };
/** How often the form looks for it meanwhile. */
export const UNSEEN_TX_POLL_MS = 15_000;

/**
 * What the RPC says about a handed-back transaction: null where the read failed (never evidence).
 * `contract`: the account is a contract wallet (a Safe hands back its own id and runs the
 * transaction later, once its owners sign); an EIP-7702 account's delegation doesn't count.
 */
export type SentTxSeen = { known: boolean | null; pendingNonce: number | null; contract: boolean | null };

/**
 * Read a handed-back transaction at the RPC: known (pending or mined) or not,
 * and the account's pending nonce. A failed read is null, not "unknown".
 */
export async function readSentTx(
  client: {
    getTransaction(a: { hash: Hex }): Promise<unknown>;
    getTransactionCount(a: { address: Address; blockTag: "pending" }): Promise<number>;
    getCode(a: { address: Address }): Promise<Hex | undefined>;
  },
  hash: Hex,
  account: Address
): Promise<SentTxSeen> {
  const [known, pendingNonce, contract] = await Promise.all([
    client.getTransaction({ hash }).then(
      (tx) => tx != null,
      (e: unknown) => (e instanceof TransactionNotFoundError || (e instanceof Error && e.name === "TransactionNotFoundError") ? false : null)
    ),
    client.getTransactionCount({ address: account, blockTag: "pending" }).then(
      (n) => (Number.isSafeInteger(n) ? n : null),
      () => null
    ),
    client.getCode({ address: account }).then(
      (code) => isContractCode(code),
      () => null
    ),
  ]);
  return { known, pendingNonce, contract };
}

/**
 * The wallet handed back a transaction id, but the network never got the
 * transaction (15 Dec 2026, Base: the deposit sat on "Adding privately…" with
 * the account's nonce unmoved). True only when every part says so: the wait is
 * past UNSEEN_TX_TIMEOUT, the RPC doesn't know the hash (a pending one is
 * known), and the account's pending nonce is no higher than when the hash came
 * back (`nonceAtSend`), so nothing from the wallet joined the queue since. The
 * account is a plain wallet: a contract wallet's id is not a transaction yet.
 * A failed read is never evidence: the wait goes on.
 */
export function txNeverReachedChain(s: {
  sentAt: number;
  now: number;
  known: boolean | null;
  nonceAtSend: number | null;
  pendingNonce: number | null;
  contract: boolean | null;
  timeoutMs?: number;
}): boolean {
  if (s.now - s.sentAt < (s.timeoutMs ?? UNSEEN_TX_TIMEOUT.ms)) return false;
  if (s.known !== false || s.contract !== false) return false;
  if (s.nonceAtSend === null || s.pendingNonce === null) return false;
  return s.pendingNonce <= s.nonceAtSend;
}

/**
 * What the form says then. Nothing moved. A token deposit's note is kept, so a
 * late broadcast still lands and counts; Add reads the allowance first, so a
 * done approval is skipped.
 */
export function txNeverReachedMessage(kind: "approve" | "shield", page: Pick<GloamNetwork, "label" | "testnet" | "family">, token: boolean): string {
  const what = kind === "approve" ? "the approval" : "the deposit";
  const skip = kind === "shield" && token ? " If your approval is still there, Add skips it." : "";
  return `Your wallet gave a transaction id, but ${what} never reached ${networkName(page)}. Nothing moved. Check your wallet's activity for a stuck or failed transaction, then press Add again.${skip}`;
}
