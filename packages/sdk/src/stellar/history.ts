// Copied from app/src/lib/stellarPrivate/history.ts by scripts/vendor-stellar.mjs. Edit it there.
import type { ReadBatch } from "./recordBatch.js";
import { stellarNet } from "./stellarNet.js";
import { TEST_VAULT, type StellarVault } from "./deployment.js";
import { fromWord, isField } from "./field.js";
import { MAX_PAYROLL_MEMO } from "./ops.js";
import { MAX_LINES } from "./payrollMessage.js";
import { ensureActive, scanBudget } from "./scanBudget.js";
import { NoteTree } from "./tree.js";
import { WalletError } from "./stellarWallet.js";

export type TreeEvent = {
  index: number; leaves: bigint[]; nullifiers: bigint[]; root: bigint; ledger: number;
  /** A payroll's leaves are its payments, then the change. */
  kind: "shield" | "transfer" | "combined" | "payroll";
  deposit?: { from: string; amount: bigint; asset: string };
};
type Withdrawal = { ledger: number; nullifier: bigint; asset: string; to: string; amount: bigint; fee: bigint };
export type History = {
  vault: string; passphrase: string; tree: NoteTree; events: TreeEvent[]; spent: ReadonlySet<bigint>;
  memos: { commitment: bigint; index: number; memo: Uint8Array }[];
  withdrawals: Withdrawal[];
};

function valid(ok: unknown): asserts ok {
  if (!ok) throw new WalletError("Incomplete or changing Stellar vault history. Refresh before paying.");
}
function field(value: unknown): bigint {
  valid(value instanceof Uint8Array && value.length === 32);
  const n = fromWord(value);
  valid(isField(n));
  return n;
}

/** The node answered from before the last refresh. Asking again is enough. */
export class HistoryChanged extends WalletError {}

type Page = (cursor: Uint8Array) => Promise<unknown>;
type Snapshot = { history: History; count: number; head: unknown[]; next: Uint8Array; lastLedger: number };

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Uint8Array && b instanceof Uint8Array)
    return a.length === b.length && a.every((v, i) => v === b[i]);
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
}

/** What one page of the vault's journal holds: 8 entries, of which a payroll counts for 4 (its messages are long). */
const PAGE = 8;
const weight = (row: unknown) => (Array.isArray(row) && row[0] === "Payroll" ? 4 : 1);
/** Whether `rows` is a whole page with `left` entries still to read: the vault stops at the entry that fills it, or at the end. */
function wholePage(rows: unknown[], left: number): boolean {
  const before = rows.slice(0, -1).reduce<number>((sum, row) => sum + weight(row), 0);
  return rows.length <= left && (rows.length ? before < PAGE : left === 0) &&
    (rows.length === left || before + weight(rows.at(-1)) >= PAGE);
}

// One reader per unlock. Always query the tip, including when the root hasn't
// changed (withdrawals). Only publish a new snapshot after all checks pass, and
// if another refresh published first, read on from that one.
export function historyReader(vault: StellarVault = TEST_VAULT) {
  let previous: Snapshot | undefined;
  return async (page: Page, signal?: AbortSignal, bulk?: ReadBatch): Promise<History> => {
    for (;;) {
      const prior = previous;
      const next = await collect(page, prior, bulk, signal, vault);
      ensureActive(signal);
      if (previous !== prior) continue;
      previous = next;
      return next.history;
    }
  };
}

export async function readHistory(page: Page): Promise<History> {
  return (await collect(page)).history;
}

