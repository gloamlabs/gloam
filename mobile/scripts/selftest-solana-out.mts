/**
 * Cashing out a Solana private balance to an address on another network
 * (src/money/chains/solanaOut.ts), and the row it leaves in Activity:
 *
 *  - only USDC and USDT leave this way, to the EVM networks, and the price
 *    service is asked for exactly what the bridge is paid (the cash out less 0.5%)
 *  - an order is refused unless it is for this coin and amount, lands as the coin
 *    picked at the address on the review, comes back to this account, and is fresh
 *  - the one-time address is never the coin, a program, the treasury or the account
 *  - the sheet waits for the price, says why there is none, and says so when the
 *    amount can't go there
 *  - the row says where it lands, about how much, and how it ended, asked once
 *
 * Nothing is sent. Run: npx tsx scripts/selftest-solana-out.mts
 */
import './stub-images.mts';
import assert from 'node:assert/strict';

import type { CrossChainQuote } from '../src/money/crossChain';
import type { ChainMoveRecord } from '../src/money/chains/moves';

const { ORDER_GOOD_MS, SOLANA_OUT_MINTS, askKey, quoteSolanaOut, solanaOutAmountProblem, solanaOutDestinations, solanaOutProblem } = await import('../src/money/chains/solanaOut');
const { CHAIN_ASSETS } = await import('../src/money/chains/assets');
const { SOLANA_TREASURY, solanaCashOutSplit } = await import('../src/money/chains/rules');
const { sendGate } = await import('../src/money/chains/sendForm');
const { crossedTo, isMoveRecord, moveIdOf, recordMove, recordPayee, seenBy, settled } = await import('../src/money/chains/moves');
const { crossingSteps } = await import('../src/money/crossing');
const { SOLANA_ASSETS } = await import('@gloamtrade/sdk/solana');

let done = 0;
const ok = (m: string) => {
  done++;
  console.log(`ok  ${m}`);
};

const account = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const oneTime = 'GaHzNbQFLBGTPjKUQfxHjKeVH8fRgQrxF5UEnHfULxY5';
const recipient = '0x7a3F00000000000000000000000000000000c21e';
const now = 1_798_500_000_000;

{
  for (const a of SOLANA_ASSETS.mainnet) if (SOLANA_OUT_MINTS[a.id]) assert.equal(SOLANA_OUT_MINTS[a.id], a.mint, `${a.symbol} is the coin Gloam lists`);
  assert.deepEqual(Object.keys(SOLANA_OUT_MINTS), ['usdc', 'usdt']);
  assert.ok(CHAIN_ASSETS.solana.filter((a) => SOLANA_OUT_MINTS[a.id]).every((a) => a.decimals === 6 && a.stable));
  assert.deepEqual(solanaOutDestinations('usdc').map((d) => d.id), ['base-usdc', 'ethereum-usdc', 'arbitrum-usdc', 'bnb-usdt', 'bnb-usdc']);
  assert.deepEqual([solanaOutDestinations('sol'), solanaOutDestinations('zec')], [[], []]);
  assert.ok(solanaOutDestinations('usdt').every((d) => d.kind === 'evm'));
  ok('USDC and USDT leave for the EVM networks; SOL and ZEC do not');
}

const dest = (id: string) => solanaOutDestinations('usdc').find((d) => d.id === id)!;
const base = dest('base-usdc');
const bnb = dest('bnb-usdt');
const { out } = solanaCashOutSplit(20_100_502n, account);
const ask = { asset: 'usdc', out, dest: base, recipient, account };
const quoteFor = (a: typeof ask, at = now): CrossChainQuote => ({
  requestId: `0x${'a1'.repeat(32)}`,
  depositAddress: oneTime,
  sourceChainId: 792703809,
  sourceChain: 'Solana',
  asset: SOLANA_OUT_MINTS[a.asset]!,
  sourceSymbol: 'USDC',
  amountIn: a.out.toString(),
  sendUsd: 20,
  destination: { id: a.dest.id, chainId: a.dest.chainId, chain: a.dest.chain, symbol: a.dest.token.symbol, logo: '', decimals: a.dest.token.decimals },
  recipient: a.recipient,
  refundTo: a.account,
  receive: a.dest.token.decimals === 18 ? { amount: '19.97', minimum: '19.87', amountRaw: '19970000000000000000', minimumRaw: '19870000000000000000' } : { amount: '19.97', minimum: '19.87', amountRaw: '19970000', minimumRaw: '19870000' },
  feeUsd: 0.03,
  timeSec: 12,
  deadline: Math.floor(at / 1000) + 7 * 24 * 3600,
  at,
});
const good = quoteFor(ask);

