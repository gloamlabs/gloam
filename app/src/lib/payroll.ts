/**
 * Private payroll: pay a whole team from your private balance in one run.
 *
 * How it works (v1, no contract changes):
 *   - The transfer circuit spends one private balance entry ("note") into a
 *     payment + change, so a payroll is a chain of private sends: each payment
 *     is taken from the smallest note that covers it, and its change becomes
 *     spendable for the next one once confirmed.
 *   - People with a Gloam address are paid directly: their payment is
 *     encrypted to their address and (where the memo board is live) posted
 *     on-chain so it shows up in their app. Everyone else gets a claim link.
 *   - An optional note column ("September salary") travels inside each
 *     payment, so only that person reads it (lib/paymentNote).
 *   - Through the relay, the employer's wallet never appears next to any of
 *     the payments. The public sees private transfers, never who or how much.
 *   - A run the relay sends pays its own gas first (lib/payrollGas): one cash out
 *     from the private balance to Gloam's treasury, at the price the page showed.
 *
 * Crash safety: before a payment is submitted, its change note and the batch
 * row are persisted. A row is paid only once the pool holds that row's own
 * payment commitment. A payment whose fate is unclear is never written off:
 * the row keeps its codes, and a retry sends that very same payment again
 * (the same note into the same payment and change), so at most one copy can
 * ever land. Its codes go only once the chain shows they never can: the note
 * it spends went into another payment. A refresh can never lose or
 * double-pay money.
 *
 * Proving the total: each row also keeps the payee note's secret and the
 * opening of the note it spent (sealed at rest with the batch, like claim
 * links), so a finished run can later prove "N payments adding up to exactly T"
 * (lib/proofs, payroll_total). Runs paid before that was kept cannot, unless
 * every payee was a claim link and the spent notes are still on this device.
 */
import type { Address, Hex, PublicClient } from "viem";
import { claimLinkFor } from "./claimLink";
import { fieldToHex, hexToField, noteCommitmentPoseidon, noteNullifierPoseidon, randomNoteSeed, randomSecretField } from "@gloamtrade/sdk";
import { buildTransferWitness, type TransferWitness } from "@/lib/proverTransfer";
import { fieldToBytes32, proveTransferInBrowser } from "@/lib/proveClient";
import { syncShieldTree, type SyncedTree } from "@/lib/treeSync";
import type { PoseidonMerklePath } from "@/lib/merklePoseidon";
import { buildNotePackage, decodeNotePackage, encodeNotePackage } from "@/lib/notePackage";
import type { PayrollNote } from "@/lib/proofs";
import { readAmountText } from "@/lib/amountText";
import { walletErrorForPeople } from "@/lib/walletErrors";
import { encryptTicketForTag, isPayableReceiveTag, isReceiveTag, isShortAddress, isValidReceiveTag, resolvePayAddress } from "@/lib/receiveTag";
import { walletChangeIv } from "@/lib/walletNotes";
import { nameFromPayInput } from "@/lib/gloamNames";
import { ticketToMemoBytes } from "@/lib/payMemo";
import { cleanPaymentNote } from "@/lib/paymentNote";
import { keepPaidCodes, loadStoredRun, saveBatch } from "@/lib/payrollStore";
import { markPrivatePaid } from "@/lib/firstPayment";
import { countLinkCreated } from "@/lib/funnel";
import { RelaySubmitError } from "@/lib/relay/client";
import { relayMaybeSent } from "@/lib/relay/landed";
import { getActiveNetwork, getNetwork, NETWORK_KEYS, type GloamNetwork } from "@/lib/networks";
import {
  activeSpendableNotes,
  assetDecimals,
  assetLabel,
  formatAssetAmountExact,
  loadLocalNotes,
  noteNetworkProblem,
  NETWORK_SWITCHING_MESSAGE,
  NOTE_OTHER_NETWORK_MESSAGE,
  parseAssetAmount,
  saveLocalNote,
  shieldPoolAbi,
  summaryDecimals,
  updateLocalNote,
  type LocalNote,
} from "@/lib/shield";
import { accountShown, SIGNED_OUT_MESSAGE } from "@/lib/accountSlot";
import { PAYROLL_MAX_ROWS } from "@/lib/payrollLimits";
import { gasPriceStillFine, type GasPass, type PayrollGasQuote, type RunGas } from "@/lib/payrollGas";
import { SPLIT_MAYBE_SENT, SPLIT_NO_PATH, SPLIT_REVERTED, spendPlanFor } from "@/lib/cashOutSplit";
import type { StoredApproval } from "@/lib/payrollApproval";

// ------------------------------------------------------------------ types

export type PayeeKind = "gloam" | "link";

export type PayrollRowStatus =
  | "queued"
  | "preparing"
  | "sending"
  | "confirming"
  | "notifying"
  /** Sent, and the chain has not settled it yet. Never written off: resuming checks again. */
  | "unconfirmed"
  | "paid"
  | "failed";

export type PayrollRow = {
  id: string;
  name: string;
  /** Gloam address (gloamr2… or gloamr1…) or "" for a claim link */
  recipient: string;
  kind: PayeeKind;
  /** The Gloam name the list gave ("ada" for "@ada"); `recipient` is the address it held when the run was made. */
  payName?: string;
  /** raw units of the batch asset */
  amount: string;
  /** Private note sealed into their payment, e.g. "September salary". */
  note?: string;
  status: PayrollRowStatus;
  error?: string;
  attempts?: number;
  // execution record (persisted before submit, for crash-safe resume)
  spendNoteId?: string;
  spendNullifier?: Hex;
  changeNoteId?: string;
  paymentCommitment?: Hex;
  /** The change output, so a retry can send this exact payment again (zero change included). */
  changeSecret?: Hex;
  changeCommitment?: Hex;
  /** encrypted to their Gloam address, or a plain claim code for links */
  ticket?: string;
  txHash?: Hex;
  /** When the payment was handed to the wallet or the relay. */
  sentAt?: number;
  memoPosted?: boolean;
  // kept for the payroll total proof (sealed with the batch, never exported)
  /** The secret of the note this row paid them (the payer creates it). */
  paymentSecret?: Hex;
  /** The opening of the payer's note this row spent: its spend marker is spendNullifier. */
  spendSecret?: Hex;
  spendAmount?: string;
  /** Its code was copied to Sent links (lib/payrollStore keepPaidCodes), once. */
  codeKept?: boolean;
};

export type PayrollBatch = {
  id: string;
  title: string;
  createdAt: number;
  chainId: number;
  pool: Address;
  asset: Address;
  employer: Address;
  relay: boolean;
  status: "draft" | "running" | "paused" | "needs_funds" | "done";
  rows: PayrollRow[];
  /** Set when the run pays a saved schedule (lib/payrollSchedule): which one, and for which payday. */
  scheduleId?: string;
  payday?: string;
  /** A second person's signed approval of this exact run (lib/payrollApproval), when approvals are on. */
  approval?: StoredApproval;
  /** What the run pays for its gas (lib/payrollGas), as the page showed it, and how far that got. Missing when it pays none. */
  gas?: RunGas;
};

export type DraftRow = {
  line: number;
  name: string;
  recipient: string;
  kind: PayeeKind;
  amountInput: string;
  amount: bigint | null;
  /** From the optional note column, cleaned ("" when none). */
  note?: string;
  /**
   * A Gloam name in the address column ("@ada" is "ada"). The row pays the
   * Gloam address the name holds, looked up before the run (applyPayrollNames);
   * until then the row waits with NAME_PENDING.
   */
  payName?: string;
  error: string | null;
};

/** The row error while its Gloam name is still being looked up. */
export const NAME_PENDING = "Looking up this name…";

/** What looking up one Gloam name gave: the Gloam address it pays, nobody, or a failed read. */
export type PayrollNameAnswer = { tag: string } | "none" | "failed";

/** A name whose address is no longer what the list was checked against. */
export type PayrollNameChange = { name: string; why: "changed" | "none" | "failed" };

/**
 * Names read again right before a run, against the answers the list was shown
 * with: any that now point elsewhere, have no holder, or can't be read stop the
 * run, so nothing stale is paid.
 */
export function payrollNameChanges(
  fresh: ReadonlyArray<readonly [string, PayrollNameAnswer]>,
  known: ReadonlyMap<string, PayrollNameAnswer>
): PayrollNameChange[] {
  const out: PayrollNameChange[] = [];
  for (const [name, a] of fresh) {
    const was = known.get(name);
    const wasTag = was && typeof was === "object" ? was.tag : null;
    if (a === "failed") out.push({ name, why: "failed" });
    else if (a === "none") out.push({ name, why: "none" });
    else if (a.tag !== wasTag) out.push({ name, why: "changed" });
  }
  return out;
}

