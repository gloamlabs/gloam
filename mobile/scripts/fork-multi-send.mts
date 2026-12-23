/**
 * Real PQ contracts/proofs on an ephemeral LOCAL Base Sepolia fork. No upstream
 * writes, production services, user keys, dotenv or persistent note material.
 * Desktop execution of the phone engine/adapters, NOT native/public-testnet E2E.
 * Run from mobile with Node 24 and tsx --tsconfig tsconfig.json.
 */
import './stub-images.mts';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createServer } from 'node:net';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createPublicClient, encodeFunctionData, http, parseAbi, toHex, size, type Address, type Hex, type PublicClient } from 'viem';
import { baseSepolia } from 'viem/chains';
import { IncrementalMerkleTreePoseidon, PROOF_STAGE_ADDRESS, stagePlan, writeStagedParts,
  decodeNotePackage, generateReceiveKey, openSealedTicket, hexToField, fieldToHex } from '@gloamtrade/sdk';
import type { MoneyNetwork } from '../src/money/config';
import type { EngineAnswer, RelayBody } from '../src/money/prover/types';
import type { SpendDeps, SpendEngine } from '../src/money/spend';
import type { BlobStore } from '../src/money/vault/notes';
import type { KeyStore } from '../src/money/vault/keyStore';
import type { PhoneNote } from '../src/money/vault/seal';

// These flags affect this process only. Every HTTP request below is allowlisted.
process.env.EXPO_NO_DOTENV = '1';
process.env.EXPO_PUBLIC_MONEY_LIVE = '1';
process.env.EXPO_PUBLIC_MONEY_SEND_LIVE = '1';
process.env.EXPO_PUBLIC_MULTI_SEND = '1';
// A worktree may not carry the proof helper and pinned circuit files.
const root = resolve(process.env.GLOAM_FORK_ASSET_ROOT ?? fileURLToPath(new URL('../..', import.meta.url)));
const BLOCK = 72_341_821n;
const UPSTREAM = 'https://base-sepolia-rpc.publicnode.com';
const VAULT: Address = '0xe5449fdd96072c44fca678bcc5cc3733ba4a8e7c';
const USDC: Address = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const MEMO: Address = '0x01B3172d9900Cb26d57E986429b9b23854c74598';
const foundry = join(homedir(), '.foundry/bin');
const build = mkdtempSync(join(tmpdir(), 'gloam-local-stage-'));
const server = createServer();
await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
const port = (server.address() as { port: number }).port;
await new Promise<void>((r, reject) => server.close(e => e ? reject(e) : r()));
const rpc = `http://127.0.0.1:${port}`;
const fork = spawn(join(foundry, 'anvil'), ['--fork-url', UPSTREAM, '--fork-block-number', String(BLOCK),
  '--host', '127.0.0.1', '--port', String(port), '--no-storage-caching', '--silent'], { stdio: 'ignore' });
let spawnError: Error | undefined;
fork.on('error', e => { spawnError = e; });
process.on('exit', () => { fork.kill(); rmSync(build, { recursive: true, force: true }); });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(1));

// The engine reads only repository artifacts (it still checks their pinned SHA256)
// and this script's own localhost RPC. Accidental relay/backup/leaf fetches fail.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.origin === rpc) return realFetch(input, init);
  if (url.origin === 'https://www.gloam.trade' && /^\/circuits\/(?:pq\/)?[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(url.pathname)) {
    return new Response(readFileSync(join(root, 'app/public', url.pathname)));
  }
  throw new Error(`Fork harness forbids HTTP access to ${url.origin}${url.pathname}`);
}) as typeof fetch;

