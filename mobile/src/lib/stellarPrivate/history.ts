import type { ReadBatch } from "./recordBatch";
import { Networks } from "@stellar/stellar-sdk/base";
import { TEST_VAULT, type StellarVault } from "./deployment";
import { fromWord, isField } from "./field";
import type { Accelerate } from "./scanEngine";
import { ensureActive, scanBudget } from "./scanBudget";
import { NoteTree } from "./tree";
import { WalletError } from "../stellarWallet";

export type TreeEvent = {
  index: number; leaves: bigint[]; nullifiers: bigint[]; root: bigint; ledger: number;
  kind: "shield" | "transfer" | "combined";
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

export class HistoryChanged extends WalletError {}

type Page = (cursor: Uint8Array) => Promise<unknown>;
type Snapshot = { history: History; count: number; head: unknown[]; next: Uint8Array; lastLedger: number };

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Uint8Array && b instanceof Uint8Array)
    return a.length === b.length && a.every((v, i) => v === b[i]);
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
}

// Opaque identity for consecutive verified snapshots. A token does not
// retain earlier trees. Never infer continuity from equal counts or roots.
const revisions = new WeakMap<History, { id: symbol; parent?: symbol }>();
export function verifiedAppend(previous: History, current: History) {
  const parent = revisions.get(current)?.parent;
  return parent !== undefined && revisions.get(previous)?.id === parent;
}

// One reader per unlock. Always query the tip, including when the root hasn't
// changed (withdrawals). Only publish a new snapshot after all checks pass.
export function historyReader(accelerate?: Accelerate, vault: StellarVault = TEST_VAULT) {
  let previous: Snapshot | undefined;
  return async (page: Page, signal?: AbortSignal, bulk?: ReadBatch): Promise<History> => {
    const prior = previous;
    const next = await collect(page, prior, bulk, signal, accelerate, vault);
    ensureActive(signal);
    if (previous !== prior) throw new HistoryChanged("Stellar history changed during refresh.");
    if (next !== prior) {
      // Full replay for a shared ledger keeps activity tie ordering identical.
      const firstEvent = next.history.events[prior?.history.events.length ?? 0];
      const firstCash = next.history.withdrawals[prior?.history.withdrawals.length ?? 0];
      const firstLedger = Math.min(firstEvent?.ledger ?? Infinity, firstCash?.ledger ?? Infinity);
      const parent = prior && firstLedger > prior.lastLedger ? revisions.get(prior.history)?.id : undefined;
      revisions.set(next.history, { id: Symbol(), parent });
    }
    previous = next;
    return next.history;
  };
}

export async function readHistory(page: Page): Promise<History> {
  return (await collect(page)).history;
}

async function collect(page: Page, prior?: Snapshot, bulk?: ReadBatch, signal?: AbortSignal, accelerate?: Accelerate, vault: StellarVault = TEST_VAULT): Promise<Snapshot> {
  let offset = 0, count = -1, expected = -1n, delta = 0;
  let next: Uint8Array = new Uint8Array(32);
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
      valid(delta >= 0);
    }
    if (count !== total || root !== expected) throw new HistoryChanged("Stellar history changed. Refresh and try again.");
    valid(Array.isArray(rows) && rows.length === Math.min(8, total - offset));
    valid(nextCursor instanceof Uint8Array && nextCursor.length === 32);
    if (!offset) next = nextCursor;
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
        // A withdrawal may change the journal without changing the root.
        const tip = await page(new Uint8Array(32));
        ensureActive(signal);
        if (!same(tip, [count, rootWord, records.slice(0, 8), next]))
          throw new HistoryChanged("Stellar history changed. Refresh and try again.");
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
  const head = records.slice(0, 8);
  records.length = delta;
  const batch = !prior?.count && delta >= 32 ? accelerate : undefined;
  let leafCount = 0;
  let tree = prior ? prior.history.tree.clone() : new NoteTree();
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
    valid(index === (batch ? leafCount : tree.size) && row.length === 8);
    const leaf = field(commitment);
    const next = field(after);
    if (!batch) tree.insert(leaf);
    leafCount++;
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
      if (!batch) tree.insert(second);
      leafCount++;
      events.push({ kind: words.length === 2 ? "combined" : "transfer", index, ledger, root: next,
        leaves: [leaf, second], nullifiers });
      if (memo.length) memos.push({ index, commitment: leaf, memo });
    }
    if (!batch) valid(tree.root() === next);
  }
  if (batch && leafCount) {
    const packed = events.map(e => [e.root, ...e.leaves].map(v => "0x" + v.toString(16)));
    const parents = await batch({ kind: "tree", events: packed }, signal);
    ensureActive(signal);
    tree = NoteTree.fromParents(events.flatMap(e => e.leaves), parents);
  }
  valid(tree.root() === expected);
  const history = { vault: vault.contract, passphrase: Networks.TESTNET, tree, events, spent, memos, withdrawals };
  return { history, count, head, next, lastLedger };
}