/** One line for a run stopped by changed names: nothing was paid. */
export function payrollNameChangeMessage(changes: PayrollNameChange[]): string {
  const of = (why: PayrollNameChange["why"]) => changes.filter((c) => c.why === why).map((c) => `@${c.name}`);
  const moved = [...of("changed"), ...of("none")];
  if (moved.length) {
    return `${moved.join(", ")} ${moved.length === 1 ? "points" : "point"} somewhere new since the list loaded, so nothing was paid. Check the list, then pay again.`;
  }
  return `Couldn't confirm ${of("failed").join(", ")} just now, so nothing was paid. Try again in a moment.`;
}

/** Every Gloam name the rows still need looked up, each once. */
export function payrollNamesToLookUp(rows: DraftRow[], known: ReadonlyMap<string, PayrollNameAnswer>): string[] {
  const out = new Set<string>();
  for (const r of rows) if (r.payName && r.error === NAME_PENDING && !known.has(r.payName)) out.add(r.payName);
  return [...out];
}

/**
 * Rows with each Gloam name swapped for the address it pays. A name nobody
 * holds, or one the registry couldn't be read for, becomes that row's error;
 * a name not looked up yet keeps NAME_PENDING, so the row can't be paid.
 */
export function applyPayrollNames(rows: DraftRow[], answers: ReadonlyMap<string, PayrollNameAnswer>): DraftRow[] {
  return rows.map((r) => {
    if (!r.payName || r.error !== NAME_PENDING) return r;
    const a = answers.get(r.payName);
    if (!a) return r;
    if (a === "none") return { ...r, error: `No one holds @${r.payName}. Check the name, or use their Gloam address.` };
    if (a === "failed") return { ...r, error: `Couldn't look up @${r.payName} just now. Try again in a moment.` };
    if (!isValidReceiveTag(a.tag)) return { ...r, error: `@${r.payName} doesn't point to a working Gloam address.` };
    return { ...r, recipient: a.tag, error: null };
  });
}

// ------------------------------------------------------------------ CSV

export { PAYROLL_MAX_ROWS };

/** The note column is optional: lists without it work as they always have. */
export const PAYROLL_TEMPLATE = [
  "name,gloam_address,amount,note",
  "Ada Obi,gloamr1.PASTE_THEIR_GLOAM_ADDRESS,1250,September salary",
  "Tunde Bello,,980,Invoice 7",
].join("\n");

const CSV_DELIMITERS = ["\t", ";", ","] as const;
type CsvDelimiter = (typeof CSV_DELIMITERS)[number];

/**
 * The one delimiter a list uses, read from its first line: whichever splits it
 * into the most cells outside quotes (a tab, then a semicolon, wins a tie).
 * Splitting every line on all three at once read a semicolon or tab list's
 * "1,25" as two cells, 1 and 25, and paid 1 without a word; with one delimiter
 * per list it stays one cell, which the amount reader refuses out loud.
 */
function csvDelimiter(line: string): CsvDelimiter {
  const seen: Record<CsvDelimiter, number> = { "\t": 0, ";": 0, ",": 0 };
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch in seen) seen[ch as CsvDelimiter]++;
  }
  return CSV_DELIMITERS.reduce((best, d) => (seen[d] > seen[best] ? d : best), CSV_DELIMITERS[0]);
}

/**
 * One line's cells, split on `delimiter`. A quote that opens a cell runs to its
 * closing quote (so "1,250" is one cell); a quote inside a plain cell is just a
 * character. Null when a quoted cell never closes or has text after it, since
 * the cells after that could be anything.
 */
function splitCsvLine(line: string, delimiter: CsvDelimiter): string[] | null {
  const out: string[] = [];
  let cur = "";
  let state: "open" | "quoted" | "closed" = "open";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (state === "quoted") {
      if (ch !== '"') cur += ch;
      else if (line[i + 1] === '"') {
        cur += '"';
        i++;
      } else state = "closed";
    } else if (ch === delimiter) {
      out.push(cur.trim());
      cur = "";
      state = "open";
    } else if (state === "closed") {
      if (ch.trim()) return null;
    } else if (ch === '"' && !cur.trim()) {
      cur = "";
      state = "quoted";
    } else {
      cur += ch;
    }
  }
  if (state === "quoted") return null;
  out.push(cur.trim());
  return out;
}

const NAME_KEYS = ["name", "payee", "employee", "person", "contractor", "full name"];
const RECIPIENT_KEYS = ["gloam_address", "gloam address", "gloam_name", "gloam name", "gloam", "address", "recipient", "to", "wallet"];
const AMOUNT_KEYS = ["amount", "pay", "salary", "usd", "value", "total"];
const NOTE_KEYS = ["note", "notes", "memo", "reference", "ref", "description"];

function findCol(header: string[], keys: string[]): number {
  return header.findIndex((h) => keys.includes(h.toLowerCase().replace(/\s+/g, " ").trim()));
}

/** Parse pasted or uploaded CSV into draft rows (validated, not yet a batch). */
export function parsePayrollCsv(text: string, asset: Address): { rows: DraftRow[]; error: string | null } {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    // Lines are not trimmed: a tab list's empty first cells are leading tabs.
    .map((l, i) => ({ l, i: i + 1 }))
    .filter((x) => x.l.trim().length > 0);
  if (!lines.length) return { rows: [], error: null };

  // Without a header: name, address, amount, then an optional note.
  let cols = { name: 0, recipient: 1, amount: 2, note: 3 };
  let start = 0;
  const delimiter = csvDelimiter(lines[0].l);
  const first = splitCsvLine(lines[0].l, delimiter) ?? [];
  const looksLikeHeader = first.some((c) =>
    [...NAME_KEYS, ...RECIPIENT_KEYS, ...AMOUNT_KEYS].includes(c.toLowerCase().trim())
  );
  if (looksLikeHeader) {
    const n = findCol(first, NAME_KEYS);
    const r = findCol(first, RECIPIENT_KEYS);
    const a = findCol(first, AMOUNT_KEYS);
    if (a < 0) return { rows: [], error: "Add an amount column (name, gloam_address, amount)." };
    cols = { name: n, recipient: r, amount: a, note: findCol(first, NOTE_KEYS) };
    start = 1;
  } else if (first.length === 2) {
    cols = { name: 0, recipient: -1, amount: 1, note: -1 };
  }
  // A row with more cells than the list has columns had a comma (or tab) inside
  // a cell, usually an amount like 1,25 or an unquoted 1,250: its cells have
  // shifted, so the row is refused rather than read.
  const width = looksLikeHeader ? first.length : first.length === 2 ? 2 : Math.min(Math.max(first.length, 3), 4);

  // A spreadsheet's empty rows come out as ",,," (or tabs): nothing to pay, so not an error row either.
  const body = lines.slice(start).filter(({ l }) => {
    const cells = splitCsvLine(l, delimiter);
    return !cells || cells.some((c) => c.trim().length > 0);
  });
  if (body.length > PAYROLL_MAX_ROWS) {
    return { rows: [], error: `Up to ${PAYROLL_MAX_ROWS} people per run. Split the list into smaller batches.` };
  }

  const rows = body.map(({ l, i }, idx): DraftRow => {
    const cells = splitCsvLine(l, delimiter);
    const c = cells ?? [];
    const name = (cols.name >= 0 ? c[cols.name] : "")?.slice(0, 60) || `Person ${idx + 1}`;
    const recipient = (cols.recipient >= 0 ? c[cols.recipient] : "")?.trim() ?? "";
    const amountInput = (c[cols.amount] ?? "").replace(/[$\s]/g, "");
    const note = cols.note >= 0 ? cleanPaymentNote(c[cols.note]) : "";
    // A row whose cells cannot be trusted is not read any further, amount included.
    const unreadable = !cells
      ? "Check the quotes in this row: a quoted cell needs its closing quote, with nothing after it."
      : cells.length > width
        ? 'This row has more cells than the list has columns. Put an amount with a comma in quotes, like "1,250", and use a dot for decimals.'
        : null;
    let error: string | null = unreadable;
    let kind: PayeeKind = "link";
    let payName: string | undefined;
    if (!error && recipient) {
      if (isPayableReceiveTag(recipient)) {
        // a short address (gloamr3) is read from Base and checked before the run proves anything
        kind = "gloam";
      } else if (nameFromPayInput(recipient)) {
        // a Gloam name: paid like a Gloam address once it is looked up
        kind = "gloam";
        payName = nameFromPayInput(recipient)!;
      } else if (recipient.startsWith("@")) {
        error = "That isn't a Gloam name: 3 to 20 letters, numbers or underscores after the @.";
      } else if (isReceiveTag(recipient)) {
        error = "That Gloam address is incomplete or mistyped. Copy it again from their Receive page.";
      } else if (/^0x[0-9a-fA-F]{40}$/.test(recipient)) {
        error = "That is a public wallet, paying it would show the amount. Use their Gloam address, or leave it blank for a claim link.";
      } else {
        error = "Not a Gloam address or name (they start with gloamr or @). Leave it blank to send a claim link.";
      }
    }
    // the same reader as every amount field: "1,25" or "-1" is a row error, never 125 or 1
    const read = readAmountText(amountInput, assetDecimals(asset));
    const amount = read.ok && !unreadable ? parseAssetAmount(amountInput, asset) : null;
    if (!error && !read.ok) {
      error = read.error;
    } else if (!error && (amount === null || amount <= 0n)) {
      error = "Enter an amount above zero.";
    }
    // a name waits for its lookup; until then the row can't be paid
    if (!error && payName) error = NAME_PENDING;
    return {
      line: i,
      name,
      recipient: kind === "gloam" && !payName ? recipient : "",
      kind,
      amountInput,
      amount,
      note,
      ...(payName ? { payName } : {}),
      error,
    };
  });
  return { rows, error: null };
}

