/**
 * Buying a coin from the phone, on a LOCAL copy of Base mainnet: the live
 * post-quantum vault, the live swap router and the live exchange pools, with the
 * phone's own engine, plan, send and refund code. Nothing leaves this machine: the
 * copy answers every read and takes every transaction, the relay is stood in for,
 * and gloam.trade is only read (its public list of the vault's notes).
 *
 *   npx tsx scripts/fork-buy.mts <buy|sell|part|back|exit> [port]
 *
 *   buy   a whole note of USDC becomes ETH
 *   part  part of a note: set aside first, then bought, the change kept
 *   back  someone sends the note's cash out alone: the money comes back as a note
 *   exit  the same with no room left in the vault: the money leaves to the wallet
 */
import './stub-images.mts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createPublicClient, encodeFunctionData, formatUnits, http, parseAbi, parseUnits, toHex, type Address, type Hex, type PublicClient } from 'viem';

process.env.EXPO_NO_DOTENV = '1';
process.env.EXPO_PUBLIC_MONEY_LIVE = '1';
process.env.EXPO_PUBLIC_MONEY_SEND_LIVE = '1';
process.env.EXPO_PUBLIC_PQ_SWAPS = '1';

const what = process.argv[2] ?? 'buy';
const PORT = Number(process.argv[3] ?? 8795);
const url = `http://127.0.0.1:${PORT}`;
const t0 = Date.now();
let passed = 0;
const ok = (yes: unknown, text: string) => {
  assert.ok(yes, text);
  passed++;
  console.log(`ok  ${text}  [${((Date.now() - t0) / 1000).toFixed(0)}s]`);
};

// The circuit files come from a checkout of the site; the engine still checks each one's pinned hash.
const here = fileURLToPath(new URL('.', import.meta.url));
const circuits = [process.env.GLOAM_CIRCUITS, `${here}../../app/public/circuits`, `${here}../../../wt-recovery-short/app/public/circuits`].find((d) => d && existsSync(`${d}/pq/unshield.pqc`));
assert.ok(circuits, 'No circuit files: set GLOAM_CIRCUITS to app/public/circuits');
const realFetch = globalThis.fetch;
/** What the copy was asked, and how long it took (--times prints it). */
const calls: Record<string, { n: number; ms: number }> = {};
if (process.argv.includes('--times')) setInterval(() => console.log(`    ${((Date.now() - t0) / 1000).toFixed(0)}s ${Object.entries(calls).map(([k, v]) => `${k} ${v.n}x ${(v.ms / 1000).toFixed(1)}s`).join(', ')}`), 15_000).unref();
/** The last block that is Base's own. */
let forkedAt = 0n;
/** Logs: Base's own blocks from a Base node (the copy only passes those on, slowly), the copy's from the copy. */
async function logsOf(body: string, init: RequestInit): Promise<Response> {
  const q = JSON.parse(body) as { id: number; params: [{ fromBlock?: Hex; toBlock?: Hex }] };
  const from = BigInt(q.params[0].fromBlock ?? '0x0');
  const to = BigInt(q.params[0].toBlock ?? '0x0');
  if (!forkedAt || !q.params[0].fromBlock?.startsWith('0x') || !q.params[0].toBlock?.startsWith('0x') || from > forkedAt) return realFetch(url, init);
  const part = async (at: string, a: bigint, b: bigint) => {
    const r = (await (await realFetch(at, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...q, params: [{ ...q.params[0], fromBlock: toHex(a), toBlock: toHex(b) }] }) })).json()) as { result?: unknown[]; error?: { message: string } };
    if (!r.result) throw new Error(r.error?.message ?? 'no logs');
    return r.result;
  };
  const rows = await Promise.all([part(KEPT ?? 'https://base-rpc.publicnode.com', from, to < forkedAt ? to : forkedAt), to > forkedAt ? part(url, forkedAt + 1n, to) : []]);
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: q.id, result: rows.flat() }), { headers: { 'content-type': 'application/json' } });
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (u.origin === url) {
    const t = Date.now();
    const m = /"method":"(\w+)"/.exec(String(init?.body ?? ''))?.[1] ?? '?';
    return (m === 'eth_getLogs' ? logsOf(String(init!.body), init!) : realFetch(input, init)).finally(() => {
      const c = (calls[m] ??= { n: 0, ms: 0 });
      c.n++;
      c.ms += Date.now() - t;
    });
  }
  const file = u.origin === 'https://www.gloam.trade' && u.pathname.match(/^\/circuits\/([\w/.-]+)$/)?.[1];
  if (file) return new Response(readFileSync(`${circuits}/${file}`));
  if (u.origin === 'https://www.gloam.trade' && (init?.method ?? 'GET') === 'GET') return KEPT ? realFetch(`${KEPT}/g?u=${encodeURIComponent(u.href)}`) : realFetch(input, init);
  throw new Error(`Not allowed here: ${init?.method ?? 'GET'} ${u.origin}${u.pathname}`);
}) as typeof fetch;

