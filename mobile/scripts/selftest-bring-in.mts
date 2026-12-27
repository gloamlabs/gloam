/**
 * Moving dollars from the Gloam wallet into Starknet (src/money/chains/bringIn,
 * bringInSend, bringInFollow, scripts/chains/cctpIn.ts), with the wallet, the
 * bridge, Circle, Gloam's relay and Starknet faked: no request leaves the process.
 *
 *  - the networks, coins and contracts are gloam.trade's own list, and each coin
 *    is one the Gloam wallet holds
 *  - the burn is byte for byte the one gloam.trade makes (pinned), the fees too
 *  - an order is signed only when it does exactly what was asked
 *  - the record is written before the money leaves, and dropped only when nothing did
 *  - a lost answer is looked for, never sent again
 *  - every step after it can be asked twice, and a closed app carries on
 *
 * Run: npx tsx scripts/selftest-bring-in.mts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { encodeFunctionData, parseAbi, parseTransaction, type Address, type Hex } from 'viem';

import { MONEY_NETWORKS } from '../src/money/config.ts';
import { ownFee } from '../src/money/deposit.ts';
import {
  BRING_SOURCES,
  TOKEN_MESSENGER,
  bringCosts,
  bringFrom,
  bringInfoFrom,
  bringInMove,
  bringProblem,
  burnCalls,
  burnMaxFee,
  circleFee,
  isBringIn,
  orderThatFits,
  parseBringIns,
  readBurn,
  readOrder,
  starknetBytes32,
  withBringIn,
  type BringIn,
} from '../src/money/chains/bringIn.ts';
import { follow, nextStep, type FollowDeps, type OrderStage, type Received } from '../src/money/chains/bringInFollow.ts';
import { planBringIn, sendBringIn, type BringDeps } from '../src/money/chains/bringInSend.ts';
import { bringIn, receiveCalls } from './chains/cctpIn.ts';

let n = 0;
const ok = async (name: string, f: () => void | Promise<void>) => {
  await f();
  n++;
  console.log(`ok  ${name}`);
};

const here = path.dirname(fileURLToPath(import.meta.url));
const web = (f: string) => readFileSync(path.join(here, '../../app/src/lib', f), 'utf8');
const ACCOUNT = '0x355a41576c85e36cfdb0b4c2fad305b55c0d4c4523b21b9ac3f5a13b97d18a7';
/** The account the pinned burns were made for. */
const PINNED = '0x55a41576c85e36cfdb0b4c2fad305b55c0d4c4523b21b9ac3f5a13b97d18a7';
const WALLET = '0x1111111111111111111111111111111111111111' as Address;
const DEPOT = '0x4cd00e387622c35bddb9b4c962c136462338bc31' as Address;
const RELAY = '0x25a6c9f0c15ef30c139065096b4b8e563e6b86191fd600a4f0616df8f22fb77';
const POOL = '0x040337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a';
const ID = `0x${'ab'.repeat(32)}` as Hex;
const HASH = `0x${'cd'.repeat(32)}` as Hex;
const net = (id: number) => MONEY_NETWORKS.find((x) => x.chainId === id)!;
const src = (id: number) => BRING_SOURCES.find((s) => s.chainId === id)!;

