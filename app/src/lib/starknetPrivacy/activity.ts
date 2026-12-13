/**
 * The activity list on the Starknet screen (components/app/StarknetActivity):
 * what this private account did and what it was paid, newest first, from what
 * this device can know and nothing it can't.
 *
 *  - Moves sent from this browser (an add, a payment, a cash out, a claim or a
 *    take back) are written down when they land, sealed in this browser with
 *    the account's viewing key (payrollStore's sealedList, a domain of its
 *    own): the amount the success card showed, who it went to, the
 *    transaction, its block and the time this browser saw it land. Never sent
 *    anywhere, never in a backup.
 *  - Claim links (lib/starknetPrivacy/sentLinks) and payroll runs
 *    (lib/starknetPrivacy/payrollStore) are read from their own sealed stores.
 *  - On mainnet, the account's history as Starknet's discovery service lists it
 *    (lib/starknetPrivacy/activityHistory): every transaction with its block
 *    and hash, payments to this account with the account that paid. The
 *    service has no times, and a block's time is never asked of Gloam's node
 *    proxy (it would tie this browser to the blocks of its private payments),
 *    so a row from there shows no time.
 *
 * Nothing is guessed: a time, an amount or the other side is shown only when
 * one of these says it. Pure rules, checked by scripts/selftest-starknet-activity.mts.
 */
import type { StarknetNetwork } from "./config";
import type { PayrollRun } from "./payroll";
import { sealedList, type RunCipher, type RunStorage } from "./payrollStore";
import type { SentLinkState, StarknetSentLink } from "./sentLinks";

export const ACTIVITY_DOMAIN = "gloam/starknet-activity/v1\n";
/** Moves kept in this browser, newest first. */
export const KEEP_RECORDS = 200;

export function activityKey(network: StarknetNetwork, owner: string): string {
  return `gloam:starknet-activity:v1:${network}:${BigInt(owner).toString(16)}`;
}

/** One move this browser sent and saw land. */
export type StarknetActivityRecord = {
  v: 1;
  /** The transaction, 0x hex (one record per transaction). */
  id: string;
  network: StarknetNetwork;
  /** A claim is a claim link moved into this account: one of ours (a take back) or someone else's. */
  kind: "add" | "pay" | "cashout" | "claim";
  /** When this browser saw it land, ms. */
  createdAt: number;
  txHash: string;
  /** The block it landed in, as the session saw it (the list's order). */
  block?: number;
  /** Base units: what the success card showed (an add: what reached the private balance). */
  amount?: string;
  /** A payment: their private account. A cash out: the address it went to (on another network, as it is written there). */
  to?: string;
  /** A claim: the link's one-time account. */
  link?: string;
  /** An add from, or a cash out to, another network: its chain id and name. */
  chainId?: number;
  chain?: string;
};

const HEX = /^0x[0-9a-f]{1,64}$/;
/** An address on another network as it is written there: an EVM address, a Solana one. */
const OTHER_ADDRESS = /^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/;
const KINDS: ReadonlySet<string> = new Set(["add", "pay", "cashout", "claim"]);

export function isActivityRecord(v: unknown): v is StarknetActivityRecord {
  const r = v as Partial<StarknetActivityRecord> | null;
  return (
    Boolean(r) &&
    r!.v === 1 &&
    typeof r!.id === "string" &&
    (r!.network === "mainnet" || r!.network === "sepolia" || r!.network === "devnet") &&
    typeof r!.kind === "string" &&
    KINDS.has(r!.kind) &&
    typeof r!.createdAt === "number" &&
    Number.isFinite(r!.createdAt) &&
    typeof r!.txHash === "string" &&
    HEX.test(r!.txHash) &&
    r!.id === r!.txHash &&
    (r!.block === undefined || (Number.isSafeInteger(r!.block) && r!.block > 0)) &&
    (r!.amount === undefined || (typeof r!.amount === "string" && /^\d+$/.test(r!.amount))) &&
    (r!.to === undefined || (typeof r!.to === "string" && (HEX.test(r!.to) || OTHER_ADDRESS.test(r!.to)))) &&
    (r!.link === undefined || (typeof r!.link === "string" && HEX.test(r!.link))) &&
    (r!.chainId === undefined || Number.isSafeInteger(r!.chainId)) &&
    (r!.chain === undefined || (typeof r!.chain === "string" && r!.chain.length <= 40))
  );
}