{
  assert.equal(solanaOutProblem(good, ask, now), null);
  assert.equal(solanaOutProblem(quoteFor({ ...ask, dest: bnb }), { ...ask, dest: bnb }, now), null, '18 decimals on BNB Chain');
  assert.equal(solanaOutProblem({ ...good, recipient: recipient.toLowerCase() }, ask, now), null, "an EVM address's capitals say nothing");
  ok('an order for exactly this cash out fits');
}
{
  const refused: [string, Partial<CrossChainQuote>][] = [
    ['another network it leaves', { sourceChainId: 8453 }],
    ['the other coin', { asset: SOLANA_OUT_MINTS.usdt }],
    ['the coin in other capitals', { asset: SOLANA_OUT_MINTS.usdc!.toLowerCase() }],
    ['another destination', { destination: { ...good.destination, id: 'ethereum-usdc' } }],
    ['another chain under the same name', { destination: { ...good.destination, chainId: 1 } }],
    ['other decimals than the coin has', { destination: { ...good.destination, decimals: 18 } }],
    ['a base unit more', { amountIn: (out + 1n).toString() }],
    ['a base unit less', { amountIn: (out - 1n).toString() }],
    ['another recipient', { recipient: '0x7a3F00000000000000000000000000000000c21f' }],
    ['a refund to someone else', { refundTo: oneTime }],
    ["a refund with the account's capitals changed", { refundTo: account.toLowerCase() }],
    ['an EVM one-time address', { depositAddress: recipient }],
    ['the coin itself as the address', { depositAddress: SOLANA_OUT_MINTS.usdc }],
    ['the system program as the address', { depositAddress: '1'.repeat(32) }],
    ['the treasury as the address (no fee would be split)', { depositAddress: SOLANA_TREASURY }],
    ['the account it leaves as the address', { depositAddress: account }],
    ['no order number', { requestId: '' }],
    ['nothing arriving', { receive: { ...good.receive, amountRaw: '0', minimumRaw: '0' } }],
    ['a minimum above what arrives', { receive: { ...good.receive, minimumRaw: '19970001' } }],
    ['an amount that is no number', { receive: { ...good.receive, amountRaw: '19.97' } }],
    ['an order about to end', { deadline: Math.floor(now / 1000) + 600 }],
    ['no deadline', { deadline: Number.NaN }],
    ['a price from too long ago', { at: now - ORDER_GOOD_MS - 1 }],
    ['a price with no time', { at: Number.NaN }],
  ];
  for (const [what, x] of refused) assert.ok(solanaOutProblem({ ...good, ...x }, ask, now), what);
  assert.equal(solanaOutProblem(good, { ...ask, asset: 'sol' }, now) === null, false, 'a coin that never leaves this way');
  ok(`${refused.length + 1} orders that don't fit are refused`);
}
{
  const asked: unknown[] = [];
  const fresh = await quoteSolanaOut(ask, async (p) => (asked.push(p), quoteFor(ask, Date.now())));
  assert.deepEqual(asked, [{ networkKey: 'solana-mainnet', asset: SOLANA_OUT_MINTS.usdc, amount: 20_000_000n, destination: 'base-usdc', recipient, refundTo: account }]);
  assert.equal(fresh.depositAddress, oneTime);
  const skewed = await quoteSolanaOut(ask, async () => ({ ...quoteFor(ask, Date.now()), at: Date.now() - 3_600_000 }));
  assert.ok(Date.now() - skewed.at < 5_000, "a phone whose clock is ahead isn't refused a new price");
  await assert.rejects(quoteSolanaOut(ask, async () => ({ ...quoteFor(ask, Date.now()), refundTo: oneTime })), /right address/);
  assert.equal(new Set([ask, { ...ask, out: out + 1n }, { ...ask, dest: bnb }, { ...ask, recipient: account }, { ...ask, asset: 'usdt' }, { ...ask, account: oneTime }].map(askKey)).size, 6);
  ok('the service is asked for what the bridge is paid, and its answer is read before it is shown');
}
{
  const { crossChainAmountProblem } = await import('../src/money/crossChain');
  assert.match(solanaOutAmountProblem(1_009_999n) ?? '', /\$1\.01 or more/);
  assert.match(solanaOutAmountProblem(25_000_000_001n) ?? '', /up to \$25,000/);
  for (const v of [1_010_000n, 25_000_000_000n]) {
    assert.equal(solanaOutAmountProblem(v), null);
    assert.equal(crossChainAmountProblem(solanaCashOutSplit(v, oneTime).out, 6), null, 'what is left after the fee is inside what the bridge takes');
  }
  const form = { asset: CHAIN_ASSETS.solana[1]!, amount: '20', value: 20_000_000n, balance: 50_000_000n, fees: 0n, manyFees: false, relay: null, link: false, to: recipient, toProblem: null, payee: null };
  const gate = (o: Parameters<typeof sendGate>[0]['out']) => sendGate({ ...form, out: o });
  assert.deepEqual([gate({ name: 'Base', price: 'reading' }).ready, gate({ name: 'Base', price: 'reading' }).complete], [false, true]);
  assert.equal(gate({ name: 'Base', price: 'ok' }).ready, true);
  assert.equal(gate({ name: 'Base', price: 'off', why: "The bridge couldn't make a route right now. Try again." }).stuck, "The bridge couldn't make a route right now. Try again.");
  assert.match(gate({ name: 'Base', price: 'off' }).stuck ?? '', /paused/);
  const small = gate({ name: 'Base', price: 'reading', amount: 'Cash out $1 to $25,000 to another chain at a time.' });
  assert.deepEqual([small.amount, small.ready, small.complete], ['Cash out $1 to $25,000 to another chain at a time.', false, false]);
  ok('the slide waits for a price, and says why when there is none');
}

