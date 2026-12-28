/**
 * Requests to be paid on Solana and Starknet (src/money/chains/requests.ts):
 *
 *  - links gloam.trade made read back whole, and the ones made here are the same
 *    text gloam.trade makes for the same request (the fixtures below are its own)
 *  - a cut, changed, newer or test network link says so, and never fills anything in
 *  - neither chain's link reads as the other's, nor any other Gloam link as either
 *  - what pays one: the coin it names, on its chain, with enough when any account
 *    has, and never the account that asks while there is another
 *  - the camera, Paste and a link that opens the app all know one
 *
 * Run: npx tsx scripts/selftest-chain-requests.mts
 */
import assert from 'node:assert/strict';

import type { ChainKey } from '../src/money/chains/keys.ts';
import { chainRequestLink, DAMAGED_REQUEST, isChainRequest, NEWER_REQUEST, readChainRequest, type ChainRequest } from '../src/money/chains/requests.ts';
import { base58Bytes, base58Text, fnv1a } from '../src/money/chains/claimLinks.ts';
import { askedFor, carryRequest, chainPots, noPotFor, potForRequest } from '../src/money/sources.ts';
import { readScanned } from '../src/money/scanned.ts';

const { readIncoming } = await import('../src/links/opened');

const SITE = 'https://www.gloam.trade/app/vault?tab=move&mode=pay#';
const SOL = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const STARK = '0x469034c7ab03bd4b2ba0b4b56b6bd9c5e3a6e0fd9e3b3e4d1a1f6c0f3e2d1c0';
// Made by gloam.trade's own code (lib/solanaRings/claimLink, lib/starknetPrivacy/requestLink).
const WEB = {
  // 25 USDC, a note with an emoji and a name
  solana: `${SITE}solreq=2GcexcNb8xbJxXrCSaomFCsokQgcEypkVkirDBPPRM5Zmi3FBBVCythTwcCr32kfequiy1ro5t3PCgz1v9fUXcB9qoZVYmbdmZTjUh`,
  // ZEC, no amount, no note
  solanaAny: `${SITE}solreq=y9U9T9QBXKRmNTRCKeeFvnU1RisQ8sRcDMPmAnaoxWXAge4qjmVHeLLP`,
  // 12.50 USDC, a note and a name
  starknet: `${SITE}snreq=7w73QTepYoLjNjxW7S1SjC182WQ7S5D56kQyeECMGGioVMvS1jHkyoYM62m12M34e6gVb3PBcdc9L`,
  sepolia: `${SITE}snreq=yN3Fk21PzjqWipzz7m42qtyoAEunu5rNKQ1RsjoMEQR1LT1hmTyg1jbB`,
};
const read = (text: string): ChainRequest => {
  const r = readChainRequest(text);
  assert.ok(r?.ok, text);
  return r.request;
};
const why = (text: string) => {
  const r = readChainRequest(text);
  assert.ok(r && !r.ok, text);
  return r.why;
};
let passed = 0;
const step = (name: string, run: () => void) => {
  run();
  passed++;
  console.log(`ok ${name}`);
};

step('links gloam.trade made read back whole', () => {
  const a = read(WEB.solana);
  assert.deepEqual([a.chain, a.to, a.asset.id, a.amount, a.note], ['solana', SOL, 'usdc', 25_000_000n, 'Invoice 42, caf\u00e9 \ud83e\uddfe']);
  const b = read(WEB.solanaAny);
  assert.deepEqual([b.chain, b.to, b.asset.id, b.amount, b.note], ['solana', SOL, 'zec', null, '']);
  const c = read(WEB.starknet);
  assert.deepEqual([c.chain, c.to, c.asset.id, c.amount, c.note], ['starknet', STARK, 'usdc', 12_500_000n, 'Rent']);
  assert.equal(read(`Pay me $25.00 privately on Gloam: ${WEB.solana} thanks`).to, SOL, 'inside a message');
  assert.equal(read(WEB.starknet.replace('#', '%23')).to, STARK, 'with the # handed over encoded');
});

