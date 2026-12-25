/**
 * Wallet addresses to send to again (src/money/payees.ts):
 *
 *  - an address is only one of its own kind, written one way
 *  - the ones used most come first; your own and the saved ones are left out
 *  - an address that only looks like a known one is called out
 *  - saving: one entry per address, names that can't be confused, a limit;
 *    what is kept opens again for its own account only
 *  - a cash out to another network is written down under the address that was
 *    entered, never Relay's one-time deposit address, and older records, which
 *    don't say, are never offered
 *
 * Run: npx tsx scripts/selftest-payees.mts
 */
import './stub-images.mts';
import assert from 'node:assert/strict';

const { MAX_SAVED, decodeBook, encodeBook, lookAlike, nameProblem, oftenTo, payeeAddress, savedPayeesIn, withPayee, withoutPayee } = await import('../src/money/payees');
const { recordPayee } = await import('../src/money/chains/moves');
const { sentMoves } = await import('../src/money/history');
const { cashOutRecord, sentRecord } = await import('../src/money/spend');
const { MONEY_NETWORKS } = await import('../src/money/config');

const evm = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const evm2 = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const sol = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const stark = `0x04${'c3'.repeat(31)}`;

// One address, one way of writing it, one kind.
assert.equal(payeeAddress('evm', evm.toLowerCase()), evm);
assert.equal(payeeAddress('evm', ` ${evm} `), evm);
assert.equal(payeeAddress('evm', `${evm.slice(0, -1)}4`), null, 'a wrong checksum');
assert.equal(payeeAddress('evm', `0x${'0'.repeat(40)}`), null);
assert.equal(payeeAddress('evm', sol), null);
assert.equal(payeeAddress('solana', sol), sol);
assert.equal(payeeAddress('solana', evm), null);
assert.equal(payeeAddress('starknet', evm), null, 'an Ethereum address is lost money on Starknet');
assert.equal(payeeAddress('starknet', stark.toUpperCase().replace('0X', '0x')), stark);
assert.equal(payeeAddress('starknet', `0x${stark.slice(3)}`), stark, 'a dropped leading zero is the same address');

const G = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const gs1 = (body: string, check = '0123456789ab') => `gs1.${body.padEnd(1666, 'x')}.${check}`;
assert.equal(payeeAddress('stellar', ` ${G} `), G);
assert.equal(payeeAddress('stellar', `${G.slice(0, -1)}6`), null, 'a mistyped Stellar address');
assert.equal(payeeAddress('stellar', gs1('B')), null, 'a private address is not one to cash out to');
assert.equal(payeeAddress('stellar-private', gs1('B')), gs1('B'));
assert.equal(payeeAddress('stellar-private', gs1('B').replace('gs1', 'gst1')), null, 'a testnet one never saves as real');
assert.equal(payeeAddress('stellar-private', G), null);

// The most used first, then the latest.
const sent = [
  { kind: 'evm' as const, to: evm, at: 1 },
  { kind: 'evm' as const, to: evm.toLowerCase(), at: 2 },
  { kind: 'evm' as const, to: evm2, at: 9 },
  { kind: 'solana' as const, to: sol, at: 5 },
  { kind: 'solana-private' as const, to: sol, at: 6 },
  { kind: 'evm' as const, to: 'nonsense', at: 7 },
];
assert.deepEqual(oftenTo('evm', sent).map((o) => [o.to, o.count, o.at]), [[evm, 2, 2], [evm2, 1, 9]]);
assert.deepEqual(oftenTo('evm', sent, { own: [evm.toLowerCase()] }).map((o) => o.to), [evm2]);
assert.deepEqual(oftenTo('evm', sent, { saved: [{ kind: 'evm', to: evm, name: 'A', at: 1 }] }).map((o) => o.to), [evm2]);
assert.equal(oftenTo('solana', sent)[0]!.count, 1, 'a private account and a public address are never counted together');
assert.equal(oftenTo('evm', Array.from({ length: 20 }, (_, i) => ({ kind: 'evm' as const, to: `0x${(i + 1).toString(16).padStart(40, '1')}`, at: i }))).length, 6);

// Looks like one you know, and isn't.
const fake = `0x8335${'1'.repeat(32)}2913`;
assert.equal(lookAlike('evm', fake, [{ kind: 'evm', to: evm }]), evm);
assert.equal(lookAlike('evm', evm.toLowerCase(), [{ kind: 'evm', to: evm }]), null);
assert.equal(lookAlike('evm', evm2, [{ kind: 'evm', to: evm }]), null);
assert.equal(lookAlike('evm', fake, [{ kind: 'solana', to: sol }]), null);
assert.equal(lookAlike('solana', `9xQe${'a'.repeat(36)}VFin`, [{ kind: 'solana', to: sol }]), sol);

// Every private address on Stellar starts gs1., so that part alone never makes two alike.
assert.equal(lookAlike('stellar-private', gs1('BKq9', 'ffffffffffff'), [{ kind: 'stellar-private', to: gs1('Bz11') }]), null);
assert.equal(lookAlike('stellar-private', gs1('BKq9zz'), [{ kind: 'stellar-private', to: gs1('BKq9aa') }]), gs1('BKq9aa'));