export function draftTotal(rows: DraftRow[]): bigint {
  return rows.reduce((s, r) => s + (r.error || r.amount == null ? 0n : r.amount), 0n);
}

// ------------------------------------------------------------------ funding

/**
 * Spendable notes for this asset on the active network (or on `net`: a run
 * passes its own chain and vault), with tree positions.
 */
export function fundingNotes(
  address: string,
  asset: Address,
  tree: SyncedTree | null,
  net?: { chainId: number; pool: Address | null }
): LocalNote[] {
  return activeSpendableNotes(loadLocalNotes(address, net))
    .filter((n) => n.asset.toLowerCase() === asset.toLowerCase() && n.scheme !== "keccak")
    .map((n) => {
      if (n.leafIndex != null) return n;
      const idx = tree?.indexByCommitment.get(n.commitment.toLowerCase());
      return idx != null ? { ...n, leafIndex: idx } : n;
    })
    .filter((n) => n.leafIndex != null);
}

/**
 * Pay `amounts` in order the way a run does: each from the smallest note that
 * covers it, its change back among the notes. How many rows fit, and the total
 * of the ones that do not.
 */
function simulateRun(amounts: bigint[], notes: bigint[]): { covered: number; shortfall: bigint } {
  const pool = notes.filter((n) => n > 0n).sort((a, b) => (a < b ? -1 : 1));
  let covered = 0;
  let shortfall = 0n;
  for (const amt of amounts) {
    const i = pool.findIndex((n) => n >= amt);
    if (i < 0) {
      shortfall += amt;
      continue;
    }
    covered++;
    const change = pool[i] - amt;
    pool.splice(i, 1);
    if (change > 0n) {
      const j = pool.findIndex((n) => n > change);
      pool.splice(j < 0 ? pool.length : j, 0, change);
    }
  }
  return { covered, shortfall };
}

/**
 * Can the current notes pay these amounts, given each payment must come out of
 * one note (with its change reused)? `covered` is how many rows fit now, and
 * `shortfall` the one deposit to add so the whole run goes through: 0 when it
 * already does.
 *
 * The deposit is not just the rows that do not fit. A new note joins the same
 * smallest-first order, so a run can spend it on an earlier row and come up
 * short again (notes 1 and 3 paying 1, 1, 2 and 2 are 2 short, and a deposit
 * of 2 still leaves the last row unpaid). So the deposit is the smallest one
 * that a run with it in hand covers, checked against that same order. A
 * deposit of the whole total always covers (it holds every row left), so the
 * search starts there. `step` rounds it up to a unit people can type: the
 * cents of a stablecoin, say.
 */
export function fundingPlan(
  amounts: bigint[],
  notes: bigint[],
  step = 1n
): { covered: number; shortfall: bigint } {
  const now = simulateRun(amounts, notes);
  if (now.shortfall === 0n) return now;
  const unit = step > 0n ? step : 1n;
  const covers = (k: bigint) => simulateRun(amounts, [...notes, k * unit]).shortfall === 0n;
  const total = amounts.reduce((s, a) => s + a, 0n);
  // lo never covers, hi always does: hi is the answer once they meet.
  let lo = 0n;
  let hi = (total + unit - 1n) / unit;
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    if (covers(mid)) hi = mid;
    else lo = mid;
  }
  return { covered: now.covered, shortfall: hi * unit };
}

// ------------------------------------------------------------------ storage

// Runs are stored in lib/payrollStore, which the recovery backup reads too.
export { deleteBatch, loadBatches, saveBatch } from "@/lib/payrollStore";

export function newBatch(args: {
  title: string;
  chainId: number;
  pool: Address;
  asset: Address;
  employer: Address;
  relay: boolean;
  rows: DraftRow[];
  /** The schedule this run pays, and the payday (YYYY-MM-DD) it covers. */
  schedule?: { id: string; payday: string };
}): PayrollBatch {
  const stamp = Date.now();
  return {
    ...(args.schedule ? { scheduleId: args.schedule.id, payday: args.schedule.payday } : {}),
    id: `pr-${stamp}`,
    title: args.title,
    createdAt: stamp,
    chainId: args.chainId,
    pool: args.pool,
    asset: args.asset,
    employer: args.employer,
    relay: args.relay,
    status: "draft",
    rows: args.rows
      .filter((r) => !r.error && r.amount != null)
      .map((r, i) => ({
        id: `${stamp}-${i}`,
        name: r.name,
        recipient: r.recipient,
        kind: r.kind,
        ...(r.payName ? { payName: r.payName } : {}),
        amount: r.amount!.toString(),
        ...(r.note ? { note: r.note } : {}),
        status: "queued" as const,
      })),
  };
}

// ------------------------------------------------------------------ links + export

export function claimLink(origin: string, networkKey: string, code: string): string {
  // The code rides in the URL fragment, which browsers never send to a server.
  return claimLinkFor(code, networkKey, origin);
}

/**
 * One cell of the results file. A cell a spreadsheet would run as a formula
 * (=, +, -, @, a tab or a carriage return first) gets an apostrophe in front,
 * so it reads as text: a payee's name comes from the list as typed, and the
 * file holds the unclaimed rows' claim links, which are bearer codes.
 */