step('a link made here is the one gloam.trade makes', () => {
  assert.equal(chainRequestLink({ chain: 'solana', to: SOL, asset: 'zec', amount: null }), WEB.solanaAny);
  for (const [chain, to, asset] of [['solana', SOL, 'sol'], ['solana', SOL, 'usdt'], ['solana', '11111111111111111111111111111112', 'usdc'], ['starknet', STARK, 'usdc'], ['starknet', `0x0${STARK.slice(2)}`, 'usdc']] as const)
    for (const amount of [null, 1n, 12_345_678n, (1n << 64n) - 1n]) {
      const r = read(chainRequestLink({ chain, to, asset, amount }));
      assert.deepEqual([r.chain, r.to, r.asset.id, r.amount, r.note], [chain, chain === 'starknet' ? STARK : to, asset, amount, '']);
    }
  for (const bad of [{ to: 'nope' }, { to: SOL.slice(0, 20) }, { asset: 'eurc' }, { amount: 0n }, { amount: 1n << 64n }]) assert.throws(() => chainRequestLink({ chain: 'solana', to: SOL, asset: 'usdc', amount: 1n, ...bad }));
  assert.throws(() => chainRequestLink({ chain: 'starknet', to: SOL, asset: 'usdc', amount: null }), 'a Solana address on Starknet');
  assert.throws(() => chainRequestLink({ chain: 'starknet', to: '0x0', asset: 'usdc', amount: null }));
});

step('a cut, changed, newer or test link says so', () => {
  assert.equal(why(WEB.solana.slice(0, -1)), DAMAGED_REQUEST);
  assert.equal(why(WEB.solana.slice(0, -30)), DAMAGED_REQUEST);
  assert.equal(why(`${SITE}solreq=`), DAMAGED_REQUEST);
  assert.equal(why(`${SITE}snreq=${'2'.repeat(5000)}`), DAMAGED_REQUEST, 'far too long is not even tried');
  const body = WEB.solana.split('solreq=')[1];
  for (let i = 0; i < body.length; i += 7) assert.equal(why(`${SITE}solreq=${body.slice(0, i)}${body[i] === 'A' ? 'B' : 'A'}${body.slice(i + 1)}`), DAMAGED_REQUEST, `letter ${i} changed`);
  assert.equal(why(WEB.sepolia), 'This request is for a test network, not Starknet.');
  // The same body with one thing changed and its check made right again.
  const forged = (at: number, to: number) => {
    const b = base58Bytes(WEB.solanaAny.split('solreq=')[1])!;
    b[at] = to;
    b.set(fnv1a(b.subarray(0, b.length - 4)), b.length - 4);
    return `${SITE}solreq=${base58Text(b)}`;
  };
  assert.equal(why(forged(0, 2)), NEWER_REQUEST);
  assert.equal(why(forged(2, 9)), NEWER_REQUEST, 'a coin this app has never heard of');
  assert.equal(why(forged(3, 2)), NEWER_REQUEST, 'a flag this app has never heard of');
});

step('no other link reads as one, and neither chain as the other', () => {
  const [sol, sn] = [WEB.solana.split('solreq=')[1], WEB.starknet.split('snreq=')[1]];
  assert.equal(why(`${SITE}snreq=${sol}`), DAMAGED_REQUEST);
  assert.equal(why(`${SITE}solreq=${sn}`), DAMAGED_REQUEST);
  for (const other of ['https://www.gloam.trade/r#a8Kd93LmQ2', `https://www.gloam.trade/c#sol=${sol}`, `https://www.gloam.trade/c#sn=${sn}`, `${SITE}to=gloamr2.abc&amount=5&chain=base-mainnet`, `https://evil.example/app/vault?x=1#solreq=${sol}`, SOL, STARK, '@ada', ''])
    assert.equal(readChainRequest(other), null, other);
  assert.equal(isChainRequest(WEB.solana.slice(0, -9)), true, 'a cut one is still known as a request, so it can be said');
});

step('what they wrote is safe to show', () => {
  const said = (note: string) => {
    const b = base58Bytes(WEB.solanaAny.split('solreq=')[1])!;
    const text = new TextEncoder().encode(note);
    const head = Uint8Array.from([...b.subarray(0, 36), text.length, ...text, 0]);
    return readChainRequest(`${SITE}solreq=${base58Text(Uint8Array.from([...head, ...fnv1a(head)]))}`);
  };
  const ok = (note: string) => {
    const r = said(note);
    assert.ok(r?.ok);
    return r.request.note;
  };
  assert.equal(ok('  two\n\nlines \u202egnorw\u200b '), 'two lines gnorw', 'no line breaks, nothing invisible, nothing turned round');
  assert.equal(Array.from(ok('x'.repeat(200))).length, 80);
  const b = base58Bytes(WEB.solanaAny.split('solreq=')[1])!;
  const head = Uint8Array.from([...b.subarray(0, 36), 2, 0xff, 0xfe, 0]);
  assert.equal(why(`${SITE}solreq=${base58Text(Uint8Array.from([...head, ...fnv1a(head)]))}`), DAMAGED_REQUEST, 'bytes that are no text');
});

