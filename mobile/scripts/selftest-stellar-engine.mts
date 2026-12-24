/**
 * The Stellar part of the hidden chains page (scripts/chains/stellar.ts), run
 * from the bundle the app ships. Offline: what an account opens, and everything
 * refused before a node or the relay is asked. `--live` also reads an empty
 * account on testnet (read only).
 *
 * The addresses below were made by gloam.trade's own code (app/src/lib/stellarPrivate
 * account.ts and keys.ts) from the same seeds, so a phone that opened anything
 * else would show a person an empty account in place of theirs.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { CHAINS_SOURCE } from '../src/money/chains/engine.generated';

const g = globalThis as Record<string, any>;
const live = process.argv.includes('--live');
const asked: string[] = [];
const realFetch = globalThis.fetch;
g.window = globalThis;
g.location = { origin: 'https://www.gloam.trade', href: 'https://www.gloam.trade/', protocol: 'https:' };
g.fetch = (input: any, init?: any) => {
  const url = new URL(typeof input === 'string' ? input : (input.url ?? String(input)), 'https://www.gloam.trade/').href;
  asked.push(url);
  return live ? realFetch(url, init) : Promise.reject(new Error('offline'));
};
(0, eval)(CHAINS_SOURCE);
const ask = (req: object): Promise<any> => g.gloamChains.handle(req);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const refused = (req: object, words: RegExp) => assert.rejects(ask(req), words);

const VECTORS = [
  ['code', 'd8678f02d8901dc445e84cc1b48e46b2b875725089d50e9905d0bbb1fe3c0bca', 'f0ae945087dccc40147b2c48b9fbc6863195c306ebdb12ff60ac2d0f524c515f'],
  ['passkey', '1d08376b14f9cc2e3e5350b82c98230396ce262ce5b6489aec241f0aa3927efd', '0c710eb589c7337896423b4fa7a0e1f930462f81eb343964448aea43833ea216'],
  ['wallet', '65b95b822572a012aecfe724197474cba5e89cd1d4a3c225d6432212fc44275a', 'b7764248bdba6c91bacf8d2a373733ffac785312fe252933e1d982a67875bb93'],
] as const;
const tags: Record<string, string> = {};
for (const [id, seed, want] of VECTORS) {
  const r = await ask({ op: 'stellar.open', id, seed, network: 'testnet' });
  assert.equal(sha(r.address), want, `${id}: the account gloam.trade opens`);
  assert.equal(r.network, 'testnet');
  assert.ok(r.address.startsWith('gst1.'));
  tags[id] = r.address;
}

// Mainnet is never answered with testnet: no pinned vault, no account, and not asking is mainnet.
await refused({ op: 'stellar.open', id: 'main', seed: VECTORS[0][1] }, /isn't open on Stellar yet/);
await refused({ op: 'stellar.open', id: 'main', seed: VECTORS[0][1], network: 'mainnet' }, /isn't open on Stellar yet/);
await refused({ op: 'stellar.balances', id: 'main' }, /not open/);
await refused({ op: 'stellar.open', id: 'bad', seed: 'zz', network: 'testnet' }, /malformed/);

// Refused on this phone, before anything is asked of anyone.
const to = tags.passkey!;
const pay = { op: 'stellar.pay', id: 'code', to, asset: 'usdc', amount: '10000000' };
for (const amount of ['0', '-1', '1.5', '', 'abc', '01', undefined]) await refused({ ...pay, amount }, /Enter an amount/);
await refused({ ...pay, amount: '9'.repeat(25) }, /too large/);
await refused({ ...pay, asset: 'xlm' }, /does not list/);
await refused({ ...pay, to: tags.code }, /your own private address/);
await refused({ ...pay, to: `${to.slice(0, -1)}${to.endsWith('0') ? '1' : '0'}` }, /isn't a whole Gloam private address/);
await refused({ ...pay, to: `gs1.${to.slice(5)}` }, /isn't a whole Gloam private address/);
await refused({ op: 'stellar.payTeam', id: 'code', people: [] }, /from 1 to 25/);
await refused({ op: 'stellar.payTeam', id: 'code', people: Array.from({ length: 26 }, () => ({ to, amount: '1' })) }, /from 1 to 25/);
await refused({ op: 'stellar.payTeam', id: 'code', people: [{ to, amount: '1' }, { to: tags.code, amount: '1' }] }, /your own private address/);
await refused({ op: 'stellar.cashOut', id: 'code', to: 'GABC', amount: '1', feeBps: 0 }, /isn't a Stellar address/);
await refused({ op: 'stellar.cashOut', id: 'code', to: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', amount: '1', feeBps: 101 }, /Read the fee again/);
await refused({ op: 'stellar.cashOut', id: 'code', to: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', amount: '1' }, /Read the fee again/);
await refused({ ...pay, to: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' }, /public Stellar address.*Nothing was sent/);
await refused({ op: 'stellar.cashOut', id: 'code', to: `M${'A'.repeat(68)}`, amount: '1', feeBps: 0 }, /start with M.*Nothing was sent/);

// The same said while typing, as a reason and not an error.
const fits = async (to: unknown, kind: string) => (await ask({ op: 'stellar.destination', id: 'code', to, kind })).problem as string | null;
assert.equal(await fits(to, 'pay'), null);
assert.match((await fits(tags.code, 'pay')) ?? '', /your own/);
assert.match((await fits(`${to.slice(0, -1)}${to.endsWith('0') ? '1' : '0'}`, 'pay')) ?? '', /isn't a whole/);
assert.match((await fits('GABC', 'cashout')) ?? '', /isn't a Stellar address/);

// This account's address as a link: the text and the digits a QR code holds say the same.
const links = await ask({ op: 'stellar.request', id: 'code' });
assert.match(links.url, /^https:\/\/www\.gloam\.trade\/app\/vault\?tab=move&mode=pay#xlmreq=[1-9A-HJ-NP-Za-km-z]+$/);
assert.match(links.qr, /#xlmreq=[0-9]{2900,4200}$/);
for (const text of [links.url, links.qr, ` ${links.qr}\n`]) assert.deepEqual(await ask({ op: 'stellar.readRequest', id: 'passkey', text }), { to: tags.code, amount: null, note: '', name: '' });
const due = await ask({ op: 'stellar.request', id: 'code', amount: '125000000', note: 'Design work', name: 'Yomi' });
assert.deepEqual(await ask({ op: 'stellar.readRequest', id: 'passkey', text: due.url }), { to: tags.code, amount: '125000000', note: 'Design work', name: 'Yomi' });
await refused({ op: 'stellar.request', id: 'code', amount: '0' }, /Enter an amount/);
await refused({ op: 'stellar.readRequest', id: 'code', text: links.url.slice(0, -5) }, /cut off or damaged/);
await refused({ op: 'stellar.readRequest', id: 'code', text: 'https://www.gloam.trade/c#xlm=abc' }, /isn't a payment link/);

// Claim links, against ones gloam.trade's own code made (12.5 USDC, the same secret): read, unlocked and refused here.
const at = (body: string) => `https://www.gloam.trade/c#xlm=${body}`;
const OPEN_LINK = at('6oyL2jBEwR4k1pnPYARqRoufs5yyZysdE3Kidr7fCrUnRY7');
const LOCKED_LINK = at('XY4BhojBCj7krr9scCpSM8h6TXqrQqPcp6QZaRFKanbrngbSq1vSFmJRuCrSQKtNcYiZucCnu6PBwKugbuVhp'); // phrase '  Blue  “Harbor” Seven '
const OLD_VAULT = at('6oyZW4dMVEay2bwC7hToEkCrNHu2dtYjWrUJ46V2rJX7piQ');
const MAIN_LINK = at('6nfHFeJAzyVVw44NRhVgWN29MkU19F8uwy7ubesKPSE6ySY');
assert.deepEqual(await ask({ op: 'stellar.readLink', id: 'code', link: LOCKED_LINK }), { locked: true, asset: 'usdc', amount: '125000000' });
assert.deepEqual(await ask({ op: 'stellar.unlockLink', id: 'code', link: LOCKED_LINK, phrase: 'BLUE "harbor"   seven' }), { link: OPEN_LINK });
await refused({ op: 'stellar.unlockLink', id: 'code', link: LOCKED_LINK, phrase: 'blue harbor seven' }, /Wrong phrase/);
await refused({ op: 'stellar.claimLink', id: 'code', link: LOCKED_LINK }, /locked/);
for (const op of ['stellar.readLink', 'stellar.claimLink', 'stellar.linkGo']) {
  await refused({ op, id: 'code', link: OPEN_LINK.slice(0, -1) }, /cut short or mistyped/);
  await refused({ op, id: 'code', link: OLD_VAULT }, /earlier version of Gloam on Stellar/);
  await refused({ op, id: 'code', link: MAIN_LINK }, /This link is for Stellar, which/);
  await refused({ op, id: 'code', link: links.url }, /cut short or mistyped/);
}
// With no account open it is a mainnet link, and mainnet isn't open yet: never read on testnet instead.
await refused({ op: 'stellar.readLink', link: MAIN_LINK }, /isn't open in Gloam yet. Keep the link/);
await refused({ op: 'stellar.readLink', link: OPEN_LINK }, /isn't open in Gloam yet. Keep the link/);
const made = await ask({ op: 'stellar.linkStart', id: 'code', amount: '20000000' });
const again = await ask({ op: 'stellar.linkStart', id: 'code', amount: '20000000' });
assert.match(made.url, /^https:\/\/www\.gloam\.trade\/c#xlm=[1-9A-HJ-NP-Za-km-z]{40,60}$/);
assert.match(made.address, /^xlm-link-[0-9a-f]{12}$/);
assert.notEqual(made.url, again.url);
assert.notEqual(made.address, again.address);
for (const amount of ['0', '-1', '1.5', '']) await refused({ op: 'stellar.linkStart', id: 'code', amount }, /Enter an amount/);
assert.deepEqual(asked, [], 'nothing was asked of a node or of Gloam');

if (live) {
  const b = await ask({ op: 'stellar.balances', id: 'code' });
  assert.deepEqual(b, { balances: { usdc: '0' }, waiting: [] });
  assert.deepEqual((await ask({ op: 'stellar.history', id: 'code' })).rows, []);
  // gloam.trade's relay isn't on for the testnet vault: said, not guessed.
  console.log('relay', await ask({ op: 'stellar.relay', id: 'code' }));
  await refused(pay, /more than your private balance/);
  assert.deepEqual(await ask({ op: 'stellar.readLink', id: 'code', link: made.url }), { locked: false, asset: 'usdc', amount: '20000000', holds: '0', used: false });
  assert.deepEqual(await ask({ op: 'stellar.claimLink', id: 'code', link: made.url }), { state: 'empty' });
  // Nothing to pay it with: said as not sent, so the app can forget the link.
  const unpaid = await ask({ op: 'stellar.linkGo', id: 'code', link: made.url });
  assert.equal(unpaid.state, 'not_sent');
  assert.match(unpaid.message, /more than your private balance/);
  console.log('asked', [...new Set(asked.map((u) => new URL(u).host + new URL(u).pathname))].join(' '));
}
assert.deepEqual(await ask({ op: 'stellar.close', id: 'code' }), { closed: true });
await refused({ op: 'stellar.balances', id: 'code' }, /not open/);
console.log('stellar engine: the web\'s accounts, and every refusal');
process.exit(0);
