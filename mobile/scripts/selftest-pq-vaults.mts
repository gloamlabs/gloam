/**
 * The post-quantum move on the phone (src/money/config, src/money/pq).
 *
 * On 9 December 2026 every EVM mainnet moved to a new vault that checks
 * post-quantum proofs. Notes from before stay in the old vault, spent there with
 * Groth16 or moved on gloam.trade. The phone makes Groth16 proofs only, so:
 *
 *  - the vaults the phone lists match the SDK on main (PQ_VAULTS, the old vaults
 *    in AGENTS.md), and gloam.trade's leaf lists name the same vault and block
 *  - live, read only: both vaults, the move router and GloamProofStage have code
 *    on every network; both vaults answer commitmentSeen and their fee. (Some
 *    swap routers are listed before they deploy: CREATE2 addresses, refused as a
 *    cash-out target from the start, as the SDK on main does.)
 *  - a note's vault is found from its pool (new, old, or neither); balances and
 *    what there is to spend list both vaults, each apart
 *  - everything that needs a post-quantum proof refuses before reading or proving
 *    anything, with words that send people to gloam.trade; what the old vault
 *    still takes (a cash out, a claim link made there, securing a payment there)
 *    is not refused
 *  - no cash out to a Gloam contract (both vaults, the routers, GloamProofStage)
 *
 * Read only: eth_call and eth_getCode, and GETs of gloam.trade's leaf lists.
 * Run: npx tsx scripts/selftest-pq-vaults.mts
 */
import './stub-images.mts';
import { execFileSync } from 'node:child_process';
import { createPublicClient, fallback, http, type Address, type PublicClient } from 'viem';

import {
  MONEY_NETWORKS,
  PROOF_STAGE,
  allVaults,
  gloamContractsOn,
  inOldVault,
  moneyNetwork,
  networkOfNote,
  newVaultNetwork,
  oldVaultNetwork,
  provesOnPhone,
  type MoneyNetwork,
} from '../src/money/config';
import { readHoldings } from '../src/money/balance';
import { DEPOSITS_ON_PHONE, depositTokens, planDeposit } from '../src/money/deposit';
import { NAME_CLAIMS_OPEN, planNameClaim, quoteName } from '../src/money/nameClaim';
import { OnTheWeb, PQ_COPY, SpendRefused, WEB_APP_URL, onTheWeb } from '../src/money/pq';
import {
  CASH_OUT_TO_ROUTER,
  CASH_OUT_TO_STAGE,
  CASH_OUT_TO_VAULT,
  gloamContractProblem,
  planCashOut,
  planClaim,
  planCrossChainCashOut,
  planLink,
  planSecure,
  planSend,
  planTakeBack,
  poolOf,
  potsOf,
  readClaimLink,
  readFeeBps,
  retireNote,
  type ClaimInfo,
  type SpendEngine,
} from '../src/money/spend';
import { SWAPS_ON_PHONE, planSwap, quoteSwapOf, swapTokensOn } from '../src/money/swap';
import type { PhoneNote } from '../src/money/vault/seal';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};
const lower = (a: string) => a.toLowerCase();