const acct = (chain: ChainKey, id: string, address: string, balances: Record<string, bigint>) => ({ id, chain, address, balances });
const one = acct('solana', 's1', 'one-address', { usdc: 5_000_000n, usdt: 90_000_000n });
const two = acct('solana', 's2', 'two-address', { usdc: 60_000_000n, sol: 1_000_000_000n });
const star = acct('starknet', 'k1', `0x0${STARK.slice(2)}`, { usdc: 900_000_000n });

step('what pays one', () => {
  const pots = chainPots([one, two, star]);
  const usdc = read(WEB.solana);
  const pick = (r: ChainRequest, own?: string, from = pots) => {
    const x = potForRequest(from, r, own);
    return x && `${x.account.id}:${x.asset.id}`;
  };
  assert.equal(pick(usdc), 's2:usdc', 'enough of the coin it names, never dollars of another');
  assert.equal(pick(usdc, 's1'), 's2:usdc', 'the account picked has too little');
  assert.equal(pick({ ...usdc, amount: 1_000_000n }, 's1'), 's1:usdc', 'the account picked has enough');
  assert.equal(pick({ ...usdc, amount: 500_000_000n }), 's2:usdc', 'nobody has enough: the fullest, and Send says so');
  assert.equal(pick({ ...usdc, amount: null }), 's2:usdc');
  assert.equal(pick(read(WEB.solanaAny)), null, 'no ZEC anywhere');
  assert.equal(pick({ ...usdc, to: 'two-address', amount: 1_000_000n }), 's1:usdc', 'not the account that asks');
  assert.equal(pick(read(WEB.starknet)), 'k1:usdc', 'your only account asks: Send says it is your own');
  assert.equal(pick(usdc, undefined, chainPots([star])), null);
});

step('filled in to the last unit', () => {
  const r = read(WEB.solana);
  assert.deepEqual(carryRequest(r, '3', null), { typed: '25', to: SOL, asLink: false, step: 'review', note: r.note });
  assert.equal(carryRequest({ ...r, amount: 1n }, '0', null).typed, '0.000001');
  const open = { ...r, amount: null, note: '' };
  assert.deepEqual(carryRequest(open, '3', null), { typed: '0', to: SOL, asLink: false, step: 'amount' });
  assert.deepEqual(carryRequest(open, '3', { symbol: 'USDT', stable: true }), { typed: '3', to: SOL, asLink: false, step: 'review' }, 'dollars typed stay dollars');
  assert.deepEqual(carryRequest(open, '3', { symbol: 'ETH', stable: false }), { typed: '0', to: SOL, asLink: false, step: 'amount' }, '3 ETH is not $3');
  assert.equal(carryRequest(open, '0', { symbol: 'USDC', stable: true }).step, 'amount');
});

step('and said', () => {
  const r = read(WEB.solana);
  assert.equal(askedFor(r), '25.00 USDC');
  assert.equal(askedFor(read(WEB.solanaAny)), 'ZEC');
  assert.match(noPotFor(r, { unread: ['solana'], failed: [] }), /still loading/);
  assert.match(noPotFor(r, { unread: [], failed: [{ chain: 'solana' }] }), /load/);
  assert.match(noPotFor(r, { unread: ['starknet'], failed: [] }), /no private USDC there/);
});

step('the camera, Paste and an opened link know one', () => {
  for (const link of [WEB.solana, WEB.starknet, WEB.solana.replace('www.', '')]) {
    assert.equal(readScanned(link).kind, 'request', link);
    assert.equal(readIncoming(link)?.kind, 'request', link);
  }
  assert.equal(readIncoming(WEB.solana.replace('https://www.gloam.trade', 'https://gloam.trade.evil.example')), null);
});

console.log(`${passed} passed`);