// BASE_RPC may be a local read-only relay that spreads the reads over several nodes and pins one block.
const UPSTREAM = process.env.BASE_RPC ?? 'https://mainnet.base.org';
const KEPT = UPSTREAM.startsWith('http://127.0.0.1:') ? UPSTREAM : null;
const anvil = spawn(`${homedir()}/.foundry/bin/anvil`, ['--fork-url', UPSTREAM, '--port', String(PORT), '--timeout', '60000', '--retries', '10', '--no-storage-caching', '--silent'], { stdio: 'ignore' });
process.on('exit', () => anvil.kill('SIGTERM'));
// Never left running: a copy that outlives this process would answer the next one with old blocks.
setTimeout(() => (console.log('Too slow, stopped.'), process.exit(1)), 900_000).unref();
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => process.exit(1));
const client = createPublicClient({ transport: http(url, { timeout: 180_000, retryCount: 0 }), cacheTime: 0 }) as PublicClient;
const raw = (method: string, params: unknown[] = []) => client.request({ method, params } as never) as Promise<unknown>;
for (let i = 0; ; i++) {
  if (await client.getChainId().then((c) => c === 8453, () => false)) break;
  assert.ok(i < 60, 'the local copy of Base did not start');
  await new Promise((r) => setTimeout(r, 500));
}

forkedAt = await client.getBlockNumber();

const { MONEY_NETWORKS } = await import('../src/money/config');
const net = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
net.rpc = [url]; // this process only: the app's own reads all go to the copy
const usdc = net.stables.find((t) => t.symbol === 'USDC')!;
const eth = net.priced.find((t) => t.symbol === 'ETH')!;
const VAULT = net.pool as Address;

const { ENGINE_SOURCE } = await import('../src/money/prover/engine.generated');
const { SNARKJS_SOURCE } = await import('../src/money/prover/snarkjs.generated');
const { BRIDGE, RUNNER } = await import('../src/money/prover/page');
const { answer, attach } = await import('../src/money/prover/host');
const { engine } = await import('../src/money/engine');
const { resetVaultState } = await import('../src/money/vaultState');
const { planSwap, executeSwap, quoteSwapOf, swapTokensOn, finishHeldRefunds } = await import('../src/money/swap');
const { potsOf } = await import('../src/money/spend');
const { spentOnChain } = await import('../src/money/balance');
const { keysFromSecret, openBackup } = await import('../src/money/recovery');
const { sealBackup } = await import('../src/money/backupWrite');
const { swapStagePlan, writeStagedParts } = await import('@gloamtrade/sdk');
type PhoneNote = import('../src/money/vault/seal').PhoneNote;
type SwapPlan = import('../src/money/swap').SwapPlan;

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.self = globalThis;
g.Worker = class { constructor() { throw new Error('No workers here'); } };
g.ReactNativeWebView = { postMessage: (s: string) => { if (answer(s) === 'ready') attach((js) => void vm.runInThisContext(js)); } };
for (const src of [SNARKJS_SOURCE, RUNNER, ENGINE_SOURCE, BRIDGE]) vm.runInThisContext(src);
const mem = new Map<string, string>();
resetVaultState({ store: { get: async (k: string) => mem.get(k) ?? null, set: async (k: string, v: string) => void mem.set(k, v), remove: async (k: string) => void mem.delete(k) } as never });

