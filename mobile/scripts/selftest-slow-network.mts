/**
 * One slow network never holds back the others' payments (src/money/incoming.ts),
 * and Ethereum's logs are asked of the RPC that keeps them. Offline, stubbed:
 *
 *  - a scan answers after its wait while a network is still being read; the read
 *    goes on, is not started twice, and the next scan is quick
 *  - signing out drops a read still under way: it keeps no cursor
 *  - Ethereum logs go to `logRpc`'s first RPC, at most 10,000 blocks a query
 *
 * Run: npx tsx scripts/selftest-slow-network.mts
 */
import './stub-images.mts';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { pad, toHex, type Hex } from 'viem';

import { MONEY_NETWORKS } from '../src/money/config';
import { resetIncoming, scanIncoming } from '../src/money/incoming';

const eth = MONEY_NETWORKS.find((n) => n.chainId === 1)!;
const rh = MONEY_NETWORKS.find((n) => n.chainId === 4663)!;
const HEAD = 40_000_000n;
let slow = 0;
const logs: { url: string; from: bigint; to: bigint }[] = [];

globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
  const url = String(input instanceof Request ? input.url : input).replace(/\/$/, '');
  const c = JSON.parse(init?.body ?? (await (input as Request).text())) as { id: number; method: string; params: unknown[] };
  let result: unknown = [];
  if (c.method === 'eth_blockNumber') result = toHex(HEAD);
  else if (c.method === 'eth_getBlockByNumber') {
    const n = BigInt(c.params[0] as Hex);
    result = { number: toHex(n), timestamp: toHex(1_790_000_000n - (HEAD - n) * 12n), hash: pad('0x9'), transactions: [] };
  } else {
    assert.equal(c.method, 'eth_getLogs');
    const f = c.params[0] as { fromBlock: Hex; toBlock: Hex };
    if (eth.rpc.includes(url)) {
      logs.push({ url, from: BigInt(f.fromBlock), to: BigInt(f.toBlock) });
      if (slow) await new Promise((r) => setTimeout(r, slow));
    }
  }
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: c.id, result }), { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

const pair = (await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
const key = { v: 1, createdAt: 0, publicSpkiB64: Buffer.from(await webcrypto.subtle.exportKey('spki', pair.publicKey)).toString('base64'), privateJwk: await webcrypto.subtle.exportKey('jwk', pair.privateKey) } as never;
const read = async (waitMs: number) => {
  const done: string[] = [];
  const t = Date.now();
  await scanIncoming([key], new Set(), [eth, rh], (n, _b, e) => done.push(e ? `${n} failed` : n), waitMs);
  return { done, ms: Date.now() - t };
};

slow = 400;
const first = await read(150);
assert.deepEqual(first.done, [rh.name], 'the quick network answers, the slow one is still going');
assert.ok(first.ms < 390, `it did not wait for the slow one (${first.ms} ms)`);
const asked = logs.length;
const second = await read(20);
assert.deepEqual(second.done, [rh.name]);
assert.equal(logs.length, asked, 'the slow read is not started twice');
await new Promise((r) => setTimeout(r, 1_500));
slow = 0;
logs.length = 0;
const third = await read(5_000);
assert.ok(third.done.includes(eth.name) && logs.length === 1, 'the late read was kept: only the new blocks are read');
assert.ok(logs[0]!.from >= HEAD - 64n);

resetIncoming();
slow = 200;
logs.length = 0;
await read(50);
resetIncoming();
await new Promise((r) => setTimeout(r, 1_000));
slow = 0;
logs.length = 0;
await read(5_000);
assert.ok(logs.length > 1, 'a read from before the sign out left no cursor: the whole window is read again');
for (const l of logs) {
  assert.equal(l.url, 'https://rpc.mevblocker.io', 'the RPC that keeps old logs is asked');
  assert.ok(l.to - l.from < 10_000n, 'at most 10,000 blocks a query');
}
console.log('selftest-slow-network: ok');
