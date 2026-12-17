/** Offline regression for gasless relayed-spend simulation, through real viem serialization. */
import './stub-images.mts';
import assert from 'node:assert/strict';
import { createPublicClient, custom, type Hex, type PublicClient } from 'viem';
import { baseSepolia } from 'viem/chains';
import { dryRun, relayCallData } from '../src/money/spend';
import type { RelayBody } from '../src/money/prover/types';

globalThis.fetch = async () => { throw Error('Network forbidden'); };
const word = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex;
const pool = '0x0000000000000000000000000000000000000001';
const target = '0x0000000000000000000000000000000000000002';
const common = { chainId: 84532, pool, proof: '0xaabb' as Hex, root: word(1), nullifier: word(2) } as const;
const bodies: RelayBody[] = [
  { ...common, action: 'transfer', commitments: [word(3), word(4)] },
  { ...common, action: 'unshield', asset: target, to: target, amount: '1000000' },
];
let calls = 0, rejection: Error | null = null;
const client = createPublicClient({ chain: baseSepolia, transport: custom({ request: async ({ method, params }) => {
  assert.equal(method, 'eth_call');
  const [call, block] = params as [{ from?: string; to: string; data: Hex; value?: string }, string];
  assert.equal(block, 'latest'); assert.equal(call.to, pool);
  assert.equal(call.from, undefined, 'Never attach the user gas payer to a relayed-spend check');
  assert.equal(call.value, undefined);
  assert.equal(call.data, relayCallData(bodies[calls % 2]));
  calls++;
  if (rejection) throw rejection;
  return '0x';
} }, { retryCount: 0 }) }) as PublicClient;
for (const body of bodies) assert.deepEqual(await dryRun(client, pool, body), { ok: true, detail: null });
rejection = Object.assign(Error('execution reverted: AlreadySpent'), { code: 3 });
const reverted = await dryRun(client, pool, bodies[0]);
assert.equal(reverted.ok, false); assert.ok(reverted.detail);
rejection = Error('RPC unavailable');
const unavailable = await dryRun(client, pool, bodies[1]);
assert.equal(unavailable.ok, false); assert.ok(unavailable.detail);
assert.equal(calls, 4);
console.log('PASS 4 relayed-spend dry-run scenarios: transfer, cash-out, revert and RPC failure');