// Saving.
let list = withPayee([], 'evm', evm.toLowerCase(), '  Cold   wallet ', 1);
assert.deepEqual(list, [{ kind: 'evm', to: evm, name: 'Cold wallet', at: 1 }]);
list = withPayee(list, 'evm', evm, 'Ledger', 2);
assert.equal(list.length, 1, 'saved again: renamed, not twice');
assert.equal(list[0]!.name, 'Ledger');
assert.throws(() => withPayee(list, 'evm', evm2, 'ledger', 3), /already use that name/);
assert.equal(withPayee(list, 'solana', sol, 'Ledger', 3).length, 2, 'the same name on another kind is fine');
assert.throws(() => withPayee(list, 'evm', evm2, '  ', 3), /name/);
assert.throws(() => withPayee(list, 'evm', evm2, 'x'.repeat(25), 3), /24/);
assert.throws(() => withPayee(list, 'starknet', evm, 'Wrong', 3), /check out/);
assert.equal(nameProblem('Ledger', list, 'evm', evm), null);
assert.deepEqual(withoutPayee(list, 'evm', evm.toLowerCase()), []);
assert.equal(withoutPayee(list, 'solana', evm).length, 1);
const full = Array.from({ length: MAX_SAVED }, (_, i) => ({ kind: 'solana-private' as const, to: sol, name: `n${i}`, at: i }));
assert.throws(() => withPayee(full, 'evm', evm, 'One more', 1), /Remove one/);

// Kept, per account; a damaged entry is dropped, never offered.
const read = (entries: unknown[]) => decodeBook(encodeBook({ list: entries as typeof list, removed: [] })).list;
assert.deepEqual(read(list), list);
assert.deepEqual(read([...list, { kind: 'evm', to: evm2.toLowerCase(), name: 'Changed', at: 1 }, { kind: 'starknet', to: evm, name: 'Wrong kind', at: 1 }]), list);
// Kept by the app before it remembered what was removed.
assert.deepEqual(decodeBook(new TextEncoder().encode(JSON.stringify({ v: 1, list }))), { list, removed: [] });
assert.deepEqual(decodeBook(new Uint8Array([1, 2, 3])).list, []);
const held = new Map<string, Uint8Array>();
const kept = savedPayeesIn((owner) => ({ get: async () => held.get(owner) ?? null, set: async (v) => void held.set(owner, v), clear: async () => void held.delete(owner) }));
await Promise.all([kept.save('0xa', 'evm', evm, 'One', 1), kept.save('0xa', 'solana', sol, 'Two', 2)]);
assert.equal((await kept.get('0xa')).length, 2, 'two saves at once both stay');
assert.deepEqual(await kept.get('0xb'), []);
await assert.rejects(kept.save('0xa', 'evm', evm2, 'One', 3));
assert.equal((await kept.remove('0xa', 'evm', evm, 4)).length, 1, 'a refused save stops nothing after it');
await kept.clear('0xa');
assert.deepEqual(await kept.get('0xa'), []);

// Solana and Starknet moves.
const move = { v: 1 as const, chain: 'starknet' as const, tx: '0x1', asset: 'usdc', amount: '1', got: '1', fee: '0', to: stark, at: 3, explorer: null, usd: null };
assert.deepEqual(recordPayee({ ...move, kind: 'out' }), { kind: 'starknet-private', to: stark, at: 3 });
assert.deepEqual(recordPayee({ ...move, kind: 'cashout' }), { kind: 'starknet', to: stark, at: 3 });
assert.deepEqual(recordPayee({ ...move, kind: 'cashout', to: evm, net: 8453 }), { kind: 'evm', to: evm, at: 3 });
assert.equal(recordPayee({ ...move, kind: 'link', link: 'https://www.gloam.trade/c#sn=x' }), null);
assert.equal(recordPayee({ ...move, kind: 'claim' }), null);

// Cash outs from the vaults: Relay's deposit address takes one order, so it must never come back as someone to pay.
const net = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
const token = net.stables[0]!;
const deposit = '0x00000000000000000000000000000000DeadBeef';
const plan = { net, token, amountWei: 5_000_000n, to: deposit as `0x${string}` };
const hash = `0x${'1'.repeat(64)}` as const;
const across = cashOutRecord({ ...plan, crossChain: { recipient: sol, destination: { chain: 'Solana' } } as never }, hash, 1_800_000_000_000);
assert.equal(across.sent?.to, sol);
assert.ok(!JSON.stringify(across).includes(deposit));
const rows = sentMoves([across, cashOutRecord({ ...plan, to: evm }, hash, 1_800_000_000_001), sentRecord('out', net, token, 5_000_000n, deposit, hash, hash, 1_800_000_000_002)], {});
const by = new Map(rows.map((m) => [m.to, m]));
assert.equal(by.get(sol)?.again, true);
assert.match(by.get(sol)!.who, / on Solana$/);
assert.equal(by.get(evm)?.again, true);
assert.equal(by.get(deposit)?.again, undefined, 'a record from before says nothing about its address, so it is not offered');

console.log('selftest-payees: ok');
