/**
 * What a planned spend asks the network before it is shown: the tree root its proof was made
 * against, and nothing of the spend itself. Found in review, 1 January 2027: the whole call
 * went to a public node while the change was only in memory. Offline, through real viem.
 *
 * Run from mobile/:  npx tsx scripts/selftest-spend-dry-run.mts
 */
import './stub-images.mts';
import assert from 'node:assert/strict';
import { createPublicClient, custom, encodeFunctionData, type Hex, type PublicClient } from 'viem';
import { baseSepolia } from 'viem/chains';
import { checkSpend, planCashOut, planSecure, planSend, type SpendEngine } from '../src/money/spend';
import { MONEY_NETWORKS } from '../src/money/config';
import type { PhoneNote } from '../src/money/vault/seal';

globalThis.fetch = async () => { throw Error('Network forbidden'); };
const word = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex;
const abi = [{ type: 'function', name: 'isKnownRoot', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'bool' }] }] as const;
const feeBps = encodeFunctionData({ abi: [{ type: 'function', name: 'withdrawFeeBps', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }] as const });

const asked: string[] = [];
let known: boolean | Error = true;
const client = createPublicClient({ chain: baseSepolia, transport: custom({ request: async ({ method, params }) => {
  asked.push(JSON.stringify(params));
  assert.equal(method, 'eth_call');
  const [call] = params as [{ from?: string; to: string; data: Hex }];
  assert.equal(call.from, undefined, 'no wallet is named');
  if (call.data === feeBps) return word(50);
  if (known instanceof Error) throw known;
  return word(known ? 1 : 0);
} }, { retryCount: 0 }) }) as PublicClient;

const pool = '0x0000000000000000000000000000000000000001';
assert.deepEqual(await checkSpend(client, pool, word(7)), { ok: true, detail: null });
assert.ok(asked[0].includes(encodeFunctionData({ abi, functionName: 'isKnownRoot', args: [word(7)] })));
known = false;
const moved = await checkSpend(client, pool, word(7));
assert.ok(!moved.ok && /Try again/.test(moved.detail!));
known = Error('RPC unavailable');
const down = await checkSpend(client, pool, word(7));
assert.ok(!down.ok && /didn't answer/.test(down.detail!));
known = true;

// No plan hands a node the proof, the spend marker or the new notes.
const net = MONEY_NETWORKS.find((n) => n.name === 'Base')!;
const token = net.stables[0];
const PROOF = `0x${'c0de'.repeat(40)}` as Hex;
const secrets = { proof: 'c0dec0de', nullifier: word(0xabc1).slice(2), payment: word(0xabc2).slice(2), change: word(0xabc3).slice(2) };
const made = (c: number, amountWei: string) => ({ secret: word(c + 0x100), commitment: word(c), nullifier: word(c + 0x200), amountWei, asset: token.address });
const engine = {
  proveSend: async (_p: unknown, _k: unknown, n: { amountWei: string }, o: { amountPayWei: bigint } = { amountPayWei: BigInt(n.amountWei) }) => ({
    relay: { action: 'transfer', chainId: net.chainId, proof: PROOF, root: word(7), nullifier: word(0xabc1), commitments: [word(0xabc2), word(0xabc3)] },
    root: word(7), nullifier: word(0xabc1), paymentCommitment: word(0xabc2), payment: made(0xabc2, o.amountPayWei.toString()), change: made(0xabc3, (BigInt(n.amountWei) - o.amountPayWei).toString()),
  }),
  proveCashOut: async (_p: unknown, _n: unknown, to: Hex) => ({
    relay: { action: 'unshield', chainId: net.chainId, proof: PROOF, root: word(7), nullifier: word(0xabc1), asset: token.address, to, amount: '5000000' },
    root: word(7), nullifier: word(0xabc1), fee: { bps: 50, fee: '25000', receives: '4975000' },
  }),
  cashOutCheck: async () => ({ problem: null }),
} as unknown as SpendEngine;
const note = (id: string): PhoneNote => ({ id, chainId: net.chainId, pool: net.pool, asset: token.address, amountWei: '5000000', commitment: word(0xaaa1), secret: word(0xaaa2), nullifier: word(0xabc1), createdAt: 1, status: 'open', source: 'local' });
const owner = '0x1111111111111111111111111111111111111111';
const base = { net, token, owner, engine, client, spent: async () => new Set<string>() } as const;
asked.length = 0;
const plans = [
  await planSend({ ...base, notes: [note('1-0xa')], amountWei: 2_000_000n, to: 'gloamr1.MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEVK8X_q8gUeHruq-BssKWsonXc47smgbnZKsTlx2xhcCxuUooUwd4hsGoGdgRG04r257IBKToZNKS-AGJIYZuhg' }),
  await planCashOut({ ...base, notes: [note('1-0xa')], amountWei: 5_000_000n, to: '0x2222222222222222222222222222222222222222' }),
  await planSecure({ net, received: note('imp-rx-1'), owner, engine, client }),
];
assert.ok(plans.every((p) => p.dryRun.ok));
assert.ok(asked.length >= 3);
for (const [what, text] of Object.entries(secrets)) assert.ok(!asked.join(' ').toLowerCase().includes(text), `a node was shown the ${what}`);
console.log('selftest-spend-dry-run: ok, a plan shows a node only the root');
process.exit(0);
