/**
 * Cashing out a Starknet private balance to another network
 * (src/money/chains/cashOutTo.ts, scripts/chains/cctpOut.ts), with Gloam's
 * relay, Circle and Starknet faked: no request leaves the process.
 *
 *  - the networks, their USDC and Circle's contracts are gloam.trade's own list
 *    (app/src/lib/starknetPrivacy/cctp.ts)
 *  - the burn is felt for felt a real forwarded one that Circle delivered on Base
 *    (Starknet tx 0x5788b313...b18df)
 *  - one-time accounts are the ones gloam.trade derives (pinned from its code);
 *    the next one is the first not on chain, and a node that can't say stops it
 *  - costs match gloam.trade's (pinned), and the review's three numbers add up
 *  - addresses that can't be paid there are refused
 *  - the relay is handed one body, signed by the one-time account for exactly
 *    those calls, and the proof pays only that account and the relay
 *  - nothing is proved when the address is screened, the network is paused, the
 *    price went up past what the review said, or the balance is short
 *  - an answer lost after the send is "may still go through" and is not sent
 *    again; "busy" sends the same body again; a refusal is a plain failure
 *  - every maybe-sent error says "may still go through", the SDK's own too: the
 *    words the sheets look for before they offer a second slide
 *  - it has arrived only when Circle says its mint is complete
 *
 * Run: npx tsx scripts/selftest-starknet-out.mts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { StarknetError } from '@gloamtrade/sdk/starknet';
import { OutsideExecutionVersion, RpcProvider, ec, num, outsideExecution, typedData, type Call } from 'starknet';

import { OUT_CHAINS, STARKNET_MINTER, STARKNET_USDC, outAddressProblem, outCalls, outChain, outCosts, outDeliveryFrom, outInfoFrom, outSlack, shownFees } from '../src/money/chains/cashOutTo.ts';
import { unitsText } from '../src/money/chains/rules.ts';
import { cashOutTo, nextOneTime, oneTimeKeys, postBurn, signBurn, type OutAsk, type OutDeps } from './chains/cctpOut.ts';
import { sureOrNot } from './chains/unsure.ts';

let n = 0;
const ok = async (name: string, f: () => void | Promise<void>) => {
  await f();
  n++;
  console.log(`ok  ${name}`);
};

const here = path.dirname(fileURLToPath(import.meta.url));
const webFile = (f: string) => readFileSync(path.join(here, '../../app/src/lib', f), 'utf8');
const web = webFile('cctp.ts') + webFile('starknetPrivacy/cctp.ts');
const RELAY = '0x25a6c9f0c15ef30c139065096b4b8e563e6b86191fd600a4f0616df8f22fb77';
const TO = `0x${'ab'.repeat(20)}`;
const MAINNET = '0x534e5f4d41494e';
const KEY = 0x73423d42143a5db5f810bd372e00610f7bf1a7d03aa3969859abbb7a32f6336n;

await ok("the networks are gloam.trade's, with its USDC and domains", () => {
  const rows = [...web.matchAll(/evm\((\d+), "([^"]+)", (\d+), "(0x[0-9a-fA-F]{40})"/g)].map((m) => ({ chainId: Number(m[1]), name: m[2], domain: Number(m[3]), usdc: m[4]!.toLowerCase() }));
  assert.ok(rows.length >= 13, 'the web list was read');
  for (const c of OUT_CHAINS) assert.deepEqual(rows.find((r) => r.chainId === c.chainId), { chainId: c.chainId, name: c.name, domain: c.domain, usdc: c.usdc }, c.name);
  assert.ok(web.includes(STARKNET_MINTER) && web.includes(STARKNET_USDC), "Circle's contracts on Starknet");
  for (const c of [/EVM_TOKEN_MESSENGER_V2 = "(0x\w+)"/, /EVM_MESSAGE_TRANSMITTER_V2 = "(0x\w+)"/]) assert.match(outAddressProblem(OUT_CHAINS[0]!, c.exec(web)![1]!)!, /contract/);
});

await ok('the burn is felt for felt a real one Circle delivered on Base', () => {
  const real = ['0x4115db', '0x0', '0x6', '0xbf28261a6d5ff846f5a61d13d7de9840', '0x294e6248', STARKNET_USDC, '0x0', '0x0', '0xe671', '0x0', '0x3e8', '0x1', '0x636374702d666f727761726400000000000000000000000000000000000000', '0x0', '0x1'];
  const [approve, burn, pay] = outCalls({ amount: 0x4115dbn, chain: outChain(8453)!, to: '0x294e6248bf28261a6d5ff846f5a61d13d7de9840', circle: 0xe671n, relayer: RELAY, burnFee: 250_000n });
  assert.deepEqual(burn!.calldata.map(BigInt), real.map(BigInt));
  assert.deepEqual([burn!.contractAddress, burn!.entrypoint], [STARKNET_MINTER, 'deposit_for_burn_with_hook']);
  assert.deepEqual([approve!.contractAddress, approve!.entrypoint, ...approve!.calldata], [STARKNET_USDC, 'approve', STARKNET_MINTER, '0x4115db', '0x0']);
  assert.deepEqual([pay!.contractAddress, pay!.entrypoint, ...pay!.calldata], [STARKNET_USDC, 'transfer', RELAY, num.toHex(250_000), '0x0']);
});

await ok('one-time accounts are the ones gloam.trade derives', () => {
  const pinned = [
    [0, '0x6254f5858e5d03eb3491b71e0f449ba408a46a3ef7776a5ee46579ee372d0a2', '0x24ab408170132cb9cf55e4bcddeca79d7ee70a9a31eab34b697402295105ac8'],
    [1, '0x66cbe3ab9b38686c91270f902f94798386b8f18a694609209e5bbdf1acbd573', '0x6a02e12ae8e596e471ef84056ec2c921a939276af66b370cc69fed40fd97868'],
    [7, '0x1ec9443f9937bdc3cce316fcdbf28436ea6a90f3ce388e12b72a7ed0e790e38', '0x75c4ad21f9751a44f1d0d5a25593d8f0356dde4ce6f7db15fa6a27c74efd8de'],
  ] as const;
  for (const [i, pub, address] of pinned) {
    const k = oneTimeKeys(KEY, i);
    assert.deepEqual([k.publicKey, k.address], [pub, address], `index ${i}`);
  }
});

const missing = () => Object.assign(new Error('Contract not found'), { code: 20 });
const node = (accountKey: bigint, used: number, broken = -1) => {
  const at = new Map(Array.from({ length: 24 }, (_, i) => [BigInt(oneTimeKeys(accountKey, i).address), i]));
  return Object.assign(new RpcProvider({ nodeUrl: 'https://node.invalid/rpc', chainId: MAINNET as never }), {
    getChainId: async () => MAINNET as never,
    getClassHashAt: async (a: string) => {
      const i = at.get(BigInt(a))!;
      if (i === broken) throw Object.assign(new Error('down'), { code: -32000 });
      if (i < used) return '0x1';
      throw missing();
    },
  }) as unknown as RpcProvider;
};

await ok("the next one-time account is the first not on chain, and a node that can't say stops the look", async () => {
  assert.equal((await nextOneTime(11n, node(11n, 0))).index, 0);
  assert.equal((await nextOneTime(12n, node(12n, 11))).index, 11);
  assert.equal((await nextOneTime(13n, node(13n, 3, 5))).index, 3, 'an error past the first free one changes nothing');
  await assert.rejects(nextOneTime(14n, node(14n, 3, 2)), /down/);
});

const ANSWER = {
  ok: true,
  on: true,
  network: 'mainnet',
  relayer: RELAY,
  fee: '250000',
  destinations: [
    { domain: 6, chainId: 8453, fastBps: 12, forward: { low: '53448', med: '54072', high: '55121' } },
    { domain: 0, chainId: 1, fastBps: 12, forward: { low: '492808', med: '680422', high: '868036' } },
    { domain: 3, chainId: 42161, fastBps: null, forward: { low: '1', med: '1', high: '1' } },
    { domain: 2, chainId: 10, fastBps: 12, forward: null },
    { domain: 5, chainId: 792703809, fastBps: 12, forward: { low: '1', med: '1', high: '1' } },
  ],
};

await ok('prices are read strictly: only fully priced networks, and anything odd is off', () => {
  const i = outInfoFrom(ANSWER);
  assert.deepEqual([i.on, i.burnFee, i.relayer], [true, 250_000n, RELAY]);
  assert.deepEqual(i.prices, { 8453: { fastBps: 12, deliver: 55_121n }, 1: { fastBps: 12, deliver: 868_036n } });
  for (const bad of [null, {}, { ...ANSWER, on: false }, { ...ANSWER, network: 'sepolia' }, { ...ANSWER, relayer: null }, { ...ANSWER, fee: 250000 }, { ...ANSWER, fee: '-1' }, { ...ANSWER, destinations: 'x' }]) assert.equal(outInfoFrom(bad).on, false);
});

await ok("costs are gloam.trade's, and the three numbers on the review add up", () => {
  const base = { fastBps: 12, deliver: 55_121n };
  assert.deepEqual(outCosts(5_000_000n, base, 250_000n, 250_000n), { circle: 61_121n, gloam: 500_000n, spent: 5_500_000n, arrives: 4_938_879n });
  assert.equal(outCosts(4_265_435n, base, 0n, 0n)!.circle, 5_119n + 55_121n, 'the fast fee is rounded up');
  assert.equal(outCosts(50_000n, base, 0n, 0n), null, 'nothing would arrive');
  assert.equal(outCosts(0n, base, 0n, 0n), null);
  for (let a = 1_000_000n; a < 60_000_000n; a += 1_234_567n) {
    const c = outCosts(a, base, 250_000n, 250_000n)!;
    const cents = (v: bigint) => Math.round(Number(unitsText(v, 6, true).replace(/,/g, '')) * 100);
    assert.equal(cents(c.arrives) + cents(shownFees(c, 6)), cents(c.spent), `at ${a}`);
    assert.equal(c.spent - c.arrives, c.circle + c.gloam);
  }
  assert.equal(outSlack(60_000n), 10_000n);
  assert.equal(outSlack(900_000n), 90_000n);
});

await ok("addresses that can't be paid there are refused", () => {
  const b = outChain(8453)!;
  assert.equal(outAddressProblem(b, TO), null);
  assert.equal(outAddressProblem(b, ' 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02914 '.toLowerCase()), null);
  assert.match(outAddressProblem(b, '')!, /Enter an address/);
  assert.match(outAddressProblem(b, 'HzBmGsdh5WkKDg2ZAgn6yW9pyXR3qbUHNLL2Jb1F1gA8')!, /Solana address/);
  assert.match(outAddressProblem(b, '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcd')!, /Starknet address/);
  assert.match(outAddressProblem(b, '0x1234')!, /Not an address on Base/);
  assert.match(outAddressProblem(b, `0x${'0'.repeat(40)}`)!, /Not an address on Base/);
  assert.match(outAddressProblem(b, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913')!, /contract/);
  assert.match(outAddressProblem(b, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'.replace('fCD', 'fcD'))!, /check out/, 'capitals that do not add up');
});

type Seen = { posts: string[]; proofs: Parameters<OutDeps['prove']>[0][]; needs: bigint[]; confirmed: string[]; screened: number };
type Reply = () => Response | Promise<Response>;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const refusal = (status: number, code: string, message = code) => json({ ok: false, error: { code, message } }, status);
const landed: Reply = () => json({ ok: true, txHash: '0xabc', domain: 6 });
function world(o: { info?: unknown; allowed?: boolean; burn?: Reply[]; relayer?: string; holds?: () => Promise<void>; confirm?: () => Promise<number>; key?: bigint } = {}) {
  const seen: Seen = { posts: [], proofs: [], needs: [], confirmed: [], screened: 0 };
  const replies = [...(o.burn ?? [landed])];
  const accountKey = o.key ?? KEY;
  const deps: OutDeps = {
    fetcher: (async (url: string, init?: { body?: string }) => {
      if (url.endsWith('/api/screen')) {
        seen.screened++;
        return json({ allowed: o.allowed ?? true });
      }
      if (url.endsWith('/api/starknet/cctp')) return json(o.info ?? ANSWER);
      assert.ok(url.endsWith('/api/starknet/cctp/burn'), url);
      seen.posts.push(init!.body!);
      assert.ok(replies.length, 'posted more often than expected');
      return replies.shift()!();
    }) as unknown as typeof fetch,
    origin: 'https://www.gloam.trade',
    accountKey,
    provider: node(accountKey, 1),
    relay: async () => ({ fee: 250_000n, relayer: o.relayer ?? RELAY }),
    holds: async (need) => {
      seen.needs.push(need);
      await o.holds?.();
    },
    settle: async () => 77,
    prove: async (p) => {
      seen.proofs.push(p);
      return { call: { contractAddress: '0x40337b1', entrypoint: 'apply_actions', calldata: ['1', 2n] } as unknown as Call, proof: { proofFacts: ['17'], data: 'AAAA' } };
    },
    confirm: async (tx) => {
      seen.confirmed.push(tx);
      return (await o.confirm?.()) ?? 80;
    },
    pauseMs: 1,
  };
  return { deps, seen };
}
const ask = (over: Partial<OutAsk> = {}): OutAsk => ({ chainId: 8453, to: TO, amount: 5_000_000n, maxSpent: 5_500_000n, arrives: 4_938_879n, ...over });

await ok('one body goes to the relay, signed by the one-time account for exactly those calls', async () => {
  const { deps, seen } = world();
  const done = await cashOutTo(deps, ask());
  assert.deepEqual(done, { txHash: '0xabc', arrives: 4_938_879n, fee: 561_121n });
  assert.deepEqual([seen.posts.length, seen.proofs.length, seen.needs, seen.confirmed, seen.screened], [1, 1, [5_500_000n], ['0xabc'], 1]);
  const one = oneTimeKeys(KEY, 1);
  assert.deepEqual(seen.proofs[0], { at: 77, to: one.address, amount: 5_250_000n, relayer: RELAY, fee: 250_000n }, 'the proof pays the one-time account the burn and its fee, and the relay');
  const b = JSON.parse(seen.posts[0]!);
  assert.deepEqual(b.apply, { contractAddress: '0x40337b1', entrypoint: 'apply_actions', calldata: ['0x1', '0x2'] });
  assert.deepEqual(b.proof, { proofFacts: ['0x11'], proof: 'AAAA' });
  assert.equal(b.deploy, one.publicKey);
  assert.deepEqual([b.outside.contractAddress, b.outside.entrypoint], [one.address, 'execute_from_outside_v2']);
  const cd = b.outside.calldata.map(BigInt) as bigint[];
  const [caller, nonce, after, before] = cd as [bigint, bigint, bigint, bigint];
  assert.equal(caller, BigInt(RELAY), 'only the relay may send it');
  assert.ok(before - after === 660n, 'for ten minutes');
  const pub = ec.starkCurve.getPublicKey(num.toHex(one.key).slice(2).padStart(64, '0'), false);
  const signedFor = (to: string) => {
    const calls = outCalls({ amount: 5_000_000n, chain: outChain(8453)!, to, circle: 61_121n, relayer: RELAY, burnFee: 250_000n });
    const td = outsideExecution.getTypedData(MAINNET as never, { caller: num.toHex(caller), execute_after: Number(after), execute_before: Number(before) }, num.toHex(nonce), calls, OutsideExecutionVersion.V2);
    return ec.starkCurve.verify(new ec.starkCurve.Signature(cd.at(-2)!, cd.at(-1)!), typedData.getMessageHash(td, one.address).slice(2).padStart(64, '0'), pub);
  };
  assert.ok(signedFor(TO), 'signed for this address');
  assert.ok(!signedFor(`0x${'cd'.repeat(20)}`), 'and for no other');
});

await ok('nothing is signed for any chain but Starknet mainnet', async () => {
  const sepolia = new RpcProvider({ nodeUrl: 'https://node.invalid/rpc', chainId: '0x534e5f5345504f4c4941' as never });
  await assert.rejects(signBurn(oneTimeKeys(KEY, 0), RELAY, [], sepolia), /Nothing was sent/);
});

await ok('nothing is proved when it is screened, paused, dearer than the review said, or more than the balance', async () => {
  const cases: [string, ReturnType<typeof world>, Partial<OutAsk>, RegExp][] = [
    ['screened', world({ allowed: false }), {}, /can't use Gloam/],
    ['paused', world({ info: { ...ANSWER, on: false } }), {}, /paused/],
    ['not priced now', world(), { chainId: 42161 }, /Arbitrum is paused/],
    ['not listed', world(), { chainId: 56 }, /doesn't cash out to that network/],
    ['another relay', world({ relayer: '0x77' }), {}, /relay just changed/],
    ["Gloam's fee went up", world({ info: { ...ANSWER, fee: '300000' } }), {}, /fee just went up/],
    ["Circle's went up", world({ info: { ...ANSWER, destinations: [{ ...ANSWER.destinations[0]!, forward: { low: '1', med: '2', high: '90000' } }] } }), {}, /fee just went up/],
    ['less than the fee', world(), { amount: 50_000n, maxSpent: 550_000n, arrives: 1n }, /less than the transfer fee/],
    ['a contract', world(), { to: outChain(8453)!.usdc }, /contract/],
    ['short', world({ holds: () => Promise.reject(new Error('The private balance is too low.')) }), {}, /too low/],
  ];
  for (const [name, w, over, says] of cases) {
    await assert.rejects(cashOutTo(w.deps, ask(over)), (e: Error & { maybeSent?: boolean }) => says.test(e.message) && !e.maybeSent, name);
    assert.deepEqual([w.seen.proofs.length, w.seen.posts.length], [0, 0], `${name}: nothing proved or sent`);
  }
  // a cent of drift in Circle's price is not a reason to stop
  const drift = world({ info: { ...ANSWER, destinations: [{ ...ANSWER.destinations[0]!, forward: { low: '1', med: '2', high: '60121' } }] } });
  assert.equal((await cashOutTo(drift.deps, ask())).arrives, 4_933_879n, 'and what arrives is told as it is');
});

await ok('an answer lost after the send is never sent again, and says it may still go through', async () => {
  const lost: [string, Reply][] = [
    ['no answer', () => Promise.reject(new Error('Network request failed'))],
    ['a gateway timeout', () => new Response('<html>', { status: 504 })],
    ['an answer that is not one', () => json({ ok: true })],
    ['sent already', () => refusal(409, 'already_sent')],
    ['the node failed as it was handed over', () => refusal(502, 'send_failed')],
    ['the node never answered the relay', () => refusal(502, 'relay_failed')],
  ];
  for (const [name, reply] of lost) {
    const { deps, seen } = world({ burn: [reply] });
    await assert.rejects(cashOutTo(deps, ask()), (e: Error & { maybeSent?: boolean }) => e.maybeSent === true && /may still go through/i.test(sureOrNot(e).message), name);
    assert.equal(seen.posts.length, 1, `${name}: posted once`);
  }
});

await ok('busy sends the same body again; a refusal is a plain failure', async () => {
  const busy = world({ burn: [() => refusal(503, 'relay_busy'), () => refusal(502, 'upstream_unavailable'), landed] });
  await cashOutTo(busy.deps, ask());
  assert.equal(busy.seen.posts.length, 3);
  assert.equal(new Set(busy.seen.posts).size, 1, 'the same body');
  assert.equal(busy.seen.proofs.length, 1, 'one proof');
  const always = world({ burn: Array.from({ length: 4 }, () => () => refusal(503, 'relay_busy', 'Busy.')) });
  await assert.rejects(cashOutTo(always.deps, ask()), (e: Error & { maybeSent?: boolean }) => e.message === 'Busy.' && !e.maybeSent);
  for (const [status, code] of [[422, 'not_relayable'], [429, 'rate_limited'], [422, 'would_fail'], [403, 'screened']] as const) {
    const w = world({ burn: [() => refusal(status, code, `No: ${code}`)] });
    await assert.rejects(cashOutTo(w.deps, ask()), (e: Error & { maybeSent?: boolean }) => e.message === `No: ${code}` && !e.maybeSent);
  }
  await assert.rejects(postBurn((async () => new Response('no', { status: 413 })) as unknown as typeof fetch, '', '{}', 1), (e: Error & { maybeSent?: boolean }) => /Nothing was sent/.test(e.message) && !e.maybeSent);
});

await ok('a transaction Starknet reverted is not reported as sent', async () => {
  const { deps } = world({ confirm: () => Promise.reject(new StarknetError('reverted', 'Starknet reverted it.')) });
  await assert.rejects(cashOutTo(deps, ask()), /reverted/);
});

await ok("every maybe-sent error says so, the SDK's own words too", () => {
  const says = (m: string) => sureOrNot(new StarknetError('relay_failed', m, true)).message;
  assert.equal(says("Gloam's Starknet relay didn't answer. Check the balance before sending again."), "Gloam's Starknet relay didn't answer. It may still go through, so check the balance before sending again.");
  assert.equal(says('That was already sent.'), 'That was already sent. It may still go through, so check the balance before sending again.');
  const own = "Starknet hasn't confirmed it yet. It may still go through, so check the balance (or starknetTxStatus) before you try again.";
  assert.equal(says(own), own);
  assert.match(sureOrNot({}).message, /^It may still go through/);
});

await ok("it has arrived only when Circle's mint is complete", () => {
  assert.deepEqual(outDeliveryFrom({ ok: true, status: 'complete', forwardState: 'COMPLETE', destinationMintTxHash: '0x1' }), { state: 'arrived' });
  // Circle can go on saying CONFIRMED after the money landed: the mint it names is what counts.
  const mint = `0x${'5e'.repeat(32)}`;
  assert.deepEqual(outDeliveryFrom({ ok: true, status: 'complete', forwardState: 'CONFIRMED', destinationMintTxHash: mint }), { state: 'arrived', tx: mint });
  assert.equal(outDeliveryFrom({ ok: true, status: 'complete', forwardState: 'FAILED', destinationMintTxHash: mint }).state, 'waiting');
  assert.equal(outDeliveryFrom({ ok: true, status: 'pending', destinationMintTxHash: mint }).state, 'waiting');
  for (const j of [null, { ok: true, status: 'pending' }, { ok: true, status: 'complete', forwardState: 'PENDING' }, { ok: true, status: 'complete', forwardState: null }, { ok: false, status: 'complete', forwardState: 'COMPLETE' }]) assert.equal(outDeliveryFrom(j).state, 'waiting');
});

console.log(`\n${n} passed`);
