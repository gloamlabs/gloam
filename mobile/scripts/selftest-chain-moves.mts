/**
 * What the phone keeps of its Solana and Starknet accounts' moves
 * (src/money/chains/moves.ts), and the Activity rows made from it:
 *
 *  - the list opens only with its own account's key and id; anything else,
 *    or a changed byte, opens to nothing
 *  - one record per transaction, newest first, capped
 *  - a Solana move still confirming clears on landed, goes on failed or
 *    dropped (nothing moved), and stays while pending
 *  - rows say what the move said: the 0.5% on a Solana cash out, the relay's
 *    fee on Starknet, the dollar value only where a price gives one
 *
 * Run: npx tsx scripts/selftest-chain-moves.mts
 */
import assert from 'node:assert/strict';

import {
  KEEP_MOVES,
  isMoveRecord,
  isOwnersMovesKey,
  landedUnseen,
  linkPaid,
  linkUnsent,
  linkUsed,
  movesKey,
  movesStorageKey,
  openMoves,
  recordMove,
  sealMoves,
  settled,
  withMove,
  type ChainMoveRecord,
} from '../src/money/chains/moves.ts';

const seedA = new Uint8Array(32).fill(7);
const seedB = new Uint8Array(32).fill(8);
const idA = 'solana:aaaaaaaaaaaaaaaaaaaaaaaa';
const idB = 'starknet:bbbbbbbbbbbbbbbbbbbbbbbb';
const keyA = movesKey(seedA, idA);

const solCashOut: ChainMoveRecord = {
  v: 1,
  chain: 'solana',
  tx: '5'.repeat(88),
  kind: 'cashout',
  asset: 'sol',
  amount: '500000000',
  got: '497500000',
  fee: '2500000',
  to: 'HzBmGsdh5WkKDg2ZAgn6yW9pyXR3qbUHNLL2Jb1F1gA9',
  at: 1_766_000_000_000,
  explorer: 'https://solscan.io/tx/x',
  usd: 100,
};
const snPay: ChainMoveRecord = {
  v: 1,
  chain: 'starknet',
  tx: '0x4b1d',
  kind: 'out',
  asset: 'usdc',
  amount: '10000000',
  got: '10000000',
  fee: '250000',
  to: '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcde',
  at: 1_766_000_100_000,
  explorer: null,
  usd: null,
  first: true,
};

// Sealed: only its own key and id open it.
const sealed = sealMoves(keyA, idA, [solCashOut]);
assert.deepEqual(openMoves(keyA, idA, sealed), [solCashOut]);
assert.deepEqual(openMoves(movesKey(seedB, idA), idA, sealed), [], 'another account’s key');
assert.deepEqual(openMoves(movesKey(seedA, idB), idB, sealed), [], 'another id');
assert.deepEqual(openMoves(keyA, idB, sealed), [], 'the id is bound in');
const [v, n, b] = sealed.split('.');
const bytes = Buffer.from(b, 'base64');
bytes[3] ^= 1;
assert.deepEqual(openMoves(keyA, idA, `${v}.${n}.${bytes.toString('base64')}`), [], 'a changed byte');
assert.deepEqual(openMoves(keyA, idA, null), []);
assert.deepEqual(openMoves(keyA, idA, 'not sealed'), []);
assert.notEqual(sealMoves(keyA, idA, [solCashOut]), sealed, 'a fresh nonce each time');
assert.ok(!sealed.includes('HzBm') && !sealed.includes('500000000'), 'nothing readable');

// Records: malformed ones are dropped on open.
assert.ok(isMoveRecord(solCashOut) && isMoveRecord(snPay));
assert.ok(!isMoveRecord({ ...solCashOut, asset: 'eth' }));
assert.ok(!isMoveRecord({ ...snPay, asset: 'sol' }), 'Starknet lists no SOL');
assert.ok(!isMoveRecord({ ...solCashOut, amount: '-1' }));
assert.ok(!isMoveRecord({ ...solCashOut, kind: 'in' }));
assert.ok(!isMoveRecord({ ...solCashOut, explorer: 'javascript:alert(1)' }));
assert.ok(!isMoveRecord({ ...solCashOut, pending: { blockhash: '' } }));
assert.deepEqual(openMoves(keyA, idA, sealMoves(keyA, idA, [solCashOut, { ...snPay, at: 'soon' } as unknown as ChainMoveRecord])), [solCashOut]);