const client = createPublicClient({ chain: baseSepolia, transport: http(rpc, { timeout: 180_000, retryCount: 0 }), cacheTime: 0 });
const raw = (method: string, params: unknown[] = []) => client.request({ method, params } as never) as Promise<unknown>;
const vaultAbi = parseAbi([
  'function shieldBound(address,uint256,bytes32,bytes) payable',
  'function nextIndex() view returns (uint256)', 'function currentRoot() view returns (bytes32)',
  'function spent(bytes32) view returns (bool)', 'function commitmentSeen(bytes32) view returns (bool)',
  'function deposited(address) view returns (uint256)', 'function feesOwed(address) view returns (uint256)',
  'function depositLimit(address) view returns (uint128,uint128)',
]);
const tokenAbi = parseAbi([
  'function masterMinter() view returns (address)', 'function configureMinter(address,uint256) returns (bool)',
  'function mint(address,uint256) returns (bool)', 'function approve(address,uint256) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
]);
const memoAbi = parseAbi(['function postMemo(bytes32,bytes)', 'event PaymentMemo(bytes32 indexed paymentCommitment,bytes memo)']);
const {testDevices}=await import('./device-test-kit.mts');
const devices=await testDevices();
const {owner}=devices;
const receiver = toHex(randomBytes(20)) as Address;
const report: Record<string, unknown> = { scope: 'local Base Sepolia fork, desktop phone engine/adapters', chainId: 84532, forkBlock: String(BLOCK), vault: VAULT };
const transactions: { label: string; hash: Hex; block: string; gas: string; bytes: number }[] = [];
async function tx(label: string, from: Address, data: Hex, to?: Address) {
  assert.equal(await client.getChainId(), 84532);
  // Automining runs asynchronously. Asking for a local receipt before
  // the first new block makes Anvil query the remote archive for our local
  // hash. Wait briefly on the loopback node's head, then verify the actual
  // receipt as usual even if a different transaction advanced the head.
  const before = await client.getBlockNumber({ cacheTime: 0 });
  const hash = await raw('eth_sendTransaction', [{ from, ...(to ? { to } : {}), data, gas: toHex(16_000_000) }]) as Hex;
  for (let i = 0; i < 30; i++) {
    if (await client.getBlockNumber({ cacheTime: 0 }) > before) break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const receipt = await client.waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, 'success', `${label} reverted`);
  transactions.push({ label, hash, block: String(receipt.blockNumber), gas: String(receipt.gasUsed), bytes: size(data) });
  console.log(`ok ${label}: ${hash} (${receipt.gasUsed} gas)`);
  return receipt;
}
async function impersonate(address: Address) {
  await raw('anvil_impersonateAccount', [address]);
  await raw('anvil_setBalance', [address, toHex(100n * 10n ** 18n)]);
}
function memoryStore() {
  const entries = new Map<string, string>();
  const blobs: BlobStore = { get: async k => entries.get(k) ?? null, set: async (k, v) => { entries.set(k, v); }, remove: async k => { entries.delete(k); } };
  const key = new Uint8Array(randomBytes(32));
  const keys: KeyStore = { get: async () => key, set: async () => { throw Error('Existing fixture key must not be replaced'); }, clear: async () => {} };
  return { blobs, keys };
}

// A fresh Anvil fork otherwise loads each public verifier contract serially
// inside the first gas estimate. Touch only public code during wallet setup.
// No proof, nullifier, payment data or simulation result is cached here.
async function warmTransferCode() {
  const abi = parseAbi([
    'function verifier() view returns (address)',
    'function transferVerifier() view returns (address)',
    'function inner() view returns (address)',
    'function circuitIndex() view returns (address)',
  ]);
  let address = VAULT;
  for (const functionName of ['verifier', 'transferVerifier', 'inner', 'circuitIndex'] as const) {
    address = await client.readContract({ address, abi, functionName });
  }
  // PQVerifier._writeIndex stores a STOP byte followed by 20-byte addresses.
  const index = await client.getCode({ address });
  if (!index?.startsWith('0x00') || index.length <= 4 || (index.length - 4) % 40 || index.length > 4 + 40 * 32)
    throw Error('Unexpected transfer data index');
  const chunks = index.slice(4).match(/.{40}/g)!;
  await Promise.all(chunks.map(async chunk => {
    const code = await client.getCode({ address: ('0x' + chunk) as Address });
    if (!code || code === '0x') throw Error('Transfer data unavailable');
  }));
  return chunks.length;
}

