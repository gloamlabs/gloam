/**
 * The activity list on Solana (components/app/SolanaActivity): what this
 * private account did and what it was paid, newest first, from what this
 * browser can know and nothing it can't.
 *
 *  - The rows are the account's own history as the last balance read left it
 *    (the Rings wallet's privateTransactions, decrypted here). Showing it asks
 *    nobody anything new, and it holds moves made in another browser too.
 *  - The history says neither when nor who. The time comes from the slot clock
 *    (lib/solanaRings/slotClock), never from asking about the transaction.
 *  - This browser's own sealed records say more about some of them: a claim
 *    link (the payment's recipient key is that link's one-time account), a
 *    payroll batch, a take back and a cash out's address (by transaction). A
 *    row takes one of these only when the record matches it exactly.
 *
 * Parts of a move that only shift money between the account's own notes
 * (split, merge, ring entry, a transfer to itself) aren't rows, and neither is
 * a token Gloam doesn't list. The phone app keeps the same rules. Pure rules,
 * checked by scripts/selftest-solana-activity.mts.
 */
import { cashOutSplit } from "./cashOutFee";
import { RINGS_SOL_MINT, ringsAssets, type RingsAsset, type RingsNetwork } from "./config";
import type { SlotWhen } from "./slotClock";

/** One line of the private account's history, in plain values. */
export type SolanaHistoryRow = {
  signature: string;
  slot: bigint;
  /** Tells apart the lines of one transaction. */
  index: bigint;
  kind: "deposit" | "privateTransfer" | "ringEntry" | "publicWithdrawal" | "split" | "merge";
  direction: "inbound" | "outbound" | "selfTransfer";
  mint: string;
  amount: bigint;
  /** A payment to one account: its viewing key, hex. */
  to?: string;
};

/** What this browser's sealed records say, by what each proves. */
export type SolanaActivityRecords = {
  /** Claim links made here: `key` is the one-time account's viewing key, hex; `backTx` the transactions that took it back. */
  links: readonly { id: string; key: string; used: boolean; takenBack: boolean; backTx: readonly string[] }[];
  /** Payroll batches paid here. */
  payroll: readonly { signature: string; people: number }[];
  /** Cash outs sent from here, and the address each went to. */
  cashOuts: readonly { signature: string; to: string }[];
};

/** What the list reads for one open account. */
export type SolanaActivityEngine = {
  network: RingsNetwork;
  /** The history as the last balance read left it. Throws when the account can't be read. */
  rows(): SolanaHistoryRow[];
  records(): Promise<SolanaActivityRecords>;
  /** When a slot was; null where it can't be told (devnet: the clock is mainnet's). */
  when(slot: bigint): SlotWhen | null;
  /** See the current slot, when the clock needs it. True when times may read closer now. */
  tick(): Promise<boolean>;
};

export type SolanaActivityItem = {
  id: string;
  kind: "received" | "tookBack" | "paid" | "linkSent" | "payroll" | "added" | "cashedOut";
  asset: RingsAsset;
  amount: bigint;
  /** A cash out: Gloam's fee, sent right after it. */
  fee: bigint | null;
  /** A cash out: where it went, when this browser sent it. */
  to: string | null;
  people: number;
  link: { used: boolean; takenBack: boolean } | null;
  signature: string;
  slot: bigint;
};

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** The parts of the Rings wallet read here. */
type HistoryWallet = {
  privateTransactions(): readonly {
    readonly id: { readonly signature: unknown; readonly slot: bigint; readonly index: bigint };
    readonly kind: SolanaHistoryRow["kind"];
    readonly direction: SolanaHistoryRow["direction"];
    readonly asset: unknown;
    readonly amount: bigint;
    readonly counterpartyViewingPublicKey?: { toBytes(): Uint8Array };
  }[];
};

/** The wallet's history in plain values. */
export function historyRows(wallet: HistoryWallet): SolanaHistoryRow[] {
  return wallet.privateTransactions().map((t) => ({
    signature: String(t.id.signature),
    slot: t.id.slot,
    index: t.id.index,
    kind: t.kind,
    direction: t.direction,
    mint: String(t.asset),
    amount: t.amount,
    ...(t.counterpartyViewingPublicKey ? { to: toHex(t.counterpartyViewingPublicKey.toBytes()) } : {}),
  }));
}