function csvCell(v: string): string {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportResultsCsv(
  batch: PayrollBatch,
  opts: { origin: string; networkKey: string; assetLabel: string; explorerTx: (h: string) => string }
): string {
  // The note column only shows up when the run had notes, so older exports read the same.
  const withNotes = batch.rows.some((r) => r.note);
  const head = ["name", "paid_to", "amount", "asset", "status", "claim_link", "payment_code", "transaction", ...(withNotes ? ["note"] : [])];
  const lines = batch.rows.map((r) => {
    const link = r.kind === "link" && r.ticket ? claimLink(opts.origin, opts.networkKey, r.ticket) : "";
    // Direct payees whose notification did not post need their encrypted code.
    const code = r.kind === "gloam" && r.ticket && !r.memoPosted ? r.ticket : "";
    return [
      r.name,
      r.kind === "gloam" ? r.recipient : "claim link",
      // every unit, never the two places the screen shows
      formatAssetAmountExact(r.amount, batch.asset),
      opts.assetLabel,
      r.status,
      link,
      code,
      r.txHash ? opts.explorerTx(r.txHash) : "",
      ...(withNotes ? [r.note ?? ""] : []),
    ]
      .map(csvCell)
      .join(",");
  });
  return [head.join(","), ...lines].join("\n");
}

// ------------------------------------------------------------------ engine

export type SubmitTransfer = (args: {
  proof: Hex;
  root: Hex;
  nullifier: Hex;
  commitments: readonly [Hex, Hex];
  /** The run paid its gas: the relay holds the payment against that (lib/relay/payrollGas). */
  gasPass?: GasPass;
}) => Promise<Hex>;

/** How a run the relay sends pays its gas (lib/payrollGasRun is the app's own). */
export type PayrollGasDeps = {
  quote: (people: number) => Promise<PayrollGasQuote>;
  /** Puts exactly `amount` of `note` in an entry of its own, and returns that entry once it is in the vault. */
  setAside: (note: LocalNote, amount: bigint, path: PoseidonMerklePath) => Promise<LocalNote>;
  /** Cashes the whole entry out to Gloam's treasury through the relay. */
  cashOut: (note: LocalNote, path: PoseidonMerklePath) => Promise<Hex>;
  claim: (paid: { tx?: Hex; secret: Hex; asset: Address; amount: string }) => Promise<GasPass>;
};

export type SubmitMemo = (args: { paymentCommitment: Hex; memo: Hex }) => Promise<Hex>;

export type PayrollEngineDeps = {
  client: PublicClient;
  submitTransfer: SubmitTransfer;
  /** null when no memo board is live on this network */
  submitMemo: SubmitMemo | null;
  waitForTx: (hash: Hex) => Promise<"success" | "reverted">;
  onUpdate: (batch: PayrollBatch) => void;
  shouldStop: () => boolean;
  /** The vault tree and the prover: the app's own unless a test passes its own (scripts/selftest-payroll.mts). */
  syncTree?: () => Promise<SyncedTree | null>;
  prove?: (input: TransferWitness["circomInput"]) => Promise<{ proofBytes: Hex }>;
  /**
   * Approvals (lib/payrollApproval approvalGate): why this run may not build a
   * new payment, or null when it may. Asked once per run, before the first
   * payment is proven; a payment already on record still settles or goes out
   * again as it was. Left out when approvals are off, so nothing changes.
   */
  approval?: (batch: PayrollBatch) => Promise<string | null>;
  /** Left out when the company's own wallet sends the run and pays its gas there. */
  gas?: PayrollGasDeps;
};

export class PayrollStop extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The network a run pays on: its own chain and vault, whatever the page shows now. */
export function runNetwork(batch: Pick<PayrollBatch, "chainId" | "pool">): GloamNetwork | undefined {
  return NETWORK_KEYS.map(getNetwork).find(
    (n) => n.chainId === batch.chainId && n.pool?.toLowerCase() === batch.pool.toLowerCase()
  );
}

async function syncUntil(
  deps: PayrollEngineDeps,
  batch: Pick<PayrollBatch, "chainId" | "pool">,
  commitment?: string,
  tries = 8
): Promise<SyncedTree | null> {
  let tree: SyncedTree | null = null;
  const net = runNetwork(batch);
  for (let i = 0; i < tries; i++) {
    tree = await (deps.syncTree ? deps.syncTree() : net ? syncShieldTree(deps.client, net) : Promise.resolve(null));
    if (!commitment || tree?.indexByCommitment.has(commitment.toLowerCase())) return tree;
    await sleep(1_250);
  }
  return tree;
}

async function isSpent(client: PublicClient, pool: Address, nullifier: Hex, blockNumber?: bigint): Promise<boolean> {
  return (await client.readContract({
    address: pool,
    abi: shieldPoolAbi,
    functionName: "isSpent",
    args: [nullifier],
    ...(blockNumber !== undefined ? { blockNumber } : {}),
  })) as boolean;
}

async function commitmentSeen(client: PublicClient, pool: Address, commitment: Hex, blockNumber?: bigint): Promise<boolean> {
  return (await client.readContract({
    address: pool,
    abi: shieldPoolAbi,
    functionName: "commitmentSeen",
    args: [commitment],
    ...(blockNumber !== undefined ? { blockNumber } : {}),
  })) as boolean;
}

/** Shown when another tab is paying this run right now. */
export const RUN_ELSEWHERE =
  "This run is going in another tab. Let it finish there, or close that tab and try again in a few minutes.";
const RUN_LOCK = "gloam-payroll-run-";
const RUN_LEASE = "gloam.payroll.running.";
/** Where Web Locks are missing: a run's lease in localStorage, renewed while it runs. */
const LEASE_MS = 3 * 60_000;

type RunLocks = {
  request: <T>(name: string, opts: { ifAvailable: boolean }, fn: (lock: unknown) => Promise<T>) => Promise<T>;
};

/**
 * Only one tab pays a given run at a time (a second click in the same tab
 * too). With Web Locks the lock goes when the tab does; without them a lease
 * in localStorage stands in, renewed while the run goes and dropped when it
 * ends or the page closes.
 */
async function holdRun<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as { locks?: RunLocks } | undefined)?.locks;
  if (locks?.request) {
    return locks.request(RUN_LOCK + id, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error(RUN_ELSEWHERE);
      return fn();
    });
  }
  if (typeof window === "undefined") return fn();
  const key = RUN_LEASE + id;
  const at = Number(window.localStorage.getItem(key));
  if (at && Date.now() - at < LEASE_MS) throw new Error(RUN_ELSEWHERE);
  const renew = () => window.localStorage.setItem(key, String(Date.now()));
  const drop = () => window.localStorage.removeItem(key);
  renew();
  const beat = setInterval(renew, LEASE_MS / 6);
  window.addEventListener("pagehide", drop);
  try {
    return await fn();
  } finally {
    clearInterval(beat);
    window.removeEventListener("pagehide", drop);
    drop();
  }
}

/** Make `row` the stored copy, field for field. */
function takeStored(row: PayrollRow, stored: PayrollRow) {
  for (const k of Object.keys(row)) if (!(k in stored)) delete (row as Record<string, unknown>)[k];
  Object.assign(row, stored);
}

/** The stored copy has moved on from this one: paid, given up, or holding a payment this copy doesn't know. */
function movedOn(row: PayrollRow, stored: PayrollRow): boolean {
  if (stored.status === "paid" || stored.status === "failed") return stored.status !== row.status;
  return Boolean(stored.spendNullifier) && stored.spendNullifier !== row.spendNullifier;
}

/**
 * Run (or resume) a payroll batch. Mutates and persists `batch` as it goes and
 * reports every change through deps.onUpdate. Resolves when every row is paid
 * or failed, or when stopped / out of funds / waiting on the chain (batch.status
 * says which).
 *
 * `batch` may be an old copy (a second tab, a page left open): the run is held
 * for this tab only (RUN_ELSEWHERE otherwise) and starts from the stored rows,
 * so a person paid or sent to elsewhere is settled from that record, never paid
 * again from another note.
 */
export function runPayroll(batch: PayrollBatch, deps: PayrollEngineDeps): Promise<PayrollBatch> {
  return holdRun(batch.id, () => runHeld(batch, deps));
}

/**
 * Why a run can't be read or resumed right now, or null. A run reads and pays
 * on its own chain only: the vaults share one address, so a read made on
 * another chain (the page switched since, or a client for it) would answer for
 * this run's payments without failing.
 */
export function runNetworkProblem(batch: Pick<PayrollBatch, "chainId" | "pool">, client: { chain?: { id: number } }): string | null {
  // a run spends the signed-in account's notes: none while no one is signed in (lib/accountSlot)
  if (!accountShown()) return SIGNED_OUT_MESSAGE;
  const problem = noteNetworkProblem(batch, getActiveNetwork());
  if (problem) return problem === NOTE_OTHER_NETWORK_MESSAGE ? "This run is on another network. Switch to it, then resume." : problem;
  if (client.chain && client.chain.id !== batch.chainId) return NETWORK_SWITCHING_MESSAGE;
  return null;
}

/**
 * Reads every short Gloam address (gloamr3) the run still has to pay, so a payment is
 * never proven for one that doesn't lead to a whole address. Throws a plain message
 * naming the first person whose address doesn't resolve. Each read is cached, so
 * sealing their payment later reads nothing again.
 */
export async function resolveShortRecipients(batch: Pick<PayrollBatch, "rows">): Promise<void> {
  for (const row of batch.rows) {
    if (row.status === "paid" || row.status === "failed" || !isShortAddress(row.recipient)) continue;
    try {
      await resolvePayAddress(row.recipient);
    } catch (e) {
      const why = e instanceof Error ? e.message : "It could not be read.";
      throw new Error(`${row.name}'s short Gloam address didn't check out. Nothing was sent. ${why}`);
    }
  }
}

async function runHeld(batch: PayrollBatch, deps: PayrollEngineDeps): Promise<PayrollBatch> {
  const { client } = deps;
  // before anything is read: a resume checks its sent payments on the run's own chain
  const wrongNetwork = runNetworkProblem(batch, client);
  if (wrongNetwork) throw new Error(wrongNetwork);
  const emit = async () => {
    deps.onUpdate({ ...batch, rows: batch.rows.map((r) => ({ ...r })), ...(batch.gas ? { gas: { ...batch.gas } } : {}) });
    await saveBatch(batch);
  };
  // Every change is saved before anything is sent, so the stored rows are the truth.
  const stored = await loadStoredRun(batch.id);
  if (stored) {
    const byId = new Map(stored.rows.map((r) => [r.id, r]));
    for (const row of batch.rows) {
      const s = byId.get(row.id);
      if (s) takeStored(row, s);
    }
    // an approval saved since this copy was read (lib/payrollApprovalStore attachApproval)
    if (stored.approval) batch.approval = stored.approval;
    // what was paid for gas is the stored run's, never an older copy's
    if (stored.gas) batch.gas = stored.gas;
  }
  // Short addresses (gloamr3) still to be paid are read from Base and checked first: one
  // that doesn't resolve stops the run here, before anything is approved, proven or sent.
  await resolveShortRecipients(batch);
  batch.status = "running";
  await emit();
  /** The approval checked out for this run (deps.approval): asked once, before the first new payment. */
  let approved = !deps.approval;
  /** The run's gas is paid (or it pays none): settled once, before the first new payment. */
  let gasSettled = false;

  try {
    for (const row of batch.rows) {
      // Read again before each person, in case another tab got past the lock.
      const now = (await loadStoredRun(batch.id))?.rows.find((r) => r.id === row.id);
      if (now && movedOn(row, now)) takeStored(row, now);
      if (row.status === "paid" || row.status === "failed") continue;
      if (deps.shouldStop()) throw new PayrollStop();

      // Resume: a payment on record landed, can never land, or may still land.
      if (row.spendNullifier) {
        const outcome = await sentOutcome(client, batch.pool, row);
        if (outcome === "landed") {
          await settlePaid(batch, row, deps, emit);
          continue;
        }
        if (outcome === "unknown" || (outcome === "pending" && (await mayStillLand(client, row)))) {
          await holdUnconfirmed(row, STILL_CONFIRMING, emit);
        }
        if (outcome === "dead") discardDead(row);
        // Still pending past its window: payRow sends that same payment again.
      }

      // Nothing new is proven or sent until the run's approval checks out. A payment on
      // record goes out again as it was: it can only land once, and it was built approved.
      if (!approved && !row.spendNullifier) {
        const refused = await deps.approval!(batch);
        if (refused) throw new Error(refused);
        approved = true;
      }
      if (!gasSettled && !row.spendNullifier) {
        await payRunGas(batch, deps, emit);
        gasSettled = true;
      }

      await payRow(batch, row, deps, emit);
    }
    batch.status = "done";
  } catch (e) {
    if (e instanceof PayrollStop) {
      if (batch.status === "running") batch.status = "paused";
    } else {
      batch.status = "paused";
      throw e;
    }
  } finally {
    await emit();
  }
  return batch;
}