const DEPOSITOR: Address = '0x00000000000000000000000000000000de90517e';
const RELAYER: Address = '0x00000000000000000000000000000000000Be1a7';
const STRANGER: Address = '0x0000000000000000000000000000000000057a9e';
const OWNER: Address = '0x1111111111111111111111111111111111111111';
const vaultAbi = parseAbi([
  'function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes proof) payable',
  'function unshield(bytes proof, bytes32 root, bytes32 nullifier, address asset, address to, uint256 amount)',
  'function transfer(bytes proof, bytes32 root, bytes32 nullifier, bytes32[2] newCommitments)',
  'function commitmentSeen(bytes32) view returns (bool)',
  'function isSpent(bytes32) view returns (bool)',
  'function depositLimit(address) view returns (uint128, uint128)',
  'function owner() view returns (address)',
  'function lowerDepositLimit(address, uint128, uint128)',
]);
const tokenAbi = parseAbi(['function masterMinter() view returns (address)', 'function configureMinter(address,uint256)', 'function mint(address,uint256)', 'function approve(address,uint256)', 'function balanceOf(address) view returns (uint256)']);
const act = async (a: Address) => {
  await raw('anvil_impersonateAccount', [a]);
  await raw('anvil_setBalance', [a, toHex(parseUnits('100', 18))]);
};
async function tx(from: Address, to: Address, data: Hex, gas = 16_000_000n, value = 0n) {
  const hash = (await raw('eth_sendTransaction', [{ from, to, data, gas: toHex(gas), ...(value ? { value: toHex(value) } : {}) }])) as Hex;
  // Asked for directly: the copy makes a block only for a transaction, so waiting for the next block can wait for good.
  for (;;) {
    const r = await client.getTransactionReceipt({ hash }).catch(() => null);
    if (r) return r;
    await new Promise((done) => setTimeout(done, 100));
  }
}
const seen = (c: string) => client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'commitmentSeen', args: [c as Hex] });
const spentAt = (n: string) => client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'isSpent', args: [n as Hex] });
const usdcOf = (a: Address) => client.readContract({ address: usdc.address, abi: tokenAbi, functionName: 'balanceOf', args: [a] });
const fmt = (v: bigint, d: number) => Number(formatUnits(v, d)).toPrecision(6);

await Promise.all([DEPOSITOR, RELAYER, STRANGER].map(act));

// The copy fetches what it runs from Base one piece at a time; the vault's tree and its proof checkers' data are asked for together, up front.
{
  const one = (address: Address, name: string) => client.readContract({ address, abi: parseAbi([`function ${name}() view returns (address)`]) as never, functionName: name as never }) as Promise<Address>;
  const checker = await one(VAULT, 'verifier');
  const parts = await Promise.all(
    ['transferVerifier', 'unshieldVerifier'].map(async (kind) => {
      const inner = await one(await one(checker, kind), 'inner');
      const [list] = await Promise.all([one(inner, 'circuitIndex').then((address) => client.getCode({ address })), client.getCode({ address: inner })]);
      return (list ?? '0x').slice(4).match(/.{40}/g) ?? [];
    }),
  );
  const asks = [
    ...parts.flat().map((a) => () => client.getCode({ address: `0x${a}` as Address })),
    ...Array.from({ length: 48 }, (_, i) => () => client.getStorageAt({ address: VAULT, slot: toHex(i, { size: 32 }) })),
    ...net.routers.map((address) => () => client.getCode({ address: address as Address })),
  ];
  // Eight at a time: public nodes slow down a burst.
  await Promise.all(Array.from({ length: 8 }, async () => { for (let next = asks.shift(); next; next = asks.shift()) await next(); }));
}

/** A real note: the phone's own shield proof, deposited in the live vault on the copy. */
async function realNote(amount: bigint, id: string, asset: Address = usdc.address as Address): Promise<PhoneNote> {
  if (asset !== usdc.address) {
    const made = await engine.makeNote(amount, asset);
    const proof = await engine.proveShield(made, amount, asset, net.proofSystem);
    const dep = await tx(DEPOSITOR, VAULT, encodeFunctionData({ abi: vaultAbi, functionName: 'shieldBound', args: [asset, amount, made.commitment, proof.proofBytes] }), 16_000_000n, amount);
    assert.equal(dep.status, 'success', 'the deposit reverted');
    return { id, chainId: 8453, pool: net.pool, asset, amountWei: amount.toString(), commitment: made.commitment, secret: made.secret, nullifier: made.nullifier, createdAt: Date.now(), status: 'open', source: 'local' };
  }
  const master = await client.readContract({ address: usdc.address, abi: tokenAbi, functionName: 'masterMinter' });
  await act(master);
  await tx(master, usdc.address, encodeFunctionData({ abi: tokenAbi, functionName: 'configureMinter', args: [DEPOSITOR, amount] }));
  await tx(DEPOSITOR, usdc.address, encodeFunctionData({ abi: tokenAbi, functionName: 'mint', args: [DEPOSITOR, amount] }));
  await tx(DEPOSITOR, usdc.address, encodeFunctionData({ abi: tokenAbi, functionName: 'approve', args: [VAULT, amount] }));
  const made = await engine.makeNote(amount, usdc.address);
  const proof = await engine.proveShield(made, amount, usdc.address, net.proofSystem);
  const dep = await tx(DEPOSITOR, VAULT, encodeFunctionData({ abi: vaultAbi, functionName: 'shieldBound', args: [usdc.address, amount, made.commitment, proof.proofBytes] }));
  assert.equal(dep.status, 'success', 'the deposit reverted');
  return { id, chainId: 8453, pool: net.pool, asset: usdc.address, amountWei: amount.toString(), commitment: made.commitment, secret: made.secret, nullifier: made.nullifier, createdAt: Date.now(), status: 'open', source: 'local' };
}