/** The viewing key of an address, as a row's `to` spells it. */
export const viewingKeyHex = (key: { toBytes(): Uint8Array }) => toHex(key.toBytes());

type Shown = "received" | "paid" | "added" | "cashedOut";

/** The row a line makes, or null for one that isn't a row. */
function shownAs(r: Pick<SolanaHistoryRow, "kind" | "direction">): Shown | null {
  if (r.kind === "privateTransfer") return r.direction === "inbound" ? "received" : r.direction === "outbound" ? "paid" : null;
  if (r.kind === "deposit") return r.direction === "outbound" ? null : "added";
  if (r.kind === "publicWithdrawal") return r.direction === "inbound" ? null : "cashedOut";
  return null;
}

/** The fee follows its cash out at once: about ten minutes of slots, with room for a resend. */
const FEE_SLOTS = 3_000n;

/** Whether `amount` is exactly the fee of the cash out before it (cashOutSplit). */
const isFeeOf = (out: bigint, amount: bigint) => cashOutSplit(out + amount).fee === amount;

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{32,90}$/;
const order = (a: { slot: bigint; index: bigint }, b: { slot: bigint; index: bigint }) =>
  a.slot === b.slot ? (a.index < b.index ? -1 : a.index > b.index ? 1 : 0) : a.slot < b.slot ? -1 : 1;

/** The list's rows, newest first. Without `records` (still being read, or unreadable) a row says only what the history does. */
export function buildSolanaActivity(input: { network: RingsNetwork; rows: readonly SolanaHistoryRow[]; records: SolanaActivityRecords | null }): SolanaActivityItem[] {
  const assets = new Map(ringsAssets(input.network).map((a) => [a.mint ?? RINGS_SOL_MINT, a]));
  const links = new Map((input.records?.links ?? []).map((l) => [l.key, l]));
  const back = new Set((input.records?.links ?? []).flatMap((l) => l.backTx));
  const payroll = new Map((input.records?.payroll ?? []).map((p) => [p.signature, p.people]));
  const sentTo = new Map((input.records?.cashOuts ?? []).map((c) => [c.signature, c.to]));

  const out: SolanaActivityItem[] = [];
  // The last money out: a cash out's fee is the very next one.
  let lastOut: { item: SolanaActivityItem; mint: string } | null = null;
  for (const r of [...input.rows].sort(order)) {
    const shown = shownAs(r);
    const asset = assets.get(r.mint);
    if (!shown || !asset || r.amount <= 0n || !SIGNATURE.test(r.signature)) continue;
    if (
      shown === "cashedOut" &&
      lastOut?.item.kind === "cashedOut" &&
      lastOut.item.fee === null &&
      lastOut.mint === r.mint &&
      r.slot > lastOut.item.slot &&
      r.slot - lastOut.item.slot <= FEE_SLOTS &&
      !sentTo.has(r.signature) &&
      isFeeOf(lastOut.item.amount, r.amount)
    ) {
      lastOut.item.fee = r.amount;
      continue;
    }
    const people = shown === "paid" ? payroll.get(r.signature) : undefined;
    const link = shown === "paid" && people === undefined && r.to ? links.get(r.to) : undefined;
    const item: SolanaActivityItem = {
      id: `${r.signature}-${r.index}`,
      kind: people !== undefined ? "payroll" : link ? "linkSent" : shown === "received" && back.has(r.signature) ? "tookBack" : shown,
      asset,
      amount: r.amount,
      fee: null,
      to: shown === "cashedOut" ? (sentTo.get(r.signature) ?? null) : null,
      people: people ?? 0,
      link: link ? { used: link.used, takenBack: link.takenBack } : null,
      signature: r.signature,
      slot: r.slot,
    };
    if (shown === "paid" || shown === "cashedOut") lastOut = { item, mint: r.mint };
    out.push(item);
  }
  return out.reverse();
}
