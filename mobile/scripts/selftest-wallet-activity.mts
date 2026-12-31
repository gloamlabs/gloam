/**
 * walletActivity: rows for a wallet's vault deposits and cash outs, minus what
 * the notes already list. `--live` also reads Base's vault for a recent
 * depositor (public data, read only) and checks the deposit comes back.
 */
import assert from 'node:assert/strict';
import { createPublicClient, http, parseAbiItem, type Hex } from 'viem';

import { MONEY_NETWORKS } from '../src/money/config';
import { scanWalletActivity, walletMoves, type WalletEntry } from '../src/money/walletActivity';

const base = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
const usdc = base.stables.find((t) => t.symbol === 'USDC')!;
const coin = (s: string) => (s === 'USDC' ? ('USDC' as const) : undefined);
const W = '0x00000000000000000000000000000000000000aa' as const;
let checks = 0;
const ok = (c: boolean, m: string) => {
  assert.ok(c, m);
  checks++;
};

const dep: WalletEntry = { kind: 'deposit', chainId: 8453, network: 'Base', pool: base.pool, asset: usdc.address, amountWei: 13_550_000n, commitment: '0xabc' as Hex, at: 3 };
const out: WalletEntry = { kind: 'cashout', chainId: 8453, network: 'Base', pool: base.pool, asset: usdc.address, amountWei: 90_000_000n, nullifier: '0xdef' as Hex, to: W, at: 5 };
const none = { commitments: new Set<string>(), txs: new Set<string>() };

{
  const rows = walletMoves([out, dep], none, {}, coin);
  ok(rows.length === 2, 'both rows');
  const c = rows.find((r) => r.kind === 'cashout')!;
  ok(c.usd === 90 && c.who === 'To 0x0000…00aa' && c.to === W && c.network === 'Base', 'cash out row');
  const d = rows.find((r) => r.kind === 'add')!;
  ok(d.usd === 13.55 && d.who === 'From Base', 'deposit row');
  ok(c.id === 'wa-c-8453-0xdef' && d.id === 'wa-d-8453-0xabc', 'stable ids');
}
{
  ok(walletMoves([dep], { commitments: new Set(['1:0xabc']), txs: new Set() }, {}, coin).length === 1, 'the same commitment held on another network hides no deposit');
  const rows = walletMoves([out, dep], { commitments: new Set([`${dep.chainId}:0xabc`]), txs: new Set() }, {}, coin);
  ok(rows.length === 1 && rows[0]!.kind === 'cashout', 'a deposit the notes hold stays out, a cash out stays in');
  const mine = walletMoves([{ ...out, tx: '0x77' as Hex }, dep], { commitments: new Set(), txs: new Set(['0x77']) }, {}, coin);
  ok(mine.length === 1 && mine[0]!.kind === 'add', "a cash out this phone recorded (same transaction) stays out");
}
{
  ok(walletMoves([dep, { ...dep }], none, {}, coin).length === 1, 'one row per deposit');
  ok(walletMoves([{ ...dep, amountWei: 0n }], none, {}, coin).length === 0, 'nothing for zero');
  ok(walletMoves([{ ...dep, asset: '0x0000000000000000000000000000000000000bad' }], none, {}, coin).length === 0, 'unknown token left out');
}

if (process.argv.includes('--live')) {
  const c = createPublicClient({ transport: http(base.rpc[0]) });
  const head = await c.getBlockNumber();
  const ev = parseAbiItem('event Shielded(bytes32 indexed commitment, address indexed asset, uint256 amount, uint256 leafIndex, address indexed from)');
  let logs: { args: { from?: `0x${string}`; commitment?: Hex } }[] = [];
  for (let to = head, i = 0; i < 20 && !logs.length; i++, to -= 10_000n) {
    logs = (await c.getLogs({ address: base.pool, event: ev, fromBlock: to - 9_999n, toBlock: to })) as typeof logs;
  }
  if (!logs.length) console.log('live: no recent deposit on Base to check against');
  else {
    const who = logs[logs.length - 1]!.args.from!;
    const want = logs[logs.length - 1]!.args.commitment!.toLowerCase();
    const errors: string[] = [];
    const { entries: got, messages } = await scanWalletActivity([who], [base], (n, e) => errors.push(`${n}: ${e instanceof Error ? e.message : e}`));
    ok(Array.isArray(messages), 'board messages come back with the rows');
    ok(errors.length === 0, `Base read without errors ${errors.join('; ')}`);
    ok(got.some((e) => e.kind === 'deposit' && e.commitment === want && e.at > 0 && /^0x[0-9a-f]{64}$/.test(e.tx ?? '')), 'the recent deposit comes back with its time and transaction');
    console.log(`live: ${got.length} entries for one recent depositor on Base`);
  }
  // The whole history from gloam.trade's copy: a depositor from the copy's oldest deposit, older than the chain read's window.
  const res = await fetch(`https://www.gloam.trade/api/vault-history?network=${base.key}`);
  if (!res.ok) console.log(`live: vault copy answered ${res.status}, skipped`);
  else {
    const copy = (await res.json()) as { events: { k: string; f?: string; c: string[]; bn: string }[] };
    const oldest = copy.events.find((e) => e.k === 's' && e.f);
    if (!oldest) console.log('live: no deposit in the copy');
    else {
      const errors: string[] = [];
      const { entries } = await scanWalletActivity([oldest.f!], [base], (n, e) => errors.push(`${n}: ${e instanceof Error ? e.message : e}`));
      ok(errors.length === 0, `copy read without errors ${errors.join('; ')}`);
      const row = entries.find((e) => e.kind === 'deposit' && e.commitment === oldest.c[0]!.toLowerCase());
      ok(row && row.at > 0, 'the oldest deposit in the copy comes back, checked on chain, with its time');
      console.log(`live: oldest copy deposit ${Math.round((Date.now() - row!.at) / 86_400_000)} days back found; ${entries.length} rows for that wallet`);
    }
  }
}
console.log(`wallet-activity self-test: ${checks} checks passed`);