function memStore() {
  const kept: PhoneNote[] = [];
  const at = (id: string) => kept.findIndex((x) => x.id === id);
  return {
    kept,
    list: async () => kept,
    add: async (n: PhoneNote[]) => (kept.push(...n), n.length),
    update: async (id: string, patch: Partial<PhoneNote>) => void (at(id) >= 0 && (kept[at(id)] = { ...kept[at(id)]!, ...patch })),
    remove: async (id: string) => void (at(id) >= 0 && kept.splice(at(id), 1)),
  };
}
const keys = keysFromSecret(new Uint8Array(32).fill(7));
let blob = { c: sealBackup(keys, { v: 1, savedAt: 1, notes: [] }), n: 1, t: 1 };
const backup = {
  get: async () => blob,
  put: async (b: { c: string; n: number }) => {
    if (b.n !== blob.n + 1) return { status: 409 };
    blob = { c: b.c, n: b.n, t: Date.now() };
    return { status: 200, data: { n: b.n, t: blob.t } };
  },
};

/** The relay, stood in for, sending as the real one does: a proof too long for one transaction is written in parts first. */
const routerAbi = (await import('@gloamtrade/sdk')).vaultSwapV3Abi;
const sent: { action: string; gas: bigint }[] = [];
async function send(to: Address, data: Hex, action: string): Promise<{ hash: Hex }> {
  const plan = swapPlanOf(to, data, action);
  if (plan) await writeStagedParts(async (q) => (await tx(RELAYER, q.to, q.data)).transactionHash, client, plan);
  const r = await tx(RELAYER, plan ? plan.stage : to, plan ? plan.forward : data);
  sent.push({ action, gas: r.gasUsed });
  return { hash: r.transactionHash };
}
const { stagePlan } = await import('@gloamtrade/sdk');
const swapPlanOf = (to: Address, data: Hex, action: string) => (action === 'swap' ? swapStagePlan(8453, to, data) : action === 'swapExit' ? null : stagePlan(8453, to, data));
type Body = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let hold: ((b: Body) => Promise<void>) | null = null;
const relay = {
  post: async (b: Body) => {
    await hold?.(b);
    const big = (o: Body) => ({ ...o, amount: BigInt(o.amount) });
    if (b.action === 'transfer') return send(VAULT, encodeFunctionData({ abi: vaultAbi, functionName: 'transfer', args: [b.proof, b.root, b.nullifier, b.commitments] }), 'transfer');
    if (b.action === 'swap') {
      const { encodeRoute } = await import('@gloamtrade/sdk');
      return send(b.router, encodeFunctionData({ abi: routerAbi, functionName: 'swap', args: [big(b.spend), big(b.deposit), big(b.refund), encodeRoute(b.route), b.exitKey, BigInt(b.deadline)] } as never), 'swap');
    }
    if (b.action === 'swapExit') {
      const k = b.key;
      const key = { ...k, amountIn: BigInt(k.amountIn), amountOut: BigInt(k.amountOut), refundAmount: BigInt(k.refundAmount), deadline: BigInt(k.deadline) };
      return send(b.router, encodeFunctionData({ abi: routerAbi, functionName: 'exit', args: [b.asset, key, b.to, b.signature] } as never), 'swapExit');
    }
    throw new Error(`The stand-in relay doesn't take ${b.action}`);
  },
} as never;
const store = memStore();
const deps = { store, keys, backup, client, engine, relay, sleep: () => new Promise<void>((r) => setTimeout(r, 200)) } as never;
const byId = (p: string) => store.kept.find((n) => n.id.startsWith(p));

