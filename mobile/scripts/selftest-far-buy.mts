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

const { aboutLands, backByHand, bridgeable, buysAcross, byCircle, crowded, farAt, farEndTitle, farMove, farSteps, followFar, homeFor, landedOf, landsNext, nextFarStep, parseFarBuys, priceHolds, SALE_LANDS, sellsAcross, withFarBuy } = await import('../src/money/farBuy');
const { asGood, fairSale, farBuyOf, farDeps, freshSale, isDelivery, paidTo, planFar, quoteFar, SALE_PRICE_GOOD, stopFor, worthOf } = await import('../src/money/farBuyPlan');
const { cashOutRecord } = await import('../src/money/spend');
const { swapRecord } = await import('../src/money/swap');
const { foldTrips, moneyInMoves, sentMoves, swapMoves } = await import('../src/money/history');
const { tradedAcross, tradesOf } = await import('../src/money/portfolio');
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

/** SOL on its way to being dollars, and cash that left Starknet: the shortest form of each. */
const sale0: FarBuy = { ...base, address: 'BHbhLC7QgBfvUCTywjJi72dhBsHkuyfVSzvxh8nWJASP', sale: true, from: { chainId: 792703809, network: 'Solana', symbol: 'SOL', asset: 'sol', decimals: 9, amount: '250000000', solana: { id: 'solana:aa', address: '4Nd1mYqLh6Zr8Q6rXbN1m2C3v4B5n6M7k8J9h1G2f3Dx' } } };
const stark0: FarBuy = { ...base, address: WALLET, from: { chainId: -25, network: 'Starknet', symbol: 'USDC', asset: 'usdc', decimals: 6, amount: '50000000', starknet: { id: 'starknet:0', address: '0x5', burn: '49900000', arrives: '49700000', block: '100' } } };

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
    goOn: async (_r, amount, began) => {
      await began({ id: `0x${'ef'.repeat(32)}`, address: '0x3333333333333333333333333333333333333333', amount: amount.toString() });
      w.log.push(`go on ${amount}`);
      w.looks = 0;
    },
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
  // Neither in the vault nor in the wallet: it was used some other way, and isn't waited for for good.
  const used = await world({ has: async () => false }).run(at);
  assert.equal(used.end.state, 'unsure');
  assert.match((used.end as { why: string }).why, /isn't in your Gloam wallet any more/);
  assert.deepEqual(parseFarBuys(JSON.stringify([used.r]), WALLET).length, 1);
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
  assert.equal((await late.run({ ...sol, stage: 'returning', back: true, handed: true })).end.state, 'home');
  assert.deepEqual(late.w.log, []);
  // Seen there and never handed over: nothing there now is a network behind, or the person's own doing. Never said to be private.
  const seen = await late.run({ ...sol, stage: 'returning', back: true });
  assert.equal(seen.end.state, 'unsure');
  assert.match((seen.end as { why: string }).why, /isn't at your own address now/);
  assert.deepEqual(late.w.log, []);
  // One node shows it, the next is a moment behind, and asking to make it private finds nothing at first.
  const reads = [49_750_000n, 0n, 0n, 49_750_000n, 0n, 49_750_000n];
  let gave = 0;
  const lag = world({ ...refunded, atHome: async () => reads.shift() ?? 0n, putBack: async () => (++gave === 1 ? 'none' : void lag.w.log.push('put back')) });
  const lagged = await lag.run(sol);
  assert.equal(lagged.end.state, 'home');
  assert.deepEqual([lag.w.log, gave], [['put back'], 2], 'called private before it was');
  assert.ok(lag.w.kept.some((r) => r.back && !r.handed), 'still said to be handed over after nothing was');
  // It keeps finding nothing while the address shows it: said to be there, and in the open.
  let asks = 0;
  const never = await world({ ...refunded, atHome: async () => 49_750_000n, putBack: async () => (asks++, 'none' as const) }).run(sol);
  assert.equal(never.end.state, 'address');
  assert.ok(asks >= 4 && !never.r.handed);
  let left = 49_750_000n;
  const lost = world({ ...refunded, atHome: async () => left, putBack: async () => { lost.w.log.push('put back'); left = 0n; throw named('MaybeSent', 'no answer'); } });
  assert.equal((await lost.run(sol)).end.state, 'home');
  assert.deepEqual(lost.w.log, ['put back']);

  // Not there yet is never called private. Looked for again and still not there, it stops being kept.
  const slow = await world({ ...refunded, atHome: async () => 0n }).run(sol);
  assert.equal(slow.end.state, 'address');
  assert.match((slow.end as { why: string }).why, /isn't there yet/);
  assert.equal((await world({ ...refunded, atHome: async () => 0n }).run({ ...slow.r, looked: true })).end.state, 'unsure');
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
/* ------------------------------------------------------------------ SOL sold from Solana */
{
  const HOME = '4Nd1mYqLh6Zr8Q6rXbN1m2C3v4B5n6M7k8J9h1G2f3Dx';
  const THERE = 'BHbhLC7QgBfvUCTywjJi72dhBsHkuyfVSzvxh8nWJASP';
  const sale: FarBuy = {
    ...base,
    address: THERE,
    sale: true,
    from: { chainId: 792703809, network: 'Solana', symbol: 'SOL', asset: 'sol', decimals: 9, amount: '250000000', solana: { id: 'solana:aa', address: HOME } },
    to: { chainId: 8453, network: 'Base', cash: 'USDC', asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, coin: 'SOL', name: 'Solana', coinDecimals: 9 },
    agreed: { paid: '14870000', out: '14870000' },
  };
  const never = { price: async () => assert.fail('a sale asked for a price'), buy: async () => assert.fail('a sale bought something'), goOn: async () => assert.fail('a sale went on') };
  {
    const { w, run } = world({ ...never, paid: async () => 14_860_000n });
    const { end } = await run(sale);
    assert.deepEqual(end, { state: 'sold', got: 14_860_000n });
    assert.deepEqual(w.log, ['add 14860000']);
    assert.deepEqual([...new Set(w.kept.map((r) => r.stage))], ['crossing', 'landed', 'adding', 'added']);
    assert.ok(w.kept.every((r) => r.sale === true));
    // Closed at any step, it carries on and ends the same, and what is private is never added again.
    for (const k of w.kept) {
      const [back] = parseFarBuys(JSON.stringify([k]), WALLET);
      assert.deepEqual(back, JSON.parse(JSON.stringify(k)));
      const again = world({ ...never, paid: async () => 14_860_000n, has: async () => true });
      again.w.wallet = 14_860_000n;
      assert.deepEqual((await again.run(back!)).end, { state: 'sold', got: 14_860_000n });
      assert.equal(again.w.log.length, k.stage === 'adding' || k.stage === 'added' ? 0 : 1);
    }
    assert.deepEqual(farSteps(sale), ['Leaving Solana', 'Crossing to Base', 'Making it private']);
    assert.ok(w.kept.every((r) => farSteps(r)[farAt(r)] !== undefined), 'a step with no name');
    ok('SOL crosses, lands as dollars, is made private and is sold: nothing is priced or bought after');
  }
  {
    assert.deepEqual(parseFarBuys(JSON.stringify([{ ...sale, sale: 'yes' }, { ...sale, from: { ...sale.from, solana: undefined }, address: base.address }]), WALLET), []);
    assert.equal(sellsAcross('Solana', 'SOL')?.coin.decimals, 9);
    assert.ok(!sellsAcross('Solana', 'ZEC') && !sellsAcross('Base', 'SOL') && !bridgeable(792703809, 'SOL'));
    assert.equal(SALE_LANDS.name, 'Base');
    ok('only SOL held on Solana sells this way, and a damaged one is left out');
  }
  {
    let there = 248_700_000n;
    const back = world({ ...never, order: async () => ({ stage: 'refunded' as const, outTx: null }), atHome: async () => there, putBack: async () => void (back.w.log.push('put back'), (there = 0n)) });
    const { r, end } = await back.run(sale);
    assert.equal(end.state, 'home');
    assert.match((end as { why: string }).why, /your SOL is in your private balance on Solana again/);
    assert.deepEqual(back.w.log, ['put back']);
    assert.equal(farMove({ ...r, end: end as FarBuy['end'] }).eta, 'It came back');
    const kept = await world({ ...never, paid: async () => 14_860_000n, add: async () => { throw new Error('The fee service is down.'); } }).run(sale);
    assert.equal(kept.end.state, 'wallet');
    assert.equal(farEndTitle(kept.r, 'wallet'), 'Sold, not private yet');
    assert.equal(farEndTitle(base, 'wallet'), 'Not bought yet');
    const row = farMove(sale);
    assert.deepEqual([row.who, row.usd, row.symbol, row.gave!.amount, row.gave!.symbol], ['Selling SOL', 14.87, 'USDC', '0.25', 'SOL']);
    ok('one that comes back is SOL again, private, and one that can’t be added says it was sold');
  }
  {
    // The step that reads the address: a few lamports there are not a refund.
    let sits = 890_880n;
    const real = farDeps(() => assert.fail('the account was asked'), async () => {}, () => ({ at: async () => sits, putBack: async () => {} }), () => assert.fail('Circle was asked'));
    assert.equal(await real.atHome(sale), 0n);
    assert.equal(await real.atAddress(sale), 890_880n);
    sits = 248_700_000n;
    assert.equal(await real.atHome(sale), 248_700_000n);
    ok('SOL too small to be made private isn’t taken for the money coming back');
  }
  {
    const base8453 = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
    const usdc = base8453.stables.find((t) => t.symbol === 'USDC')!;
    const ask = { sale: true as const, solana: { id: 'solana:aa', address: HOME, asset: 'sol', symbol: 'SOL', decimals: 9 }, amountWei: 250_000_000n, land: SALE_LANDS, coin: 'SOL', name: 'Solana' };
    const noEngine = {} as never;
    const realFetch = globalThis.fetch;
    let price: number | null = 60;
    let pays = 14.87;
    const asked: Record<string, unknown>[] = [];
    const change: { on: (d: Record<string, any>) => void } = { on: () => {} };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input instanceof Request ? input.url : input);
      if (u.includes('coingecko')) return price === null ? new Response('', { status: 503 }) : new Response(JSON.stringify({ solana: { usd: price } }));
      if (u.includes('/api/bridge/quote')) {
        const b = JSON.parse(String(init!.body)) as { amount: string };
        asked.push(b);
        const data: Record<string, any> = { requestId: ID, depositAddress: THERE, tx: null, send: { amount: b.amount, symbol: 'SOL', chain: 'Solana', chainId: 792703809, usd: 14.93 }, receive: { amount: String(pays), minimum: '14.5', symbol: 'USDC', chain: 'Base' }, feeUsd: 0.06, appFee: { bps: 15, usd: 0.02 }, timeSec: 1, bitcoin: false };
        change.on(data);
        return new Response(JSON.stringify({ ok: true, data }), { headers: { 'content-type': 'application/json' } });
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch;
    try {
      const about = await quoteFar(ask, noEngine);
      assert.ok(about.quote && about.quote.amountOut > 14_700_000n && about.quote.amountOut < 14_925_000n, String(about.quote?.amountOut));
      assert.equal(asked.length, 0, 'typing an amount opened an address at the bridge');
      const small = await quoteFar({ ...ask, amountWei: 16_000_000n }, noEngine);
      assert.match(small.stop!.message, /a little over \$1 of SOL/);
      const large = await quoteFar({ ...ask, amountWei: 500_000_000_000n }, noEngine);
      assert.match(large.stop!.message, /At most \$25,000/);
      await assert.rejects(quoteFar({ ...ask, solana: { ...ask.solana, asset: 'zec', symbol: 'ZEC', decimals: 8 } }, noEngine), /can't be sold here yet/);
      ok('what it comes to is told while typing from the going price, and the bridge isn’t asked for it');

      const p = { notes: [], owner: WALLET as `0x${string}`, engine: noEngine };
      const plan = await planFar(ask, p);
      // 0.5% stays with Gloam, and the bridge is asked for exactly the rest, to be given back to the account it left.
      assert.deepEqual([asked.at(-1)!.amount, asked.at(-1)!.refundTo, asked.at(-1)!.symbol, asked.at(-1)!.network], ['0.24875', HOME, 'SOL', 'base-mainnet']);
      assert.deepEqual(plan.solana, { id: 'solana:aa', to: THERE, asset: 'sol', amount: 250_000_000n });
      assert.equal(plan.lands, 14_870_000n);
      assert.equal(plan.cut.bps, 15);
      assert.ok(Math.abs(plan.moving - 0.04) < 1e-9, String(plan.moving));
      const kept = farBuyOf(plan, WALLET, 1_000_000);
      assert.equal(kept.sale, true);
      assert.deepEqual(kept.to, { ...sale.to, asset: usdc.address });
      assert.deepEqual(parseFarBuys(JSON.stringify([kept]), WALLET), [JSON.parse(JSON.stringify(kept))]);
      ok('the plan sends exactly what the bridge was asked for, and is written down as a sale');

      for (const [wrong, how] of [
        [(d) => void (d.depositAddress = HOME), 'the account’s own address'],
        [(d) => void (d.receive.symbol = 'USDT'), 'another coin'],
        [(d) => void (d.send.amount = '0.25'), 'another amount'],
        [(d) => void (d.receive.chain = 'Tempo'), 'another network'],
        [(d) => void (d.receive.amount = '13.9'), 'a poor price'],
      ] as [(d: Record<string, any>) => void, string][]) {
        change.on = wrong;
        await assert.rejects(planFar(ask, p), undefined, how);
      }
      change.on = () => {};
      ok('an answer from the bridge that isn’t what was asked, or pays well under the going price, sells nothing');

      const asks = asked.length;
      assert.deepEqual(await freshSale(plan, () => assert.fail('asked again too soon'), plan.at + SALE_PRICE_GOOD), { plan, moved: false });
      pays = 14.82;
      const near = await freshSale(plan, () => planFar(ask, p), plan.at + SALE_PRICE_GOOD + 1);
      assert.ok(!near.moved && near.plan.lands === 14_820_000n);
      pays = 14.7;
      const far = await freshSale(plan, () => planFar(ask, p), plan.at + SALE_PRICE_GOOD + 1);
      assert.ok(far.moved && far.plan.lands === 14_700_000n);
      assert.equal(asked.length, asks + 2);
      ok('a price left standing is asked again at the slide, and a worse one is shown before anything goes');
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(worthOf(250_000_000n, 9, 60, 6), 15_000_000n);
    assert.ok(fairSale(1_100_000n, 1_000_000n, 6) && fairSale(100_000_000n, 95_000_000n, 6) && !fairSale(100_000_000n, 94_000_000n, 6));
    assert.ok(asGood(1000n, 995n) && !asGood(1000n, 994n) && asGood(1000n, 2000n));
  }
  {
    // Its two ends in history are one row, and a trade: what left Solana, for what landed.
    const { recordMove } = await import('../src/money/chains/moves');
    const net = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
    const out = recordMove({ v: 1, chain: 'solana', kind: 'cashout', tx: '5'.repeat(88), asset: 'sol', amount: '250000000', got: '248750000', fee: '1250000', to: THERE, at: 2_000_000_000_000, explorer: null, usd: 14.87, trip: { id: ID, land: 'Base' } });
    const add = { id: '2000000060000-0xabcdef12', chainId: 8453, pool: net.pool, asset: net.stables[0]!.address, amountWei: '14860000', commitment: '0x02', secret: '0x03', createdAt: 2_000_000_060_000, status: 'recovered', source: 'local', trip: ID };
    const both = [out, ...moneyInMoves([add] as never[], {})];
    assert.equal(foldTrips(both, new Set([ID])).length, 0);
    const [row, more] = foldTrips(both, new Set());
    assert.equal(more, undefined);
    assert.deepEqual([row!.kind, row!.who, row!.usd, row!.across, row!.gave], ['swap', 'Sold SOL', 14.86, true, { symbol: 'SOL', amount: '0.25', network: 'Solana', units: 0.25 }]);
    assert.deepEqual(tradedAcross([row!]), [{ at: 2_000_000_060_000, symbol: 'SOL', network: 'Solana', units: -0.25, usd: 14.86 }]);
    // Not in yet, or given back: what did happen is told as it is.
    assert.deepEqual(foldTrips([out], new Set()).map((m) => m.who), ['To your Gloam wallet on Base']);
    assert.equal(foldTrips([out, ...moneyInMoves([{ ...add, sweepPending: true, createdAt: Date.now() }] as never[], {})], new Set()).length, 2);
    assert.deepEqual(tradedAcross(foldTrips([out], new Set())), []);
    // Dollars from Solana that only crossed are still two moves.
    const cash = recordMove({ v: 1, chain: 'solana', kind: 'cashout', tx: '6'.repeat(88), asset: 'usdc', amount: '15000000', got: '14925000', fee: '75000', to: THERE, at: 2_000_000_000_000, explorer: null, usd: null, trip: { id: ID, land: 'Base' } });
    assert.equal(foldTrips([cash, ...moneyInMoves([add] as never[], {})], new Set()).length, 2);
    ok('one row in Activity once sold, and it counts as a sale');
  }
}
/* ------------------------------------------------------------------ from Starknet */

const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const stark: FarBuy = {
  ...base,
  address: WALLET,
  from: { chainId: -25, network: 'Starknet', symbol: 'USDC', asset: 'usdc', decimals: 6, amount: '50000000', starknet: { id: 'starknet:0', address: '0x5', burn: '49900000', arrives: '49700000', block: '100' } },
  to: { ...base.to, chainId: 8453, network: 'Base', cash: 'USDC', asset: BASE_USDC, coin: 'ETH', name: 'Ethereum' },
};
/** For a coin that isn't on Base: by way of it. */
const by: FarBuy = { ...stark, to: base.to, stop: { chainId: 8453, network: 'Base', symbol: 'USDC', asset: BASE_USDC, decimals: 6 } };

{
  const { w, run } = world();
  const { end } = await run(stark);
  assert.equal(end.state, 'bought');
  assert.deepEqual(w.log, ['add 49700000', 'buy 49700000']);
  ok('from Starknet, a coin on Base is bought where the money lands');
}
{
  const seen: string[] = [];
  const { w, run } = world({
    order: async (r) => {
      seen.push(byCircle(r) ? 'circle' : `bridge ${r.stop!.on!.id.slice(0, 4)}`);
      w.wallet = 49_700_000n;
      return { stage: 'done', outTx: `0x${'cd'.repeat(32)}` };
    },
    paid: async (r) => (landsNext(r).chainId === 8453 ? 49_700_000n : 49_300_000n),
    inWallet: async (r) => (landsNext(r).chainId === 8453 ? 49_700_000n : 49_300_000n),
  });
  const { r, end } = await run(by);
  assert.equal(end.state, 'bought');
  assert.deepEqual(w.log, ['add 49700000', 'go on 49700000', 'add 49300000', 'buy 49300000']);
  assert.deepEqual([...new Set(seen)], ['circle', 'bridge 0xef']);
  // The number the trip is known by never changes on the way, so its page and its rows stay one.
  assert.ok(w.kept.every((k) => k.id === ID) && r.id === ID);
  // Going on is written down before it is sent, and what landed first isn't taken for what lands next.
  const off = w.kept.find((k) => k.stage === 'leaving')!;
  assert.ok(off.stop!.on && off.landed === undefined && off.note === undefined);
  assert.deepEqual(farSteps(by), ['Leaving Starknet', 'Crossing to Base', 'Crossing to Robinhood Chain', 'Making it private', 'Buying GLOAM']);
  const places = w.kept.map((k) => farAt(k));
  assert.ok(places.every((x, i) => i === 0 || x >= places[i - 1]!), `it went backwards: ${places.join(' ')}`);
  assert.deepEqual([...new Set([farAt(by), ...places])], [0, 1, 2, 3, 4]);
  ok('a coin elsewhere is bought by way of Base: private there, then on, one trip all along');
}
{
  // Kept and read back at every step, it goes on from there and nothing is done twice.
  const first = world({ paid: async () => 49_700_000n });
  await first.run(by);
  for (const k of [by, ...first.w.kept]) {
    const [back] = parseFarBuys(JSON.stringify([k]), WALLET);
    assert.deepEqual(back, JSON.parse(JSON.stringify(k)));
  }
  assert.deepEqual(parseFarBuys(JSON.stringify([{ ...by, from: { ...by.from, starknet: { ...by.from.starknet!, burn: 'x' } } }, { ...by, stop: { ...by.stop!, on: { id: 'x', address: WALLET, amount: '1' } } }]), WALLET), []);
  ok('one from Starknet is kept whole at every step, and a damaged one is left out');
}
{
  let sent = 0;
  const { w, run } = world({
    goOn: async (_r, amount, began) => {
      await began({ id: `0x${'ef'.repeat(32)}`, address: '0x3333333333333333333333333333333333333333', amount: amount.toString() });
      sent++;
      w.looks = 0;
      w.wallet = 0n;
      throw named('MaybeSent', 'no answer');
    },
  });
  const { end } = await run(by);
  assert.equal(end.state, 'bought');
  assert.equal(sent, 1);
  ok('going on whose answer got lost is looked for at the bridge, never sent twice');
}
{
  let tries = 0;
  const { w, run } = world({ goOn: async () => (tries++, Promise.reject(new Error('Moving it on to Robinhood Chain costs more than it did.'))) });
  const { r, end } = await run(by);
  assert.equal(end.state, 'cash');
  assert.match((end as { why: string }).why, /costs more than it did\. Your USDC is in your private balance on Base\./);
  assert.equal(tries, 4);
  assert.deepEqual(w.log, ['add 49700000']);
  assert.ok(!r.stop!.on);
  // Refused after it was written down, before anything left: the same place, and it isn't followed at the bridge.
  const late = world({ goOn: async (_r, amount, began) => (await began({ id: ID, address: WALLET, amount: amount.toString() }), Promise.reject(new Error('Refused.'))) });
  const two = await late.run(by);
  assert.equal(two.end.state, 'cash');
  assert.equal(two.r.stage, 'added');
  assert.ok(!late.w.kept.at(-1)!.stop!.on);
  ok("money that can't go on from Base is said to be private there");
}
{
  const gone: FarBuy = { ...by, stage: 'leaving', stop: { ...by.stop!, on: { id: ID, address: base.address, amount: '49700000' } } };
  const back = await world({ order: async () => ({ stage: 'refunded', outTx: null }) }).run(gone);
  assert.equal(back.end.state, 'back');
  assert.match((back.end as { why: string }).why, /USDC is in your Gloam wallet on Base/);
  const never = await world({ order: async () => ({ stage: 'waiting', outTx: null }) }).run(gone);
  assert.equal(never.end.state, 'cash');
  assert.match((never.end as { why: string }).why, /didn't go on to Robinhood Chain\. Your USDC is in your private balance on Base/);
  ok('given back, or never taken, at the second crossing: on Base either way, and said so');
}
{
  // Nobody knows whether it left Starknet: never called nothing, and it ends by saying where to look.
  let looked = 0;
  const { w, run } = world({ order: async () => ({ stage: 'waiting', outTx: null }), atAddress: async () => (looked++, 0n) });
  const { end } = await run(by);
  assert.equal(end.state, 'unsure');
  assert.ok(w.clock - by.at < 50 * 60_000);
  assert.equal(looked, 0, 'an empty Gloam wallet was taken for proof that nothing left');
  assert.ok(w.clock - by.at >= 45 * 60_000);
  const slow = world({ order: async () => ({ stage: 'moving', outTx: null }) });
  const late = await slow.run({ ...by, from: { ...by.from, starknet: { ...by.from.starknet!, tx: '0x9' } } }, 2_000);
  assert.equal(late.end.state, 'unsure');
  assert.match((late.end as { why: string }).why, /left Starknet and hasn't landed yet\. It comes to your Gloam wallet on Base/);
  assert.deepEqual([...w.log, ...slow.w.log], []);
  ok('with no word from Starknet it never says nothing was taken, and buys nothing');
}
{
  const s = { burn: '49900000', arrives: '49700000' };
  for (const v of [49_700_000n, 49_690_000n, 49_710_000n, 49_900_000n]) assert.ok(isDelivery(s, v), String(v));
  for (const v of [0n, 1n, 49_000_000n, 49_900_001n, 100_000_000n]) assert.ok(!isDelivery(s, v), String(v));
  assert.equal(stopFor({ chainId: 8453 }), null);
  assert.equal(stopFor({ chainId: 4663 })!.net.name, 'Base');
  assert.equal(stopFor({ chainId: 4663 })!.token.symbol, 'USDC');
  ok('only a delivery of the right size is taken for this one');
}
{
  // Typed is what leaves the Starknet account in all: every fee comes out of it, and too little is said before anything is planned.
  const asked: bigint[] = [];
  const engine = { swapQuote: async (_p: unknown, _a: string, _b: string, n: bigint) => (asked.push(n), { id: 'q', amountOut: '7', feeBps: 50, impactBps: 1, pegBps: null, warnings: [], routerVersion: 3, quotedAt: 1, stop: null }) } as unknown as Parameters<typeof quoteFar>[1];
  const costs = async () => ({ relayFee: 100_000n, burnFee: 250_000n, price: { fastBps: 12, deliver: 52_691n } });
  const q = (amountWei: bigint, how: () => Promise<Awaited<ReturnType<typeof costs>> | null> = costs) => quoteFar({ amountWei, land: homeFor(['Base'])!, coin: 'ETH', name: 'Ethereum', starknet: { id: 's', address: '0x5', asset: 'usdc', symbol: 'USDC', decimals: 6, costs: how } }, engine);
  assert.equal((await q(50_000_000n)).quote!.amountOut, 7n);
  assert.deepEqual(asked, [50_000_000n - 350_000n - (59_580n + 52_691n)]);
  for (const small of [0n, 300_000n, 1_300_000n]) assert.equal((await q(small)).stop!.message, 'From Starknet, spend $2 or more');
  assert.equal((await q(2_000_000n)).stop, null);
  assert.match((await q(50_000_000n, async () => null)).stop!.message, /paused/);
  assert.match((await q(26_000_000_000n)).stop!.message, /At most \$25,000/);
  ok('what is typed is all that leaves Starknet, and too little or too much is said at once');
}
{
  const NET = MONEY_NETWORKS.find((n) => n.chainId === 4663)!;
  const plan = { ask: { name: 'Gloam' }, from: by.from, home: { net: NET, cash: NET.stables[0]!, coin: NET.priced.find((t) => t.symbol === 'GLOAM')! }, order: { requestId: ID, depositAddress: WALLET }, lands: 49_300_000n, quote: { amountOut: 5n }, stop: by.stop } as unknown as Parameters<typeof farBuyOf>[0];
  const made = farBuyOf(plan, WALLET, 7);
  assert.deepEqual([made.stop, made.from.starknet, made.stage, made.at], [by.stop, by.from.starknet, 'leaving', 7]);
  // Bought, its one row says what it was paid with on Starknet.
  const { tripCash } = await import('../src/money/tripCash');
  assert.deepEqual(tripCash({ id: ID, chainId: -25, asset: 'usdc', wei: '50000000' }), { symbol: 'USDC', decimals: 6, network: 'Starknet' });
  const { isMoveRecord } = await import('../src/money/chains/moves');
  const rec = { v: 1, chain: 'starknet', kind: 'cashout', tx: '0x9', asset: 'usdc', amount: '49900000', got: '49700000', fee: '300000', to: WALLET, at: 7, explorer: null, usd: null, net: 8453, trip: { id: ID, land: 'Base' } };
  assert.ok(isMoveRecord(rec));
  assert.ok(!isMoveRecord({ ...rec, trip: { id: 'x', land: 'Base' } }));
  // The cash out that goes on is followed by the bridge's own number and folded under the trip's.
  const from = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
  const note = cashOutRecord({ net: from, token: from.stables[0]!, amountWei: 1n, to: base.address, trip: { id: ID, order: `0x${'ef'.repeat(32)}`, address: base.address, land: 'Robinhood Chain', symbol: 'USDG', got: '1', decimals: 6, wallet: WALLET } } as unknown as Parameters<typeof cashOutRecord>[0], '0x1', 9);
  assert.equal(note.sent!.trip, ID);
  assert.equal(note.sent!.cross!.order, `0x${'ef'.repeat(32)}`);
  ok('its records name the trip, what paid for it and the order that carries it on');
}

/* ------------------------------------------------------------------ SOL bought into Solana */
{
  const HOME = '4Nd1mYqLh6Zr8Q6rXbN1m2C3v4B5n6M7k8J9h1G2f3Dx';
  const buy: FarBuy = {
    ...base,
    from: { ...base.from, amount: '20000000' },
    to: { chainId: 792703809, network: 'Solana', cash: 'SOL', asset: 'sol', decimals: 9, coin: 'SOL', name: 'Solana', coinDecimals: 9 },
    into: { id: 'solana:aa', address: HOME, had: '0' },
    agreed: { paid: '334000000', out: '334000000' },
  };
  const never = {
    price: async () => assert.fail('it asked for a price after it landed'),
    buy: async () => assert.fail('it bought twice'),
    add: async () => assert.fail('it was added on a network with a vault'),
    paid: async () => assert.fail('a landing on Solana was read as an EVM one'),
    inWallet: async () => assert.fail('the Gloam wallet was looked in'),
  };
  /** The account's own address: `lands` once the bridge says so, and empty after it is made private. */
  const sol = (lands = 333_800_000n, had = 0n, more: Partial<FarDeps> = {}) => {
    const s = { there: had };
    const made = world({
      ...never,
      order: async () => (++made.w.looks < 3 ? { stage: 'moving', outTx: null } : ((s.there = made.w.looks === 3 ? had + lands : s.there), { stage: 'done', outTx: '5'.repeat(88) })),
      atHome: async () => s.there,
      putBack: async () => void (made.w.log.push(`private ${s.there}`), (s.there = 0n)),
      ...more,
    });
    return { ...made, s };
  };
  {
    const { w, run } = sol();
    const { r, end } = await run(buy);
    assert.deepEqual(end, { state: 'bought', got: 333_800_000n });
    assert.deepEqual(w.log, ['private 333800000']);
    assert.deepEqual([...new Set(w.kept.map((k) => k.stage))], ['crossing', 'landed']);
    assert.equal(r.back, true);
    assert.deepEqual(farSteps(buy), ['Leaving Base', 'Crossing to Solana', 'Making it private']);
    const places = [buy, ...w.kept].map((k) => farAt(k));
    assert.deepEqual([...new Set(places)], [0, 1, 2]);
    for (const k of [buy, ...w.kept]) {
      const [back] = parseFarBuys(JSON.stringify([k]), WALLET);
      assert.deepEqual(back, JSON.parse(JSON.stringify(k)));
      // Closed there: it carries on, and what is private already is only counted.
      const later = sol();
      if (k.stage === 'landed') later.s.there = k.handed ? 0n : 333_800_000n;
      assert.deepEqual((await later.run(back!)).end, { state: 'bought', got: 333_800_000n });
      assert.equal(later.w.log.length, k.handed ? 0 : 1);
    }
    ok('SOL is bought by landing in the account and being made private, from wherever the app was closed');
  }
  {
    // Something was waiting there before: it goes private too, and isn't counted as bought.
    const more = sol(333_800_000n, 100_000_000n);
    assert.deepEqual((await more.run({ ...buy, into: { ...buy.into!, had: '100000000' } })).end, { state: 'bought', got: 333_800_000n });
    assert.deepEqual(more.w.log, ['private 433800000']);
    // What had waited is gone since: all that is there is the trip's.
    assert.equal(landedOf(333_800_000n, 100_000_000n, 334_000_000n), 333_800_000n);
    assert.equal(landedOf(100_000_000n, 100_000_000n, 334_000_000n), 100_000_000n);
    // Said to have landed, and the address still shows only what waited: it is looked at again.
    let looks = 0;
    const lag = sol(0n, 0n, { atHome: async () => (++looks < 4 ? 100_000_000n : looks < 6 ? 433_800_000n : 0n), putBack: async () => void lag.w.log.push('private') });
    assert.deepEqual((await lag.run({ ...buy, into: { ...buy.into!, had: '100000000' } })).end, { state: 'bought', got: 333_800_000n });
    assert.deepEqual(lag.w.log, ['private']);
    ok('SOL that was waiting there already is never taken for what was bought');
  }
  {
    // Shown there once, and then by nobody, without it being handed over: not said to be bought.
    const reads = [333_800_000n];
    const gone = await sol(0n, 0n, { order: async () => ({ stage: 'done', outTx: '5'.repeat(88) }), atHome: async () => reads.shift() ?? 0n, putBack: async () => 'none' }).run(buy);
    assert.equal(gone.end.state, 'unsure');
    // The answer to making it private is lost, and it went.
    const lost = sol(333_800_000n, 0n, { putBack: async () => { lost.w.log.push('private'); lost.s.there = 0n; throw named('MaybeSent', 'no answer'); } });
    assert.equal((await lost.run(buy)).end.state, 'bought');
    assert.deepEqual(lost.w.log, ['private']);
    let tried = 0;
    const no = await sol(333_800_000n, 0n, { putBack: async () => (tried++, Promise.reject(new Error('The relay is paused.'))) }).run(buy);
    assert.equal(no.end.state, 'address');
    assert.equal(tried, 4);
    assert.match((no.end as { why: string }).why, /Your SOL is on Solana, at your own address, and not private yet\. The relay is paused\./);
    assert.equal(farEndTitle(no.r, 'address'), 'Bought, not private yet');
    assert.equal(farEndTitle(sale0, 'address'), 'It came back');
    // Made private by hand then, it is over; other coins there are not it.
    const left = { ...no.r, end: no.end as FarBuy['end'] };
    assert.ok(backByHand(left, 'solana:aa', 'sol', 333_800_000n) && !backByHand(left, 'solana:bb', 'sol', 333_800_000n) && !backByHand(left, 'solana:aa', 'usdc', 1n));
    ok('SOL that can’t be made private is said to be bought and in the open, never lost');
  }
  {
    const gone = await sol(0n, 0n, { order: async () => ({ stage: 'done', outTx: null }) }).run(buy);
    assert.equal(gone.end.state, 'unsure');
    assert.match((gone.end as { why: string }).why, /isn't at your account's address now/);
    const back = await sol(0n, 0n, { order: async () => ({ stage: 'refunded', outTx: null }) }).run(buy);
    assert.equal(back.end.state, 'back');
    assert.match((back.end as { why: string }).why, /USDC is in your Gloam wallet on Base/);
    const nothing = await sol(0n, 0n, { order: async () => ({ stage: 'waiting', outTx: null }), atAddress: async () => 0n }).run(buy);
    assert.equal(nothing.end.state, 'never');
    const blind = sol(0n, 0n, { order: async () => ({ stage: 'done', outTx: null }), atHome: async () => null });
    let steps = 0;
    assert.equal(await followFar(buy, blind.deps, { live: () => steps++ < 100, changed: () => {}, sleep: async (ms) => void (blind.w.clock += ms) }), null, 'an unread address was taken for an answer');
    ok('nothing there, given back or never sent: each says where the money is, and none says bought');
  }
  {
    // From Starknet: private on Base first, then across as SOL.
    const from = { ...stark0, to: buy.to, into: buy.into, agreed: buy.agreed, stop: { chainId: 8453, network: 'Base', symbol: 'USDC', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 } } satisfies FarBuy;
    const s = { there: 0n };
    const w2 = world({
      price: never.price,
      buy: never.buy,
      order: async (r) => {
        if (byCircle(r)) return ((w2.w.wallet = w2.w.wallet || 49_700_000n), { stage: 'done', outTx: `0x${'cd'.repeat(32)}` });
        s.there = s.there || 830_000_000n;
        return { stage: 'done', outTx: '5'.repeat(88) };
      },
      atHome: async () => s.there,
      putBack: async () => void (w2.w.log.push(`private ${s.there}`), (s.there = 0n)),
    });
    const { r, end } = await w2.run(from);
    assert.deepEqual(end, { state: 'bought', got: 830_000_000n });
    assert.deepEqual(w2.w.log, ['add 49700000', 'go on 49700000', 'private 830000000']);
    assert.deepEqual(farSteps(r), ['Leaving Starknet', 'Crossing to Base', 'Crossing to Solana', 'Making it private']);
    const places = [from, ...w2.w.kept].map((k) => farAt(k));
    assert.ok(places.every((x, i) => i === 0 || x >= places[i - 1]!), `it went backwards: ${places.join(' ')}`);
    assert.deepEqual([...new Set(places)], [0, 1, 2, 3]);
    assert.ok([from, ...w2.w.kept].every((k) => parseFarBuys(JSON.stringify([k]), WALLET).length === 1));
    const up = await world({ price: never.price, buy: never.buy, goOn: async () => Promise.reject(new Error('Solana went up more than 3% while your money was on its way, so it wasn’t bought.')) }).run(from);
    assert.equal(up.end.state, 'cash');
    assert.match((up.end as { why: string }).why, /went up more than 3%.*USDC is in your private balance on Base/);
    ok('from Starknet it goes by way of Base, and a price that ran away leaves the money private there');
  }
  {
    const wrong = [{ ...buy, into: undefined }, { ...buy, into: { ...buy.into!, address: WALLET } }, { ...buy, into: { ...buy.into!, had: '-1' } }, { ...base, into: buy.into }, { ...buy, sale: true }];
    assert.deepEqual(parseFarBuys(JSON.stringify(wrong), WALLET), []);
    assert.equal(buysAcross('SOL')?.name, 'Solana');
    assert.ok(!buysAcross('ZEC') && !buysAcross('ETH') && !buysAcross('USDC'));
    const row = farMove(buy);
    assert.deepEqual([row.who, row.usd, row.symbol, row.network, row.gave!.amount, row.gave!.symbol, row.eta], ['Buying SOL', 20, 'SOL', 'Solana', '20', 'USDC', 'Leaving Base']);
    // What lands has no name on it, so one at a time.
    const other = { ...buy, id: `0x${'99'.repeat(32)}` };
    assert.ok(crowded([buy], other) && !crowded([buy], buy) && !crowded([{ ...buy, end: { state: 'unsure', why: '' } }], other) && !crowded([{ ...buy, into: { ...buy.into!, id: 'solana:bb' } }], other) && !crowded([base], other));
    assert.ok(crowded([{ ...sale0, from: { ...sale0.from, solana: { id: 'solana:aa', address: HOME } } }], other), 'a sale’s refund could land there too');
    assert.ok(!crowded([sale0], { ...sale0, id: other.id }), 'two sales were kept apart');
    // Circle's deliveries to one wallet can't be told apart until one has landed.
    const second = { ...stark0, id: other.id };
    assert.equal(crowded([stark0], second)?.id, stark0.id);
    assert.ok(!crowded([{ ...stark0, stage: 'landed' }], second) && !crowded([base], second), 'kept apart for nothing');
    ok('a damaged one is left out, and two are never bought into one account at once');
  }
  {
    // The bridge's answer is held to what was asked, and its price to the going one.
    const { requestSolQuote } = await import('../src/money/bridgeIn');
    const realFetch = globalThis.fetch;
    const asked: Record<string, unknown>[] = [];
    const change: { on: (d: Record<string, any>) => void } = { on: () => {} };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input instanceof Request ? input.url : input);
      if (u.includes('coingecko')) return new Response(JSON.stringify({ solana: { usd: 60 } }));
      if (u.includes('/api/bridge/solana')) {
        const b = JSON.parse(String(init!.body)) as { amount: string; refundTo: string; preview?: boolean };
        asked.push(b);
        const data: Record<string, any> = { requestId: ID, depositAddress: base.address, evmTxs: null, refundTo: b.refundTo, send: { amount: b.amount, symbol: 'USDC', chainId: 8453, usd: Number(b.amount) }, receive: { amount: '0.334', minimum: '0.33', symbol: 'SOL', assetId: 'sol', decimals: 9, usd: 20.02 }, feeUsd: 0.06, appFee: { bps: 15, usd: 0.03 }, timeSec: 1, bitcoin: false };
        change.on(data);
        return new Response(JSON.stringify({ ok: true, data }), { headers: { 'content-type': 'application/json' } });
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch;
    try {
      const ask = { ...bridgeable(8453, 'USDC')!, amount: '19.9', account: HOME, refundTo: WALLET };
      const q = await requestSolQuote(ask);
      assert.equal(q.receive.amount, '0.334');
      assert.deepEqual(asked[0], { chainId: 8453, symbol: 'USDC', asset: 'sol', amount: '19.9', recipient: HOME, refundTo: WALLET });
      await requestSolQuote(ask, true);
      assert.equal(asked[1]!.preview, true);
      for (const [spoil, how] of [
        [(d) => void (d.depositAddress = WALLET), 'the Gloam wallet itself'],
        [(d) => void (d.depositAddress = HOME), 'an address of another kind'],
        [(d) => void (d.refundTo = base.address), 'someone else’s refund'],
        [(d) => void (d.evmTxs = [{}]), 'something to sign'],
        [(d) => void (d.send.amount = '20'), 'another amount'],
        [(d) => void (d.send.chainId = 56), 'another network'],
        [(d) => void (d.send.symbol = 'USDT'), 'another coin'],
        [(d) => void (d.receive.assetId = 'usdc'), 'another coin landing'],
        [(d) => void (d.receive.decimals = 6), 'other decimals'],
        [(d) => void (d.requestId = 'x'), 'no number'],
      ] as [(d: Record<string, any>) => void, string][]) {
        change.on = spoil;
        await assert.rejects(requestSolQuote(ask), /didn't match what you asked for/, how);
      }
      change.on = () => {};

      // Typing asks nobody but the price list; the same amount from Starknet is planned on a price alone.
      const costs = async () => ({ relayFee: 100_000n, burnFee: 250_000n, price: { fastBps: 12, deliver: 52_691n } });
      const from = { into: { id: 'solana:aa', address: HOME, had: 0n }, starknet: { id: 's', address: '0x5', asset: 'usdc', symbol: 'USDC', decimals: 6, costs }, amountWei: 20_600_000n, land: buysAcross('SOL')!, coin: 'SOL', name: 'Solana' };
      const before = asked.length;
      const about = await quoteFar(from, {} as never);
      const [low, high] = [320_000_000n, 340_000_000n];
      assert.ok(about.quote!.amountOut > low && about.quote!.amountOut < high, String(about.quote!.amountOut));
      assert.equal(asked.length, before, 'typing an amount opened an address at the bridge');
      await assert.rejects(planFar({ into: from.into, solana: { id: 'solana:aa', address: HOME, asset: 'usdc', symbol: 'USDC', decimals: 6 }, amountWei: 20_000_000n, land: from.land, coin: 'SOL', name: 'Solana' }, { notes: [], owner: WALLET as `0x${string}`, engine: {} as never }), /Cash on Solana can't buy SOL yet/);
      ok('the bridge is held to the coin, the amount, the account and the refund that were asked for');
    } finally {
      globalThis.fetch = realFetch;
    }
  }
  {
    // Its ends in history are one row, and a trade: what left, for what is in the account.
    const { isMoveRecord, recordMove, recordPayee, withMove } = await import('../src/money/chains/moves');
    const { coinTrack, costOf } = await import('../src/money/portfolio');
    const net = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
    const rec = { v: 1 as const, chain: 'solana' as const, kind: 'add' as const, tx: '5'.repeat(88), asset: 'sol', amount: '333800000', got: '333800000', fee: '0', to: HOME, at: 2_000_000_060_000, explorer: null, usd: 20, trip: { id: ID, land: 'Solana' }, paid: { symbol: 'USDC', network: 'Base', amount: '20000000', decimals: 6 } };
    assert.ok(isMoveRecord(rec) && withMove([], rec).length === 1);
    for (const bad of [{ ...rec, paid: undefined }, { ...rec, trip: undefined }, { ...rec, chain: 'starknet', asset: 'usdc' }, { ...rec, paid: { ...rec.paid, amount: '-1' } }, { ...rec, kind: 'cashout' }]) assert.ok(!isMoveRecord(bad));
    assert.equal(recordPayee(rec), null);
    const left = cashOutRecord({ net, token: net.stables[0]!, amountWei: 20_000_000n, to: base.address, trip: { id: ID, address: base.address, land: 'Solana', symbol: 'SOL', got: '334000000', decimals: 9, wallet: HOME } } as unknown as Parameters<typeof cashOutRecord>[0], '0x1', 2_000_000_000_000);
    const out = sentMoves([left] as never[], {});
    assert.equal(out.length, 1, 'the cash that left was not in history');
    assert.equal(out[0]!.who, 'To your account on Solana');
    const both = [...out, recordMove(rec, 61)];
    assert.equal(foldTrips(both, new Set([ID])).length, 0);
    const [row, more] = foldTrips(both, new Set());
    assert.equal(more, undefined);
    assert.deepEqual([row!.kind, row!.who, row!.usd, row!.across, row!.symbol, row!.network, row!.gave], ['swap', 'Bought SOL', 20, true, 'SOL', 'Solana', { symbol: 'USDC', amount: '20', network: 'Base', units: 20 }]);
    const trades = tradedAcross([row!]);
    assert.deepEqual(trades, [{ at: 2_000_000_060_000, symbol: 'SOL', network: 'Solana', units: 0.3338, usd: 20 }]);
    // Counted against what the account holds, it has a price paid.
    const track = coinTrack([recordMove(rec, 61)]);
    assert.equal(track[0]!.units, 0.3338);
    const { cost } = costOf('SOL', { symbol: 'SOL', usd: 20.36, units: 0.3338 }, 61, track, trades);
    assert.ok(cost && Math.abs(cost.paid - 20) < 1e-9 && Math.abs(cost.gain - 0.3618) < 1e-6 && cost.other === 0, JSON.stringify(cost));
    // 0.1 SOL was waiting at the address and went private with it: held too, and not part of what 20 dollars bought.
    const plus = recordMove({ ...rec, amount: '433800000' }, 61);
    const beside = costOf('SOL', { symbol: 'SOL', usd: 26.46, units: 0.4338 }, 61, coinTrack([plus]), trades).cost;
    assert.ok(beside && Math.abs(beside.paid - 20) < 1e-9 && Math.abs(beside.units - 0.3338) < 1e-9 && Math.abs(beside.other - 0.1) < 1e-9, JSON.stringify(beside));
    assert.equal(plus.units, 0.3338);
    assert.match(recordMove(rec, 61).account!.fee!, /^0\.5%, plus the bridge’s$/);
    assert.match(recordMove({ ...rec, paid: { ...rec.paid, network: 'Starknet' } }, 61).account!.fee!, /both crossings/);
    // Not confirmed yet, or never made private: what did happen is told as it is.
    assert.deepEqual(foldTrips([...out, recordMove({ ...rec, pending: { blockhash: 'x' } })], new Set()).map((m) => m.kind).sort(), ['add', 'cashout']);
    assert.deepEqual(tradedAcross(foldTrips(out, new Set())), []);
    ok('one row in Activity once bought, and Invest knows what it cost');
  }
}

console.log(`selftest-far-buy: ${done} passed`);
