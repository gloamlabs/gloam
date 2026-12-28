/**
 * Buying a coin with cash on another network (src/money/farBuy): every way the trip can go,
 * with the bridge, the vaults and the exchange stood in for. What must hold: the money is
 * always somewhere the person is told about, nothing is added or bought twice, and a closed
 * app carries on from the step it was at.
 *
 * Nothing is sent. Run: npx tsx scripts/selftest-far-buy.mts (with the live flags on)
 */
import './stub-images.mts';
import assert from 'node:assert/strict';

process.env.EXPO_PUBLIC_MONEY_LIVE = '1';
process.env.EXPO_PUBLIC_MONEY_SEND_LIVE = '1';
process.env.EXPO_PUBLIC_PQ_SWAPS = '1';

const { aboutLands, backByHand, bridgeable, farMove, followFar, homeFor, nextFarStep, parseFarBuys, priceHolds, withFarBuy } = await import('../src/money/farBuy');
const { paidTo } = await import('../src/money/farBuyPlan');
const { cashOutRecord } = await import('../src/money/spend');
const { swapRecord } = await import('../src/money/swap');
const { foldTrips, moneyInMoves, sentMoves, swapMoves } = await import('../src/money/history');
const { tradesOf } = await import('../src/money/portfolio');
const { MONEY_NETWORKS } = await import('../src/money/config');
type FarBuy = import('../src/money/farBuy').FarBuy;
type FarDeps = import('../src/money/farBuy').FarDeps;
type FarDone = import('../src/money/farBuy').FarDone;

let done = 0;
const ok = (m: string) => {
  done++;
  console.log(`ok  ${m}`);
};