console.log(`A copy of Base at block ${await client.getBlockNumber()}`);
const coins = await swapTokensOn(net, engine);
ok(coins.some((t) => t.symbol === 'ETH') && coins.some((t) => t.symbol === 'USDC'), `coins here: ${coins.map((t) => t.symbol).join(', ')}`);

async function plan(note: PhoneNote, amount: bigint): Promise<SwapPlan> {
  store.kept.push(note);
  const q = await quoteSwapOf({ net, from: usdc, to: eth, amountWei: amount }, engine);
  ok(q.quote && q.quote.routerVersion === 3, `${fmt(amount, 6)} USDC buys about ${q.quote ? fmt(q.quote.amountOut, 18) : '?'} ETH${q.stop ? ` (${q.stop.message})` : ''}`);
  const t = Date.now();
  const made = await planSwap({ notes: store.kept, net, from: usdc, to: eth, amountWei: amount, quote: q.quote!, owner: OWNER, engine, client });
  ok(made.dryRun.ok, `proved in ${Date.now() - t} ms, and Base says it would go through${made.dryRun.detail ? ` (${made.dryRun.detail})` : ''}`);
  return made;
}

/** The note's cash out alone, as anyone could send it once the swap's proofs are public. */
async function stranger(b: Body) {
  const s = b.spend;
  const data = encodeFunctionData({ abi: vaultAbi, functionName: 'unshield', args: [s.proof, s.root, s.nullifier, s.asset, escrow, BigInt(s.amount)] });
  const p = stagePlan(8453, VAULT, data);
  if (p) await writeStagedParts(async (q) => (await tx(STRANGER, q.to, q.data)).transactionHash, client, p);
  const r = await tx(STRANGER, p ? p.stage : VAULT, p ? p.forward : data);
  ok(r.status === 'success', 'someone sends the note’s cash out alone: the money waits at the swap’s own address');
}
let escrow: Address = OWNER;

if (what === 'buy') {
  const amount = parseUnits('25', 6);
  const note = await realNote(amount, '1700000000001-0xa1');
  const p = await plan(note, amount);
  ok(p.mode === 'whole' && p.swap, 'a whole note, so one step');
  const res = await executeSwap(p, deps);
  const out = p.swap!.out;
  ok(!res.refunded && res.amountOutWei === BigInt(out.amountWei) && (await seen(out.commitment)), `bought ${fmt(res.amountOutWei, 18)} ETH, and the vault holds it`);
  ok(await spentAt(p.swap!.nullifier), 'the USDC note is spent');
  ok(byId('sw-')?.status === 'open' && byId('sw-')?.sweepPending === false && byId('swr-')?.status === 'recovered', 'the ETH counts, the unused refund note is retired');
  const pots = await potsOf(store.kept, spentOnChain);
  ok(pots.find((x) => x.token.symbol === 'ETH')?.totalWei === res.amountOutWei && !pots.some((x) => x.token.symbol === 'USDC'), 'the balance: ETH in, USDC gone (read as the app reads it)');
  ok(openBackup(keys, blob.c).notes.filter((n) => n.id.startsWith('sw')).length === 2, 'both notes were in the backup before it was sent');
  ok((await engine.swapOutcome(p.swap!.recovery, net.rpc)).state === 'swapped', 'the engine reads it as swapped');
}

if (what === 'sell') {
  const amount = parseUnits('0.02', 18);
  const note = await realNote(amount, '1700000000001-0xa1', eth.address as Address);
  store.kept.push(note);
  const q = await quoteSwapOf({ net, from: eth, to: usdc, amountWei: amount }, engine);
  ok(q.quote && !q.stop, `0.02 ETH sells for about ${q.quote ? fmt(q.quote.amountOut, 6) : '?'} USDC${q.stop ? ` (${q.stop.message})` : ''}`);
  const p = await planSwap({ notes: store.kept, net, from: eth, to: usdc, amountWei: amount, quote: q.quote!, owner: OWNER, engine, client });
  ok(p.dryRun.ok, 'proved, and Base says it would go through');
  const res = await executeSwap(p, deps);
  ok(!res.refunded && res.amountOutWei > 0n, `sold for ${fmt(res.amountOutWei, 6)} USDC`);
  const pots = await potsOf(store.kept, spentOnChain);
  ok(pots.find((x) => x.token.symbol === 'USDC')?.totalWei === res.amountOutWei && !pots.some((x) => x.token.symbol === 'ETH'), 'the balance: USDC in, ETH gone');
}