/** How long a sent payment gets to land before the run sends that same payment again. */
const LAND_WINDOW_MS = 10 * 60_000;
const STILL_CONFIRMING = "Sent. The network hasn't confirmed it yet. Resume the run in a minute to check.";
const NOT_CONFIRMED =
  "Not confirmed yet. Gloam keeps this payment as it is, and it can only ever land once. Resume the run to check again.";
/** The relay's hourly limit, told for a run: who is paid stays paid, and the rest wait. */
export const RELAY_LIMIT_PAUSE =
  "Gloam's relay has reached its limit for this hour, so the run is paused. Everyone marked paid is paid. Resume in an hour to pay the rest.";
const RESEND_BLOCKED = "Could not rebuild this payment exactly as it was sent, so it is kept as it is.";

/**
 * What the chain shows for this row's payment:
 *  - landed: the pool holds this row's own payment commitment. A spent note
 *    alone is not enough, another send could have spent it.
 *  - dead: the note it spends is spent and the payment is not in the pool, so
 *    it can never land and its codes can go.
 *  - pending: neither yet. It may still land, so the row keeps its codes.
 *  - unknown: the chain could not be read.
 * Both are read at one block: a balanced RPC can send two reads to nodes a
 * block apart, and "spent" from one with "not seen" from the other would call
 * a payment that landed dead and throw its codes away. A node that doesn't
 * have that block yet fails the read, which counts as unknown.
 */
async function sentOutcome(
  client: PublicClient,
  pool: Address,
  row: PayrollRow
): Promise<"landed" | "dead" | "pending" | "unknown"> {
  if (!row.spendNullifier || !row.paymentCommitment) return "dead";
  const blockNumber = await client.getBlockNumber().catch(() => null);
  if (blockNumber === null) return "unknown";
  const [spent, seen] = await Promise.all([
    isSpent(client, pool, row.spendNullifier, blockNumber).catch(() => null),
    commitmentSeen(client, pool, row.paymentCommitment, blockNumber).catch(() => null),
  ]);
  if (seen === true) return "landed";
  if (seen === false && spent === true) return "dead";
  if (seen === null || spent === null) return "unknown";
  return "pending";
}

/**
 * The last send went out under ten minutes ago with no final answer, so give it
 * time before sending the same payment again. A reverted receipt is final, and a
 * payment never handed to a wallet or the relay has nothing in flight.
 */
async function mayStillLand(client: PublicClient, row: Pick<PayrollRow, "sentAt" | "txHash">): Promise<boolean> {
  if (!row.sentAt || Date.now() - row.sentAt > LAND_WINDOW_MS) return false;
  if (!row.txHash) return true;
  const receipt = await client.getTransactionReceipt({ hash: row.txHash }).catch(() => null);
  return receipt?.status !== "reverted";
}

/** After a good receipt: the pool shows this row's payment (read a few times, for a lagging RPC). */
async function confirmLanded(client: PublicClient, pool: Address, row: PayrollRow): Promise<boolean> {
  for (let i = 0; i < 4; i++) {
    if ((await sentOutcome(client, pool, row)) === "landed") return true;
    if (i < 3) await sleep(1_250);
  }
  return false;
}

/** Keep the row and its payment exactly as they are, and stop until the chain settles it. */
async function holdUnconfirmed(row: PayrollRow, why: string, emit: () => Promise<void>): Promise<never> {
  row.status = "unconfirmed";
  row.error = why;
  await emit();
  throw new PayrollStop();
}

/** The relay answered no before it sent anything (its hourly limit, no gas, a failed check), so this send never went out. */
function refusedByRelay(e: unknown): e is RelaySubmitError {
  return e instanceof RelaySubmitError && !relayMaybeSent(e);
}

// ------------------------------------------------------------------ the run's gas

const GAS_CONFIRMING =
  "The network cost was sent and the network hasn't confirmed it yet. Resume the run in a minute to check. It is never paid twice.";
const GAS_UNREAD = "Couldn't read the network just now, so nothing was sent. Resume the run in a minute.";
const GAS_NOT_THROUGH = "The network cost didn't go through, so nobody was paid yet. Resume the run to try again.";
const GAS_ASIDE_UNSURE =
  "The network was slow while this run's network cost was set aside. Your money is safe in your private balance. Resume the run in a minute.";
/** Answers after which asking for the pass again gives the same one. */
const PASS_REFUSED = new Set(["not_gas", "not_yours", "too_old", "bad_request", "network"]);

/** A run's network cost as people read it: every unit, and in cents for a stablecoin ("11.70", "1.00"). */
export function gasAmountText(raw: bigint | string, asset: Address): string {
  const exact = formatAssetAmountExact(raw, asset);
  if (summaryDecimals(asset) !== 2) return exact;
  const [whole, cents = ""] = exact.split(".");
  return `${whole}.${cents.padEnd(2, "0")}`;
}

/** Said when the relay's own gas can't cover the run: nobody is charged for one it can't finish. */
export function relayTooSmallMessage(most: number, networkLabel: string): string {
  const people = most === 1 ? "1 person" : `${most} people`;
  return most > 0
    ? `Gloam's relay can pay up to ${people} on ${networkLabel} right now. Split the list, or turn off Hide my wallet to send it from your own wallet.`
    : `Gloam's relay is low on gas on ${networkLabel} right now. Try again later, or turn off Hide my wallet to send it from your own wallet.`;
}

/**
 * Pays the run's gas before its first payment: the exact amount goes into an entry of its
 * own, and that entry is cashed out to Gloam's treasury. Saved step by step, so a closed tab
 * picks up where it was: an entry set aside is used, a cash out that landed is never made
 * again, and one that may still land is waited for. Only an amount the page showed is ever
 * paid; a price that moved up is saved with the run, said, and paid when the run is resumed.
 */