/** A transaction hash or address as lowercase 0x hex with no padding (one spelling, so two sources match). */
export function hexKey(v: string | bigint): string {
  return `0x${BigInt(v).toString(16)}`;
}

/** A Starknet address as hex with no padding; one on another network as it was given (none when it is neither). */
function recipientText(to: string, chainId?: number | null): string | undefined {
  const t = to.trim();
  if (chainId !== undefined && chainId !== null) return OTHER_ADDRESS.test(t) ? t : undefined;
  return /^0x[0-9a-fA-F]{1,64}$/.test(t) ? hexKey(t) : undefined;
}

/** What a move writes down: the record for its transaction. */
export function activityRecord(input: {
  network: StarknetNetwork;
  kind: StarknetActivityRecord["kind"];
  txHash: string;
  now: number;
  block?: number;
  amount?: bigint | null;
  to?: string | null;
  link?: string | null;
  chainId?: number | null;
  chain?: string | null;
}): StarknetActivityRecord {
  const tx = hexKey(input.txHash);
  return {
    v: 1,
    id: tx,
    network: input.network,
    kind: input.kind,
    createdAt: input.now,
    txHash: tx,
    ...(input.block && Number.isSafeInteger(input.block) && input.block > 0 ? { block: input.block } : {}),
    ...(input.amount !== undefined && input.amount !== null && input.amount >= 0n ? { amount: input.amount.toString() } : {}),
    ...(input.to && recipientText(input.to, input.chainId) ? { to: recipientText(input.to, input.chainId) } : {}),
    ...(input.link ? { link: hexKey(input.link) } : {}),
    ...(input.chainId !== undefined && input.chainId !== null ? { chainId: input.chainId } : {}),
    ...(input.chain ? { chain: input.chain.slice(0, 40) } : {}),
  };
}

/** This account's moves, sealed in this browser. The oldest make room past KEEP_RECORDS. */
export function activityStore(opts: { key: string; cipher: RunCipher; storage?: RunStorage }) {
  const list = sealedList<StarknetActivityRecord>({ ...opts, domain: ACTIVITY_DOMAIN, isItem: isActivityRecord, keep: () => false, keepOthers: KEEP_RECORDS });
  return { load: list.load, save: list.save };
}

export type ActivityStore = ReturnType<typeof activityStore>;

// ------------------------------------------------------------------ the history feed, as classified

/**
 * One transaction of the account's history, classified (the SDK's
 * classifyTransaction output, its fields as used here). Kept structural, so
 * this file never loads the SDK.
 */
export type HistoryAction =
  | { type: "deposit"; fromAddress: bigint; token: bigint; amount: bigint }
  | { type: "withdrawal"; toAddress: bigint; token: bigint; amount: bigint }
  | { type: "fee"; toAddress: bigint; token: bigint; amount: bigint }
  | { type: "transferSent"; toAddress: bigint; token: bigint; amount: bigint; noteCount: number }
  | { type: "transferReceived"; fromAddress: bigint; token: bigint; amount: bigint; noteCount: number }
  | { type: "transferSelf"; token: bigint; amount: bigint; noteCount: number }
  | { type: "swap"; executor: bigint }
  | { type: "register"; pubkey: bigint };

export type HistoryTx = { blockNumber: number; transactionHash: bigint; actions: HistoryAction[] };

// ------------------------------------------------------------------ the list

export type ActivityKind =
  /** Paid to this account by another one. */
  | "received"
  | "paid"
  | "added"
  | "cashedOut"
  /** A claim link (someone else's) moved into this account. */
  | "claimed"
  /** One of this account's claim links, taken back. */
  | "tookBack"
  /** A claim link this account sent. */
  | "linkSent"
  /** A payroll run. */
  | "payroll"
  /** The account's open on the pool (its viewing key registered). */
  | "opened";

