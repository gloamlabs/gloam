/**
 * The account's history on mainnet, as Starknet's hosted discovery service
 * lists it (the SDK's fetchHistory, the recipe in its README): the account's
 * notes and channels are read first, then the transactions behind them, a
 * page at a time, newest first, each with its block and hash. The SDK's
 * classifyTransaction names what each one did (lib/starknetPrivacy/activity
 * turns that into rows).
 *
 * The requests go the way the balance's do (lib/starknetPrivacy/client
 * discoveryFor): sealed to the service (OHTTP) and passed on by Gloam's relay
 * (/api/starknet/discovery), so Gloam sees that this browser asked, never
 * what; the service reads them with the viewing key, as it does for the
 * balance. Nothing here asks Gloam's node proxy about a block or a
 * transaction, so no read ties this browser to its private payments.
 */
import type { BlockIdentifier } from "starknet";
import type { HistoryTx } from "./activity";

/** Rows asked for per page. */
export const HISTORY_PAGE = 20;

type Cursorish = unknown;

/** What the reader needs of the SDK's IndexerDiscoveryProvider (a fake one in the self-test). */
export type HistorySource = {
  discoverNotes(address: bigint, viewingKey: bigint, params?: { blockIdentifier?: BlockIdentifier }): Promise<{ cursor: Cursorish }>;
  discoverChannels(address: bigint, viewingKey: bigint, recipients: "all", params?: { blockIdentifier?: BlockIdentifier }): Promise<{ channels?: unknown }>;
  fetchHistory(
    address: bigint,
    notesCursor: never,
    channelCursor: never,
    options?: { maxTransactions?: number; blockIdentifier?: BlockIdentifier; historyCursor?: never }
  ): Promise<{ blockRef: BlockIdentifier; transactions: unknown[]; cursor: { historyComplete: boolean } }>;
};

/** The SDK's classifier (classifyTransaction), with the relay as a fee recipient. */
export type Classify = (tx: never, options?: { feeRecipients?: bigint[] }) => HistoryTx;

export type StarknetHistoryReader = {
  /** Read so far, newest first. */
  readonly txs: readonly HistoryTx[];
  /** Nothing older to read. */
  readonly done: boolean;
  /** Read the next page (nothing when done). */
  more(): Promise<void>;
};

/**
 * Open the account's history and read its newest page. `feeRecipients`:
 * Gloam's relay, so its fee in a move isn't read as a cash out.
 */
export async function openHistory(input: {
  source: HistorySource;
  classify: Classify;
  address: string;
  viewingKey: bigint;
  feeRecipients: readonly string[];
  pageSize?: number;
  /** Read it as it was at this block. An index that hasn't got there fails. The newest it has, otherwise. */
  at?: number;
}): Promise<StarknetHistoryReader> {
  const me = BigInt(input.address);
  const vk = input.viewingKey;
  const fees = input.feeRecipients.map((a) => BigInt(a));
  const size = input.pageSize ?? HISTORY_PAGE;
  const at: BlockIdentifier = input.at ?? "latest";
  const [notes, channels] = await Promise.all([
    input.source.discoverNotes(me, vk, { blockIdentifier: at }),
    input.source.discoverChannels(me, vk, "all", { blockIdentifier: at }),
  ]);
  const notesCursor = notes.cursor as never;
  const channelCursor = { channels: channels.channels } as never;
  const txs: HistoryTx[] = [];
  const seen = new Set<string>();
  let done = false;
  let blockRef: BlockIdentifier | undefined;
  let cursor: unknown;

  async function page(): Promise<void> {
    if (done) return;
    const p = await input.source.fetchHistory(me, notesCursor, channelCursor, {
      maxTransactions: size,
      // The first page pins the block; later ones read at it, from where the last one stopped.
      blockIdentifier: blockRef ?? at,
      ...(cursor ? { historyCursor: cursor as never } : {}),
    });
    const stuck = p.transactions.length === 0 && cursor !== undefined && sameCursor(cursor, p.cursor);
    blockRef = p.blockRef;
    cursor = p.cursor;
    for (const raw of p.transactions) {
      const t = input.classify(raw as never, { feeRecipients: fees });
      const k = t.transactionHash.toString(16);
      if (seen.has(k)) continue;
      seen.add(k);
      txs.push(t);
    }
    // A page that read nothing and moved the cursor nowhere would only repeat: the history ends there.
    done = p.cursor.historyComplete || stuck;
  }

  await page();
  return {
    get txs() {
      return txs;
    },
    get done() {
      return done;
    },
    more: page,
  };
}

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? `0x${x.toString(16)}` : x));
function sameCursor(a: unknown, b: unknown): boolean {
  return json(a) === json(b);
}