const WALLET = '0x1111111111111111111111111111111111111111';
const ID = `0x${'ab'.repeat(32)}`;
const base: FarBuy = {
  id: ID,
  address: '0x2222222222222222222222222222222222222222',
  wallet: WALLET,
  at: 1_000_000,
  since: 1_000_000,
  stage: 'leaving',
  from: { chainId: 8453, network: 'Base', symbol: 'USDC', asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, amount: '50000000' },
  to: { chainId: 4663, network: 'Robinhood Chain', cash: 'USDG', asset: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', decimals: 6, coin: 'GLOAM', name: 'Gloam', coinDecimals: 18 },
  agreed: { paid: '49600000', out: '1000000000000000000000' },
};

/** A world where everything works, with what each call did written down. Any part can be made to go wrong. */
function world(change: Partial<FarDeps> = {}) {
  const w = { clock: base.at, log: [] as string[], kept: [] as FarBuy[], wallet: 0n, vault: new Set<string>(), looks: 0 };
  const deps: FarDeps = {
    order: async () => (++w.looks < 3 ? { stage: 'moving', outTx: null } : ((w.wallet = w.wallet || 49_700_000n), { stage: 'done', outTx: `0x${'cd'.repeat(32)}` })),
    atAddress: async () => 0n,
    atHome: async () => 0n,
    putBack: async () => void w.log.push('put back'),
    paid: async () => 49_700_000n,
    inWallet: async () => w.wallet,
    add: async (_r, amount, began) => {
      await began({ id: 'note-1', commitment: '0xc0' });
      w.log.push(`add ${amount}`);
      w.wallet -= amount;
      w.vault.add('0xc0');
    },
    has: async (r) => w.vault.has(r.note?.commitment ?? ''),
    price: async () => ({ out: 1_001_000_000_000_000_000_000n, quote: 'q' }),
    buy: async (_r, amount) => (w.log.push(`buy ${amount}`), { got: 1_001n, refunded: false }),
    bought: async () => ({ state: 'open' }),
    keep: async (r) => void w.kept.push(r),
    now: () => w.clock,
    maybe: (e) => (e as Error).name === 'MaybeSent',
    over: (e) => (e as Error).name === 'SwapEnded',
    ...change,
  };
  const run = async (r: FarBuy = base, steps = 400): Promise<{ r: FarBuy; end: FarDone }> => {
    const out = await followFar(r, deps, { live: () => steps-- > 0, changed: () => {}, sleep: async (ms) => void (w.clock += ms) });
    assert.ok(out, 'it never ended');
    return out;
  };
  return { w, deps, run };
}
const named = (name: string, m: string) => Object.assign(new Error(m), { name });

{
  const { w, run } = world();
  const { end } = await run();
  assert.deepEqual(end, { state: 'bought', got: 1_001n });
  assert.deepEqual(w.log, ['add 49700000', 'buy 49700000']);
  assert.deepEqual([...new Set(w.kept.map((r) => r.stage))], ['crossing', 'landed', 'adding', 'added', 'buying']);
  assert.ok(w.kept.findIndex((r) => r.stage === 'adding') < w.kept.findIndex((r) => r.stage === 'added'));
  assert.equal(w.kept.find((r) => r.stage === 'buying')!.note!.id, 'note-1');
  ok('it crosses, is made private and buys, each step written down before the next');
}
{
  const { w, run } = world({ order: async () => ({ stage: 'refunded', outTx: null }) });
  const { end } = await run();
  assert.equal(end.state, 'back');
  assert.match((end as { why: string }).why, /USDC is in your Gloam wallet on Base/);
  assert.deepEqual(w.log, []);
  ok('a crossing the bridge gives back says where the money is, and buys nothing');
}
{
  const nothing = await world({ order: async () => ({ stage: 'waiting', outTx: null }) }).run();
  assert.equal(nothing.end.state, 'never');
  let steps = 0;
  const { deps, w } = world({ order: async () => ({ stage: 'waiting', outTx: null }), atAddress: async () => 49_750_000n });
  const out = await followFar(base, deps, { live: () => steps++ < 300, changed: () => {}, sleep: async (ms) => void (w.clock += ms) });
  assert.equal(out, null, 'money at the address was called nothing');
  const blind = world({ order: async () => ({ stage: 'waiting', outTx: null }), atAddress: async () => null });
  steps = 0;
  assert.equal(await followFar(base, blind.deps, { live: () => steps++ < 300, changed: () => {}, sleep: async (ms) => void (blind.w.clock += ms) }), null);
  ok('"nothing was taken" is only said when the address itself is read empty');
}
{
  // The answer to the deposit is lost, and it did land.
  const { w, run } = world({
    add: async (_r, amount, began) => {
      await began({ id: 'note-1', commitment: '0xc0' });
      w.log.push(`add ${amount}`);
      w.wallet -= amount;
      setTimeout(() => {}, 0);
      w.vault.add('0xc0');
      throw named('MaybeSent', 'no answer');
    },
  });
  const { end } = await run();
  assert.equal(end.state, 'bought');
  assert.deepEqual(w.log, ['add 49700000', 'buy 49700000']);
  ok('a deposit whose answer got lost is looked for, never sent twice');
}
{
  let n = 0;
  const { w, run } = world({
    add: async (_r, amount, began) => {
      await began({ id: `note-${++n}`, commitment: `0xc${n}` });
      w.log.push(`add ${amount}`);
      throw new Error('The fee service is down.');
    },
  });
  const { r, end } = await run();
  assert.equal(end.state, 'wallet');
  assert.match((end as { why: string }).why, /USDG is in your Gloam wallet on Robinhood Chain\. The fee service is down\./);
  assert.equal(w.log.length, 4);
  assert.equal(r.stage, 'landed');
  ok('a deposit that keeps being refused stops after four tries, and says the money is in the wallet');
}
{
  const { w, run } = world({ price: async () => ({ out: 900n * 10n ** 18n, quote: 'q' }) });
  const { end } = await run();
  assert.equal(end.state, 'cash');
  assert.match((end as { why: string }).why, /went up more than 3%/);
  assert.deepEqual(w.log, ['add 49700000']);
  const stop = await world({ price: async () => ({ stop: 'Too little of it is for sale right now.' }) }).run();
  assert.equal(stop.end.state, 'cash');
  assert.match((stop.end as { why: string }).why, /private balance on Robinhood Chain/);
  ok('a price that ran away buys nothing, and the cash stays private on the coin’s network');
}
{
  assert.ok(priceHolds(base.agreed, 49_600_000n, 971n * 10n ** 18n));
  assert.ok(!priceHolds(base.agreed, 49_600_000n, 969n * 10n ** 18n));
  // Half of it landed: half as many is the same price.
  assert.ok(priceHolds(base.agreed, 24_800_000n, 500n * 10n ** 18n));
  assert.ok(!priceHolds(base.agreed, 24_800_000n, 480n * 10n ** 18n));
  ok('the price is held to what was agreed, whatever amount landed');
}
{
  const refunded = await world({ buy: async () => ({ got: 49n, refunded: true }) }).run();
  assert.equal(refunded.end.state, 'cash');
  const held = await world({ buy: async () => { throw named('SwapEnded', 'Your money is held for you: open it in Activity to bring it back.'); } }).run();
  assert.deepEqual(held.end, { state: 'cash', why: 'Your money is held for you: open it in Activity to bring it back.' });
  ok('a buy that is given back or held ends there, in the words that say where the money is');
}
{
  // Closed while buying: what the vault says decides, and only an unspent, unsent one is tried again.
  const at: FarBuy = { ...base, stage: 'buying', landed: '49700000', note: { id: 'note-1', commitment: '0xc0' } };
  const one = world({ bought: async () => ({ state: 'bought', got: 7n }) });
  assert.deepEqual((await one.run(at)).end, { state: 'bought', got: 7n });
  assert.deepEqual(one.w.log, []);
  const two = world({ bought: async () => ({ state: 'unknown' }) });
  assert.equal((await two.run(at)).end.state, 'unsure');
  assert.deepEqual(two.w.log, []);
  const three = world();
  assert.equal((await three.run(at)).end.state, 'bought');
  assert.deepEqual(three.w.log, ['buy 49700000']);
  ok('a buy the app closed on is never made twice');
}
{
  const at: FarBuy = { ...base, stage: 'adding', landed: '49700000', note: { id: 'note-1', commitment: '0xc0' } };
  const gone = world({ has: async () => false });
  gone.w.wallet = 49_700_000n;
  const again = await nextFarStep(at, gone.deps);
  assert.ok('wait' in again);
  gone.w.clock += 7 * 60_000;
  const back = await nextFarStep(at, gone.deps);
  assert.ok('go' in back && back.go.stage === 'landed');
  const blind = world({ has: async () => null });
  blind.w.wallet = 49_700_000n;
  blind.w.clock += 60 * 60_000;
  assert.ok('wait' in (await nextFarStep(at, blind.deps)), 'sent again with the vault unread');
  ok('a deposit is made again only once the vault says it never came and the money is still there');
}
{
  const { deps, w } = world();
  w.wallet = 0n;
  const at: FarBuy = { ...base, stage: 'landed', landed: '49700000', since: base.at - 10 * 60_000 };
  const step = await nextFarStep(at, deps);
  assert.ok('end' in step && step.end.state === 'unsure');
  ok('money that landed and is no longer in the wallet is said, not chased');
}
{
  const list = withFarBuy([], base);
  assert.deepEqual(parseFarBuys(JSON.stringify(list), WALLET.toUpperCase().replace('0X', '0x')), list);
  assert.deepEqual(parseFarBuys(JSON.stringify(list), '0x3333333333333333333333333333333333333333'), []);
  assert.deepEqual(parseFarBuys('{"no":1}', WALLET), []);
  assert.deepEqual(parseFarBuys(JSON.stringify([{ ...base, agreed: { paid: 'x', out: '1' } }]), WALLET), []);
  assert.equal(farMove(base).who, 'Buying GLOAM');
  assert.equal(farMove(base).usd, 50);
  ok('it is kept for the account that made it, and read back strictly');
}
{
  assert.equal(homeFor(['Robinhood Chain'])?.name, 'Robinhood Chain');
  assert.equal(homeFor(['BNB Chain']), null); // Gloam pays no fee there
  assert.ok(bridgeable(8453, 'USDC') && bridgeable(56, 'USDT') && bridgeable(1, 'PYUSD') && bridgeable(4217, 'USDC.e'));
  assert.equal(bridgeable(4217, 'pathUSD'), null);
  assert.equal(bridgeable(8453, 'ETH'), null);
  // What the bridge has quoted, 28 Dec 2026: never told as more than it was.
  for (const [pays, decimals, got] of [['10', 6, 9.9062], ['100', 6, 99.651339], ['500', 18, 498.042839], ['2000', 6, 1995.796321]] as const) {
    const told = Number(aboutLands(BigInt(pays) * 10n ** BigInt(decimals), decimals, 6)) / 1e6;
    assert.ok(told <= got && told > got * 0.985, `${pays}: ${told} for ${got}`);
  }
  assert.equal(aboutLands(1n, 18, 6), 0n);
  ok('cash on Base, BNB Chain, Ethereum and Tempo can go, and what it buys is told a little low');
}
{
  const topic = (a: string) => `0x${a.slice(2).padStart(64, '0')}`;
  const t = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const log = (token: string, to: string, v: bigint) => ({ address: token, topics: [t, topic('0x9999999999999999999999999999999999999999'), topic(to)], data: `0x${v.toString(16).padStart(64, '0')}` });
  const other = '0x4444444444444444444444444444444444444444';
  assert.equal(paidTo([log(base.to.asset.toUpperCase().replace('0X', '0x'), WALLET, 5n), log(base.to.asset, other, 7n), log(other, WALLET, 9n)], base.to.asset, WALLET), 5n);
  ok('what landed is read from the landing itself, never from what else is in the wallet');
}
{
  // The three steps leave three records; once bought they are one row, for what left the first network.
  const net = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
  const home = MONEY_NETWORKS.find((n) => n.chainId === 4663)!;
  const usdc = net.stables[0]!;
  const usdg = home.stables[0]!;
  const gloam = home.priced.find((t) => t.symbol === 'GLOAM')!;
  const trip = { id: ID, address: base.address, land: home.name, symbol: 'USDG', got: '49700000', decimals: 6, wallet: WALLET };
  const out = cashOutRecord({ net, token: usdc, amountWei: 50_000_000n, to: base.address as `0x${string}`, trip }, `0x${'01'.repeat(32)}`, 2_000_000_000_000);
  const add = { id: '2000000060000-0xabcdef12', chainId: home.chainId, pool: home.pool, asset: usdg.address, amountWei: '49700000', commitment: '0x02', secret: '0x03', createdAt: 2_000_000_060_000, status: 'recovered', source: 'local', trip: ID } as never;
  const swap = swapRecord({ net: home, from: usdg, to: gloam, amountWei: 49_700_000n, trip: { id: ID, chainId: 8453, asset: usdc.address, wei: '50000000' } }, { amountWei: (1000n * 10n ** 18n).toString(), refunded: false }, `0x${'04'.repeat(32)}`, 2_000_000_120_000);
  const prices = { GLOAM: 0.05, gloam: 0.05 };
  const rows = (notes: never[]) => [...sentMoves(notes, prices), ...moneyInMoves(notes, prices), ...swapMoves(notes, prices)];
  const all = rows([out, add, swap] as never[]);
  assert.equal(all.length, 3);
  assert.equal(foldTrips(all, new Set([ID])).length, 0);
  const told = foldTrips(all, new Set());
  assert.equal(told.length, 1);
  assert.equal(told[0]!.who, 'Bought GLOAM');
  assert.deepEqual(told[0]!.gave, { symbol: 'USDC', amount: '50', network: 'Base' });
  const kept = foldTrips(rows([out, add] as never[]), new Set());
  assert.equal(kept.length, 2);
  assert.equal(kept[0]!.who, 'To your Gloam wallet on Robinhood Chain');
  assert.ok(!kept[0]!.again, 'offered as an address to pay again');
  const [trade] = tradesOf([swap] as never[]);
  assert.equal(trade!.usd, 50);
  assert.equal(trade!.units, 1000);
  ok('one row in Activity once bought, and what was paid is what left the first network');
}
{
  // From a private account on Solana. What the bridge gives back lands at that account's own address, in the open.
  const HOME = '4Nd1mYqLh6Zr8Q6rXbN1m2C3v4B5n6M7k8J9h1G2f3Dx';
  const sol: FarBuy = { ...base, address: 'BHbhLC7QgBfvUCTywjJi72dhBsHkuyfVSzvxh8nWJASP', from: { chainId: 792703809, network: 'Solana', symbol: 'USDC', asset: 'usdc', decimals: 6, amount: '50000000', solana: { id: 'solana:aa', address: HOME } } };
  assert.deepEqual(parseFarBuys(JSON.stringify([sol]), WALLET), [sol]);
  assert.deepEqual(parseFarBuys(JSON.stringify([{ ...sol, address: base.address }]), WALLET), [], 'a 0x address taken for a Solana one');
  assert.deepEqual(parseFarBuys(JSON.stringify([{ ...base, address: sol.address }]), WALLET), [], 'a Solana address taken for a 0x one');
  assert.ok(bridgeable(792703809, 'USDC') && bridgeable(792703809, 'USDT') && !bridgeable(792703809, 'SOL') && !bridgeable(792703809, 'ZEC'));

  const whole = world();
  assert.deepEqual((await whole.run(sol)).end, { state: 'bought', got: 1_001n });
  assert.deepEqual(whole.w.log, ['add 49700000', 'buy 49700000']);

  let there = 49_750_000n;
  const refunded = { order: async () => ({ stage: 'refunded' as const, outTx: null }) };
  const back = world({ ...refunded, atHome: async () => there, putBack: async () => void (back.w.log.push('put back'), (there = 0n)) });
  const one = await back.run(sol);
  assert.equal(one.end.state, 'home');
  assert.match((one.end as { why: string }).why, /private balance on Solana again/);
  assert.deepEqual(back.w.log, ['put back'], 'put back more than once, or something was bought');
  assert.ok(back.w.kept.some((r) => r.stage === 'returning' && r.back), 'not written down before it was sent');

  // The app closed, or lost the answer, after it went: nothing there means it is private again.
  const late = world({ ...refunded, atHome: async () => 0n });
  assert.equal((await late.run({ ...sol, stage: 'returning', back: true })).end.state, 'home');
  assert.deepEqual(late.w.log, []);
  let left = 49_750_000n;
  const lost = world({ ...refunded, atHome: async () => left, putBack: async () => { lost.w.log.push('put back'); left = 0n; throw named('MaybeSent', 'no answer'); } });
  assert.equal((await lost.run(sol)).end.state, 'home');
  assert.deepEqual(lost.w.log, ['put back']);

  // Not there yet is never called private.
  const slow = await world({ ...refunded, atHome: async () => 0n }).run(sol);
  assert.equal(slow.end.state, 'address');
  assert.match((slow.end as { why: string }).why, /isn't there yet/);
  let tried = 0;
  const no = await world({ ...refunded, atHome: async () => 49_750_000n, putBack: async () => { tried++; throw new Error('The relay is paused.'); } }).run(sol);
  assert.equal(no.end.state, 'address');
  assert.match((no.end as { why: string }).why, /not private yet\. The relay is paused\./);
  assert.equal(tried, 4);
  const blind = world({ ...refunded, atHome: async () => null });
  let steps = 0;
  assert.equal(await followFar(sol, blind.deps, { live: () => steps++ < 100, changed: () => {}, sleep: async (ms) => void (blind.w.clock += ms) }), null, 'an unread address was taken for an answer');
  ok('from Solana it buys the same, and what a bridge gives back is made private once, never called so before it is');
}
{
  const cash = { v: 1 as const, chain: 'solana' as const, kind: 'cashout' as const, tx: '5'.repeat(88), asset: 'usdc', amount: '50000000', got: '49750000', fee: '250000', to: 'BHbhLC7QgBfvUCTywjJi72dhBsHkuyfVSzvxh8nWJASP', at: 2_000_000_000_000, explorer: null, usd: null, trip: { id: ID, land: 'Robinhood Chain' } };
  const { isMoveRecord, recordMove, recordPayee } = await import('../src/money/chains/moves');
  assert.ok(isMoveRecord(cash));
  assert.ok(!isMoveRecord({ ...cash, trip: { id: 'x', land: 'Robinhood Chain' } }) && !isMoveRecord({ ...cash, kind: 'out' }));
  assert.equal(recordPayee(cash), null, 'the bridge’s address was offered to pay again');
  const row = recordMove(cash);
  assert.equal(row.who, 'To your Gloam wallet on Robinhood Chain');
  assert.equal(row.trip, ID);
  const home = MONEY_NETWORKS.find((n) => n.chainId === 4663)!;
  const swap = swapRecord({ net: home, from: home.stables[0]!, to: home.priced.find((t) => t.symbol === 'GLOAM')!, amountWei: 49_700_000n, trip: { id: ID, chainId: 792703809, asset: 'usdc', wei: '50000000' } }, { amountWei: (1000n * 10n ** 18n).toString(), refunded: false }, `0x${'03'.repeat(32)}`, 2_000_000_090_000);
  const told = foldTrips([row, ...swapMoves([swap] as never[], { GLOAM: 0.05, gloam: 0.05 })], new Set());
  assert.equal(told.length, 1);
  assert.deepEqual(told[0]!.gave, { symbol: 'USDC', amount: '50', network: 'Solana' });
  assert.equal(foldTrips([row], new Set([ID])).length, 0);
  assert.equal(foldTrips([row], new Set()).length, 1);
  assert.equal(tradesOf([swap] as never[])[0]!.usd, 50);
  ok('one row for it in Activity too, paid from Solana, for what left there');
}
{
  const id = 'solana:aa';
  const sol: FarBuy = { ...base, stage: 'returning', end: { state: 'address', why: '' }, from: { chainId: 792703809, network: 'Solana', symbol: 'USDC', asset: 'usdc', decimals: 6, amount: '50000000', solana: { id, address: 'x' } } };
  assert.equal(backByHand({ ...sol, back: true }, id, 'usdc', 3_000_000n), true, 'it was seen there, and all of it went');
  assert.equal(backByHand(sol, id, 'usdc', 49_800_000n), true, 'about what a refund would be');
  assert.equal(backByHand(sol, id, 'usdc', 10_000_000n), false, 'other money: the refund is still to come');
  assert.equal(backByHand(sol, id, 'usdc', 80_000_000n), false);
  assert.equal(backByHand(sol, 'solana:bb', 'usdc', 49_800_000n), false);
  assert.equal(backByHand(sol, id, 'usdt', 49_800_000n), false);
  assert.equal(backByHand({ ...sol, end: undefined }, id, 'usdc', 49_800_000n), false, 'one still going looks after itself');
  ok('money given back to a Solana address and made private by hand ends its buy, and other money does not');
}
console.log(`selftest-far-buy: ${done} passed`);