if (what === 'part') {
  const note = await realNote(parseUnits('40', 6), '1700000000001-0xa1');
  const amount = parseUnits('15', 6);
  const p = await plan(note, amount);
  ok(p.mode === 'split' && !p.swap, 'part of a note, so it is set aside first');
  const res = await executeSwap(p, deps);
  ok(!res.refunded && res.amountOutWei > 0n && sent.map((s) => s.action).join() === 'transfer,swap', `bought ${fmt(res.amountOutWei, 18)} ETH in two sends`);
  const pots = await potsOf(store.kept, spentOnChain);
  ok(pots.find((x) => x.token.symbol === 'USDC')?.totalWei === parseUnits('25', 6), 'the other 25 USDC is still in the balance');
  ok(pots.find((x) => x.token.symbol === 'ETH')?.totalWei === res.amountOutWei, 'with the ETH beside it');
}

if (what === 'back' || what === 'exit') {
  const amount = parseUnits('25', 6);
  const note = await realNote(amount, '1700000000001-0xa1');
  const p = await plan(note, amount);
  escrow = p.swap!.escrow as Address;
  const refund = p.swap!.refund;
  ok(BigInt(refund.amountWei) >= (amount * 993n) / 1000n, `the refund note is ${fmt(BigInt(refund.amountWei), 6)} USDC of 25`);
  hold = async (b) => {
    if (b.action !== 'swap') return;
    hold = null;
    await stranger(b);
    if (what === 'exit') {
      const vaultOwner = await client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'owner' });
      await act(vaultOwner);
      const r = await tx(vaultOwner, VAULT, encodeFunctionData({ abi: vaultAbi, functionName: 'lowerDepositLimit', args: [usdc.address, 1n, 1n] }));
      ok(r.status === 'success', 'and the vault has no room for it to come back');
    }
  };
  if (what === 'back') {
    const res = await executeSwap(p, deps);
    ok(res.refunded && res.amountOutWei === BigInt(refund.amountWei) && (await seen(refund.commitment)), `the same buy puts ${fmt(res.amountOutWei, 6)} USDC back in the vault, and says so`);
    ok(byId('swr-')?.status === 'open' && byId('swr-')?.sweepPending === false && byId('sw-')?.status === 'recovered', 'the refund counts, the ETH that never came is retired');
    const pots = await potsOf(store.kept, spentOnChain);
    ok(pots.find((x) => x.token.symbol === 'USDC')?.totalWei === BigInt(refund.amountWei) && !pots.some((x) => x.token.symbol === 'ETH'), 'and the balance shows it');
  } else {
    const said = await executeSwap(p, deps).then(() => 'swapped', (e: Error) => e.message);
    ok(/held for you/.test(said) && byId('swr-')?.refundHeld === 'blocked', `the phone says it plainly: ${said}`);
    ok((await finishHeldRefunds(store.kept, deps)) === 0 && byId('swr-')?.refundHeld === 'blocked', 'a refresh can’t bring it back while there is no room');
    const { exitSwap, bringRefundBack } = await import('../src/money/swap');
    ok((await bringRefundBack(byId('swr-')!.id, store.kept, deps)) === 'no-room', 'asked for from its receipt: the page says there is no room');
    const before = await usdcOf(OWNER);
    const out = await exitSwap(byId('swr-')!, OWNER, deps);
    const came = (await usdcOf(OWNER)) - before;
    ok(came === out.amountWei && came === (amount * 9950n) / 10_000n, `taken out: ${fmt(came, 6)} USDC is in the person’s own wallet (25 less the vault’s fee), as the page says`);
    const row = store.kept.find((n) => n.swapped?.toWallet);
    ok(row?.swapped?.toWei === came.toString(), 'history says the same amount');
    ok(byId('swr-')?.status === 'recovered' && byId('sw-')?.status === 'recovered' && (await finishHeldRefunds(store.kept, deps)) === 0, 'nothing is left waiting');
    ok(await exitSwap(byId('swr-')!, OWNER, deps).then(() => false, () => true), 'and it can’t be taken twice');
  }
}

console.log(`fork-buy ${what}: ${passed} passed in ${((Date.now() - t0) / 1000).toFixed(0)}s. Gas: ${sent.map((s) => `${s.action} ${(Number(s.gas) / 1e6).toFixed(2)}M`).join(', ')}`);
process.exit(0);
