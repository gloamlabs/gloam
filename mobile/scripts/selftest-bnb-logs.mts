/**
 * Old logs on BNB Chain (src/money/logReads.ts): its public RPCs drop them, so
 * the phone reads them through gloam.trade's proxy. Offline, against a stubbed
 * node and proxy:
 *
 *  - ranges older than the network's `oldLogs.recent` go to the proxy, the
 *    newest to the public RPC; no range is over the proxy's 5,000 blocks, and
 *    no batch over its 20 calls
 *  - a wallet's history read never names the wallet to anyone, and lists only
 *    that wallet's rows
 *  - a public RPC that refuses a recent range is passed over for the proxy
 *  - the other networks read every log from their own RPCs, never the proxy
 *
 * Run: npx tsx scripts/selftest-bnb-logs.mts
 */
import './stub-images.mts';
import assert from 'node:assert/strict';
import { encodeAbiParameters, encodeEventTopics, pad, parseAbiItem, toHex, type Hex, type PublicClient } from 'viem';

import { MONEY_NETWORKS } from '../src/money/config';
import { logClient, logParallel } from '../src/money/logReads';
import { scanWalletActivity } from '../src/money/walletActivity';

const PROXY = 'https://www.gloam.trade/api/rpc/56';
const bnb = MONEY_NETWORKS.find((n) => n.chainId === 56)!;
const HEAD = 141_000_000n;
const me = '0x1111111111111111111111111111111111111111';
const other = '0x2222222222222222222222222222222222222222';
const SHIELDED = parseAbiItem('event Shielded(bytes32 indexed commitment, address indexed asset, uint256 amount, uint256 leafIndex, address indexed from)');

const shielded = (from: Hex, n: number, block: bigint) => ({
  address: bnb.pool,
  topics: encodeEventTopics({ abi: [SHIELDED], args: { commitment: pad(toHex(n)), asset: bnb.stables[0].address, from } }),
  data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [5n * 10n ** 18n, BigInt(n)]),
  blockNumber: toHex(block),
  transactionHash: pad(toHex(1000 + n)),
  transactionIndex: '0x0',
  blockHash: pad('0x9'),
  logIndex: '0x0',
  removed: false,
});
const chainLogs = [shielded(me, 1, HEAD - 400_000n), shielded(other, 2, HEAD - 399_999n), shielded(me, 3, HEAD - 100n), shielded(other, 4, HEAD - 99n)];

type Call = { id: number; method: string; params: { fromBlock?: Hex; toBlock?: Hex; address?: string; topics?: unknown[] }[] };
const seen: { url: string; calls: Call[]; body: string }[] = [];
let publicRefuses = false;

globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
  const url = String(input instanceof Request ? input.url : input).replace(/\/$/, '');
  const body = init?.body ?? (input instanceof Request ? await input.text() : '');
  const parsed = JSON.parse(body) as Call | Call[];
  const calls = Array.isArray(parsed) ? parsed : [parsed];
  seen.push({ url, calls, body });
  const answer = (c: Call) => {
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id: c.id, result });
    if (c.method === 'eth_blockNumber') return reply(toHex(HEAD));
    if (c.method === 'eth_getBlockByNumber') {
      const n = BigInt(c.params[0] as unknown as Hex);
      return reply({ number: toHex(n), timestamp: toHex(1_790_000_000n - ((HEAD - n) * 45n) / 100n), hash: pad('0x9'), transactions: [] });
    }
    if (c.method === 'eth_getLogs') {
      if (url !== PROXY && publicRefuses) return { jsonrpc: '2.0', id: c.id, error: { code: -32602, message: 'Archive requests require a personal token.' } };
      const f = c.params[0]!;
      const topic = (f.topics?.[0] ?? null) as Hex | null;
      return reply(chainLogs.filter((l) => l.address.toLowerCase() === f.address?.toLowerCase() && BigInt(l.blockNumber) >= BigInt(f.fromBlock!) && BigInt(l.blockNumber) <= BigInt(f.toBlock!) && (!topic || l.topics[0] === topic)));
    }
    throw new Error(`unexpected ${c.method} to ${url}`);
  };
  const out = calls.map(answer);
  return new Response(JSON.stringify(Array.isArray(parsed) ? out : out[0]), { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

const noCopy = (async () => {
  throw new Error('no copy');
}) as unknown as typeof fetch;

for (const refuses of [false, true]) {
  publicRefuses = refuses;
  seen.length = 0;
  const wallet = refuses ? '0x3333333333333333333333333333333333333333' : me;
  if (refuses) for (const l of chainLogs) if (l.topics[3] === pad(me)) l.topics = encodeEventTopics({ abi: [SHIELDED], args: { commitment: l.topics[1] as Hex, asset: bnb.stables[0].address, from: wallet } });
  const errors: unknown[] = [];
  const got = await scanWalletActivity([wallet], [bnb], (_, e) => errors.push(e), noCopy);
  assert.deepEqual(errors, []);
  assert.deepEqual(got.entries.map((e) => BigInt(e.commitment!)).sort(), [1n, 3n], refuses ? 'both found with the public RPC refusing logs' : "only this wallet's rows, old and new");
  const logs = seen.flatMap((s) => s.calls.filter((c) => c.method === 'eth_getLogs').map((c) => ({ url: s.url, f: c.params[0]! })));
  assert.ok(logs.length > 200, 'three days read on both vaults');
  for (const { url, f } of logs) {
    const from = BigInt(f.fromBlock!);
    assert.ok(BigInt(f.toBlock!) - from < 5_000n, 'no range over the proxy’s limit');
    if (from + bnb.oldLogs!.recent < HEAD) assert.equal(url, PROXY, 'an old range goes to the proxy');
    else if (!refuses) assert.equal(url, bnb.rpc[0], 'a recent one to the public RPC');
  }
  for (const s of seen) {
    assert.ok(s.calls.length <= 20, 'no batch over the proxy’s limit');
    assert.ok(!s.body.toLowerCase().includes(wallet.slice(2)), 'the wallet is named to no one');
  }
}

const own = {} as PublicClient;
for (const net of MONEY_NETWORKS.filter((n) => n.chainId !== 56)) {
  assert.equal(net.oldLogs, undefined, net.name);
  // Ethereum asks its own public RPCs too, in another order (selftest-slow-network checks which is asked).
  if (net.logRpc) assert.deepEqual([...net.logRpc].sort(), [...net.rpc].sort(), `${net.name}'s log RPCs are its own`);
  else assert.equal(logClient(net, own, 0n, HEAD), own, `${net.name} reads from its own RPC`);
  assert.equal(logParallel(net, 4), 4);
}
console.log('selftest-bnb-logs: ok');