// Stellar: a private address is long, and only there, only for a payment.
const gs1 = `gs1.${'B'.repeat(1666)}.0123456789ab`;
const xlmPay: ChainMoveRecord = { ...snPay, chain: 'stellar', tx: 'ab'.repeat(32), to: gs1, fee: '0', got: '10000000', first: undefined };
delete (xlmPay as Partial<ChainMoveRecord>).first;
assert.ok(isMoveRecord(xlmPay));
assert.ok(!isMoveRecord({ ...xlmPay, chain: 'starknet' }), 'no address on Starknet is that long');
assert.ok(!isMoveRecord({ ...xlmPay, kind: 'cashout' }), 'nor one a cash out goes to');
assert.ok(!isMoveRecord({ ...xlmPay, asset: 'sol' }));
assert.ok(!isMoveRecord({ ...xlmPay, chain: 'ethereum' }));
const xlmRow = recordMove(xlmPay);
assert.equal(xlmRow.usd, 1, 'seven places');
assert.equal(xlmRow.network, 'Stellar');
assert.equal(xlmRow.account?.fee, 'Free');
assert.ok(xlmRow.who.length < 24, 'the row never holds the whole address');
const xlmOut = recordMove({ ...xlmPay, kind: 'cashout', to: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', amount: '100000000', got: '99500000', fee: '500000' });
assert.equal(xlmOut.account?.fee, '0.05 USDC (0.5%)');
assert.match(xlmOut.account!.sees, /Which private account it came from is not/);

// One per transaction, newest first, capped.
let list = withMove([], solCashOut);
list = withMove(list, snPay);
assert.deepEqual(list.map((r) => r.tx), [snPay.tx, solCashOut.tx]);
list = withMove(list, { ...solCashOut, at: snPay.at + 1 });
assert.equal(list.length, 2);
assert.equal(list[0].tx, solCashOut.tx);
let many: ChainMoveRecord[] = [];
for (let i = 0; i < KEEP_MOVES + 5; i++) many = withMove(many, { ...snPay, tx: `0x${(i + 1).toString(16)}`, at: 1_000 + i });
assert.equal(many.length, KEEP_MOVES);
assert.equal(many[0].tx, `0x${(KEEP_MOVES + 5).toString(16)}`, 'the newest stay');

// Pending Solana moves.
const pend: ChainMoveRecord = { ...solCashOut, pending: { blockhash: '9'.repeat(44) } };
assert.deepEqual(settled([pend, snPay], pend.tx, 'pending'), [pend, snPay]);
assert.equal(settled([pend, snPay], pend.tx, 'landed')[0].pending, undefined);
assert.deepEqual(settled([pend, snPay], pend.tx, 'dropped'), [snPay]);
assert.deepEqual(settled([pend, snPay], pend.tx, 'failed'), [snPay]);
assert.deepEqual(settled([solCashOut, snPay], solCashOut.tx, 'dropped'), [solCashOut, snPay], 'a confirmed move is never taken away');

// Rows.
const r1 = recordMove(solCashOut);
assert.equal(r1.kind, 'cashout');
assert.equal(r1.network, 'Solana');
assert.equal(r1.symbol, 'SOL');
assert.equal(r1.usd, 100, 'the value when it landed');
assert.equal(r1.who, 'To HzBmGs…1gA9');
assert.equal(r1.account?.fee, '0.0025 SOL (0.5%)');
assert.equal(r1.account?.got, '0.4975 SOL');
assert.ok(r1.id.startsWith('acct-solana-'));
assert.equal(r1.state, undefined);
assert.match(r1.account!.sees, /^Your private account, the address and the amount are public\.$/);

const r2 = recordMove(snPay);
assert.equal(r2.kind, 'out');
assert.equal(r2.usd, 10, 'a dollar is a dollar');
assert.equal(r2.account?.fee, '0.25 USDC');
assert.equal(r2.account?.got, '10.00 USDC');
assert.match(r2.account!.sees, /first payment/i);
assert.equal(recordMove({ ...snPay, first: undefined }).account?.sees, 'Only you and they can see this payment.');

const noPrice = recordMove({ ...solCashOut, usd: null });
assert.equal(noPrice.hiddenAmount, true, 'no made-up dollar value');
assert.equal(recordMove({ ...solCashOut, usd: null }, 200).usd, 100, "today's price when it had none");
assert.equal(recordMove({ ...solCashOut, kind: 'out', fee: '0', got: solCashOut.amount }).account?.fee, 'Free');
assert.equal(recordMove(pend).state, 'arriving');

// A claimed link: money in, named as a claim, never as the link's one-time account.
const snClaim: ChainMoveRecord = { ...snPay, tx: '0x77', kind: 'claim', amount: '9750000', got: '9750000', fee: '250000', first: undefined };
assert.ok(isMoveRecord(snClaim));
const rc = recordMove(snClaim);
assert.equal(rc.kind, 'in');
assert.equal(rc.who, 'Claimed a link');
assert.equal(rc.usd, 9.75);
assert.equal(rc.account?.fee, '0.25 USDC');
assert.equal(rc.account?.sees, 'The claim showed your private account on chain, never the link or who sent it.');
const solClaim = recordMove({ ...solCashOut, tx: '6'.repeat(88), kind: 'claim', amount: '250000000', got: '250000000', fee: '0', usd: 50 });
assert.equal(solClaim.kind, 'in');
assert.equal(solClaim.account?.fee, 'Free');
assert.ok(!isMoveRecord({ ...snClaim, kind: 'gift' }));
assert.equal(recordMove({ ...snClaim, back: true }).who, 'Took back a link');

// A link this account made: kept before it is paid, re-keyed to its payment, never dropped while unused.
const URL = 'https://www.gloam.trade/c#sn=tJ9Nxe1jVRCnF84UqMjEjoi9aYjr5zwJ44651nkNA';
const addr = '0x0abc000000000000000000000000000000000000000000000000000000000001';
const snLink: ChainMoveRecord = { ...snPay, tx: addr, to: addr, kind: 'link', amount: '5000000', got: '5000000', fee: '750000', first: undefined, link: URL };
assert.ok(isMoveRecord(snLink));
assert.ok(!isMoveRecord({ ...snLink, link: 'https://evil.example/c#claim=x' }), 'only a Starknet claim link');
assert.ok(!isMoveRecord({ ...snLink, link: undefined }), 'a link record holds its link');
assert.ok(!isMoveRecord({ ...snPay, link: URL }), 'only a link record holds one');
assert.ok(!isMoveRecord({ ...snLink, chain: 'solana' }), 'a Starknet link is not a Solana record');
assert.ok(!isMoveRecord({ ...snPay, used: 'claimed' }));
const rl = recordMove(snLink, undefined, idB);
assert.equal(rl.kind, 'out');
assert.equal(rl.who, 'Claim link');
assert.deepEqual(rl.account?.link, { url: URL, account: idB, paid: false });
let ll = withMove([], snLink);
ll = linkPaid(ll, addr, { tx: '0x99', fee: '750000', explorer: 'https://voyager.online/tx/0x99', at: snLink.at + 5 });
assert.equal(ll.length, 1);
assert.equal(ll[0].tx, '0x99');
assert.equal(recordMove(ll[0], undefined, idB).account?.link?.paid, true);
assert.deepEqual(linkPaid(ll, '0xnone', { tx: '0x1', fee: '0', explorer: null, at: 1 }), ll);
// Solana's: its own link, free, sealed the same way; a payment still confirming carries its mark, and one that never went out leaves.
const someHash = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const SOL_URL = 'https://www.gloam.trade/c#sol=tJC1g98ZH95SsJymHt7MgjDEKd4p6e1WYxLCnca9J';
const solAddr = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const solLink: ChainMoveRecord = { v: 1, chain: 'solana', tx: solAddr, to: solAddr, kind: 'link', asset: 'usdc', amount: '5000000', got: '5000000', fee: '0', at: snLink.at, explorer: null, usd: null, link: SOL_URL };
assert.ok(isMoveRecord(solLink));
assert.ok(!isMoveRecord({ ...solLink, link: URL }), 'a Solana record holds a Solana link');
assert.ok(!isMoveRecord({ ...snLink, link: SOL_URL }), 'a Starknet record holds a Starknet link');
assert.equal(recordMove(solLink, undefined, idB).account?.fee, 'Free');
assert.match(recordMove(solLink, undefined, idB).account?.sees ?? '', /Your private account and the link's one-time account show on chain/);
assert.equal(recordMove(solLink, undefined, idB).account?.link?.paid, false);
const sig = '7'.repeat(88);
let sl = linkPaid(withMove([], solLink), solAddr, { tx: sig, fee: '0', explorer: 'https://solscan.io/tx/x', at: snLink.at + 5, pending: { blockhash: someHash } });
assert.equal(sl[0].tx, sig);
assert.equal(recordMove(sl[0], undefined, idB).state, 'arriving');
assert.deepEqual(linkUnsent(sl, solAddr), sl, 'one under its payment stays');
assert.equal(settled(sl, sig, 'dropped').length, 0, 'one that can never land leaves');
sl = settled(sl, sig, 'landed');
assert.equal(sl[0].pending, undefined);
assert.equal(sl[0].link, SOL_URL);
assert.equal(linkUnsent(withMove([snPay], solLink), solAddr).length, 1, 'only that link leaves');
// Stellar's: free, and paid even when which transaction paid it isn't known.
const XLM_URL = 'https://www.gloam.trade/c#xlm=6nfHFeJAzyVVw44NRhVgWN29MkU19F8uwy7ubesKPSE6ySY';
const xlmLink: ChainMoveRecord = { ...solLink, chain: 'stellar', tx: 'xlm-link-0a1b2c3d4e5f', to: 'xlm-link-0a1b2c3d4e5f', link: XLM_URL };
assert.ok(isMoveRecord(xlmLink));
assert.ok(!isMoveRecord({ ...xlmLink, link: SOL_URL }), 'a Stellar record holds a Stellar link');
assert.equal(recordMove(xlmLink, undefined, idB).account?.link?.paid, false);
const xl = linkPaid(withMove([], xlmLink), xlmLink.to, { tx: landedUnseen(xlmLink.to), fee: '0', explorer: null, at: xlmLink.at + 5 });
assert.ok(isMoveRecord(xl[0]));
assert.equal(recordMove(xl[0], undefined, idB).account?.link?.paid, true);
assert.match(recordMove(xl[0], undefined, idB).account?.sees ?? '', /Who paid, who was paid and the amount do not show/);
// a full list never drops an unused link, and drops it once used
let full = ll;
for (let i = 0; i < KEEP_MOVES + 5; i++) full = withMove(full, { ...snPay, tx: `0x${(1000 + i).toString(16)}`, at: snLink.at + 100 + i, first: undefined });
assert.ok(full.some((x) => x.kind === 'link'), 'kept while unused');
assert.equal(full.length, KEEP_MOVES + 1);
full = linkUsed(full, URL, 'claimed');
assert.equal(full.find((x) => x.kind === 'link')?.used, 'claimed');
full = withMove(full, { ...snPay, tx: '0xfffff', at: snLink.at + 10_000, first: undefined });
assert.ok(!full.some((x) => x.kind === 'link'), 'dropped once used and oldest');
assert.equal(linkUsed(linkUsed([{ ...snLink, used: 'taken' }], URL, 'claimed'), URL, 'claimed')[0].used, 'taken', 'taken back stays taken back');

// Kept per signed-in account; deleting the account finds every list.
const slot = movesStorageKey('0xAbC', idA);
assert.equal(slot, `gloam.chain-moves.v1:0xabc:${idA}`);
assert.ok(isOwnersMovesKey(slot, '0xabc'));
assert.ok(!isOwnersMovesKey(slot, '0xab'));
assert.ok(!isOwnersMovesKey('gloam.solana-snapshot.v1:x', '0xabc'));

console.log('selftest-chain-moves: ok');