await ok("the networks and coins are gloam.trade's, and the Gloam wallet's", () => {
  const cctp = web('cctp.ts');
  const relay = web('starknetPrivacy/cctpRelay.ts') + web('../../../packages/sdk/src/elysium.ts');
  assert.ok(cctp.includes(TOKEN_MESSENGER), "Circle's contract");
  const rows = [...cctp.matchAll(/evm\((\d+), "([^"]+)", (\d+), "(0x[0-9a-fA-F]{40})"/g)].map((m) => ({ chainId: Number(m[1]), name: m[2], domain: Number(m[3]), usdc: m[4]!.toLowerCase() }));
  for (const s of BRING_SOURCES) {
    const mine = net(s.chainId);
    assert.ok(mine, `${s.name} is a network of the wallet`);
    assert.equal(mine.name, s.name);
    for (const t of s.tokens) {
      const held = mine.stables.find((x) => x.address.toLowerCase() === t.address);
      assert.ok(held, `${t.symbol} on ${s.name} is held`);
      assert.equal(held.decimals, t.decimals, `${t.symbol} on ${s.name}: decimals`);
      if (s.route === 'order') assert.ok(relay.toLowerCase().includes(t.address), `${t.symbol} on ${s.name} is on gloam.trade's list`);
    }
    if (s.route === 'burn') assert.deepEqual(rows.find((r) => r.chainId === s.chainId), { chainId: s.chainId, name: s.name, domain: s.domain, usdc: s.tokens[0]!.address });
    else assert.equal(s.domain, 6, 'an order burns on Base');
  }
  assert.equal(bringFrom(8453, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913')?.token.symbol, 'USDC');
  assert.equal(bringFrom(8453, '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2'), null, 'USDT on Base has no way there');
});

await ok('the burn is the one gloam.trade makes, and only to a Starknet account', () => {
  const base =
    '0x8e0250ee0000000000000000000000000000000000000000000000000000000001312d0000000000000000000000000000000000000000000000000000000000000000190055a41576c85e36cfdb0b4c2fad305b55c0d4c4523b21b9ac3f5a13b97d18a7000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda0291300000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000c3000000000000000000000000000000000000000000000000000000000000003e8';
  const eth =
    '0x8e0250ee000000000000000000000000000000000000000000000000000000000012d68700000000000000000000000000000000000000000000000000000000000000190055a41576c85e36cfdb0b4c2fad305b55c0d4c4523b21b9ac3f5a13b97d18a7000000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb480000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000009500000000000000000000000000000000000000000000000000000000000003e8';
  const two = burnCalls({ source: src(8453), account: PINNED, amount: 20_000_000n, bps: 1.3, allowance: 0n });
  assert.deepEqual(two.map((c) => [c.kind, c.to]), [['approve', src(8453).tokens[0]!.address], ['deposit', TOKEN_MESSENGER]]);
  assert.equal(two[1]!.data, base);
  const one = burnCalls({ source: src(1), account: PINNED, amount: 1_234_567n, bps: 1, allowance: 1_234_567n });
  assert.deepEqual([one.length, one[0]!.data], [1, eth]);
  assert.throws(() => starknetBytes32(WALLET), 'an EVM address is refused');
  assert.throws(() => starknetBytes32('0x0'));
  assert.throws(() => burnCalls({ source: src(4663), account: ACCOUNT, amount: 1n, bps: 1, allowance: 0n }));
});

await ok("the fees are gloam.trade's, and the review's numbers add up", () => {
  for (const [a, b, fee, max] of [
    [20_000_000n, 1.3, 2600n, 3120n],
    [1_000_000n, 1, 100n, 120n],
    [999_999_999n, 1.3, 130_000n, 156_000n],
    [1n, 1.3, 1n, 0n],
    [5_000_000n, 0, 0n, 0n],
  ] as const) assert.deepEqual([circleFee(a, b), burnMaxFee(a, b)], [fee, max]);
  const c = bringCosts(20_000_000n, 1.3, 250_000n, 250_000n)!;
  assert.equal(c.transfer + c.gloam + c.lands, 20_000_000n);
  assert.equal(bringCosts(400_000n, 1.3, 250_000n, 250_000n), null);
  assert.equal(bringProblem(900_000n, null, 250_000n, null), '$1 at least');
  assert.equal(bringProblem(1_000_000n, bringCosts(1_000_000n, 1.3, 250_000n, 250_000n), 250_000n, 50_000_000n), null);
  assert.equal(bringProblem(60_000_000n, bringCosts(60_000_000n, 1.3, 250_000n, 250_000n), 250_000n, 50_000_000n), 'At most $50.25 at once');
  assert.equal(orderThatFits(20_000_000n, 20_060_000n, 20_000_000n), 19_930_000n, 'the fee and a little more comes off, to a cent');
  assert.equal(orderThatFits(5_000_000n, 5_010_000n, 6_000_000n), 5_000_000n);
});

await ok("Gloam's answer about fees is read strictly", () => {
  const good = { on: true, network: 'mainnet', fee: '250000', sources: [{ domain: 6, fastBps: 1.3 }, { domain: 0, fastBps: null }] };
  assert.deepEqual(bringInfoFrom(good), { on: true, fee: 250_000n, bps: { 6: 1.3 } });
  for (const bad of [null, {}, { ...good, on: false }, { ...good, network: 'sepolia' }, { ...good, fee: 250000 }, { ...good, fee: '-1' }, { ...good, sources: null }]) assert.equal(bringInfoFrom(bad).on, false);
  assert.deepEqual(bringInfoFrom({ ...good, sources: [{ domain: 6, fastBps: 5000 }] }).bps, {});
});

const ORDER_ABI = parseAbi(['function approve(address spender, uint256 amount) returns (bool)', 'function depositErc20(address depositor, address token, uint256 amount, bytes32 id)', 'function transfer(address to, uint256 amount)']);
const PAY = 20_060_000n;
const USDG = src(4663).tokens[0]!.address;
const order = (o: { pay?: string; amount?: string; approve?: [Address, bigint]; deposit?: [Address, Address, bigint, Hex]; to?: Address; token?: Address; value?: string; chainId?: number; symbol?: string; extra?: object[]; only?: boolean; data?: Hex } = {}) => {
  const approve = { to: o.token ?? USDG, data: encodeFunctionData({ abi: ORDER_ABI, functionName: 'approve', args: o.approve ?? [DEPOT, PAY] }), value: '0', chainId: o.chainId ?? 4663 };
  const pay = { to: o.to ?? DEPOT, data: o.data ?? encodeFunctionData({ abi: ORDER_ABI, functionName: 'depositErc20', args: o.deposit ?? [WALLET, USDG, PAY, HASH] }), value: o.value ?? '0', chainId: o.chainId ?? 4663 };
  return { ok: true, quote: { requestId: ID, txs: [...(o.only ? [] : [approve]), pay, ...(o.extra ?? [])], pay: o.pay ?? '20.06', symbol: o.symbol ?? 'USDG', amount: o.amount ?? '20000000', seconds: 2 } };
};
const ask = { source: src(4663), token: src(4663).tokens[0]!, amount: 20_000_000n, wallet: WALLET };

await ok('an order is taken only when it does exactly what was asked', () => {
  const got = readOrder(order(), ask);
  assert.deepEqual([got.id, got.pay, got.calls.map((c) => c.kind)], [ID, PAY, ['approve', 'deposit']]);
  assert.equal(readOrder(order({ only: true }), ask).calls.length, 1, 'no approve when one is there already');
  const other = '0x2222222222222222222222222222222222222222' as Address;
  const bad: [string, unknown][] = [
    ['not ok', { ok: false }],
    ['another amount', order({ amount: '10000000' })],
    ['another coin', order({ symbol: 'USDC' })],
    ['a pay the calls do not match', order({ pay: '20.05' })],
    ['far more than arrives', order({ pay: '30', approve: [DEPOT, 30_000_000n], deposit: [WALLET, USDG, 30_000_000n, HASH] })],
    ['an endless approve', order({ approve: [DEPOT, (1n << 256n) - 1n] })],
    ['an approve to someone else', order({ approve: [other, PAY] })],
    ['an approve of another coin', order({ token: other })],
    ['a deposit for someone else', order({ deposit: [other, USDG, PAY, HASH] })],
    ['a deposit of another coin', order({ deposit: [WALLET, other, PAY, HASH] })],
    ['a deposit of more', order({ deposit: [WALLET, USDG, PAY + 1n, HASH] })],
    ['no order number', order({ deposit: [WALLET, USDG, PAY, `0x${'0'.repeat(64)}`] })],
    ['a plain transfer', order({ data: encodeFunctionData({ abi: ORDER_ABI, functionName: 'transfer', args: [other, PAY] }) })],
    ['the coin itself as the contract', order({ to: USDG, approve: [USDG, PAY] })],
    ['money sent along', order({ value: '1' })],
    ['another network', order({ chainId: 1 })],
    ['a third call', order({ extra: [{ to: other, data: '0x00', value: '0', chainId: 4663 }] })],
  ];
  for (const [why, j] of bad) assert.throws(() => readOrder(j, ask), /didn't match/, why);
});

const MESSAGE = 
  '0x000000010000000300000019ef3f8de02b9f871356bfb2cb1901ea62382d485905b7ab0619fefc636fca1c9600000000000000000000000028b5a0e9c621a5badaa536219b3a228c8168cf5d07d421b9ca8aa32df259965cda8acb93f7599f69209a41872ae84638b2a20f2a0000000000000000000000000000000000000000000000000000000000000000000007d0000007d000000001000000000000000000000000af88d065e77c8cc2239327c5edb3a432268e58310355a41576c85e36cfdb0b4c2fad305b55c0d4c4523b21b9ac3f5a13b97d18a70000000000000000000000000000000000000000000000000000000129b9a6c0000000000000000000000000e0406f460eaec92fbaf76e415dcc00f3b019943e000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000';
/** The same message, paying `amount` with Circle's `fee` taken. */
const messageOf = (amount: bigint, fee: bigint, account = ACCOUNT) => {
  const h = MESSAGE.slice(2);
  const put = (s: string, at: number, v: bigint) => s.slice(0, at * 2) + v.toString(16).padStart(64, '0') + s.slice(at * 2 + 64);
  return `0x${put(put(put(h, 148 + 36, BigInt(account)), 148 + 68, amount), 148 + 164, fee)}`;
};

await ok("Circle's message is read as it is on chain", () => {
  assert.deepEqual(readBurn(MESSAGE), { from: 3, account: ACCOUNT, amount: 0x129b9a6c0n, minted: 0x129b9a6c0n });
  assert.equal(readBurn(messageOf(20_000_000n, 2600n))!.minted, 19_997_400n);
  assert.equal(readBurn(MESSAGE.replace('0000000300000019', '0000000300000006')), null, 'to another network');
  assert.equal(readBurn('0x1234'), null);
  assert.equal(readBurn(MESSAGE.slice(0, 400)), null);
});

const engine = (post: { status?: number; json: unknown }, info: object = {}) => {
  const seen: { signed: unknown[]; body: unknown; confirmed: string[] } = { signed: [], body: null, confirmed: [] };
  const answer = (json: unknown, status = 200) => ({ ok: status < 400, status, json: async () => json });
  return {
    seen,
    deps: {
      origin: 'https://x.invalid',
      account: ACCOUNT,
      pool: POOL,
      fetcher: (async (_: string, init?: { method?: string; body?: string }) => {
        if (init?.method !== 'POST') return answer({ on: true, network: 'mainnet', relayer: RELAY, fee: '250000', ...info });
        seen.body = JSON.parse(init.body!);
        return answer(post.json, post.status);
      }) as unknown as typeof fetch,
      relay: async () => ({ relayer: RELAY, maxAdd: 10_000_000_000n }),
      sign: async (calls: unknown[]) => {
        seen.signed.push(...calls);
        return { contractAddress: ACCOUNT, entrypoint: 'execute_from_outside_v2', calldata: ['1', '0x2'] };
      },
      confirm: async (tx: string) => void seen.confirmed.push(tx),
    },
  };
};

await ok('the account signs the fee and the leave to add, as gloam.trade has it, and nothing else', async () => {
  const pinned =
    '[{"contractAddress":"0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb","entrypoint":"transfer","calldata":["0x25a6c9f","0x3d090","0x0"]},{"contractAddress":"0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb","entrypoint":"approve","calldata":["0x40337b1","0x12d5248","0x0"]}]';
  const calls = receiveCalls({ relayer: '0x25a6c9f', pool: '0x40337b1', fee: 250_000n, rest: 19_747_400n });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), JSON.parse(pinned));
  const e = engine({ json: { ok: true, txHash: '0x9' } });
  const askIn = { message: messageOf(20_000_000n, 2600n), attestation: '0xabcd', maxFee: 250_000n };
  assert.deepEqual(await bringIn(e.deps, askIn), { state: 'landed', txHash: '0x9', amount: 19_747_400n });
  assert.deepEqual(e.seen.signed, receiveCalls({ relayer: RELAY, pool: POOL, fee: 250_000n, rest: 19_747_400n }));
  assert.deepEqual(e.seen.confirmed, ['0x9']);
  assert.deepEqual((e.seen.body as { outside: unknown }).outside, { contractAddress: ACCOUNT, entrypoint: 'execute_from_outside_v2', calldata: ['0x1', '0x2'] });

  const other = engine({ json: { ok: true, txHash: '0x9' } });
  await assert.rejects(bringIn(other.deps, { ...askIn, message: messageOf(20_000_000n, 0n, PINNED) }), /isn't for this account/);
  const dear = engine({ json: {} }, { fee: '300000' });
  assert.deepEqual(await bringIn(dear.deps, askIn), { state: 'fee', fee: 300_000n });
  const moved = engine({ json: {} }, { relayer: '0x123' });
  await assert.rejects(bringIn(moved.deps, askIn), /relay just changed/);
  for (const x of [other, dear, moved]) assert.deepEqual([x.seen.signed.length, x.seen.body], [0, null], 'nothing signed, nothing sent');
  assert.deepEqual(await bringIn(engine({ status: 409, json: { error: { code: 'already_received' } } }).deps, askIn), { state: 'already', minted: 19_997_400n });
  assert.deepEqual(await bringIn(engine({ status: 409, json: { error: { code: 'cctp_expired' } } }).deps, askIn), { state: 'expired' });
  await assert.rejects(bringIn(engine({ status: 503, json: { error: { code: 'relay_busy', message: 'Busy.' } } }).deps, askIn), /Busy/);
});

/* ------------------------------------------------------------------ planning and sending */

type Fake = { balance?: bigint; gas?: bigint; allowance?: bigint; pending?: (number | Error)[]; simulates?: boolean; status?: string };
const chain = (f: Fake) => {
  const pending = [...(f.pending ?? [])];
  return {
    readContract: async (q: { functionName: string }) => {
      if (q.functionName === 'balanceOf') return f.balance ?? 50_000_000n;
      if (q.functionName === 'allowance') return f.allowance ?? 0n;
      if (q.functionName === 'userTokens') return '0x0000000000000000000000000000000000000000';
      throw new Error(q.functionName);
    },
    getBalance: async () => f.gas ?? 10n ** 18n,
    getGasPrice: async () => 1_000_000_000n,
    estimateFeesPerGas: async () => ({ maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 1n }),
    simulateCalls: async (q: { calls: unknown[] }) => ({ results: q.calls.map(() => ({ status: f.simulates === false ? 'failure' : 'success', gasUsed: 100_000n })) }),
    getTransactionCount: async () => {
      const next = pending.length > 1 ? pending.shift()! : (pending[0] ?? 7);
      if (next instanceof Error) throw next;
      return next;
    },
    getBlockNumber: async () => 1000n,
    waitForTransactionReceipt: async () => ({ status: f.status ?? 'success', blockNumber: 1n }),
    getTransactionReceipt: async () => ({ status: f.status ?? 'success', blockNumber: 1n }),
  } as never;
};
const INFO = { on: true, network: 'mainnet', fee: '250000', sources: [{ domain: 6, fastBps: 1.3 }, { domain: 0, fastBps: 1 }] };
const server = (o: { info?: object; orders?: ((amount: string) => unknown)[]; screen?: object } = {}) => {
  const asked: string[] = [];
  const orders = [...(o.orders ?? [])];
  const get = async (url: string, init: { body?: unknown } = {}) => {
    if (url.endsWith('/api/screen')) return { ok: true, status: 200, json: o.screen ?? { allowed: true } };
    if (url.endsWith('/api/starknet/cctp')) return { ok: true, status: 200, json: o.info ?? INFO };
    const body = JSON.parse(String(init.body)) as { amount: string };
    asked.push(body.amount);
    const make = orders.length > 1 ? orders.shift()! : orders[0]!;
    return { ok: true, status: 200, json: make(body.amount) };
  };
  return { asked, get: get as never };
};
const usd = (s: string) => BigInt(Math.round(Number(s) * 1e6));
/** The bridge asking `fee` over what arrives. */
const priced = (fee: bigint) => (amount: string) => {
  const pay = usd(amount) + fee;
  return order({ amount: usd(amount).toString(), pay: (Number(pay) / 1e6).toString(), approve: [DEPOT, pay], deposit: [WALLET, USDG, pay, HASH] });
};
const token = (id: number) => ({ symbol: src(id).tokens[0]!.symbol, address: net(id).stables.find((s) => s.address.toLowerCase() === src(id).tokens[0]!.address)!.address, decimals: src(id).tokens[0]!.decimals, native: false, resetFirst: false }) as never;
const planOf = (id: number, typed: bigint, f: Fake, s: ReturnType<typeof server>) =>
  planBringIn({ net: net(id), token: token(id), typed, wallet: WALLET, account: { id: 'starknet:a', address: ACCOUNT }, addFee: 250_000n, maxAdd: 10_000_000_000n }, { client: chain(f), get: s.get, now: () => 1_000 });

await ok('a plan says what leaves, what each part costs and what lands', async () => {
  const p = await planOf(8453, 20_000_000n, {}, server());
  assert.deepEqual([p.pay, p.amount, p.bridge, p.costs.lands, p.calls.map((c) => c.kind)], [20_000_000n, 20_000_000n, 0n, 19_497_400n, ['approve', 'deposit']]);
  assert.equal(p.calls[1]!.gas, 120_000n, 'a fifth over the dry run');
  const s = server({ orders: [priced(60_000n)] });
  const q = await planOf(4663, 20_000_000n, {}, s);
  assert.deepEqual([q.pay, q.amount, q.bridge, q.costs.lands, s.asked], [20_060_000n, 20_000_000n, 60_000n, 19_497_400n, ['20']]);
});

await ok("all of it: the bridge's fee comes out of what goes, and never more leaves than is there", async () => {
  const s = server({ orders: [priced(60_000n)] });
  const p = await planOf(4663, 20_000_000n, { balance: 20_000_000n }, s);
  assert.ok(p.pay <= 20_000_000n && p.pay > 19_900_000n, `${p.pay}`);
  assert.equal(s.asked.length, 2);
  await assert.rejects(planOf(4663, 20_000_000n, { balance: 20_000_000n }, server({ orders: [priced(60_000n), priced(900_000n)] })), /more than your wallet holds/);
});

await ok('it stops before the slide when it is paused, too little, or past the balance', async () => {
  await assert.rejects(planOf(8453, 20_000_000n, {}, server({ info: { on: false } })), /paused/);
  await assert.rejects(planOf(8453, 20_000_000n, {}, server({ info: { ...INFO, sources: [] } })), /paused/);
  await assert.rejects(planOf(8453, 990_000n, {}, server()), /\$1 at least/);
  await assert.rejects(planOf(8453, 60_000_000n, {}, server()), /More than your wallet holds/);
  const p = await planOf(8453, 20_000_000n, { gas: 0n }, server());
  assert.equal(p.gas.missing?.coin, 'ETH', "Gloam covers its own vaults' deposits only: this fee is the wallet's");
  assert.equal(p.gas.missing?.own, true);
  assert.equal(ownFee(net(8453), 10n, 5n).missing, false);
});

const sender = (f: { lost?: boolean; refuse?: boolean } = {}) => {
  const log: string[] = [];
  const kept: BringIn[] = [];
  const deps: Omit<BringDeps, 'client' | 'get'> = {
    live: true,
    now: () => 2_000,
    sleep: async () => {},
    keep: async (r) => {
      kept.push(r);
      log.push(`keep ${r.stage}`);
    },
    drop: async () => void log.push('drop'),
    sendTx: async ({ unsignedTransaction }) => {
      const t = parseTransaction(unsignedTransaction as Hex);
      log.push(`send ${t.nonce} ${t.to?.toLowerCase()}`);
      if (t.data!.startsWith('0x095ea7b3')) return HASH;
      if (f.lost || f.refuse) throw new Error('network request failed');
      return HASH;
    },
  };
  return { log, kept, deps };
};

await ok('the record is on the phone before the money leaves', async () => {
  const s = server();
  const p = await planOf(8453, 20_000_000n, {}, s);
  const w = sender();
  const r = await sendBringIn(p, { ...w.deps, client: chain({}), get: s.get });
  assert.deepEqual(w.log, [`send 7 ${src(8453).tokens[0]!.address}`, 'keep sending', `send 8 ${TOKEN_MESSENGER.toLowerCase()}`, 'keep sent']);
  assert.deepEqual([r.stage, r.sent, r.nonce, r.block, r.paid, r.amount], ['sent', HASH, 8, '1000', '20', '20000000']);
  assert.ok(isBringIn(JSON.parse(JSON.stringify(r))));
});

await ok('a lost answer keeps the record, a plain refusal drops it, and nothing goes twice', async () => {
  const s = server();
  const p = await planOf(8453, 20_000_000n, { allowance: 20_000_000n }, s);
  const lost = sender({ lost: true });
  const r = await sendBringIn(p, { ...lost.deps, client: chain({ pending: [7, 7, 8] }), get: s.get });
  assert.deepEqual([r.stage, lost.log.filter((x) => x.startsWith('send')).length, lost.log.includes('drop')], ['sending', 1, false]);
  const blind = sender({ lost: true });
  assert.equal((await sendBringIn(p, { ...blind.deps, client: chain({ pending: [7, new Error('down')] }), get: s.get })).stage, 'sending', 'nobody can say: it stays written down');
  const refused = sender({ refuse: true });
  await assert.rejects(sendBringIn(p, { ...refused.deps, client: chain({ pending: [7] }), get: s.get }), /network request failed/);
  assert.equal(refused.log.at(-1), 'drop');
});

await ok('nothing is signed when the wallet is refused, the dry run fails, the fee is short or sending is off', async () => {
  const s = server({ screen: { allowed: false, message: 'No.' } });
  const p = await planOf(8453, 20_000_000n, {}, s);
  const w = sender();
  const all = { ...w.deps, client: chain({}), get: s.get };
  await assert.rejects(sendBringIn(p, all), /No\./);
  const fine = server();
  await assert.rejects(sendBringIn(await planOf(8453, 20_000_000n, { simulates: false }, fine), { ...all, get: fine.get }), /wouldn't go through/);
  await assert.rejects(sendBringIn(await planOf(8453, 20_000_000n, { gas: 0n }, fine), { ...all, get: fine.get }), /a little ETH/);
  await assert.rejects(sendBringIn(p, { ...all, get: fine.get, live: false }), /switched off/);
  await assert.rejects(sendBringIn(p, { ...all, get: fine.get, client: chain({ status: 'reverted' }) }), /approval didn't go through/);
  assert.deepEqual(w.log.filter((x) => !x.includes(src(8453).tokens[0]!.address)), [], 'nothing past an approval, nothing written down');
});

await ok('an old order is asked for again, and never costs more than the review said', async () => {
  const s = server({ orders: [priced(60_000n), priced(50_000n)] });
  const p = await planOf(4663, 20_000_000n, {}, s);
  const w = sender();
  const r = await sendBringIn(p, { ...w.deps, now: () => 100_000, client: chain({}), get: s.get });
  assert.deepEqual([r.paid, r.id, r.symbol], ['20.05', ID, 'USDG']);
  const dear = server({ orders: [priced(60_000n), priced(70_000n)] });
  const q = await planOf(4663, 20_000_000n, {}, dear);
  const v = sender();
  await assert.rejects(sendBringIn(q, { ...v.deps, now: () => 100_000, client: chain({}), get: dear.get }), /price just moved/);
  assert.deepEqual(v.log, []);
});

/* ------------------------------------------------------------------ the rest of the way */

const MIN = 60_000;
const rec = (o: Partial<BringIn> = {}): BringIn => ({ v: 1, id: 'a1', wallet: WALLET, account: 'starknet:a', to: ACCOUNT, chainId: 8453, paid: '20', symbol: 'USDC', amount: '20000000', fee: '250000', addFee: '250000', nonce: 8, block: '1000', at: 0, since: 0, stage: 'sent', sent: HASH, ...o });
const world = (o: { [K in keyof FollowDeps]?: FollowDeps[K] } = {}) => {
  const kept: string[] = [];
  const calls: string[] = [];
  const t = { now: 1_000 };
  const no = (what: string) => async () => {
    calls.push(what);
    throw new Error(`${what} was not expected`);
  };
  const d: FollowDeps = { receipt: no('receipt'), findBurn: no('findBurn'), numberUsed: no('numberUsed'), order: no('order'), signed: no('signed'), signAgain: no('signAgain'), receive: no('receive'), onAccount: no('onAccount'), add: no('add'), keep: async (r) => void kept.push(r.stage), now: () => t.now, ...o };
  return { d, kept, calls, t };
};
const signed = { message: messageOf(20_000_000n, 2600n), attestation: '0xabcd', nonce: '0x1' };
const orderAt = (stage: OrderStage, tx: string | null = null) => async () => ({ stage, tx });
const run = async (start: BringIn, d: FollowDeps, t: { now: number }) => {
  let looks = 0;
  const stuck: (string | null)[] = [];
  const end = await follow(start, d, { live: () => looks < 400, known: () => [], changed: (_, s) => void stuck.push(s?.why ?? null), sleep: async (ms) => void ((t.now += ms), looks++) });
  return { end, stuck };
};

await ok('straight from Base: landed there, signed, received, private', async () => {
  let asked = 0;
  const w = world({ receipt: async () => (asked++ ? 'success' : null), signed: async () => signed, receive: async () => ({ state: 'landed', amount: 19_747_400n }), add: async (_r, amount, approved) => (assert.deepEqual([amount, approved], [19_747_400n, true]), { fee: 250_000n }) });
  assert.deepEqual((await run(rec(), w.d, w.t)).end, { state: 'private', got: 19_497_400n });
  assert.deepEqual(w.kept, ['burned', 'landed', 'adding'], 'each step is written down before the next');
});

await ok('an order: paid, carried over, then the same', async () => {
  const stages: OrderStage[] = ['waiting', 'moving', 'done'];
  const w = world({ receipt: async () => 'success', order: async () => { const s = stages.length > 1 ? stages.shift()! : stages[0]!; return { stage: s, tx: s === 'done' ? HASH : null }; }, signed: async () => signed, receive: async () => ({ state: 'landed', amount: 19_747_400n }), add: async () => ({ fee: 250_000n }) });
  assert.equal((await run(rec({ chainId: 4663, id: ID }), w.d, w.t)).end?.state, 'private');
});

await ok('an order that fails or comes back says where the money is', async () => {
  const at = async (stage: OrderStage) => (await nextStep(rec({ chainId: 4663, id: ID }), world({ receipt: async () => 'success', order: orderAt(stage) }).d)) as { end: { state: string; why: string } };
  assert.match((await at('refunded')).end.why, /back to your Gloam wallet/);
  assert.equal((await at('failed')).end.state, 'back');
  const w = world({ signed: async () => 'none' });
  w.t.now = 5 * MIN;
  assert.match(((await nextStep(rec({ chainId: 4663, id: ID, stage: 'burned', burn: HASH }), w.d)) as { end: { why: string } }).end.why, /on Base/);
});

await ok('a send whose answer was lost is found in the logs, or said never to have left', async () => {
  const lost = rec({ stage: 'sending', sent: undefined });
  const found = await nextStep(lost, world({ findBurn: async () => HASH }).d);
  assert.deepEqual('go' in found && [found.go.stage, found.go.burn], ['burned', HASH]);
  const early = await nextStep(lost, world({ findBurn: async () => null }).d);
  assert.ok('wait' in early, 'not found yet is not "never"');
  const late = world({ findBurn: async () => null });
  late.t.now = 11 * MIN;
  assert.equal(((await nextStep(lost, late.d)) as { end: { state: string } }).end.state, 'never');
  assert.ok('wait' in (await nextStep({ ...lost, chainId: 1 }, late.d)), 'Ethereum can hold one back for longer');
  const paid = { ...lost, chainId: 4663, id: ID };
  const o = world({ order: orderAt('waiting'), numberUsed: async () => false });
  o.t.now = 11 * MIN;
  assert.equal(((await nextStep(paid, o.d)) as { end: { state: string } }).end.state, 'never');
  const used = world({ order: orderAt('waiting'), numberUsed: async () => true });
  used.t.now = 11 * MIN;
  assert.ok('wait' in (await nextStep(paid, used.d)));
  used.t.now = 31 * MIN;
  assert.equal(((await nextStep(paid, used.d)) as { end: { state: string } }).end.state, 'unsure', 'its number is used and the bridge saw nothing: nobody can say');
  assert.equal(((await nextStep(rec(), world({ receipt: async () => 'reverted' }).d)) as { end: { state: string } }).end.state, 'never');
});

await ok('handing it over twice is harmless, an old signature is renewed, a higher fee is asked about', async () => {
  const b = rec({ stage: 'burned', burn: HASH });
  const with$ = (got: Received, o: Partial<FollowDeps> = {}) => nextStep(b, world({ signed: async () => signed, receive: async () => got, ...o }).d);
  const again = await with$({ state: 'already', minted: 19_997_400n }, { onAccount: async () => 19_747_400n });
  assert.deepEqual('go' in again && [again.go.stage, again.go.landed, again.go.approved], ['landed', '19747400', false]);
  assert.ok('wait' in (await with$({ state: 'already', minted: 1n }, { onAccount: async () => 0n })));
  const gone = world({ signed: async () => signed, receive: async () => ({ state: 'already', minted: 19_997_400n }), onAccount: async () => 0n });
  gone.t.now = b.since + 3 * MIN;
  assert.deepEqual(await nextStep(b, gone.d), { end: { state: 'private', got: 19_497_400n } }, 'made private elsewhere: what is said is after both fees');
  let renewed = '';
  assert.ok('wait' in (await with$({ state: 'expired' }, { signAgain: async (x) => ((renewed = x), true) })));
  assert.equal(renewed, '0x1');
  const fee = await with$({ state: 'fee', fee: 300_000n });
  assert.ok('wait' in fee && fee.fee === 300_000n);
  const busy = await nextStep(b, world({ signed: async () => signed, receive: async () => { throw new Error('Busy.'); } }).d);
  assert.ok('wait' in busy && busy.why === 'Busy.');
});

await ok('an add is never made twice: a lost one is told by the balance', async () => {
  const l = rec({ stage: 'landed', burn: HASH, landed: '19747400', approved: true });
  const fails = async (m: string) => ((await nextStep(l, world({ add: async () => { throw new Error(m); } }).d)) as { end: { state: string } }).end.state;
  assert.equal(await fails('Paused.'), 'public');
  assert.equal(await fails('It may still go through.'), 'unsure');
  const a = { ...l, stage: 'adding' as const };
  assert.deepEqual(await nextStep(a, world({ onAccount: async () => 0n }).d), { end: { state: 'private', got: 19_497_400n } });
  const still = world({ onAccount: async () => 19_747_400n });
  assert.ok('wait' in (await nextStep(a, still.d)));
  still.t.now = 11 * MIN;
  assert.equal(((await nextStep(a, still.d)) as { end: { state: string } }).end.state, 'public');
});

await ok('reads that fail are asked again, slower each time, and said after a while', async () => {
  let fails = 5;
  const w = world({ receipt: async () => { if (fails-- > 0) throw new Error('down'); return 'reverted'; } });
  const { end, stuck } = await run(rec(), w.d, w.t);
  assert.equal(end?.state, 'never');
  assert.deepEqual(stuck.map(Boolean), [false, false, false, true, true]);
});

await ok('what is kept is read back strictly, and only for its own wallet', () => {
  const a = rec();
  assert.deepEqual(parseBringIns(JSON.stringify([a]), WALLET.toUpperCase().replace('0X', '0x')), [a]);
  assert.deepEqual(parseBringIns(JSON.stringify([a]), '0x2222222222222222222222222222222222222222'), []);
  for (const bad of [{ ...a, v: 2 }, { ...a, stage: 'done' }, { ...a, chainId: 137 }, { ...a, amount: '1.5' }, { ...a, stage: 'burned' }, { ...a, stage: 'landed', burn: HASH }, { ...a, sent: '0x1' }]) assert.equal(isBringIn(bad), false, JSON.stringify(bad));
  assert.deepEqual(parseBringIns('{oops', WALLET), []);
  assert.equal(withBringIn([a], { ...a, stage: 'burned', burn: HASH }).length, 1);
  const m = bringInMove(rec({ stage: 'burned', burn: HASH }));
  assert.deepEqual([m.state, m.usd, m.network, m.eta], ['arriving', 20, 'Starknet', 'Crossing to Starknet']);
});

console.log(`\n${n} checks passed`);