async function payRunGas(batch: PayrollBatch, deps: PayrollEngineDeps, emit: () => Promise<void>): Promise<void> {
  const how = deps.gas;
  if (!how || !batch.relay) return;
  if (batch.gas?.status === "paid") return claimPass(batch, how, emit);
  const left = batch.rows.filter((r) => r.status !== "paid" && r.status !== "failed" && !r.spendNullifier);
  // a run that was already paying people before runs paid their gas goes on as it started
  if (!batch.gas && batch.rows.some((r) => r.status === "paid" || r.sentAt)) return;
  // said above the list, and kept with the run for after a reload
  const stop = async (why: string): Promise<never> => {
    left[0]!.error = why;
    await emit();
    throw new Error(why);
  };
  const { client } = deps;
  const tree = await syncUntil(deps, batch);
  const mine = fundingNotes(batch.employer, batch.asset, tree, batch);
  const spent = (nullifier: Hex) => isSpent(client, batch.pool, nullifier).catch(() => null);
  const settled = async () => {
    const gas = batch.gas!;
    gas.status = "paid";
    if (gas.noteId) updateLocalNote(gas.noteId, { status: "recovered", movedBack: false, ...(gas.txHash ? { txHash: gas.txHash } : {}) });
    await emit();
    await claimPass(batch, how, emit);
  };

  if (batch.gas?.nullifier) {
    const landed = await spent(batch.gas.nullifier);
    if (landed === null) return stop(GAS_UNREAD);
    if (landed) return settled();
    if (await mayStillLand(client, batch.gas)) return stop(GAS_CONFIRMING);
  } else {
    let q: PayrollGasQuote;
    try {
      q = await how.quote(left.length);
    } catch (e) {
      return stop(walletErrorForPeople(e, "Couldn't read the network cost just now, so nothing was sent. Resume the run in a minute."));
    }
    if (q.most !== null && left.length > q.most) return stop(relayTooSmallMessage(q.most, runNetwork(batch)?.label ?? "this network"));
    if (!batch.gas?.noteId) {
      if (q.amount === null) {
        delete batch.gas;
        return emit();
      }
      const now = BigInt(q.amount);
      const shown = batch.gas ? BigInt(batch.gas.amount) : null;
      if (shown === null || !gasPriceStillFine(shown, now)) {
        batch.gas = { amount: now.toString(), status: "due" };
        return stop(
          `The network cost for this run is ${gasAmountText(now, batch.asset)} ${assetLabel(batch.asset)} now. Nothing was sent. Resume the run to pay it and start.`
        );
      }
      // an entry of exactly what was shown is there when an earlier try set it aside and its answer got lost
      const aside = mine.some((n) => BigInt(n.amountWei) === shown);
      if (now < shown && !aside) batch.gas = { amount: now.toString(), status: "due" };
    }
  }

  const gas = batch.gas!;
  const amount = BigInt(gas.amount);
  const readPath = async (n: LocalNote) => {
    const at = (await syncUntil(deps, batch, n.commitment)) ?? null;
    const leaf = at?.indexByCommitment.get(n.commitment.toLowerCase());
    return at && leaf != null ? ((await at.pathForLeaf(leaf)) as PoseidonMerklePath | null) : null;
  };
  let note: LocalNote | undefined;
  if (gas.nullifier) {
    // sent before and never landed: that same entry again, so only one of the two can land
    note = mine.find((n) => n.id === gas.noteId) ?? (await gasEntry(batch, gas));
    if (!note) return stop(GAS_CONFIRMING);
  } else if (gas.noteId) {
    note = await unspentNote(batch, client, mine.filter((n) => n.id === gas.noteId && BigInt(n.amountWei) === amount));
  }
  if (!note) {
    // nothing set aside, or it went elsewhere since: the amount comes out of the balance
    delete gas.noteId;
    note = await unspentNote(
      batch,
      client,
      mine.filter((n) => BigInt(n.amountWei) >= amount).sort((a, b) => (BigInt(a.amountWei) < BigInt(b.amountWei) ? -1 : 1))
    );
  }
  if (!note) {
    batch.status = "needs_funds";
    left[0]!.error = "Not enough in one private balance entry for the network cost. Add money privately, then resume.";
    await emit();
    throw new PayrollStop();
  }
  const notYours = noteNetworkProblem(note, batch);
  if (notYours) return stop(notYours);
  const refusedText = (e: unknown, fallback: string) =>
    e instanceof RelaySubmitError && e.code === "spend_cap" ? RELAY_LIMIT_PAUSE : walletErrorForPeople(e, fallback);

  if (!gas.nullifier && spendPlanFor(note, amount) !== "direct") {
    const path = await readPath(note);
    if (!path) return stop(GAS_UNREAD);
    await emit();
    try {
      note = await how.setAside(note, amount, path);
    } catch (e) {
      const unsure = e instanceof Error && [SPLIT_MAYBE_SENT, SPLIT_NO_PATH, SPLIT_REVERTED].includes(e.message);
      return stop(unsure ? GAS_ASIDE_UNSURE : refusedText(e, GAS_NOT_THROUGH));
    }
  }
  gas.noteId = note.id;
  const path = await readPath(note);
  if (!path) return stop(GAS_UNREAD);

  const before = { secret: gas.secret, nullifier: gas.nullifier, sentAt: gas.sentAt, txHash: gas.txHash };
  gas.secret = note.secret as Hex;
  gas.nullifier = fieldToBytes32(await noteNullifierPoseidon(hexToField(note.secret), hexToField(note.commitment)));
  gas.sentAt = Date.now();
  gas.txHash = undefined;
  await emit();
  try {
    gas.txHash = await how.cashOut(note, path);
  } catch (e) {
    if ((await spent(gas.nullifier)) === true) return settled();
    if (relayMaybeSent(e)) return stop(GAS_CONFIRMING);
    // nothing went out: back to how it was, so the next try sends at once
    Object.assign(gas, before);
    return stop(refusedText(e, GAS_NOT_THROUGH));
  }
  await emit();
  const outcome = await deps.waitForTx(gas.txHash).catch(() => null);
  // the vault's own record decides, not the receipt alone
  for (let i = 0; i < 4; i++) {
    if ((await spent(gas.nullifier)) === true) return settled();
    if (outcome !== "success") break;
    await sleep(1_250);
  }
  return stop(outcome === "reverted" ? GAS_NOT_THROUGH : GAS_CONFIRMING);
}

/** The entry a run's gas was cashed out from, from the run's own record: for a resend when this browser's copy of it is gone. */
async function gasEntry(batch: PayrollBatch, gas: RunGas): Promise<LocalNote | undefined> {
  if (!gas.secret || !gas.noteId || !gas.nullifier) return undefined;
  const secret = hexToField(gas.secret);
  const commitment = await noteCommitmentPoseidon(secret, BigInt(gas.amount), batch.asset);
  if (fieldToBytes32(await noteNullifierPoseidon(secret, commitment)) !== gas.nullifier) return undefined;
  return {
    id: gas.noteId,
    chainId: batch.chainId,
    pool: batch.pool,
    asset: batch.asset,
    amountWei: gas.amount,
    commitment: fieldToHex(commitment),
    secret: gas.secret,
    nullifier: gas.nullifier,
    bound: true,
    scheme: "poseidon",
    from: batch.employer,
    createdAt: batch.createdAt,
    status: "open",
    source: "local",
  };
}

/**
 * The relay's receipt for gas that was paid. Without it the payments still go, within the
 * hourly limit everyone shares, and the next resume asks again.
 */
async function claimPass(batch: PayrollBatch, how: PayrollGasDeps, emit: () => Promise<void>): Promise<void> {
  const gas = batch.gas!;
  const secret = gas.secret;
  if (gas.pass || !secret) return;
  for (let i = 0; i < 3; i++) {
    try {
      const pass = await how.claim({ ...(gas.txHash ? { tx: gas.txHash } : {}), secret, asset: batch.asset, amount: gas.amount });
      gas.pass = pass;
      gas.txHash = pass.tx;
      // its entry is spent and counted: the key has no more use
      delete gas.secret;
      return emit();
    } catch (e) {
      if (e instanceof RelaySubmitError && PASS_REFUSED.has(e.code)) return;
      if (i < 2) await sleep(1_500 * (i + 1));
    }
  }
}

/** The wallet prompt was turned down, so this send never went out. */
function isDeclined(e: unknown): boolean {
  type Link = { name?: string; code?: number; message?: string; cause?: unknown };
  const links: Link[] = [];
  let x = e as Link | undefined;
  for (let i = 0; x && i < 6; i++, x = x.cause as Link | undefined) links.push(x);
  // A Gloam wallet's maybe-sent verdict (lib/embeddedErrors): taken, or may have been, never
  // declined, whatever the text around it says (a wrapper's message carries its causes').
  if (links.some((l) => l.name === "EmbeddedMaybeSentError")) return false;
  return links.some(
    (l) =>
      l.name === "UserRejectedRequestError" ||
      l.code === 4001 ||
      (typeof l.message === "string" && /user (rejected|denied)/i.test(l.message))
  );
}

/** Only for a payment the chain shows can never land (or that was never handed out). */
function discardPending(row: PayrollRow) {
  // The change note never reached the pool; hide it so it is not counted.
  if (row.changeNoteId) updateLocalNote(row.changeNoteId, { status: "recovered" });
  row.spendNoteId = undefined;
  row.spendNullifier = undefined;
  row.changeNoteId = undefined;
  row.paymentCommitment = undefined;
  row.changeSecret = undefined;
  row.changeCommitment = undefined;
  row.ticket = undefined;
  row.txHash = undefined;
  row.sentAt = undefined;
  row.paymentSecret = undefined;
  row.spendSecret = undefined;
  row.spendAmount = undefined;
}

/** Its note went into another payment: retire that note here too, then drop this one. */
function discardDead(row: PayrollRow) {
  if (row.spendNoteId) updateLocalNote(row.spendNoteId, { status: "recovered" });
  discardPending(row);
}

/**
 * The payment on record for this row, proven again against today's vault: the
 * same note spent into the same payment and change. Sending it again can never
 * pay twice. Both copies spend one note, so at most one lands, and whichever
 * does makes exactly the notes (and the payee's code) this row already holds.
 */
