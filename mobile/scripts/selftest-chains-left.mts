/**
 * Delete account's look at Solana and Starknet (src/money/chains/left.ts): a
 * balance it couldn't read never counts as empty.
 *
 * 1. No accounts on the phone: nothing left, at once.
 * 2. Accounts not read since the check began, or not all read: still reading.
 * 3. A read that failed since the check began: failed, never empty.
 * 4. Private balances and money waiting at a Solana or Starknet address are listed;
 *    a dollar coin under a cent isn't; any SOL is.
 *
 * Run: npx tsx scripts/selftest-chains-left.mts
 */
import type { ChainAccount } from '../src/money/chains/ChainsProvider';
import { chainsLeft } from '../src/money/chains/left';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};

const since = 1_000;
const acct = (o: Partial<ChainAccount>): ChainAccount => ({ chain: 'solana', id: 'a', address: 'x', source: 'code', balances: {}, readAt: since + 1, error: null, ...o });

ok(chainsLeft({ status: 'idle', accounts: [], known: 0 }, since).kind === 'read', 'no accounts reads as nothing left');
ok(chainsLeft({ status: 'off', accounts: [], known: 0 }, since).kind === 'read', 'off with no accounts reads as nothing left');

ok(chainsLeft({ status: 'idle', accounts: [], known: 1 }, since).kind === 'reading', 'kept but never read');
ok(chainsLeft({ status: 'reading', accounts: [acct({})], known: 1 }, since).kind === 'reading', 'a read still running');
ok(chainsLeft({ status: 'ready', accounts: [acct({ readAt: since - 1 })], known: 1 }, since).kind === 'reading', 'read before the check began');
ok(chainsLeft({ status: 'ready', accounts: [acct({})], known: 2 }, since).kind === 'reading', 'one of two read');

ok(chainsLeft({ status: 'ready', accounts: [acct({ error: 'node down' })], known: 1 }, since).kind === 'failed', 'a failed read is not empty');
ok(chainsLeft({ status: 'reading', accounts: [acct({ error: 'node down' }), acct({ id: 'b', readAt: since - 5 })], known: 2 }, since).kind === 'failed', 'a failure shows before the others finish');
ok(chainsLeft({ status: 'ready', accounts: [acct({ error: 'old', readAt: since - 1 })], known: 1 }, since).kind === 'reading', 'an old failure waits for the new read');

const empty = chainsLeft({ status: 'ready', accounts: [acct({ balances: { sol: 0n, usdc: 0n } })], known: 1 }, since);
ok(empty.kind === 'read' && empty.left.length === 0, 'zero balances: nothing left');

const dust = chainsLeft({ status: 'ready', accounts: [acct({ balances: { usdc: 9_999n } })], known: 1 }, since);
ok(dust.kind === 'read' && dust.left.length === 0, 'under a cent of USDC does not hold it back');

const lamport = chainsLeft({ status: 'ready', accounts: [acct({ balances: { sol: 1n } })], known: 1 }, since);
ok(lamport.kind === 'read' && lamport.left.length === 1 && lamport.left[0].amount === '0.000000001' && lamport.left[0].symbol === 'SOL', 'any SOL holds it back, shown in full');

const sent = chainsLeft({ status: 'ready', accounts: [acct({ balances: { usdc: 0n }, waiting: { usdc: 7_000_000n } })], known: 1 }, since);
ok(sent.kind === 'read' && sent.left.length === 1 && sent.left[0].kind === 'wallet' && sent.left[0].network === 'Solana', 'USDC at a Solana address holds it back');
ok(chainsLeft({ status: 'ready', accounts: [acct({ unlooked: true })], known: 1 }, since).kind === 'failed', 'an address nobody could look at is not empty');

const both = chainsLeft(
  {
    status: 'ready',
    known: 2,
    accounts: [
      acct({ balances: { usdc: 12_500_000n } }),
      acct({ chain: 'starknet', id: 'b', balances: { usdc: 0n }, waiting: { usdc: 3_000_000n } }),
    ],
  },
  since,
);
ok(both.kind === 'read' && both.left.length === 2, 'both accounts listed');
if (both.kind === 'read') {
  ok(both.left[0].kind === 'private' && both.left[0].network === 'Solana' && both.left[0].amount === '12.50', 'private Solana USDC');
  ok(both.left[1].kind === 'wallet' && both.left[1].network === 'Starknet' && both.left[1].amount === '3.00', 'Starknet money waiting at the address');
}

// A payment on Stellar that waits to be accepted would go with the account's keys too.
const comes = chainsLeft({ status: 'ready', accounts: [acct({ chain: 'stellar', balances: { usdc: 0n }, incoming: [{ id: '1', amount: 5n }, { id: '2', amount: 6n }] })], known: 1 }, since);
ok(comes.kind === 'read' && comes.left.length === 1 && comes.left[0].kind === 'arriving' && comes.left[0].network === 'Stellar', 'a payment waiting to be accepted holds it back');
const seven = chainsLeft({ status: 'ready', accounts: [acct({ chain: 'stellar', balances: { usdc: 125_000_000n }, incoming: [] })], known: 1 }, since);
ok(seven.kind === 'read' && seven.left.length === 1 && seven.left[0].amount === '12.50', 'Stellar USDC has seven places');

console.log(`Chains left: ${checks} checks passed.`);