const kept: ChainMoveRecord = {
  v: 1, chain: 'solana', tx: '5'.repeat(88), kind: 'cashout', asset: 'usdc', amount: '20100502', got: out.toString(), fee: '100502', to: recipient, at: now, explorer: 'https://solscan.io/tx/x', usd: null,
  cross: { land: 'BNB Chain', order: good.requestId, address: oneTime, symbol: 'USDT', got: '19970000000000000000', decimals: 18 },
};
{
  assert.ok(isMoveRecord(kept) && isMoveRecord(JSON.parse(JSON.stringify(kept))));
  const c = kept.cross!;
  const bad: unknown[] = [null, {}, { ...c, land: '' }, { ...c, order: '0x1' }, { ...c, address: recipient }, { ...c, symbol: '<b>' }, { ...c, got: '1.5' }, { ...c, decimals: 19 }, { ...c, decimals: 1.5 }, { ...c, end: 'gone' }, { ...c, tx: 'x'.repeat(200) }];
  for (const cross of bad) assert.equal(isMoveRecord({ ...kept, cross }), false, JSON.stringify(cross));
  assert.equal(isMoveRecord({ ...kept, kind: 'out' }), false, 'only a cash out crosses');
  assert.equal(isMoveRecord({ ...kept, chain: 'starknet' }), false, "Starknet's says its network another way");
  assert.equal(isMoveRecord({ ...kept, trip: { id: `0x${'b'.repeat(64)}`, land: 'Base' } }), false, 'never the first step of a buy too');
  ok('a kept order is read back whole, or not at all');
}
{
  const row = recordMove(kept, undefined, 'solana:a');
  assert.equal(row.who, 'To 0x7a3F…c21e on BNB Chain');
  assert.equal(row.account?.got, 'About 19.97 USDT on BNB Chain', 'read in the 18 places it has there');
  assert.equal(row.account?.fee, '0.10 USDC (0.5%)');
  assert.deepEqual(row.crossing, { chain: 'BNB Chain', order: good.requestId, address: oneTime, symbol: 'USDT', got: '19970000000000000000', decimals: 18 });
  assert.equal(row.id, moveIdOf(kept));
  assert.equal(seenBy(kept), 'Your private account, the amount and the address on BNB Chain are public.');
  assert.deepEqual(recordPayee(kept), { kind: 'evm', to: recipient, at: now }, 'offered again where an address on that network is wanted');
  assert.equal(recordMove({ ...kept, pending: { blockhash: 'b' } }).state, 'arriving');
  assert.deepEqual(settled([{ ...kept, pending: { blockhash: 'b' } }], kept.tx, 'failed'), [], 'one that never went out leaves the list');
  ok('its row says where it lands, as what, and who can see it');
}
{
  const other = { ...kept, tx: '6'.repeat(88) };
  const ended = crossedTo([kept, other], kept.tx, 'done', '0xabc');
  assert.deepEqual([ended[0]!.cross!.end, ended[0]!.cross!.tx, ended[1]!.cross!.end], ['done', '0xabc', undefined]);
  assert.deepEqual(crossedTo(ended, kept.tx, 'refunded'), ended, 'the end is written down once');
  assert.deepEqual([recordMove(ended[0]!).account?.got, recordMove(ended[0]!).crossing?.end, recordMove(ended[0]!).crossing?.tx], ['19.97 USDT on BNB Chain', 'done', '0xabc']);
  assert.equal(crossingSteps('Base', 'x', 'refunded', 'Solana')[2], 'Back at your Solana address');
  assert.equal(crossingSteps('Base', 'x', 'failed', 'Solana')[2], 'Coming back to your Solana address');
  assert.equal(crossingSteps('Base', 'x', 'refunded')[2], 'Back in your Gloam wallet');
  ok('how it ended is kept, and a refund says it is at the Solana address');
}
console.log(`\n${done} passed`);