// ---------------------------------------------------------------- 1. the table
/** PQ_VAULTS on main (packages/sdk/src/pq.ts), the six EVM mainnets the phone runs. */
const PQ: Record<number, { pool: string; deployBlock: bigint; router: string }> = {
  4663: { pool: '0xc62c2485f9cd4485f506be5f8a897645e7cf387e', deployBlock: 133321069n, router: '0xd484ecdc10d972684cdace683f5312daebaa7b8d' },
  4217: { pool: '0x9d32c9412d7766d303f33f8188b786d0ab2d1a09', deployBlock: 52937341n, router: '0xf74f82aaabef64bef8b528eeaff32d88195c76a1' },
  8453: { pool: '0xecba273cbece6b3b26d8f5c95c52a9685fab45c6', deployBlock: 67978015n, router: '0x1600413156a35989233cdfd22a5cf31444f3ad46' },
  1: { pool: '0x0754b84232f18f6718cf4b7fc6463863a7dae51d', deployBlock: 26589843n, router: '0xbb7ff785e5250b8df98d26ec6d6de687eb8bc2e3' },
  99901: { pool: '0x10c4b04c78c9d4713877f36f0ded13ac61f487e1', deployBlock: 20559329n, router: '0xf693e718f0a5608b435a1de9f9935b728cdf7611' },
  56: { pool: '0x0fc0f7748907300c7f518ae6d5da4d501b5888a2', deployBlock: 138264905n, router: '0xd1ac09f16c4a09c6048f4d9cee1322880a868507' },
};
/** The old vaults and their deploy blocks (AGENTS.md). */
const OLD: Record<number, { pool: string; deployBlock: bigint }> = {
  4663: { pool: '0x39e28cde55cab798874746ac52cb4b5cc99a0194', deployBlock: 94194599n },
  4217: { pool: '0x39e28cde55cab798874746ac52cb4b5cc99a0194', deployBlock: 45172561n },
  8453: { pool: '0x39e28cde55cab798874746ac52cb4b5cc99a0194', deployBlock: 53109632n },
  1: { pool: '0x39e28cde55cab798874746ac52cb4b5cc99a0194', deployBlock: 26276183n },
  99901: { pool: '0x89d3042390204f57b8b4f8949d3c2203e4002164', deployBlock: 3248495n },
  56: { pool: '0x89d3042390204f57b8b4f8949d3c2203e4002164', deployBlock: 134431196n },
};