// The journal as of the first page. The vault only ever adds entries, each linked
// to the one before it, so older pages stay the same while others pay and cash out.
// The later pages' count and root describe a newer tip, and are not compared.
async function collect(page: Page, prior?: Snapshot, bulk?: ReadBatch, signal?: AbortSignal, vault: StellarVault = TEST_VAULT): Promise<Snapshot> {
  let offset = 0, count = -1, expected = -1n, delta = 0;
  let next: Uint8Array = new Uint8Array(32);
  let first = 0;
  const records: unknown[] = [];
  let cursor: Uint8Array = new Uint8Array(32);
  const seen = new Set<bigint>();
  do {
    ensureActive(signal);
    const result = await page(cursor);
    ensureActive(signal);
    valid(Array.isArray(result) && result.length === 4);
    const [total, rootWord, rows, nextCursor] = result;
    const root = field(rootWord);
    valid(Number.isSafeInteger(total) && total >= 0 && total <= 2 ** 21);
    if (offset === 0) {
      count = total;
      expected = root;
      delta = count - (prior?.count ?? 0);
      if (delta < 0) throw new HistoryChanged("Stellar history is behind your last refresh. Refresh and try again.");
    }
    valid(Array.isArray(rows) && wholePage(rows, count - offset));
    valid(nextCursor instanceof Uint8Array && nextCursor.length === 32);
    if (!offset) [next, first] = [nextCursor, rows.length];
    records.push(...rows);
    offset += rows.length;
    cursor = nextCursor;
    const id = fromWord(cursor);
    valid(!seen.has(id) && (id === 0n) === (offset === count));
    seen.add(id);
    if (bulk && !prior?.count && count - offset >= 16) {
      const tail = await bulk(cursor, count - offset, signal);
      ensureActive(signal);
      if (tail) {
        valid(tail.length === count - offset);
        for (const row of tail) records.push(row);
        offset = count;
      }
    }
  } while (offset < delta + (prior?.head.length ?? 0));

  // Rows are append-only, newest first. Match the whole previous tip across
  // page boundaries before trusting any cached prefix.
  if (prior) {
    valid(same(records.slice(delta, delta + prior.head.length), prior.head));
    if (offset === delta + prior.head.length) valid(same(cursor, prior.next));
    if (!delta) {
      valid(prior.history.tree.root() === expected);
      return prior;
    }
  }
  const head = records.slice(0, first);
  records.length = delta;
  const tree = prior ? prior.history.tree.clone() : new NoteTree();
  const events = prior?.history.events.slice() ?? [];
  const spent = new Set<bigint>(prior?.history.spent);
  const memos = prior?.history.memos.slice() ?? [];
  const withdrawals = prior?.history.withdrawals.slice() ?? [];
  let lastLedger: number = prior?.lastLedger ?? vault.ledger;
  const spend = (n: bigint) => { valid(!spent.has(n)); spent.add(n); };
  const checkpoint = scanBudget(signal);
  for (const row of records.reverse()) {
    const pause = checkpoint();
    if (pause) await pause;
    valid(Array.isArray(row));
    const [kind, ledger] = row;
    valid(Number.isSafeInteger(ledger) && ledger >= lastLedger);
    lastLedger = ledger;
    if (kind === "Withdrawal") {
      const [, , word, asset, to, amount, fee] = row;
      valid(row.length === 7 && typeof asset === "string" && typeof to === "string" &&
        typeof amount === "bigint" && amount > 0n && typeof fee === "bigint" && fee >= 0n && fee <= amount);
      const nullifier = field(word);
      spend(nullifier);
      withdrawals.push({ ledger, nullifier, asset, to, amount, fee });
      continue;
    }
    const [, , index, after, commitment] = row;
    valid(index === tree.size && row.length === 8);
    if (kind === "Payroll") {
      const [, , , , payments, change, word, memo] = row;
      valid(Array.isArray(payments) && payments.length > 0 && payments.length <= MAX_LINES &&
        memo instanceof Uint8Array && memo.length <= MAX_PAYROLL_MEMO);
      const leaves = [...payments, change].map(field), nullifier = field(word), root = field(after);
      spend(nullifier);
      for (const leaf of leaves) tree.insert(leaf);
      valid(tree.root() === root);
      events.push({ kind: "payroll", index, ledger, root, leaves, nullifiers: [nullifier] });
      memos.push({ index, commitment: leaves[0]!, memo });
      continue;
    }
    const leaf = field(commitment);
    const next = field(after);
    tree.insert(leaf);
    if (kind === "Deposit") {
      const [, , , , , from, asset, amount] = row;
      valid(typeof from === "string" && typeof asset === "string" && typeof amount === "bigint" && amount > 0n);
      events.push({ kind: "shield", index, ledger, root: next, leaves: [leaf], nullifiers: [], deposit: { from, asset, amount } });
    } else {
      const [, , , , , change, words, memo] = row;
      valid(kind === "Payment" && Array.isArray(words) && [1, 2].includes(words.length) &&
        memo instanceof Uint8Array && memo.length <= 8192);
      const second = field(change);
      const nullifiers = words.map(field);
      nullifiers.forEach(spend);
      tree.insert(second);
      events.push({ kind: words.length === 2 ? "combined" : "transfer", index, ledger, root: next,
        leaves: [leaf, second], nullifiers });
      if (memo.length) memos.push({ index, commitment: leaf, memo });
    }
    valid(tree.root() === next);
  }
  valid(tree.root() === expected);
  const history = { vault: vault.contract, passphrase: stellarNet(vault.network).passphrase, tree, events, spent, memos, withdrawals };
  return { history, count, head, next, lastLedger };
}