export type ActivityItem = {
  id: string;
  kind: ActivityKind;
  /** Base units of the listed token; null when nothing says. */
  amount: bigint | null;
  /** Ms; null when nothing on this device says when. */
  at: number | null;
  /** The block, for the order only (never shown). */
  block: number | null;
  /** The transaction, for the explorer; null when there isn't one transaction to show. */
  txHash: string | null;
  /** The other side: the account paid or that paid, or the address cashed out to. */
  counterparty: string | null;
  /** An add from, or a cash out to, another network. */
  chain?: string;
  /** A claim link: who it is for (the sender's own note), its id and where it stands as last kept. */
  link?: { id: string; name: string; state: SentLinkState; takenBack: boolean };
  /** A payroll run: how many were paid. */
  people?: number;
  /** "device": written down by this browser; "chain": from the account's history. */
  source: "device" | "chain";
};

const same = (a: string | bigint, b: string | bigint) => {
  try {
    return BigInt(a) === BigInt(b);
  } catch {
    return false;
  }
};

/**
 * Every row, from every source, newest first. A transaction this browser wrote
 * down (a move, a claim link's payment, a payroll proof) shows as this
 * browser kept it; the history adds the rest, and the block of what it shares.
 */
export function buildActivity(input: {
  self: string;
  /** The listed token's address: other tokens aren't shown (nor counted in the balance). */
  token: string;
  records: readonly StarknetActivityRecord[];
  links: readonly StarknetSentLink[];
  /** Payroll runs (not the one-link runs of Pay as a claim link: their links are listed). */
  runs: readonly PayrollRun[];
  history: readonly HistoryTx[] | null;
}): ActivityItem[] {
  const token = BigInt(input.token);
  const blockOf = new Map<string, number>();
  for (const t of input.history ?? []) blockOf.set(hexKey(t.transactionHash), t.blockNumber);
  const covered = new Set<string>();
  const items: ActivityItem[] = [];
  const ourLinks = new Set(input.links.map((l) => hexKey(l.address)));

  for (const r of input.records) {
    const tx = hexKey(r.txHash);
    covered.add(tx);
    const kind: ActivityKind =
      r.kind === "add" ? "added" : r.kind === "pay" ? "paid" : r.kind === "cashout" ? "cashedOut" : r.link && ourLinks.has(hexKey(r.link)) ? "tookBack" : "claimed";
    items.push({
      id: `rec:${tx}`,
      kind,
      amount: r.amount !== undefined ? BigInt(r.amount) : null,
      at: r.createdAt,
      block: r.block ?? blockOf.get(tx) ?? null,
      txHash: tx,
      counterparty: kind === "paid" || kind === "cashedOut" ? (r.to ?? null) : null,
      ...(r.chain ? { chain: r.chain } : {}),
      source: "device",
    });
  }

  // Payroll runs that paid someone: one row each. Their claim links are counted in the run.
  const shownRuns = new Set<string>();
  for (const run of input.runs) {
    const paid = run.rows.filter((r) => r.status === "paid");
    if (!paid.length || !same(run.token, token)) continue;
    shownRuns.add(run.id);
    const txs = [...new Set(paid.map((r) => r.txHash).filter((h): h is string => Boolean(h)).map(hexKey))];
    for (const tx of txs) covered.add(tx);
    const blocks = txs.map((tx) => blockOf.get(tx)).filter((b): b is number => b !== undefined);
    items.push({
      id: `run:${run.id}`,
      kind: "payroll",
      amount: paid.reduce((s, r) => s + BigInt(r.amount), 0n),
      at: run.createdAt,
      block: blocks.length ? Math.max(...blocks) : null,
      // One proof: its transaction. Several: no single one to show.
      txHash: txs.length === 1 ? txs[0]! : null,
      counterparty: null,
      people: paid.length,
      source: "device",
    });
  }

  // A link's one-time account, and its row: a payment into it the link didn't keep the hash of is still its own.
  const linkRow = new Map<string, ActivityItem | null>();
  for (const l of input.links) {
    // A link nothing was paid into moved no money: it isn't activity.
    if (l.state !== "paid" && l.state !== "used" && !l.txHash) continue;
    if (l.runId && shownRuns.has(l.runId)) {
      linkRow.set(hexKey(l.address), null);
      continue;
    }
    const tx = l.txHash ? hexKey(l.txHash) : null;
    if (tx) covered.add(tx);
    const item: ActivityItem = {
      id: `link:${l.id}`,
      kind: "linkSent",
      amount: BigInt(l.amount),
      at: l.createdAt,
      block: tx ? (blockOf.get(tx) ?? null) : null,
      txHash: tx,
      counterparty: null,
      link: { id: l.id, name: l.name, state: l.state, takenBack: l.takenBack === true },
      source: "device",
    };
    linkRow.set(hexKey(l.address), item);
    items.push(item);
  }

  for (const t of input.history ?? []) {
    const tx = hexKey(t.transactionHash);
    if (covered.has(tx)) continue;
    const base = { at: null, block: t.blockNumber, txHash: tx, source: "chain" as const };
    const received = t.actions.filter((a): a is Extract<HistoryAction, { type: "transferReceived" }> => a.type === "transferReceived");
    if (received.length) {
      // Paid by another account: its transaction, so anything else in it (its fee, its change) is theirs.
      received.forEach((a, i) => {
        if (a.token !== token || same(a.fromAddress, input.self)) return;
        // From one of this account's own claim links: taken back (from another tab or device).
        const ours = ourLinks.has(hexKey(a.fromAddress));
        items.push({ ...base, id: `tx:${tx}:${i}`, kind: ours ? "tookBack" : "received", amount: a.amount, counterparty: ours ? null : hexKey(a.fromAddress) });
      });
      continue;
    }
    const fees = t.actions.reduce((s, a) => (a.type === "fee" && a.token === token ? s + a.amount : s), 0n);
    t.actions.forEach((a, i) => {
      const id = `tx:${tx}:${i}`;
      if (a.type === "register") items.push({ ...base, id, kind: "opened", amount: null, counterparty: null });
      else if (a.type === "deposit" && a.token === token) {
        // An add's fee comes out of what is added (inside its proof): the private balance grows by the rest.
        items.push({ ...base, id, kind: "added", amount: a.amount > fees ? a.amount - fees : a.amount, counterparty: null });
      } else if (a.type === "withdrawal" && a.token === token) items.push({ ...base, id, kind: "cashedOut", amount: a.amount, counterparty: hexKey(a.toAddress) });
      else if (a.type === "transferSent" && a.token === token) {
        const to = hexKey(a.toAddress);
        if (linkRow.has(to)) {
          // The payment into one of this browser's claim links: its row says so already.
          const row = linkRow.get(to);
          if (row && row.block === null) row.block = t.blockNumber;
          return;
        }
        items.push({ ...base, id, kind: "paid", amount: a.amount, counterparty: to });
      }
      // fee: Gloam's, shown on the move. transferSelf: notes merged inside the account. swap: not on Gloam's Starknet.
    });
  }

  return orderActivity(items);
}