// The table above against main itself, when this checkout can read it.
let mainSrc: string | null = null;
try {
  mainSrc = execFileSync('git', ['show', 'origin/main:packages/sdk/src/pq.ts'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
} catch {
  console.log('origin/main is not readable here: the table is checked as written');
}
if (mainSrc) {
  for (const [id, v] of Object.entries(PQ)) {
    const row = mainSrc.match(new RegExp(`\\n\\s*${id}: \\{ pool: "(0x[0-9a-fA-F]{40})", deployBlock: (\\d+), router: "(0x[0-9a-fA-F]{40})" \\}`));
    ok(row && lower(row[1]) === v.pool && BigInt(row[2]) === v.deployBlock && lower(row[3]) === v.router, `PQ_VAULTS[${id}] on main is the table here`);
  }
}

ok(MONEY_NETWORKS.length === 6 && MONEY_NETWORKS.every((n) => PQ[n.chainId]), 'the six mainnets, each with a new vault');
for (const net of MONEY_NETWORKS) {
  const want = PQ[net.chainId];
  ok(lower(net.pool) === want.pool && net.deployBlock === want.deployBlock && lower(net.moveRouter ?? '') === want.router, `${net.name}: the new vault, its block and its move router`);
  ok(net.vault === 'new' && net.proofSystem === 'pq' && !provesOnPhone(net), `${net.name}: the new vault checks post-quantum proofs`);
  ok(net.legacy && lower(net.legacy.pool) === OLD[net.chainId].pool && net.legacy.deployBlock === OLD[net.chainId].deployBlock, `${net.name}: the old vault and its block`);
  ok(/^[a-z]+-mainnet$/.test(net.key), `${net.name}: its gloam.trade key (${net.key})`);
  const old = oldVaultNetwork(net)!;
  ok(old.vault === 'old' && old.proofSystem === 'groth16' && provesOnPhone(old) && lower(old.pool) === OLD[net.chainId].pool && old.deployBlock === OLD[net.chainId].deployBlock && old.legacy === null, `${net.name}: the old vault's view proves on the phone`);
  ok(old.memo?.address === net.memo?.address && old.key === net.key, `${net.name}: one memo board and one key for both vaults`);
  ok(newVaultNetwork(old) === net && moneyNetwork(net.chainId) === net, `${net.name}: back to the new vault from the old view`);
}

// ---------------------------------------------------------------- 2. gloam.trade's leaf lists name the same vaults
for (const net of MONEY_NETWORKS) {
  for (const vault of ['new', 'old'] as const) {
    const view = vault === 'new' ? net : oldVaultNetwork(net)!;
    const url = `https://www.gloam.trade/api/vault-leaves?network=${net.key}${vault === 'old' ? '&vault=old' : ''}`;
    const res = await fetch(url).catch(() => null);
    ok(res?.ok, `${url} answers (${res?.status ?? 'no answer'})`);
    // Only the head of the list is needed: the vault and its first block come first.
    const head = (await res.text()).slice(0, 400);
    const pool = head.match(/"pool":"(0x[0-9a-fA-F]{40})"/)?.[1];
    const block = head.match(/"deployBlock":"(\d+)"/)?.[1];
    ok(pool && lower(pool) === lower(view.pool) && block && BigInt(block) === view.deployBlock, `${net.name} ${vault} vault: the leaf list names ${view.pool} from block ${view.deployBlock} (got ${pool} ${block})`);
  }
}

// ---------------------------------------------------------------- 3. live, read only: code where the table says
const clientOf = (net: MoneyNetwork) => createPublicClient({ transport: fallback(net.rpc.map((u) => http(u))) }) as PublicClient;
const seenAbi = [{ type: 'function', name: 'commitmentSeen', stateMutability: 'view', inputs: [{ name: 'c', type: 'bytes32' }], outputs: [{ type: 'bool' }] }] as const;
await Promise.all(
  MONEY_NETWORKS.map(async (net) => {
    const c = clientOf(net);
    const old = oldVaultNetwork(net)!;
    const all = [net.pool, old.pool, net.moveRouter!, PROOF_STAGE] as Address[];
    const codes = await Promise.all(all.map((a) => c.getCode({ address: a })));
    ok(codes.every((x) => x && x.length > 2), `${net.name}: both vaults, the move router and GloamProofStage have code`);
    ok(codes[0] === codes[1], `${net.name}: the new vault runs the same contract code as the old one (its verifiers differ)`);
    const zero = `0x${'00'.repeat(32)}` as const;
    const [seenNew, seenOld, feeNew, feeOld] = await Promise.all([
      c.readContract({ address: net.pool, abi: seenAbi, functionName: 'commitmentSeen', args: [zero] }),
      c.readContract({ address: old.pool, abi: seenAbi, functionName: 'commitmentSeen', args: [zero] }),
      readFeeBps(c, net.pool),
      readFeeBps(c, old.pool),
    ]);
    ok(seenNew === false && seenOld === false, `${net.name}: both vaults answer commitmentSeen`);
    ok(feeNew >= 0 && feeNew <= 100 && feeOld >= 0 && feeOld <= 100, `${net.name}: both vaults' cash-out fee reads (new ${feeNew}, old ${feeOld} bps)`);
  }),
);

// ---------------------------------------------------------------- 4. a note's vault
const base = moneyNetwork(8453)!;
const baseOld = oldVaultNetwork(base)!;
const bnb = moneyNetwork(56)!;
ok(networkOfNote({ chainId: 8453, pool: base.pool.toUpperCase().replace('0X', '0x') })?.vault === 'new', 'a note in the new vault (any case)');
ok(networkOfNote({ chainId: 8453, pool: baseOld.pool })?.vault === 'old', 'a note in the old vault');
ok(networkOfNote({ chainId: 56, pool: baseOld.pool }) === undefined, "Base's old vault address on BNB Chain is not a vault there");
ok(networkOfNote({ chainId: 56, pool: oldVaultNetwork(bnb)!.pool })?.vault === 'old', "BNB Chain's own old vault");
ok(networkOfNote({ chainId: 8453, pool: '0x2222222222222222222222222222222222222222' }) === undefined, 'any other pool is no vault');
ok(networkOfNote({ chainId: 777, pool: base.pool }) === undefined, 'a chain the app does not run');
ok(inOldVault({ chainId: 8453, pool: baseOld.pool }) && !inOldVault({ chainId: 8453, pool: base.pool }), 'inOldVault');
const views = allVaults(MONEY_NETWORKS);
ok(views.length === 12 && views.slice(0, 6).every((v) => v.vault === 'new') && views.slice(6).every((v) => v.vault === 'old'), 'every vault, the new ones first');

const pr = poolOf(baseOld);
ok(pr.pool === baseOld.pool && pr.fromBlock === '53109632' && pr.leaves?.key === 'base-mainnet' && pr.leaves.vault === 'old' && pr.proofSystem === 'groth16', "the engine reads the old vault's tree from its own leaf list and block");
const prNew = poolOf(base);
ok(prNew.fromBlock === '67978015' && prNew.leaves?.vault === 'new' && prNew.proofSystem === 'pq', 'and the new vault from its own');

// ---------------------------------------------------------------- 5. balances and pots: both vaults, each apart
const usdc = base.stables.find((t) => t.symbol === 'USDC')!;
const tmpl: PhoneNote = { id: 'x', chainId: 8453, pool: base.pool, asset: usdc.address, amountWei: '0', commitment: '0x01', secret: '0x02', createdAt: 0, status: 'open' };
const noteOf = (id: string, pool: string, amt: bigint, extra: Partial<PhoneNote> = {}): PhoneNote => ({ ...tmpl, id, pool, amountWei: amt.toString(), commitment: `0x${id.padStart(4, '0')}`, ...extra });
const notes = [
  noteOf('1700000000000-0xa1', base.pool, 4_000_000n),
  noteOf('1700000000001-0xa2', baseOld.pool, 10_000_000n),
  noteOf('1700000000002-0xa3', baseOld.pool, 2_000_000n),
  noteOf('imp-rx-0xa4', base.pool, 1_000_000n),
  noteOf('1700000000003-0xa5', '0x2222222222222222222222222222222222222222', 99_000_000n),
];
const noneSpent = async () => new Set<string>();
const holdings = await readHoldings(notes, {}, noneSpent);
const hNew = holdings.find((h) => h.chainId === 8453 && h.vault === 'new');
const hOld = holdings.find((h) => h.chainId === 8453 && h.vault === 'old');
ok(holdings.length === 2 && hNew && hOld, `Base USDC is two rows, one per vault (${JSON.stringify(holdings)})`);
ok(Math.abs(hNew!.usd - 5) < 0.01 && hNew!.notes === 2, 'the new vault: 5 USDC in 2 notes');
ok(Math.abs(hOld!.usd - 12) < 0.01 && hOld!.notes === 2 && hOld!.network === 'Base', 'the old vault: 12 USDC, on Base');
ok(!holdings.some((h) => h.usd > 90), 'a note in no vault of ours is not money');
const spentOld = async (net: MoneyNetwork) => new Set(net.vault === 'old' ? ['1700000000001-0xa2'] : []);
ok((await readHoldings(notes, {}, spentOld)).find((h) => h.vault === 'old')!.usd === 2, "each vault is asked about its own notes' spends");

const pots = await potsOf(notes, noneSpent);
const pNew = pots.find((p) => p.net.vault === 'new');
const pOld = pots.find((p) => p.net.vault === 'old');
ok(pots.length === 2 && pNew && pOld, 'two pots, one per vault');
ok(pNew!.totalWei === 4_000_000n && pNew!.waitingWei === 1_000_000n && lower(pNew!.net.pool) === lower(base.pool), 'the new pot: 4 ready, 1 to secure');
ok(pOld!.totalWei === 12_000_000n && pOld!.largestWei === 10_000_000n && lower(pOld!.net.pool) === lower(baseOld.pool) && provesOnPhone(pOld!.net), 'the old pot: 12, the phone can spend it');

// ---------------------------------------------------------------- 6. what goes to gloam.trade, refused before anything is read or proved
let touched = 0;
const trap = <T,>(): T => {
  touched++;
  throw new Error('touched');
};
const engine = new Proxy({} as SpendEngine, { get: () => () => trap() });
const client = new Proxy({} as PublicClient, { get: () => () => trap() });
const owner = '0x1111111111111111111111111111111111111111' as Address;
const tag = 'gloamr1.' + 'a'.repeat(120);
const to = '0x2222222222222222222222222222222222222222';
const web = async (fn: () => Promise<unknown>, copy: string, m: string) => {
  const before = touched;
  const e = await fn().then(
    () => null,
    (x: unknown) => x,
  );
  ok(e instanceof OnTheWeb && onTheWeb(e) && e instanceof SpendRefused && e.message === copy && touched === before, `${m} (got ${e instanceof Error ? e.message : e}, touched ${touched - before})`);
};
const newNotes = notes.filter((n) => n.pool === base.pool);
const oldNotes = notes.filter((n) => n.pool === baseOld.pool);

await web(() => planSend({ notes: newNotes, net: base, token: usdc, amountWei: 1n, to: tag, owner, engine, client, spent: noneSpent }), PQ_COPY.send, 'send from the new vault');
await web(() => planSend({ notes: oldNotes, net: baseOld, token: usdc, amountWei: 1n, to: tag, owner, engine, client, spent: noneSpent }), PQ_COPY.sendOld, 'send from the old vault: move it first');
await web(() => planLink({ notes: newNotes, net: base, token: usdc, amountWei: 1n, owner, engine, client, spent: noneSpent }), PQ_COPY.send, 'a claim link from the new vault');
await web(() => planLink({ notes: oldNotes, net: baseOld, token: usdc, amountWei: 1n, owner, engine, client, spent: noneSpent }), PQ_COPY.sendOld, 'a claim link from the old vault');
await web(() => planCashOut({ notes: newNotes, net: base, token: usdc, amountWei: 1n, to, owner, engine, client, spent: noneSpent }), PQ_COPY.cashOut, 'a cash out from the new vault');
await web(
  () => planCrossChainCashOut({ notes: newNotes, net: base, token: usdc, amountWei: 1n, destination: 'solana', recipient: to, owner, engine, client, spent: noneSpent } as never),
  PQ_COPY.cashOut,
  'a cash out to another chain from the new vault',
);
await web(() => planSecure({ received: notes[3], net: base, owner, engine, client }), PQ_COPY.secure, 'securing a payment in the new vault');
const newClaim = { net: base, token: usdc, amountWei: 1n, received: { ...notes[3], id: 'imp-lnk-0x1' }, state: 'ready', onPhone: false } as ClaimInfo;
await web(() => planClaim(newClaim, owner, engine, client), PQ_COPY.claim, 'claiming a link paid into the new vault');
await web(() => planTakeBack({ note: { ...notes[0], id: 'pay-1', link: 'x' }, net: base, url: 'x', state: 'open' }, owner, engine, client), PQ_COPY.takeBack, 'taking back a link in the new vault');
ok(!(await retireNote(notes[0], base, owner, { engine } as never)) && touched === 0, 'no note in the new vault is moved by the phone');

ok(SWAPS_ON_PHONE === false && (await swapTokensOn(base, engine)).length === 0 && touched === 0, 'no swap coins offered');
await web(() => quoteSwapOf({ net: base, from: usdc, to: usdc, amountWei: 1n }, engine), PQ_COPY.swap, 'a swap quote');
await web(() => planSwap({ notes: newNotes, net: base, from: usdc, to: usdc, amountWei: 1n, quote: {} as never, owner, engine, client } as never), PQ_COPY.swap, 'a swap plan');

ok(NAME_CLAIMS_OPEN === false, 'name claims are paused');
const nameErr = await quoteName('someone', 1, owner, client).then(
  () => null,
  (e: unknown) => e,
);
ok(nameErr instanceof SpendRefused && nameErr.message === PQ_COPY.name && touched === 0, `a name quote says they are paused (${nameErr instanceof Error ? nameErr.message : nameErr})`);
const namePlanErr = await planNameClaim({ notes, quote: {} as never, tag, owner, engine: engine as never, client }).then(
  () => null,
  (e: unknown) => e,
);
ok(namePlanErr instanceof SpendRefused && namePlanErr.message === PQ_COPY.name && touched === 0, 'and a name plan');

ok(DEPOSITS_ON_PHONE === false, 'no deposit from the phone');
for (const net of [base, baseOld]) {
  const e = await planDeposit(net, depositTokens(net)[0], 1n, owner, engine as never, { client }).then(
    () => null,
    (x: unknown) => x,
  );
  ok(e instanceof OnTheWeb && e.message === PQ_COPY.add && touched === 0, `Add on Base's ${net.vault} vault goes to gloam.trade`);
}
ok(WEB_APP_URL === 'https://gloam.trade/app', 'the way there');

// What the old vault still takes is not refused at the gate: it goes on to read and prove.
const goesOn = async (fn: () => Promise<unknown>, m: string) => {
  const before = touched;
  const e = await fn().then(
    () => null,
    (x: unknown) => x,
  );
  ok(!onTheWeb(e) && touched > before, `${m} (got ${e instanceof Error ? e.message : e})`);
};
await goesOn(() => planCashOut({ notes: oldNotes, net: baseOld, token: usdc, amountWei: 1_000_000n, to, owner, engine, client, spent: noneSpent }), 'a cash out from the old vault');
await goesOn(() => planSecure({ received: { ...notes[3], pool: baseOld.pool }, net: baseOld, owner, engine, client }), 'securing a payment in the old vault');
await goesOn(() => planClaim({ ...newClaim, net: baseOld, received: { ...newClaim.received, pool: baseOld.pool }, onPhone: true }, owner, engine, client), 'claiming a link made in the old vault');

// A claim link says which vault it is in.
const linkEngine = (pool: string): SpendEngine =>
  ({
    readClaim: async () => ({ chainId: 8453, pool, asset: usdc.address, amountWei: '1000000', secret: `0x${'11'.repeat(32)}`, commitment: `0x${'22'.repeat(32)}`, nullifier: `0x${'33'.repeat(32)}` }),
  }) as unknown as SpendEngine;
const seenFalse = { readContract: async () => false } as unknown as PublicClient;
const linkNew = await readClaimLink('x', owner, linkEngine(base.pool), seenFalse);
const linkOld = await readClaimLink('x', owner, linkEngine(baseOld.pool), seenFalse);
ok(linkNew.net.vault === 'new' && linkNew.onPhone === false && linkNew.received.pool === base.pool, 'a link into the new vault: claimed on gloam.trade');
ok(linkOld.net.vault === 'old' && linkOld.onPhone === true && linkOld.received.pool === baseOld.pool, 'a link made in the old vault: claimed here, into the old vault');

// ---------------------------------------------------------------- 7. never a cash out to a Gloam contract
for (const net of MONEY_NETWORKS) {
  const old = oldVaultNetwork(net)!;
  const g = gloamContractsOn(old);
  ok(g.vaults.length === 2 && g.vaults.includes(lower(net.pool)) && g.vaults.includes(lower(old.pool)), `${net.name}: both vaults, from either view`);
  for (const view of [net, old]) {
    ok(gloamContractProblem(view, net.pool.toUpperCase().replace('0X', '0x')) === CASH_OUT_TO_VAULT && gloamContractProblem(view, old.pool) === CASH_OUT_TO_VAULT, `${net.name} ${view.vault}: no cash out to a vault`);
    ok(gloamContractProblem(view, PROOF_STAGE) === CASH_OUT_TO_STAGE, `${net.name} ${view.vault}: none to GloamProofStage`);
    ok([net.moveRouter!, ...net.routers].every((r) => gloamContractProblem(view, r) === CASH_OUT_TO_ROUTER), `${net.name} ${view.vault}: none to a router`);
    ok(gloamContractProblem(view, to) === null, `${net.name} ${view.vault}: a wallet is fine`);
  }
}

// ---------------------------------------------------------------- 8. the words
for (const [k, v] of Object.entries(PQ_COPY)) {
  ok(!/[\u2014\u2013]/.test(v), `PQ_COPY.${k}: no dashes`);
  ok(!/audit/i.test(v) && !/quantum-safe|quantum safe|quantum-proof/i.test(v), `PQ_COPY.${k}: no claims`);
}
ok(['add', 'send', 'cashOut', 'claim', 'takeBack', 'swap'].every((k) => /post-quantum/.test(PQ_COPY[k as keyof typeof PQ_COPY]) && /gloam\.trade/.test(PQ_COPY[k as keyof typeof PQ_COPY])), 'each refusal says post-quantum and where to go');

console.log(`selftest-pq-vaults: ${checks} checks passed`);
process.exit(0);
