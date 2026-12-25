/**
 * On-chain payment memos (GloamPayMemo), Zcash/Solana-style discovery.
 * After vault transfer, sender posts encrypted ticket; recipient scans logs.
 */

import { parseEventLogs, type Address, type Hex, type PublicClient } from "viem";
import { walkLogs, walkTuning, type WalkTuning } from "./leafIndex";
import { getActiveNetwork, type GloamNetwork, type PayMemoBoard } from "./networks";
import { archiveLogClientFor } from "./rhClient";
import { readDemo } from "./demoFlag";
import { demoPaymentMemos } from "./demo/chain";

/** Live RH testnet deploy (see contracts/deployments/poseidon-testnet.json) */
export const TESTNET_PAY_MEMO =
  "0x689ebd9d30E0235c73fd8f10236F850CDB3c5DCE" as const satisfies Address;

/** Memo board for the network the app is pointed at, or null if none is deployed there. */
export function activePayMemo(): PayMemoBoard | null {
  return getActiveNetwork().payMemo;
}

export function payMemoAddress(): Address | null {
  return activePayMemo()?.address ?? null;
}

export const payMemoAbi = [
  {
    type: "function",
    name: "postMemo",
    stateMutability: "nonpayable",
    inputs: [
      { name: "paymentCommitment", type: "bytes32" },
      { name: "memo", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "event",
    name: "PaymentMemo",
    inputs: [
      { name: "paymentCommitment", type: "bytes32", indexed: true },
      { name: "poster", type: "address", indexed: true },
      { name: "memo", type: "bytes", indexed: false },
    ],
  },
] as const;

export function isPayMemoLive(): boolean {
  return Boolean(activePayMemo());
}

/**
 * GloamPayMemo.MAX_MEMO: the board rejects a memo longer than this. A sealed
 * ticket (gloam2t) to a gloamr1 address is 1739 bytes at most; one to a
 * post-quantum gloamr2 address carries a 1088-byte ML-KEM ciphertext too and is
 * 3155 at most (the longest private note, 80 characters, lib/paymentNote). Both
 * fit with room to spare. The Gloam relay posts no more than 3584 bytes
 * (RELAY_MEMO_MAX_BYTES in lib/relay/server, with the arithmetic).
 *
 * A memo posted from the wallet has no fixed gas limit: postMemo reads no state,
 * so a wallet's own estimate is safe right after the payment, and on Robinhood
 * Chain the L1 data share moves with Ethereum's fees (an 864-byte memo used
 * 264,596 gas on 3 Dec 2026, 44,923 on most days before), past any fixed limit.
 */
export const PAY_MEMO_MAX_BYTES = 8192;

/** Encode ticket string as hex bytes for postMemo */
export function ticketToMemoBytes(ticket: string): Hex {
  const enc = new TextEncoder().encode(ticket);
  let hex = "0x";
  for (const b of enc) hex += b.toString(16).padStart(2, "0");
  return hex as Hex;
}

export function memoBytesToTicket(data: Hex): string {
  const hex = data.startsWith("0x") ? data.slice(2) : data;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * On a network whose public RPCs keep little history (BNB Chain, about a day of
 * logs), the board's blocks older than this are read from the archive directly
 * (lib/rhClient archiveLogClientFor): about 12.5 hours of BNB Chain blocks, well
 * inside what publicnode keeps. Newer blocks are read as before. If the public
 * RPC ever keeps less, the pruned-logs check still sends the gap to the archive.
 */
export const PUBLIC_LOG_BLOCKS = 100_000n;

/**
 * The archive's walk: 10,000 blocks a read, or the network's own `logRange` where
 * that is less. gloam.trade's proxy refuses a wider read, and each refusal is a
 * request of its own before the split.
 */
function archiveWalk(logRange: bigint): WalkTuning {
  return { span: logRange < 10_000n ? logRange : 10_000n, parallel: 3, spacingMs: 120 };
}

/**
 * The board's older messages from the server's copy of the network's history
 * (/api/vault-history, the same answer for everyone), or null without one that
 * reaches back to `from`. Asked only where the walk would read those blocks
 * through gloam.trade's own archive anyway (BNB Chain), so nothing is taken from
 * the server that was read elsewhere before. A message is still only a hint: a
 * payment counts once its note is found in the vault (lib/autoReceive).
 */
async function memosFromCopy(net: GloamNetwork, from: bigint, latest: bigint): Promise<{ memos: ScannedMemo[]; toBlock: bigint } | null> {
  if (!net.pool) return null;
  const { fetchVaultCopy } = await import("./walletScanSource");
  const copy = await fetchVaultCopy(net, net.pool);
  if (!copy || copy.boardFrom === null || BigInt(copy.boardFrom) > from) return null;
  const last = BigInt(copy.toBlock);
  const toBlock = last < latest ? last : latest;
  const memos = copy.memos
    .filter((m) => BigInt(m.bn) >= from && BigInt(m.bn) <= toBlock)
    .map((m) => ({
      paymentCommitment: m.c,
      poster: "0x0000000000000000000000000000000000000000" as Address,
      ticket: m.m,
      txHash: m.tx,
      blockNumber: BigInt(m.bn),
    }));
  return { memos, toBlock };
}

export type ScannedMemo = {
  paymentCommitment: Hex;
  poster: Address;
  ticket: string;
  txHash?: Hex;
  blockNumber?: bigint;
};

/**
 * Scan recent PaymentMemo logs (chunked). Caller tries decrypt with receive tag.
 */
export async function fetchPaymentMemos(
  client: PublicClient,
  fromBlockOverride?: bigint,
  toBlock?: bigint,
  /** The network to read; the one the app shows when left out. */
  network?: GloamNetwork
): Promise<ScannedMemo[]> {
  // Recording demo: the board holds the one payment waiting for the pretend wallet.
  if (readDemo()) return demoPaymentMemos();
  const net = network ?? getActiveNetwork();
  const board = net.payMemo;
  if (!board) return [];
  // a memo from before the pool existed can't be for one of its notes, so start at whichever came later
  const floor = net.deployBlock != null && net.deployBlock > board.deployBlock ? net.deployBlock : board.deployBlock;
  let fromBlock = fromBlockOverride ?? floor;
  // First deploy indexed the poster too; the fixed board emits only commitment + memo.
  const inputs = board.emitsPoster
    ? ([
        { name: "paymentCommitment", type: "bytes32", indexed: true },
        { name: "poster", type: "address", indexed: true },
        { name: "memo", type: "bytes", indexed: false },
      ] as const)
    : ([
        { name: "paymentCommitment", type: "bytes32", indexed: true },
        { name: "memo", type: "bytes", indexed: false },
      ] as const);
  const latest = toBlock ?? (await client.getBlockNumber());
  if (latest < fromBlock) return [];
  const tuning = walkTuning(net.chainId, net.logRange);
  // old blocks straight from the archive where the public RPCs dropped them, the rest as before
  const archive = net.logCanary ? archiveLogClientFor(net) : null;
  const split = latest > PUBLIC_LOG_BLOCKS ? latest - PUBLIC_LOG_BLOCKS : 0n;
  // In December 2026 the walk from the first block was about 900 requests for every new
  // account, on whatever network it used: the copy answers it in one.
  const copy = archive && fromBlock < split ? await memosFromCopy(net, fromBlock, latest).catch(() => null) : null;
  const out: ScannedMemo[] = copy?.memos ?? [];
  if (copy) fromBlock = copy.toBlock + 1n > fromBlock ? copy.toBlock + 1n : fromBlock;
  const raw =
    archive && fromBlock < split
      ? (
          await Promise.all([
            walkLogs(archive, board.address, fromBlock, split - 1n, archiveWalk(net.logRange)),
            walkLogs(client, board.address, split, latest, tuning),
          ])
        ).flat()
      : await walkLogs(client, board.address, fromBlock, latest, tuning);
  const logs = parseEventLogs({ abi: [{ type: "event", name: "PaymentMemo", inputs }], logs: raw, strict: false });
  for (const log of logs) {
    const args = log.args as {
      paymentCommitment?: Hex;
      poster?: Address;
      memo?: Hex;
    };
    if (!args.paymentCommitment || !args.memo) continue;
    try {
      out.push({
        paymentCommitment: args.paymentCommitment,
        poster: (args.poster ??
          "0x0000000000000000000000000000000000000000") as Address,
        ticket: memoBytesToTicket(args.memo),
        txHash: log.transactionHash as Hex | undefined,
        blockNumber: log.blockNumber ?? undefined,
      });
    } catch {
      /* skip */
    }
  }
  return out.reverse(); // newest first
}