/**
 * Newest first. A row with a block goes by its block. A row with only a time
 * (a claim link or a payroll run the history didn't name) goes just above the
 * newest row with both whose time is before it; with none before it, just
 * under the oldest such row after it; with neither, by time below the rest:
 * placed among rows this device timed, never given a time it doesn't have.
 * Opening the account comes before anything else it did, so it is last.
 */
export function orderActivity(items: readonly ActivityItem[]): ActivityItem[] {
  const anchors = items.filter((i) => i.block !== null && i.at !== null).sort((a, b) => a.at! - b.at!);
  const rank = (i: ActivityItem): number => {
    if (i.kind === "opened") return -Infinity;
    if (i.block !== null) return i.block;
    if (i.at === null) return -Number.MAX_VALUE;
    const before = anchors.filter((a) => a.at! <= i.at!).at(-1);
    if (before) return before.block! + 0.5;
    const after = anchors.find((a) => a.at! > i.at!);
    return after ? after.block! - 0.5 : -Number.MAX_VALUE;
  };
  const ranked = items.map((i) => ({ i, k: rank(i) }));
  ranked.sort((a, b) => (b.k === a.k ? 0 : b.k > a.k ? 1 : -1) || (b.i.at ?? -1) - (a.i.at ?? -1) || (a.i.id < b.i.id ? -1 : a.i.id > b.i.id ? 1 : 0));
  return ranked.map((r) => r.i);
}

/** When, as a row says it: "Today, 2:04 PM", "Yesterday, 9:30 AM", "Dec 3, 2:04 PM", or "Dec 3, 2025" in another year. */
export function activityTime(at: number, now = Date.now()): string {
  const d = new Date(at);
  const n = new Date(now);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(n) - day(d)) / 86_400_000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  if (d.getFullYear() !== n.getFullYear()) return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
}