async function samePaymentWitness(
  batch: PayrollBatch,
  row: PayrollRow,
  tree: SyncedTree | null
): Promise<TransferWitness> {
  const local = loadLocalNotes(batch.employer, batch);
  const spent = local.find((n) => n.id === row.spendNoteId);
  const secret = row.spendSecret ?? spent?.secret;
  const amountIn = row.spendAmount ?? spent?.amountWei;
  if (!tree || !secret || !amountIn || !row.paymentSecret || !row.paymentCommitment || !row.spendNullifier) {
    throw new Error(RESEND_BLOCKED);
  }
  const commitment =
    spent?.commitment ?? fieldToHex(await noteCommitmentPoseidon(hexToField(secret), BigInt(amountIn), batch.asset));
  const leaf = spent?.leafIndex ?? tree.indexByCommitment.get(commitment.toLowerCase());
  const path = leaf != null ? ((await tree.pathForLeaf(leaf)) as PoseidonMerklePath | null) : null;
  if (!path) throw new Error("Could not read the vault. Try again.");
  const w = await buildTransferWitness({
    secretHex: secret,
    amountIn: BigInt(amountIn),
    amountPay: BigInt(row.amount),
    asset: batch.asset,
    path,
  });
  if (w.blocker) throw new Error(w.blocker);
  if (fieldToBytes32(w.publicInputs.nullifier).toLowerCase() !== row.spendNullifier.toLowerCase()) {
    throw new Error(RESEND_BLOCKED);
  }

  // Swap the fresh outputs for the ones on record, each checked against its commitment.
  const opens = async (s: Hex, amount: string, c: Hex) =>
    (await noteCommitmentPoseidon(hexToField(s), BigInt(amount), batch.asset)) === hexToField(c);
  const pay = { secret: row.paymentSecret, commitment: row.paymentCommitment };
  if (!(await opens(pay.secret, w.paymentNote.amountWei, pay.commitment))) throw new Error(RESEND_BLOCKED);
  const changeNote = row.changeNoteId ? local.find((n) => n.id === row.changeNoteId) : undefined;
  const change =
    row.changeSecret && row.changeCommitment
      ? { secret: row.changeSecret, commitment: row.changeCommitment }
      : changeNote
        ? { secret: changeNote.secret, commitment: changeNote.commitment }
        : null;
  if (change && !(await opens(change.secret, w.changeNote.amountWei, change.commitment))) {
    throw new Error(RESEND_BLOCKED);
  }
  // No change on record only ever means a zero change, which holds nothing to keep.
  if (!change && BigInt(w.changeNote.amountWei) > 0n) throw new Error(RESEND_BLOCKED);
  const c0 = hexToField(pay.commitment);
  const c1 = change ? hexToField(change.commitment) : w.publicInputs.newCommitment1;
  return {
    ...w,
    circomInput: {
      ...w.circomInput,
      secretPay: hexToField(pay.secret).toString(),
      newCommitment0: c0.toString(),
      ...(change ? { secretChange: hexToField(change.secret).toString(), newCommitment1: c1.toString() } : {}),
    },
    publicInputs: { ...w.publicInputs, newCommitment0: c0, newCommitment1: c1 },
  };
}

/**
 * The first of `notes` the vault has not seen spent. One spent elsewhere (another
 * tab, another device) is retired here instead of paying with it. A read that
 * fails lets the note through: the vault refuses a spent note anyway.
 */
async function unspentNote(batch: PayrollBatch, client: PublicClient, notes: LocalNote[]): Promise<LocalNote | undefined> {
  for (const n of notes) {
    const nullifier = fieldToBytes32(await noteNullifierPoseidon(hexToField(n.secret), hexToField(n.commitment)));
    if ((await isSpent(client, batch.pool, nullifier).catch(() => false)) !== true) return n;
    updateLocalNote(n.id, { status: "recovered" });
  }
  return undefined;
}

async function payRow(
  batch: PayrollBatch,
  row: PayrollRow,
  deps: PayrollEngineDeps,
  emit: () => Promise<void>
) {
  const amount = BigInt(row.amount);
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (deps.shouldStop()) throw new PayrollStop();
    row.attempts = attempt;
    row.status = "preparing";
    row.error = undefined;
    await emit();
    // A run pays from its own chain only: the tree, the notes and the keys below are
    // the active network's, and several vaults share one address.
    const wrongNetwork = noteNetworkProblem(batch, getActiveNetwork());
    if (wrongNetwork) {
      row.status = "queued";
      row.error = wrongNetwork === NOTE_OTHER_NETWORK_MESSAGE ? "This run is on another network. Switch to it, then resume." : wrongNetwork;
      await emit();
      throw new PayrollStop();
    }

    const tree = await syncUntil(deps, batch);
    // A payment already on record (sent before, maybe still landing) goes out
    // again exactly as it was. Otherwise a new one is built.
    let note: LocalNote | undefined;
    if (!row.spendNullifier) {
      note = await unspentNote(
        batch,
        deps.client,
        fundingNotes(batch.employer, batch.asset, tree, batch)
          .filter((n) => BigInt(n.amountWei) >= amount)
          .sort((a, b) => (BigInt(a.amountWei) < BigInt(b.amountWei) ? -1 : 1))
      );
      // the signed-in account's own note, like every spend path (lib/noteVault noteOwnerProblem)
      const notYours = note ? noteNetworkProblem(note, batch) : null;
      if (notYours) {
        row.status = "queued";
        row.error = notYours;
        await emit();
        throw new PayrollStop();
      }
      if (!note) {
        batch.status = "needs_funds";
        row.status = "queued";
        row.error = "Not enough in one private balance entry for this payment. Add money privately, then resume.";
        await emit();
        throw new PayrollStop();
      }
    }

    let declined = false;
    let refused = null as RelaySubmitError | null;
    try {
      let w: TransferWitness;
      if (note) {
        const path = (await tree!.pathForLeaf(note.leafIndex!)) as PoseidonMerklePath | null;
        if (!path) throw new Error("Could not read the vault. Try again.");
        // A seed for the payee's secret, so a link row's claim link is short (lib/claimLink).
        w = await buildTransferWitness({
          secretHex: note.secret,
          amountIn: BigInt(note.amountWei),
          amountPay: amount,
          asset: batch.asset,
          path,
          paySeed: randomNoteSeed().seed,
        });
        if (w.blocker) throw new Error(w.blocker);
      } else {
        w = await samePaymentWitness(batch, row, tree);
      }
      const { proofBytes } = deps.prove ? await deps.prove(w.circomInput) : await proveTransferInBrowser(w.circomInput);

      if (note) {
        const pack = buildNotePackage({
          pool: batch.pool,
          asset: batch.asset,
          amountWei: w.paymentNote.amountWei,
          secret: w.paymentNote.secret,
          commitment: w.paymentNote.commitment,
          note: row.note,
          chainId: batch.chainId,
          seed: w.paymentNote.seed,
        });
        const plain = encodeNotePackage(pack);
        // wallet notes: the ticket's IV carries the change to the employer's wallet (random IV otherwise)
        const ticket =
          row.kind === "gloam"
            ? await encryptTicketForTag(plain, row.recipient, { iv: await walletChangeIv(w, { chainId: batch.chainId, pool: batch.pool }) })
            : plain;

        // Persist the change note and the row BEFORE submitting (crash safety).
        // The change is out of the balance until the payment lands (the note it
        // comes from still counts until then); finalizeTransfer counts it, or the
        // sync settles it with the note it came from (lib/claimSweep).
        const spendNullifier = fieldToBytes32(w.publicInputs.nullifier);
        let changeNoteId: string | undefined;
        if (BigInt(w.changeNote.amountWei) > 0n) {
          // Never reused: a later payment for this row must not overwrite an earlier change.
          changeNoteId = `chg-pr-${row.id}-${Date.now()}`;
          await saveLocalNote({
            id: changeNoteId,
            chainId: batch.chainId,
            pool: batch.pool,
            asset: batch.asset,
            amountWei: w.changeNote.amountWei,
            commitment: w.changeNote.commitment,
            secret: w.changeNote.secret,
            nullifier: w.changeNote.nullifier,
            bound: true,
            scheme: "poseidon",
            from: batch.employer,
            createdAt: Date.now(),
            status: "open",
            source: "local",
            sweptFrom: { id: note.id, nullifier: spendNullifier },
            sweepPending: true,
          });
        }
        row.spendNoteId = note.id;
        row.spendNullifier = spendNullifier;
        row.changeNoteId = changeNoteId;
        row.paymentCommitment = fieldToBytes32(w.publicInputs.newCommitment0);
        row.changeSecret = w.changeNote.secret;
        row.changeCommitment = w.changeNote.commitment;
        row.ticket = ticket;
        row.paymentSecret = w.paymentNote.secret;
        row.spendSecret = note.secret;
        row.spendAmount = note.amountWei;
      }
      const lastSend = { sentAt: row.sentAt, txHash: row.txHash };
      row.status = "sending";
      row.sentAt = Date.now();
      row.txHash = undefined;
      await emit();

      let hash: Hex;
      try {
        hash = await deps.submitTransfer({
          proof: proofBytes,
          root: fieldToBytes32(w.publicInputs.root),
          nullifier: row.spendNullifier!,
          commitments: [row.paymentCommitment!, fieldToBytes32(w.publicInputs.newCommitment1)],
          ...(batch.relay && batch.gas?.pass ? { gasPass: batch.gas.pass } : {}),
        });
      } catch (e) {
        if (refusedByRelay(e)) refused = e;
        else if (isDeclined(e)) declined = true;
        if (refused || declined) {
          row.sentAt = lastSend.sentAt;
          row.txHash = lastSend.txHash;
        }
        throw e;
      }
      row.txHash = hash;
      row.status = "confirming";
      await emit();

      const outcome = await deps.waitForTx(hash);
      if (outcome !== "success") throw new Error("The payment was rejected on-chain.");
      // A good receipt is not enough: paid means the pool holds this row's own payment.
      if (!(await confirmLanded(deps.client, batch.pool, row))) throw new Error(STILL_CONFIRMING);

      await settlePaid(batch, row, deps, emit);
      return;
    } catch (e) {
      if (e instanceof PayrollStop) throw e;
      // a wallet's or viem's long text (account, contract, calldata) is cut to plain words
      const msg = refused?.code === "spend_cap" ? RELAY_LIMIT_PAUSE : walletErrorForPeople(e, "Payment failed");
      // what a new try can put right: a note spent elsewhere, or a vault that moved on
      let again = refused?.code === "UnknownRoot";
      if (row.spendNullifier && declined && !row.sentAt) {
        // Turned down before this payment ever went out: nothing can land.
        discardPending(row);
      } else if (row.spendNullifier) {
        // It may have landed despite the error (a receipt timeout, a lost relay reply).
        const outcome = await sentOutcome(deps.client, batch.pool, row);
        if (outcome === "landed") {
          await settlePaid(batch, row, deps, emit);
          return;
        }
        // refused, and never sent before this: nothing of it is out, whatever a failed read says
        const neverOut = refused !== null && !row.sentAt;
        if (!neverOut && (outcome === "unknown" || (outcome === "pending" && (await mayStillLand(deps.client, row))))) {
          // keep the row and the payee's code: resuming settles it from the chain
          await holdUnconfirmed(row, STILL_CONFIRMING, emit);
        }
        if (outcome === "dead") {
          discardDead(row);
          again = true;
        } else if (neverOut) discardPending(row);
      }
      row.error = msg;
      if (refused && !(again && attempt < 3)) {
        // The relay would refuse the next person too: stop here and say why. Nobody is called
        // failed, and a payment that went out before this try stays exactly as it is.
        const kept = Boolean(row.spendNullifier && row.sentAt);
        row.status = kept ? "unconfirmed" : "queued";
        if (kept) row.error = NOT_CONFIRMED;
        await emit();
        throw new Error(msg);
      }
      if (declined) {
        // Resuming asks the wallet again (for the same payment, if one is still on record).
        row.status = "queued";
        await emit();
        throw new PayrollStop();
      }
      if (attempt === 3) {
        // Handed out before and not ruled out by the chain: never called failed.
        if (row.spendNullifier && row.sentAt) await holdUnconfirmed(row, NOT_CONFIRMED, emit);
        discardPending(row);
        row.status = "failed";
        await emit();
        return;
      }
      await sleep(1_500);
    }
  }
}

