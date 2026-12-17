import { Networks } from "@stellar/stellar-sdk/base";
import { TEST_VAULT as vault } from "./deployment";
import { fromWord, isField } from "./field";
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

// The vault writes these rows in the same invocation as each balance change.
// Both count and root must be stable, since a withdrawal does not add a leaf.
export async function readHistory(page: (cursor: Uint8Array) => Promise<unknown>): Promise<History> {
  const tree = new NoteTree();
  const events: TreeEvent[] = [];
  const spent = new Set<bigint>();
  const memos: History["memos"] = [];
  const withdrawals: Withdrawal[] = [];
  let offset = 0, count = -1, expected = -1n, lastLedger: number = vault.ledger;
  const spend = (n: bigint) => { valid(!spent.has(n)); spent.add(n); };
  const records: unknown[] = [];
  let cursor: Uint8Array = new Uint8Array(32);
  const seen = new Set<bigint>();
  do {
    const result = await page(cursor);
    valid(Array.isArray(result) && result.length === 4);
    const [total, rootWord, rows, nextCursor] = result;
    const root = field(rootWord);
    valid(Number.isSafeInteger(total) && total >= 0 && total <= 2 ** 21);
    if (offset === 0) { count = total; expected = root; }
    if (count !== total || root !== expected) throw new HistoryChanged("Stellar history changed. Refresh and try again.");
    valid(Array.isArray(rows) && rows.length === Math.min(8, total - offset));
    valid(nextCursor instanceof Uint8Array && nextCursor.length === 32);
    records.push(...rows);
    offset += rows.length;
    cursor = nextCursor;
    const id = fromWord(cursor);
    valid(!seen.has(id) && (id === 0n) === (offset === count));
    seen.add(id);
  } while (offset < count);
  for (const row of records.reverse()) {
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
  return { vault: vault.contract, passphrase: Networks.TESTNET, tree, events, spent, memos, withdrawals };
}
