/**
 * What became of a send whose answer was lost. The relay can put a payment or a
 * cash out on chain and the reply still never reach this browser (the connection
 * dropped, the relay ran out of time). The vault's own logs say whether it went
 * out: they are read from the block the send was asked at and matched here, so no
 * node is asked about one payment. Found, the send carries on as if it had been
 * answered: its receipt, its heads-up, its success screen.
 */
import { parseEventLogs, type Address, type Hex, type Log } from "viem";
import { readDemo } from "../demoFlag";
import { shieldPoolAbi } from "../shield";
import { RelaySubmitError } from "./client";

/** Relay failures after which the send may still have gone out (a timeout, a lost reply). */
const RELAY_MAYBE_SENT = new Set(["maybe_sent", "rpc", "network", "error", "internal", "in_flight"]);

export const relayMaybeSent = (e: unknown): boolean => e instanceof RelaySubmitError && RELAY_MAYBE_SENT.has(e.code);

/** How a send is known in the vault's logs: the note it spends, and what the same event must also show. */
export type SendMark = {
  nullifier: Hex;
  /** A payment: the commitment it makes for the payee. */
  commitment?: Hex;
  /** A cash out: the address it pays. */
  to?: Address;
};

type LogClient = {
  getBlockNumber(args?: { cacheTime?: number }): Promise<bigint>;
  getLogs(args: { address: Address; fromBlock: bigint; toBlock: "latest" }): Promise<Log[]>;
};

/** Looks this many times, this long apart: about 40 seconds, past the relay's own slowest answer. */
const LOOKS = 14;
const LOOK_EVERY_MS = 3_000;
/** The node that answers the block number can be ahead of the one the relay sent through. */
const BLOCKS_BACK = 5n;

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The transaction that made this very send, `elsewhere` when another one spent its note, or null when neither shows. */
export function sendInLogs(logs: Log[], pool: Address, mark: SendMark): Hex | "elsewhere" | null {
  for (const log of parseEventLogs({ abi: shieldPoolAbi, logs, eventName: ["Transferred", "Unshielded"], strict: true })) {
    if (log.removed || !log.transactionHash || !same(log.address, pool) || !same(log.args.nullifier, mark.nullifier)) continue;
    const mine =
      log.eventName === "Transferred"
        ? mark.commitment !== undefined && log.args.newCommitments.some((c) => same(c, mark.commitment!))
        : mark.to !== undefined && same(log.args.to, mark.to);
    return mine ? log.transactionHash : "elsewhere";
  }
  return null;
}

/**
 * Runs a relay send. When its answer is lost, looks for it on chain and returns
 * its hash if it is there; if not, the relay's own error is thrown on, and
 * relayMaybeSent says it may still land.
 */
export async function sentOrLanded(
  send: () => Promise<Hex>,
  at: { client: LogClient; pool: Address; mark: SendMark },
  opts: { onLooking?: () => void; sleep?: (ms: number) => Promise<void>; looks?: number } = {}
): Promise<Hex> {
  const { client, pool, mark } = at;
  if (readDemo()) return send();
  // asked beside the send, never before it: a slow read must not hold a payment up
  const asked = client.getBlockNumber({ cacheTime: 0 }).catch(() => null);
  try {
    return await send();
  } catch (e) {
    if (!relayMaybeSent(e)) throw e;
    const block = await asked;
    // no block to look from: nothing can be said, so it stays "may have been sent"
    if (block === null) throw e;
    opts.onLooking?.();
    const sleep = opts.sleep ?? pause;
    const fromBlock = block > BLOCKS_BACK ? block - BLOCKS_BACK : 0n;
    for (let i = 0; i < (opts.looks ?? LOOKS); i++) {
      if (i > 0) await sleep(LOOK_EVERY_MS);
      const found = await client.getLogs({ address: pool, fromBlock, toBlock: "latest" }).then(
        (logs) => sendInLogs(logs, pool, mark),
        () => null
      );
      if (found === "elsewhere") break;
      if (found) return found;
    }
    throw e;
  }
}