/** The row's own payment is in the pool: book it, let a Gloam-address payee know, mark it paid. */
async function settlePaid(batch: PayrollBatch, row: PayrollRow, deps: PayrollEngineDeps, emit: () => Promise<void>) {
  await finalizeTransfer(batch, row, deps);
  await notify(batch, row, deps, emit);
  row.status = "paid";
  // A code only the payer holds (a claim link, a heads-up that didn't post)
  // is money until the payee moves it: Sent links keeps it, backs it up and
  // offers Take back.
  await keepPaidCodes(batch).catch(() => undefined);
  await emit();
}

async function finalizeTransfer(batch: PayrollBatch, row: PayrollRow, deps: PayrollEngineDeps) {
  // A payroll payment is a private payment too (retires the first-payment nudge).
  markPrivatePaid(batch.chainId);
  // A payee paid by link got a claim link, which the claim-link counts include (lib/funnel).
  if (row.kind === "link") countLinkCreated();
  if (row.spendNoteId) updateLocalNote(row.spendNoteId, { status: "recovered", movedBack: false, txHash: row.txHash });
  if (row.changeNoteId) {
    const notes = loadLocalNotes(batch.employer, batch);
    const change = notes.find((n) => n.id === row.changeNoteId);
    const tree = await syncUntil(deps, batch, change?.commitment);
    const idx = change ? tree?.indexByCommitment.get(change.commitment.toLowerCase()) : undefined;
    // landed: the change counts from now on
    updateLocalNote(row.changeNoteId, { leafIndex: idx, txHash: row.txHash, sweepPending: false });
  }
}

async function notify(batch: PayrollBatch, row: PayrollRow, deps: PayrollEngineDeps, emit: () => Promise<void>) {
  if (row.kind !== "gloam" || row.memoPosted || !deps.submitMemo || !row.ticket || !row.paymentCommitment) return;
  row.status = "notifying";
  await emit();
  try {
    const h = await deps.submitMemo({
      paymentCommitment: row.paymentCommitment,
      memo: ticketToMemoBytes(row.ticket),
    });
    row.memoPosted = (await deps.waitForTx(h)) === "success";
  } catch {
    // The money already landed; they can still claim with the payment code.
    row.memoPosted = false;
  }
}

// ------------------------------------------------------------------ total proof

/** Why a run's total cannot be proven yet, in plain words. */
const OLD_RUN =
  "This run was paid with an older version of Gloam that did not keep what a total proof needs, so it cannot be proven. Runs paid from now on can.";

/**
 * Every paid payment of a run with what its total proof needs, in run order.
 * New runs keep it on each row; older runs can still be proven when every
 * payee was a claim link (the code holds the payee's secret) and the notes
 * they spent are still on this device. Failed rows paid nothing and are left out.
 */
export async function payrollProofNotes(
  batch: PayrollBatch
): Promise<{ notes: PayrollNote[]; failed: number } | { blocker: string }> {
  if (batch.status !== "done") return { blocker: "Finish the run first. A total can only be proven once every payment is settled." };
  const paid = batch.rows.filter((r) => r.status === "paid");
  if (!paid.length) return { blocker: "Nobody was paid in this run, so there is no total to prove." };
  const local = typeof window === "undefined" ? [] : loadLocalNotes(batch.employer, batch);
  const notes: PayrollNote[] = [];
  for (const r of paid) {
    if (!r.paymentCommitment || !r.spendNullifier) return { blocker: OLD_RUN };
    let secret = r.paymentSecret;
    if (!secret && r.kind === "link" && r.ticket) {
      try {
        const pack = await decodeNotePackage(r.ticket);
        if (pack.commitment.toLowerCase() === r.paymentCommitment.toLowerCase()) secret = pack.secret;
      } catch {
        /* not a plain claim code */
      }
    }
    const spent = r.spendSecret ? null : local.find((n) => n.id === r.spendNoteId);
    const spendSecret = r.spendSecret ?? spent?.secret;
    const spendAmount = r.spendAmount ?? spent?.amountWei;
    if (!secret || !spendSecret || !spendAmount) return { blocker: OLD_RUN };
    notes.push({
      secret,
      amount: BigInt(r.amount),
      commitment: r.paymentCommitment,
      spendSecret,
      spendAmount: BigInt(spendAmount),
      nullifier: r.spendNullifier,
      txHash: r.txHash ?? null,
    });
  }
  return { notes, failed: batch.rows.filter((r) => r.status === "failed").length };
}

/**
 * Recording demo: a simulated run makes no notes, so each paid row gets the
 * records a real run keeps (made-up keys, real Poseidon openings). A total
 * proof built from them is a demo proof, which only a demo tab on this device
 * accepts (lib/demo/proof).
 */
export async function withDemoProofRecords(batch: PayrollBatch): Promise<PayrollBatch> {
  const rows = await Promise.all(
    batch.rows.map(async (r) => {
      if (r.status !== "paid" || r.paymentSecret) return r;
      const amount = BigInt(r.amount);
      const secret = await randomSecretField();
      const spendSecret = await randomSecretField();
      const spendAmount = amount * 4n;
      const commitment = await noteCommitmentPoseidon(secret, amount, batch.asset);
      const spent = await noteCommitmentPoseidon(spendSecret, spendAmount, batch.asset);
      return {
        ...r,
        paymentCommitment: fieldToHex(commitment),
        spendNullifier: fieldToHex(await noteNullifierPoseidon(spendSecret, spent)),
        paymentSecret: fieldToHex(secret),
        spendSecret: fieldToHex(spendSecret),
        spendAmount: spendAmount.toString(),
      };
    })
  );
  return { ...batch, rows };
}
