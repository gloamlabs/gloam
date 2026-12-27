/**
 * Being patient with public nodes (src/money/nodes.ts): a node that counts reads
 * is asked at its pace, a refusal for speed is waited out, every other error comes
 * through at once, and no range is split because a node said "too fast".
 * With LIVE=1 it also reads Elysium's own node, read only.
 * Run: npx tsx scripts/selftest-nodes.mts
 */
import assert from 'node:assert/strict';
import { createPublicClient, erc20Abi, parseAbi } from 'viem';

const { nodesOf, tooFast, bundled, patient } = await import('../src/money/nodes');
const { RANGE_ERROR } = await import('../src/money/logReads');
const { MONEY_NETWORKS } = await import('../src/money/config');
const real = globalThis.fetch;
let passed = 0;
const ok = async (name: string, f: () => Promise<void>) => {
  await f();
  passed++;
  console.log(`ok ${name}`);
};
const REFUSED = { code: -32017, message: 'Rate Limit Exceeded. Please get an api key at https://node.example to increase your rate limit.' };
type Seen = { at: number; method: string; host: string };
const node = (answer: (m: string, host: string, nth: number) => { status?: number; error?: unknown; result?: unknown }) => {
  const seen: Seen[] = [];
  globalThis.fetch = (async (u: string | URL | Request, init?: RequestInit) => {
    const { id, method } = JSON.parse(String(init?.body));
    const host = new URL(String(u instanceof Request ? u.url : u)).host;
    seen.push({ at: Date.now(), method, host });
    const a = answer(method, host, seen.length);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, ...(a.error ? { error: a.error } : { result: a.result ?? '0x1' }) }), { status: a.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return seen;
};
const elysium = { chainId: 99901, name: 'Elysium', rpc: ['https://one.example'] };
const base = { chainId: 8453, name: 'Base', rpc: ['https://one.example', 'https://two.example'] };
const client = (net: typeof elysium) => createPublicClient({ transport: nodesOf(net, { timeout: 5_000, retryCount: 0 }) });
const X = '0x00000000000000000000000000000000000A11cE' as const;

await ok('a node that takes seven reads a second never has to refuse one of twenty', async () => {
  let window = 0, count = 0, refused = 0;
  const seen = node((m) => {
    if (m === 'eth_blockNumber') return { result: '0x5' };
    const w = Math.floor(Date.now() / 1000);
    if (w !== window) (window = w), (count = 0);
    if (++count > 12) { refused++; return { status: 429, error: REFUSED }; } // two paced sixes may meet in one clock second
    return { result: '0x2' };
  });
  const c = client(elysium);
  const got = await Promise.all(Array.from({ length: 20 }, () => c.getBalance({ address: X })));
  assert.equal(got.filter((v) => v === 2n).length, 20);
  assert.equal(refused, 0);
  for (let i = 6; i < seen.length; i++) assert.ok(seen[i].at - seen[i - 6].at >= 1_000, `read ${i} came too soon`);
});

await ok('a refusal for speed is waited out, on the code viem gives up on', async () => {
  const seen = node((_m, _h, n) => (n <= 2 ? { status: 429, error: REFUSED } : { result: '0x7' }));
  const c = createPublicClient({ transport: nodesOf({ ...base, rpc: ['https://one.example'] }, { timeout: 5_000, retryCount: 0 }) });
  assert.equal(await c.getBalance({ address: X }), 7n);
  assert.equal(seen.length, 3);
});

await ok('with two nodes the second is asked before any waiting', async () => {
  const seen = node((_m, h) => (h === 'one.example' ? { status: 429, error: REFUSED } : { result: '0x9' }));
  const t0 = Date.now();
  assert.equal(await createPublicClient({ transport: nodesOf(base, { timeout: 5_000, retryCount: 0 }) }).getBalance({ address: X }), 9n);
  assert.deepEqual(seen.map((s) => s.host), ['one.example', 'two.example']);
  assert.ok(Date.now() - t0 < 300);
});

await ok('any other error comes through at once, and is asked once', async () => {
  const seen = node(() => ({ error: { code: 3, message: 'execution reverted' } }));
  await assert.rejects(client(elysium).call({ to: X, data: '0x12345678' }));
  assert.equal(seen.length, 1);
  let sent = 0;
  const t = patient(8453, (() => ({ config: {}, request: async () => { sent++; throw new Error('fetch failed'); } })) as never);
  await assert.rejects((t({} as never).request as (a: unknown) => Promise<unknown>)({ method: 'eth_sendRawTransaction' }));
  assert.equal(sent, 1); // a send that may have gone is never sent twice from here
});

await ok('what counts as too fast, and what is a range too wide', async () => {
  assert.ok(tooFast({ code: -32017 }) && tooFast({ cause: { status: 429 } }) && tooFast(new Error('Too Many Requests')));
  assert.ok(!tooFast(new Error('execution reverted')) && !tooFast(undefined) && !tooFast({ code: -32000, message: 'limit exceeded' }));
  assert.ok(!RANGE_ERROR.test(REFUSED.message));
  assert.ok(RANGE_ERROR.test('query limit exceeded') && RANGE_ERROR.test('block range too large') && RANGE_ERROR.test('Limit exceeded'));
});

await ok('only a counting network bundles its reads', async () => {
  assert.deepEqual(bundled(base), {});
  assert.equal(bundled(elysium).batch?.multicall, true);
});

globalThis.fetch = real;
if (process.env.LIVE === '1') {
  const { vaultClient } = await import('../src/money/vaultState');
  const { depositTokens } = await import('../src/money/deposit');
  await ok('Elysium itself: thirty reads at once, all answered, in a few calls', async () => {
    let calls = 0;
    globalThis.fetch = ((u: never, i: never) => (calls++, real(u, i))) as typeof fetch;
    const net = MONEY_NETWORKS.find((n) => n.chainId === 99901)!;
    const c = vaultClient(net);
    const t0 = Date.now();
    const tokens = depositTokens(net).filter((t) => !t.native);
    const abi = parseAbi(['function shieldVerifier() view returns (address)', 'function notHere() view returns (uint256)']);
    const jobs: Promise<unknown>[] = [];
    for (let i = 0; i < 30; i++) jobs.push(i % 5 === 0 ? c.readContract({ address: net.pool, abi, functionName: 'shieldVerifier' }) : c.readContract({ address: tokens[i % tokens.length].address, abi: erc20Abi, functionName: 'balanceOf', args: [X] }));
    const bad = c.readContract({ address: net.pool, abi, functionName: 'notHere' }).then(() => 'answered', () => 'failed alone');
    const got = await Promise.all(jobs);
    assert.ok(got.every((v) => v !== undefined));
    assert.equal(await bad, 'failed alone');
    console.log(`   ${calls} calls, ${Date.now() - t0} ms`);
    assert.ok(calls <= 4);
  });
}
console.log(`nodes: ${passed} checks passed`);
process.exit(0);