try {
  let ready = false;
  for (let i = 0; i < 120; i++) {
    if (spawnError) throw spawnError;
    if (fork.exitCode !== null) throw Error('Anvil exited before startup');
    try { ready = await client.getChainId() === 84532; } catch { /* fork still starting */ }
    if (ready) break;
    await new Promise(r => setTimeout(r, 500));
  }
  assert.ok(ready, 'Anvil did not start');
  assert.match(String(await raw('web3_clientVersion')), /anvil/i);
  assert.equal(await client.getBlockNumber({ cacheTime: 0 }), BLOCK);
  for (const address of [VAULT, USDC, MEMO]) assert.ok((await client.getCode({ address }))?.length! > 2, `Missing ${address}`);
  assert.equal(await client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'nextIndex' }), 0n, 'Pinned fixture must start with an empty tree');
  const publicStage = await client.getCode({ address: PROOF_STAGE_ADDRESS });
  report.publicStagePresentAtFork = !!publicStage && publicStage !== '0x';
  const warming = Date.now();
  const transferCode = warmTransferCode().then(
    count => console.log('Loaded transfer code', count, 'chunks in', Date.now() - warming, 'ms during setup'),
    () => console.warn('Transfer code preload unavailable. The first simulation will fetch it.'),
  );
  await impersonate(owner);
  const master = await client.readContract({ address: USDC, abi: tokenAbi, functionName: 'masterMinter' });
  await impersonate(master);
  await tx('local minter authorization', master, encodeFunctionData({ abi: tokenAbi, functionName: 'configureMinter', args: [owner, 7_000_000n] }), USDC);
  await tx('local test USDC mint', owner, encodeFunctionData({ abi: tokenAbi, functionName: 'mint', args: [owner, 7_000_000n] }), USDC);
  await tx('approve test vault', owner, encodeFunctionData({ abi: tokenAbi, functionName: 'approve', args: [VAULT, 7_000_000n] }), USDC);
  const limits = await client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'depositLimit', args: [USDC] });
  assert.ok(limits[0] >= 4_000_000n && limits[1] >= 7_000_000n);

  // Public testnet has no helper at the canonical address at this block. Build
  // unchanged source in a temp directory and deploy ONLY to our local Anvil.
  mkdirSync(join(build, 'src'));
  copyFileSync(join(root, 'contracts/src/pq/GloamProofStage.sol'), join(build, 'src/GloamProofStage.sol'));
  execFileSync(join(foundry, 'forge'), ['build', '--root', build, '--use', '0.8.24', '--optimize', '--optimizer-runs', '200', '--evm-version', 'shanghai'], { stdio: 'pipe' });
  const artifact = JSON.parse(readFileSync(join(build, 'out/GloamProofStage.sol/GloamProofStage.json'), 'utf8'));
  const stage = (await tx('deploy local proof helper', owner, artifact.bytecode.object)).contractAddress!;
  assert.ok(stage && await client.getCode({ address: stage }));
  report.localStage = stage;

  const { MONEY_NETWORKS } = await import('../src/money/config');
  const flags = await import('../src/data/flags');
  assert.ok(flags.MONEY_SEND_LIVE && flags.MULTI_SEND, 'Local harness flags must be set before importing the adapters');
  const { CIRCUITS, PQ_CIRCUITS } = await import('../src/money/prover/artifacts');
  const { ENGINE_SOURCE } = await import('../src/money/prover/engine.generated');
  const { SNARKJS_SOURCE } = await import('../src/money/prover/snarkjs.generated');
  const { BRIDGE, RUNNER } = await import('../src/money/prover/page');
  const { answer, attach, request } = await import('../src/money/prover/host');
  const { planPrivateSend, isMultiSend, savePayment, resumeSavedPayment } = await import('../src/money/multiSend');
  const { createPaymentRunStore } = await import('../src/money/paymentRuns');
  const { createNoteStore } = await import('../src/money/vault/notes');
  const { keysFromSecret, openBackup } = await import('../src/money/recovery');
  const { sealBackup, addNotesToBackup } = await import('../src/money/backupWrite');
  const { relayCallData, keepNote, planCashOut, planSecure, executeSecure } = await import('../src/money/spend');
  const { sentMoves, movesFromNotes } = await import('../src/money/history');
  const { engine: appEngine } = await import('../src/money/engine');
  const net: MoneyNetwork = { name: 'LOCAL Base Sepolia fork', chainId: 84532, key: 'base', pool: VAULT, deployBlock: BLOCK,
    proofSystem: 'pq', vault: 'new', legacy: null, moveRouter: null, routers: [], rpc: [rpc],
    stables: [{ symbol: 'USDC', address: USDC, decimals: 6 }], priced: [], memo: { address: MEMO, deployBlock: BLOCK }, logSpan: 1000n, lookbackSec: 3600 };
  MONEY_NETWORKS.push(net); // Isolated Node process; never added to product config.
  const g = globalThis as Record<string, unknown>;
  g.window = globalThis; g.self = globalThis;
  g.Worker = class { constructor() { throw Error('Use the phone single-thread runner'); } };
  g.ReactNativeWebView = { postMessage: (s: string) => { if (answer(s) === 'ready') attach(js => void vm.runInThisContext(js)); } };
  for (const source of [SNARKJS_SOURCE, RUNNER, ENGINE_SOURCE, BRIDGE]) vm.runInThisContext(source);
  const ask = <K extends keyof EngineAnswer>(req: { op: K } & Record<string, unknown>) => request<EngineAnswer[K]>(req as never);
  await ask({ op: 'ping' });
  const tree = new IncrementalMerkleTreePoseidon(); await tree.init();
  async function rootMatches() {
    assert.equal((await client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'currentRoot' })).toLowerCase(), fieldToHex(tree.currentRoot).toLowerCase());
  }
  await rootMatches();
  const indices = new Map<string, number>();
  async function insert(commitment: Hex) { indices.set(commitment.toLowerCase(), await tree.insert(hexToField(commitment))); }
  async function pathOf(commitment: string) {
    const index = indices.get(commitment.toLowerCase()); assert.notEqual(index, undefined);
    const p = await tree.path(index!);
    return { leafIndex: p.leafIndex, leaf: String(p.leaf), root: String(p.root), pathElements: p.pathElements.map(String), pathIndices: p.pathIndices };
  }
  const timings: { kind: string; ms: number; proofBytes: number }[] = [];
  const inputs: PhoneNote[] = [];
  for (const amount of [4_000_000n, 3_000_000n]) {
    const made = await appEngine.makeNote(amount, USDC), started = Date.now();
    const proof = await appEngine.proveShield(made, amount, USDC, 'pq');
    timings.push({ kind: 'shield', ms: Date.now() - started, proofBytes: size(proof.proofBytes) });
    await tx(`shield ${amount}`, owner, encodeFunctionData({ abi: vaultAbi, functionName: 'shieldBound', args: [USDC, amount, made.commitment, proof.proofBytes] }), VAULT);
    await insert(made.commitment); await rootMatches();
    inputs.push(keepNote({ ...made, amountWei: String(amount), asset: USDC }, net, `local-input-${inputs.length}`, owner, Date.now()));
  }
  const engine: SpendEngine = {
    ...appEngine,
    proveSend: async (pool, kind, note, opts = {}) => {
      const started = Date.now();
      const out = await ask({ op: 'proveSend', ...pool, kind, note, path: await pathOf(note.commitment),
        ...opts, amountPayWei: opts.amountPayWei?.toString(), files: CIRCUITS.transfer, pq: PQ_CIRCUITS });
      timings.push({ kind: 'transfer', ms: Date.now() - started, proofBytes: size(out.relay.proof) }); return out;
    },
    proveCashOut: async (pool, note, to, extra = {}) => {
      const started = Date.now();
      const out = await ask({ op: 'proveCashOut', ...pool, note, to, ...extra, path: await pathOf(note.commitment), files: CIRCUITS.unshield, pq: PQ_CIRCUITS });
      timings.push({ kind: 'unshield', ms: Date.now() - started, proofBytes: size(out.relay.proof) }); return out;
    },
  };
  await transferCode;
  const recipient = await generateReceiveKey({ postQuantum: true });
  const spent = async (_net: MoneyNetwork, notes: PhoneNote[]) => new Set((await Promise.all(notes.map(async n =>
    await client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'spent', args: [n.nullifier as Hex] }) ? n.id : null))).filter((x): x is string => !!x));
  const {requestPayment,reviewPayment,deviceRelay}=await import('../src/money/device/payment');
  const {activity,eventId}=await import('../src/money/device/activity');
  const {publishBalance,readBalance}=await import('../src/money/device/balance');
  const {chainId,pool,usdc}=await import('../src/money/device/approval');
  const onWeb=activity(devices.web), onPhone=activity(devices.phone);
  const deposits=inputs.map(n=>({id:eventId('deposit',n.commitment),chainId,pool,asset:usdc,at:n.createdAt,
    units:n.amountWei,kind:'deposit' as const,status:'confirmed' as const}));
  await onWeb.sync(deposits);
  assert.deepEqual((await onPhone.sync([])).map(e=>e.id).sort(),deposits.map(e=>e.id).sort());
  const passkeyFixture = new Uint8Array(randomBytes(32));
  const local = memoryStore(), recovery = keysFromSecret(passkeyFixture);
  const notes = createNoteStore(owner, local.keys, local.blobs);
  let remote = { c: sealBackup(recovery, { v: 1, savedAt: Date.now(), notes: [], receive:{current:devices.identity} }), n: 0, t: Date.now() };
  const backup = { get: async () => remote, put: async (b: { c: string; n: number }) => {
    remote = { c: b.c, n: b.n, t: Date.now() }; return { status: 200, data: { n: b.n, t: remote.t } };
  } };
  await addNotesToBackup(recovery, inputs, backup);
  let transfers = 0, memos = 0, unshields = 0, loseTransferReply = true, loseMemoReply = true;
  async function executeBody(body: RelayBody) {
    assert.equal(body.chainId, 84532); assert.equal(body.pool?.toLowerCase(), VAULT.toLowerCase());
    const call = relayCallData(body), staged = stagePlan(84532, VAULT, call, { stage });
    assert.ok(staged, 'Expected a real oversized PQ spend proof');
    await writeStagedParts(async q => (await tx('stage proof bytes', owner, q.data, q.to)).transactionHash, client, staged);
    const receipt = await tx(body.action, owner, staged.forward, stage);
    if (body.action === 'transfer') {
      transfers++; for (const c of body.commitments) await insert(c); await rootMatches();
    } else unshields++;
    return { hash: receipt.transactionHash };
  }
  // The device simulates the same calldata before submission. Let the local
  // fork load public code for the proof parts during that read, without
  // writing anything. writeStagedParts still rechecks every part on send.
  function deviceRpc(method: string, params: unknown[] = []) {
    const q = params?.[0] as { to?: string; data?: Hex } | undefined;
    if (method === 'eth_call' && q?.to?.toLowerCase() === VAULT.toLowerCase()
      && typeof q.data === 'string' && q.data.length > 100_000 && q.data.length < 600_000) {
      const data = q.data;
      void Promise.resolve().then(async () => {
        const plan = stagePlan(84532, VAULT, data, { stage });
        if (plan && plan.addresses.length <= 8)
          await Promise.all(plan.addresses.map(address => client.getCode({ address })));
      }).catch(() => undefined);
    }
    return raw(method, params);
  }
  const deps: SpendDeps = { store: notes, keys: recovery, backup, client: client as PublicClient, engine,
    relay: { post: async body => {
      assert.equal(body.chainId, 84532);
      if (body.action === 'transfer') {
        const reply = await executeBody(body as RelayBody);
        if (loseTransferReply) { loseTransferReply = false; throw Error('Injected lost transfer reply'); }
        return reply;
      }
      if (body.action !== 'memo') throw Error('Unexpected payment relay action');
      const receipt = await tx('encrypted payment memo', owner, encodeFunctionData({ abi: memoAbi, functionName: 'postMemo', args: [body.paymentCommitment as Hex, body.memo as Hex] }), MEMO);
      memos++;
      if (loseMemoReply) { loseMemoReply = false; throw Error('Injected lost memo reply'); }
      return { hash: receipt.transactionHash };
    } },
  };
  if (process.argv.includes('--browser')) {
    loseTransferReply = false;
    loseMemoReply = false;
    const {browserPeer} = await import('./web-peer-test.mts');
    const {paymentReview} = await import('../src/money/device/lab/draft');
    const {channel} = await import('../src/money/device/channel');
    const {nativePayments} = await import('../src/money/device/nativePayments');
    const {readMirror} = await import('../src/money/device/mirror');
    const reader = { net, client: client as PublicClient, openNote: appEngine.openNote };
    const peer=await browserPeer({root,dir:build,devices,raw,net,inputs,deposits});
    try {
      const device=await channel({grant:peer.grant,secret:devices.phoneKey,server:peer.server,role:'device',
        active:()=>true,expected:devices.web.pair});
      const feed=activity(device);
      const first=await feed.sync([]);
      assert.equal(first.filter(r=>r.kind==='deposit').length,2);
      assert.ok(first.some(r=>r.status==='saved'));
      assert.ok(!JSON.stringify(first).includes('fixture-never-forward'));
      const wallet=nativePayments(device,{...reader,...memoryStore(),engine,relay:deps.relay!,
        confirm:async r=>r.recipient===recipient.tag && r.units===(transfers===2?'123456':'100000')});
      assert.equal((await wallet.send(recipient.tag,'100000')).paidWei,'100000');
      await peer.reopen('6900000',1);
      const updated=await feed.sync(await wallet.localEvents());
      assert.equal(updated.filter(e=>e.kind==='link').length,1);
      assert.ok(updated.some(e=>e.status==='used'));
      assert.equal((await wallet.send(recipient.tag,'100000')).paidWei,'100000');
      await peer.verify('6800000',2);
      assert.equal((await readMirror(device,reader)).units,'6800000');
      await peer.reopen('6800000',2);
      await peer.verify('6800000',2);
      assert.equal(transfers,2);
      assert.equal(memos,2);
      // Last payment while the browser is locked. Never reopen the
      // session. Purge its active mirror and restart the store after expiry.
      const draft=paymentReview(recipient.tag,'0.123456',(await readMirror(device,reader)).units);
      assert.equal((await wallet.send(draft.recipient,draft.units)).paidWei,'123456');
      assert.equal(transfers,3);
      assert.equal(memos,3);
      device.close();
      await peer.expire();
      await peer.recover('6676544');
      console.log('PASS offline change recovered after expiry, live mirror deletion and storage restart');
      console.log('PASS browser offline payment, browser restart, link used, automatic change and history, lock, unchanged source');
    }finally{await peer.close()}
  } else if (process.argv.includes('--device') || process.argv.includes('--browser-device')) {
    loseTransferReply = false;
    loseMemoReply = false;
    const {serveDevice} = await import('./device-host.mts');
    await serveDevice({devices,webRoot:process.argv.includes('--browser-device')?root:undefined,reader:{net,client:client as PublicClient,openNote:appEngine.openNote},
      inputs,deposits,recipient:recipient.tag,relay:deps.relay!,path:pathOf,raw:deviceRpc,
      unlock:async()=>passkeyFixture.slice(),fetchBackup:async id=>id===recovery.id?remote:null});
  } else if (process.argv.includes('--native')) {
    const { channel, linkMessage } = await import('../src/money/device/channel');
    const { publicPart } = await import('../src/lib/phoneProtocol');
    const { selection, fundMirror, readMirror, watchMirror } = await import('../src/money/device/mirror');
    const { nativePayments } = await import('../src/money/device/nativePayments');
    const { executeSend } = await import('../src/money/spend');
    const reader = { net, client: client as PublicClient, openNote: appEngine.openNote };
    const browserKey = randomBytes(32), mobileKey = randomBytes(32);
    const pair = { ...devices.web.pair, device: publicPart(mobileKey), browser: publicPart(browserKey), native: selection(inputs) };
    const grant = { pair, signature: await devices.sign(linkMessage(pair)) };
    const session = { grant, server: devices.server, active: () => true, expected: pair };
    const browser = () => channel({ ...session, role: 'browser', secret: browserKey });
    const phone = () => channel({ ...session, role: 'device', secret: mobileKey });
    const web = await browser();
    await assert.rejects(readMirror(web,reader),/Awaiting device funding/);
    await assert.rejects(fundMirror(web,reader,[inputs[0].commitment],async()=>passkeyFixture.slice(),async()=>remote),/Selected notes changed/);
    const source = remote.c;
    let unlocks = 0;
    await fundMirror(web, reader, inputs.map(n => n.commitment), async () => {
      unlocks++;
      return passkeyFixture.slice();
    }, async id => id === recovery.id ? remote : null);
    await activity(web).sync(deposits);
    web.close();
    assert.equal(Array.from(devices.db.values()).some(r=>inputs.some(n=>r.c.includes(n.secret))),false);
    const localPhone = memoryStore();
    let unlocked = false;
    let device = await phone();
    let prompts = 0;
    const create = () => nativePayments(device, {
      ...reader, engine, relay: deps.relay!, ...localPhone,
      confirm: async r => { prompts++; return unlocked && r.recipient === recipient.tag; },
    });
    let wallet = create();
    await assert.rejects(readMirror(device,{...reader,net:{...net,chainId:8453}}), /Wrong native test vault/);
    await assert.rejects(readMirror(device,{...reader,net:{...net,pool:USDC}}), /Wrong native test vault/);
    await assert.rejects(readMirror(device,{...reader,openNote:async()=>({commitment:toHex(0n,{size:32}),nullifier:toHex(0n,{size:32})})}),/does not match/);
    assert.equal((await readMirror(device, reader)).units, '7000000');
    const draft = wallet.prepare(recipient.tag, '100000');
    const until = Date.now() + 30000;
    while (!timings.some(t => t.kind === 'transfer') && Date.now() < until) await new Promise(r => setTimeout(r, 20));
    assert.ok(timings.some(t => t.kind === 'transfer'));
    assert.equal(prompts, 0, 'review did not prompt or submit');
    assert.equal(transfers, 0);
    assert.equal((await wallet.pending()).length, 0);
    draft.cancel();
    await assert.rejects(draft.confirm(), /Review/);
    await assert.rejects(wallet.send(recipient.tag, '6000000'), /cancelled/);
    assert.equal(transfers, 0);
    assert.equal((await wallet.pending()).length, 0);
    unlocked = true;
    const split = wallet.prepare(recipient.tag, '6000000');
    await assert.rejects(split.confirm(), /Injected lost transfer reply/);
    await assert.rejects(split.confirm(), /Review/);
    assert.equal(prompts, 2);
    assert.equal(transfers, 1);
    device.close();
    device = await phone();
    wallet = create();
    await assert.rejects(wallet.send(recipient.tag,'250000'),/saved payment/);
    const pending = await wallet.pending();
    assert.equal(pending.length, 1);
    const recovered = await wallet.resume(pending[0].id);
    assert.equal(recovered.paidWei, '6000000');
    assert.equal(recovered.memosPending, 1);
    assert.equal((await wallet.resume(pending[0].id)).memosPending, 0);
    assert.equal((await readMirror(device, reader)).units, '1000000');
    assert.equal(transfers, 2);
    assert.equal(memos, 2);
    device.close();
    device = await phone();
    wallet = create();
    const again = await wallet.send(recipient.tag, '250000');
    assert.equal(again.paidWei, '250000');
    assert.equal(again.memosPending, 0);
    assert.equal((await wallet.pending()).length, 0);
    assert.equal(transfers, 3);
    assert.equal(memos, 3);
    assert.equal(unlocks, 1);
    console.log('ok native split + single payment with browser closed, cancelled prompt, restart, lost transfer and memo replies');
    const returned = await browser();
    const reopened = await readMirror(returned, reader);
    assert.equal(reopened.units, '750000');
    const webJournal = activity(returned);
    const merged = await webJournal.sync([]);
    assert.equal(merged.filter(x => x.kind === 'send' && x.status === 'confirmed').length, 2);
    const back = await planPrivateSend({notes:reopened.notes,net,token:net.stables[0],amountWei:100000n,
      to:recipient.tag,owner,engine,client:reader.client,spent});
    assert.ok(!isMultiSend(back));
    const result = await returned.withMirror((keys, backup) => executeSend(back, {...deps, keys, backup}));
    await webJournal.sync([{id:eventId('send',result.hash),chainId,pool,asset:usdc,at:Date.now(),
      units:'100000',kind:'send',status:'confirmed'}]);
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { stop(); reject(Error('No automatic update')); }, 20000);
      const stop = watchMirror(device,reader,wallet.localEvents,snapshot=>{
        clearTimeout(timeout); stop();
        if(snapshot.units==='650000' && snapshot.events.length===5) resolve();
        else reject(Error('Wrong two-way balance or history'));
      },()=>{clearTimeout(timeout);stop();reject(Error('Refresh failed'));});
    });
    assert.equal((await readMirror(returned,reader)).units,'650000');
    assert.equal(transfers,4);
    assert.equal(memos,4);
    assert.equal(remote.c,source);
    const logs=await client.getLogs({address:MEMO,event:memoAbi[1],fromBlock:BLOCK+1n,toBlock:'latest',strict:true});
    assert.equal(logs.length,4);
    let delivered=0n;
    for(const log of logs){
      const sealed=new TextDecoder().decode(Buffer.from(log.args.memo.slice(2),'hex'));
      const received=decodeNotePackage(await openSealedTicket(sealed,recipient));
      assert.ok(received);
      const note=await appEngine.openNote(received.secret,BigInt(received.amountWei),received.asset);
      assert.equal(note.commitment.toLowerCase(),log.args.paymentCommitment.toLowerCase());
      assert.equal(await client.readContract({address:VAULT,abi:vaultAbi,functionName:'commitmentSeen',args:[note.commitment]}),true);
      delivered+=BigInt(received.amountWei);
    }
    assert.equal(delivered,6350000n);
    device.close(); returned.close();
    console.log('ok native two-way reconciliation, 4 recipient memos, 6.35 delivered + 0.65 remaining, original backup unchanged');
  } else {
  const requested=await requestPayment(devices.phone,recipient.tag,'6000000');
  const plan = await planPrivateSend({ notes: inputs, net, token: net.stables[0], amountWei: 6_000_000n,
    to: recipient.tag, owner, engine, client: client as PublicClient, spent, payNote: 'Local fork recovery test' });
  assert.ok(isMultiSend(plan)); assert.equal(plan.parts.length, 2); assert.ok(plan.dryRun.ok, plan.dryRun.detail ?? 'dry run failed');
  console.log('ok real 4 + 3 -> 6 + 1 payment proofs and contract dry runs');

  let journal = createPaymentRunStore(owner, local.keys, local.blobs);
  await reviewPayment(devices.web,requested.id,{
    usePasskey:async()=>passkeyFixture.slice(), fetch:async id=>id===recovery.id?remote:null,
    prepare:async (r,opened)=>{assert.equal(r.recipient,recipient.tag);assert.equal(opened.length,2);return plan;},
    sign:devices.sign,preserve:async()=>{await savePayment(plan,journal,deps);},
  });
  const underlying=deps.relay!;
  const approve=async()=>deviceRelay(devices.phone,requested.request,async r=>r.units==='6000000'&&r.recipient===recipient.tag,underlying);
  deps.relay=await approve();
  console.log('ok test-only browser approval, wallet match and device-bound relay');
  await assert.rejects(resumeSavedPayment(journal, plan.runId, deps, () => owner), /Injected lost transfer reply/);
  assert.equal(transfers, 1);
  // A fresh device session sees the spent reservation even after a lost response.
  deps.relay=await approve();
  await assert.rejects(deps.relay.post(plan.parts[0].proof.relay));
  assert.equal(transfers,1);
  journal = createPaymentRunStore(owner, local.keys, local.blobs);
  deps.store = createNoteStore(owner, local.keys, local.blobs);
  assert.equal((await journal.list())[0].parts[0].state, 'uncertain');
  const resumed = await resumeSavedPayment(journal, plan.runId, deps, () => owner);
  assert.equal(resumed.paidWei, '6000000'); assert.equal(resumed.landed, 2); assert.equal(resumed.memosPending, 1);
  assert.equal(transfers, 2); assert.equal(memos, 2);
  journal = createPaymentRunStore(owner, local.keys, local.blobs);
  const complete = await resumeSavedPayment(journal, plan.runId, deps, () => owner);
  assert.equal(complete.memosPending, 0);
  await resumeSavedPayment(journal, plan.runId, deps, () => owner);
  assert.equal(transfers, 2); assert.equal(memos, 2);
  const activityEntry={id:eventId('send',requested.id),chainId,pool,asset:usdc,at:Date.now(),units:complete.paidWei,kind:'send' as const,status:'confirmed' as const};
  await onPhone.sync([activityEntry]);
  assert.deepEqual(await onWeb.sync(deposits),await onPhone.sync([]));
  assert.equal((await onWeb.sync([])).length,3);
  console.log('ok encrypted deposits to phone and confirmed payment back to browser');
  const history = sentMoves(await deps.store.list(), {});
  assert.equal(history.length, 1); assert.equal(history[0].parts?.complete, true);
  console.log('ok lost transfer and memo replies recovered from contract state/logs; exactly two transfers and two memos');

  const logs = await client.getLogs({ address: MEMO, event: memoAbi[1], fromBlock: BLOCK + 1n, toBlock: 'latest', strict: true });
  assert.equal(logs.length, 2);
  const received: PhoneNote[] = [];
  for (const log of logs) {
    const sealed = new TextDecoder().decode(Buffer.from(log.args.memo.slice(2), 'hex'));
    const opened = decodeNotePackage(await openSealedTicket(sealed, recipient));
    assert.ok(opened); assert.equal(opened.commitment.toLowerCase(), log.args.paymentCommitment.toLowerCase());
    assert.equal(opened.chainId, 84532); assert.equal(opened.pool.toLowerCase(), VAULT.toLowerCase());
    assert.equal(opened.asset.toLowerCase(), USDC.toLowerCase());
    const made = await appEngine.openNote(opened.secret, BigInt(opened.amountWei), opened.asset);
    assert.equal(made.commitment.toLowerCase(), opened.commitment.toLowerCase());
    received.push(keepNote({ ...made, secret: opened.secret as Hex, amountWei: opened.amountWei, asset: opened.asset as Address }, net, `imp-${received.length}`, receiver, Date.now(), { part: opened.part }));
  }
  assert.equal(received.reduce((s, n) => s + BigInt(n.amountWei), 0n), 6_000_000n);
  const incoming = movesFromNotes(received, {});
  assert.equal(incoming.length, 1); assert.equal(incoming[0].parts?.complete, true);
  const changes = (await deps.store.list()).filter(n => n.id.startsWith('chg-') && BigInt(n.amountWei) > 0n);
  assert.equal(changes.reduce((s, n) => s + BigInt(n.amountWei), 0n), 1_000_000n);
  const restoredLocal = memoryStore(), restored = createNoteStore(owner, restoredLocal.keys, restoredLocal.blobs);
  const payload = openBackup(recovery, remote.c);
  // Backup is append-only; reconcile recovered originals against actual chain state.
  const restoredNotes = payload.notes as PhoneNote[];
  const spentRestored = await spent(net, restoredNotes);
  await restored.add(restoredNotes.filter(n => BigInt(n.amountWei) > 0n && !spentRestored.has(n.id)));
  assert.deepEqual((await restored.list()).map(n => n.commitment).sort(), changes.map(n => n.commitment).sort());
  const block=await client.getBlock({blockTag:'latest'});
  const walletNotes=await restored.list();
  const snapshot={chainId,pool,asset:usdc,units:walletNotes.reduce((s,n)=>s+BigInt(n.amountWei),0n).toString(),
    block:Number(block.number),hash:block.hash,observed:Date.now()};
  await publishBalance(devices.web,snapshot);
  assert.equal((await readBalance(devices.phone))?.snapshot.units,'1000000');
  console.log('ok reconciled 1 test USDC balance synced after confirmation');
  console.log('ok recipient decrypt/grouping (6 USDC), payer change (1 USDC), encrypted backup restore/reconciliation');

  // A recipient first moves each incoming note to one only they know, using
  // the actual phone adapter and a separate encrypted store/backup identity.
  const receiverLocal = memoryStore(), receiverRecovery = keysFromSecret(new Uint8Array(randomBytes(32)));
  const receiverStore = createNoteStore(receiver, receiverLocal.keys, receiverLocal.blobs);
  let receiverRemote = { c: sealBackup(receiverRecovery, { v: 1, savedAt: Date.now(), notes: [] }), n: 0, t: Date.now() };
  const receiverBackup = { get: async () => receiverRemote, put: async (b: { c: string; n: number }) => {
    receiverRemote = { c: b.c, n: b.n, t: Date.now() }; return { status: 200, data: { n: b.n, t: receiverRemote.t } };
  } };
  const receiverDeps: SpendDeps = { store: receiverStore, keys: receiverRecovery, backup: receiverBackup, engine, client: client as PublicClient,
    relay: { post: async body => { assert.equal(body.action, 'transfer'); return executeBody(body as RelayBody); } } };
  await receiverStore.add(received);
  for (const receivedNote of received) {
    const secure = await planSecure({ received: receivedNote, net, owner: receiver, engine, client: client as PublicClient });
    await executeSecure(secure, receiverDeps);
  }
  const secured = (await receiverStore.list()).filter(n => n.id.startsWith('swp-'));
  assert.equal(secured.length, 2); assert.ok(secured.every(n => !n.sweepPending));
  assert.equal(secured.reduce((s, n) => s + BigInt(n.amountWei), 0n), 6_000_000n);
  assert.deepEqual(openBackup(receiverRecovery, receiverRemote.c).notes.map(n => n.commitment).sort(), secured.map(n => n.commitment).sort());
  assert.throws(() => openBackup(recovery, receiverRemote.c));
  assert.equal(transfers, 4); // Two payment parts, then two recipient secure moves.
  console.log('ok recipient secures both notes using real phone adapter, with a separate encrypted backup');

  const beforeDeposited = await client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'deposited', args: [USDC] });
  const beforeFees = await client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'feesOwed', args: [USDC] });
  let expectedFees = 0n, expectedPayer = 0n, expectedRecipient = 0n;
  for (const note of [...secured, ...changes]) {
    const to = secured.includes(note) ? receiver : owner;
    const cash = await planCashOut({ notes: [note], net, token: net.stables[0], amountWei: BigInt(note.amountWei), to, owner: to, engine, client: client as PublicClient, spent });
    assert.ok(cash.dryRun.ok, cash.dryRun.detail ?? 'cash-out dry run failed'); assert.ok(cash.unshield);
    // Calls real cash-out proof + relay encoding; production screening/UI are
    // deliberately outside this harness. No executeCashOut or screening mock.
    await executeBody(cash.unshield.relay);
    expectedFees += cash.fee.fee;
    if (to === receiver) expectedRecipient += cash.fee.receives; else expectedPayer += cash.fee.receives;
  }
  assert.equal(await client.readContract({ address: USDC, abi: tokenAbi, functionName: 'balanceOf', args: [receiver] }), expectedRecipient);
  assert.equal(await client.readContract({ address: USDC, abi: tokenAbi, functionName: 'balanceOf', args: [owner] }), expectedPayer);
  assert.equal(beforeDeposited, 7_000_000n);
  assert.equal(await client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'deposited', args: [USDC] }), 0n);
  assert.equal(await client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'feesOwed', args: [USDC] }) - beforeFees, expectedFees);
  assert.equal(await client.readContract({ address: USDC, abi: tokenAbi, functionName: 'balanceOf', args: [VAULT] }), beforeFees + expectedFees);
  assert.equal(unshields, 3);
  assert.equal((await spent(net, [...inputs, ...received, ...secured, ...changes])).size, 7);
  report.result = 'PASS'; report.paymentTransfers = 2; report.recipientSecureTransfers = 2; report.memos = memos; report.cashOuts = unshields;
  report.recipientNetWei = String(expectedRecipient); report.payerNetWei = String(expectedPayer); report.feesWei = String(expectedFees);
  report.timings = timings; report.maxRssKiB = process.resourceUsage().maxRSS; report.transactions = transactions;
  console.log(JSON.stringify(report, null, 2));
  }
} catch (e) {
  // Never dump an assertion's actual note/key values or a giant RPC request.
  const err = e as { shortMessage?: string; message?: string };
  console.error(`FAIL: ${(err.shortMessage ?? err.message ?? 'Unknown failure').slice(0, 800)}`);
  process.exitCode = 1;
} finally {
  fork.kill(); rmSync(build, { recursive: true, force: true });
}
