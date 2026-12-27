/**
 * What ./bringInFollow asks of the world: the network that was paid, the
 * bridge, Circle's signature through gloam.trade, and the Starknet account in
 * the chains page. Reads are of public things the burn already shows.
 */
import type { Address, Hex, Log, PublicClient } from 'viem';

import { bridgeStatus } from '../bridgeIn';
import { GLOAM_ORIGIN, MONEY_NETWORKS } from '../config';
import { clientFor } from '../deposit';
import { logClient } from '../logReads';
import { timedFetch } from '../timedFetch';
import { BURN_ABI, STARKNET_DOMAIN, TOKEN_MESSENGER, bringSource, type BringIn } from './bringIn';
import type { FollowDeps, Signed } from './bringInFollow';

type Get = typeof timedFetch;
/** The account's own part, in the chains page (ChainsProvider act). */
export type BringEngine = Pick<FollowDeps, 'receive' | 'onAccount' | 'add'>;

const netOf = (r: BringIn) => MONEY_NETWORKS.find((n) => n.chainId === r.chainId)!;
/** Blocks after a send its burn can be in: three hours on Ethereum, about as long on Base. */
const NEAR = 6_000n;

/** The wallet's burns to its Starknet account in the blocks after the send, oldest first. */
async function burnsAfter(r: BringIn, client: PublicClient): Promise<{ hash: Hex; amount: bigint; to: bigint }[]> {
  const net = netOf(r);
  const head = await client.getBlockNumber({ cacheTime: 0 });
  const from = r.block === null ? (head > NEAR ? head - NEAR : 0n) : BigInt(r.block);
  const end = from + NEAR < head ? from + NEAR : head;
  const event = BURN_ABI.find((x) => x.type === 'event')!;
  const out: { hash: Hex; amount: bigint; to: bigint }[] = [];
  const span = net.logSpan < 2_000n ? net.logSpan : 2_000n;
  for (let at = from; at <= end; at += span) {
    const to = at + span - 1n > end ? end : at + span - 1n;
    const logs = await logClient(net, client, at, head).getLogs({ address: TOKEN_MESSENGER, event, args: { depositor: r.wallet as Address, burnToken: bringSource(r).tokens[0]!.address }, fromBlock: at, toBlock: to });
    for (const l of logs as unknown as (Log & { args: { amount?: bigint; mintRecipient?: Hex; destinationDomain?: number } })[]) {
      if (l.transactionHash && l.args.destinationDomain === STARKNET_DOMAIN && l.args.mintRecipient && l.args.amount !== undefined) out.push({ hash: l.transactionHash, amount: l.args.amount, to: BigInt(l.args.mintRecipient) });
    }
  }
  return out;
}

export function followDeps(engine: BringEngine, keep: (r: BringIn) => Promise<void>, opts: { client?: (r: BringIn) => PublicClient; get?: Get; order?: typeof bridgeStatus } = {}): FollowDeps {
  const client = opts.client ?? ((r: BringIn) => clientFor(netOf(r)));
  const get = opts.get ?? timedFetch;
  const order = opts.order ?? bridgeStatus;
  return {
    ...engine,
    keep,
    now: () => Date.now(),
    receipt: async (r, hash) => {
      try {
        return (await client(r).getTransactionReceipt({ hash: hash as Hex })).status;
      } catch (e) {
        if (e instanceof Error && e.name === 'TransactionReceiptNotFoundError') return null;
        throw e;
      }
    },
    findBurn: async (r, known) => {
      const seen = new Set(known.map((h) => h.toLowerCase()));
      return (await burnsAfter(r, client(r))).find((b) => b.amount === BigInt(r.amount) && b.to === BigInt(r.to) && !seen.has(b.hash.toLowerCase()))?.hash ?? null;
    },
    numberUsed: async (r) => (await client(r).getTransactionCount({ address: r.wallet as Address, blockTag: 'latest' })) > r.nonce,
    order: async (id) => {
      const s = await order(id, '');
      return s && { stage: s.stage, tx: s.outTx };
    },
    signed: async (r) => {
      const res = await get(`${GLOAM_ORIGIN}/api/starknet/cctp/message?domain=${bringSource(r).domain}&tx=${r.burn}`);
      const j = res.json as { status?: unknown; message?: unknown; attestation?: unknown; nonce?: unknown; error?: { code?: unknown } } | null;
      if (res.status === 404 && j?.error?.code === 'not_to_starknet') return 'none';
      if (!res.ok) throw new Error('The signature could not be read.');
      if (j?.status !== 'complete' || typeof j.message !== 'string' || typeof j.attestation !== 'string' || typeof j.nonce !== 'string') return null;
      return { message: j.message, attestation: j.attestation, nonce: j.nonce } satisfies Signed;
    },
    signAgain: async (nonce) => (await get(`${GLOAM_ORIGIN}/api/starknet/cctp/message`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nonce }) })).ok,
  };
}
