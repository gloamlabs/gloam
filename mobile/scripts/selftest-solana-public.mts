/**
 * Money in the open at a Solana address (src/money/chains/solanaPublic, and the
 * engine's solana.at, solana.waiting and solana.putBack), run with the phone's own engine:
 *
 *  - what waits at the account's own address is each listed coin, by the relay's own minimums
 *  - only the token asked for, only the address's own, never frozen, never dust
 *  - putting it back builds one deposit the relay's own rules accept
 *    (app/src/lib/solanaRings/relayPolicy), for all of it, into this account
 *  - once it is gone there is nothing to put back, and nothing is sent
 *
 * The relay and the balances are stood in for; the rest is read from Solana. Nothing is sent.
 * Run: npx tsx scripts/selftest-solana-public.mts
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { base58 } from '@scure/base';

import { LEAST_PUT_BACK, LEAST_SOL_PUT_BACK, readTokenAccount, tokensAt, waitingAt } from '../src/money/chains/solanaPublic.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const need = createRequire(import.meta.url);
let n = 0;
const ok = async (name: string, f: () => void | Promise<void>) => {
  await f();
  n++;
  console.log(`ok  ${name}`);
};

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const someone = base58.encode(randomBytes(32));

/** A token account's 165 bytes. */
function bytesOf(mint: string, owner: string, amount: bigint, state = 1): Uint8Array {
  const b = new Uint8Array(165);
  b.set(base58.decode(mint), 0);
  b.set(base58.decode(owner), 32);
  new DataView(b.buffer).setBigUint64(64, amount, true);
  b[108] = state;
  return b;
}

await ok('a token account is read whole, and anything else is not one', () => {
  assert.deepEqual(readTokenAccount(bytesOf(USDC, someone, 5_000_000n)), { mint: USDC, owner: someone, amount: 5_000_000n, frozen: false });
  assert.equal(readTokenAccount(bytesOf(USDC, someone, 1n, 2))!.frozen, true);
  assert.equal(readTokenAccount(bytesOf(USDC, someone, 1n, 0)), null);
  assert.equal(readTokenAccount(new Uint8Array(82)), null);
});

await ok('only that token, only theirs, never frozen, never dust, most first', () => {
  const other = base58.encode(randomBytes(32));
  const list = [
    { account: 'small', data: readTokenAccount(bytesOf(USDC, someone, 200_000n)) },
    { account: 'big', data: readTokenAccount(bytesOf(USDC, someone, 9_000_000n)) },
    { account: 'dust', data: readTokenAccount(bytesOf(USDC, someone, 99_999n)) },
    { account: 'frozen', data: readTokenAccount(bytesOf(USDC, someone, 9_000_000n, 2)) },
    { account: 'usdt', data: readTokenAccount(bytesOf(USDT, someone, 9_000_000n)) },
    { account: 'theirs', data: readTokenAccount(bytesOf(USDC, other, 9_000_000n)) },
    { account: 'none', data: null },
  ];
  assert.deepEqual(tokensAt(list, { owner: someone, mint: USDC }), [{ account: 'big', amount: 9_000_000n }, { account: 'small', amount: 200_000n }]);
});

await ok('what waits is told by coin, as much as one go moves, and never what the relay leaves', () => {
  const assets = [{ id: 'sol', mint: null }, { id: 'usdc', mint: USDC }, { id: 'usdt', mint: USDT }];
  const list = [
    { account: 'a', data: readTokenAccount(bytesOf(USDC, someone, 2_000_000n)) },
    { account: 'b', data: readTokenAccount(bytesOf(USDC, someone, 5_000_000n)) },
    { account: 'c', data: readTokenAccount(bytesOf(USDT, someone, 99_999n)) },
  ];
  assert.deepEqual(waitingAt(someone, 1_000_000n, list, assets), { sol: 1_000_000n, usdc: 5_000_000n, usdt: 0n });
  assert.deepEqual(waitingAt(someone, 999_999n, [], assets), { sol: 0n, usdc: 0n, usdt: 0n });
});

/* ------------------------------------------------------------------ the phone's engine */

// The web's own rules for what the relay pays for, read where they live. Their packages are the phone's.
type Loose = { _resolveFilename: (request: string, ...rest: unknown[]) => string };
const resolve = (Module as unknown as Loose)._resolveFilename;
const mine = { id: here, filename: path.join(here, 'x.js'), paths: [path.join(here, '../node_modules')] };
(Module as unknown as Loose)._resolveFilename = function (request, ...rest) {
  if (request.startsWith('@/')) return resolve.call(this, path.join(here, '../../app/src', request.slice(2)), ...rest);
  if (request.startsWith('@solana/') || request.startsWith('@heliuslabs/')) return resolve.call(this, request, mine, false);
  return resolve.call(this, request, ...rest);
};
const { checkSponsoredTransaction, RELAYED_DEPOSIT_MIN } = need('../../app/src/lib/solanaRings/relayPolicy.ts') as { RELAYED_DEPOSIT_MIN: Record<string, bigint>; checkSponsoredTransaction: (wire: Uint8Array, relayer: string) => { ok: boolean; reason?: string; kind?: string; depositor?: string } };
const { getTransactionDecoder } = need('@solana/kit') as typeof import('@solana/kit');

const RELAYER = '8kvtHN7Ygt53MQPSvhcKMWBVtkrV57qsxMV68oSdRWkd';
const ORIGIN = 'https://www.gloam.trade';
const w = { down: false, sol: new Map<string, number>(), at: new Map<string, bigint>(), sent: [] as Uint8Array[], me: '' };
const real = globalThis.fetch;
const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const stand: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const text = typeof init?.body === 'string' ? init.body : input instanceof Request && input.method === 'POST' ? await input.clone().text() : '';
  if (url.startsWith(`${ORIGIN}/api/solana/relay`)) {
    if (!text) return reply({ ok: true, on: true, funded: true, relayer: RELAYER, network: 'mainnet', priorityMicroLamports: 10_000 });
    const wire = Uint8Array.from(Buffer.from(String((JSON.parse(text) as Record<string, unknown>).transaction ?? (JSON.parse(text) as Record<string, unknown>).tx), 'base64'));
    w.sent.push(wire);
    // Refused before anything is sent: this test never lets one out.
    return new Response(JSON.stringify({ ok: false, error: { message: 'Stopped here by the test.' }, maybeSent: false }), { status: 400, headers: { 'content-type': 'application/json' } });
  }
  if (text.includes('"getBalance"')) return w.down ? new Response('', { status: 503 }) : reply({ jsonrpc: '2.0', id: 1, result: { value: w.sol.get((JSON.parse(text) as { params: [string] }).params[0]) ?? 0 } });
  if (text.includes('getTokenAccountsByOwner')) {
    const [owner, { programId }] = (JSON.parse(text) as { params: [string, { programId: string }] }).params;
    const has = w.at.get(owner) ?? 0n;
    const list = has && programId.startsWith('Tokenkeg') ? [{ pubkey: base58.encode(new Uint8Array(32).fill(7)), account: { data: [Buffer.from(bytesOf(USDC, owner, has)).toString('base64'), 'base64'] } }] : [];
    return reply({ jsonrpc: '2.0', id: 1, result: { value: list } });
  }
  if (text.includes('sendTransaction')) throw new Error('This test sends nothing.');
  return real(input, init);
};

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.self = globalThis;
g.isSecureContext = true; // the phone's page is one (https), and Solana's library asks
g.location = { origin: ORIGIN, href: `${ORIGIN}/`, protocol: 'https:', host: 'www.gloam.trade' };
globalThis.fetch = stand;
const { CHAINS_SOURCE } = await import('../src/money/chains/engine.generated.ts');
vm.runInThisContext(CHAINS_SOURCE);
const engine = (g.gloamChains as { handle: (req: Record<string, unknown>) => Promise<Record<string, unknown>> }).handle;

await ok('what sits at an address is told in the open, and only for a real one', async () => {
  w.at.set(someone, 12_340_000n);
  assert.deepEqual(await engine({ op: 'solana.at', address: someone, asset: 'usdc' }), { amount: '12340000' });
  assert.deepEqual(await engine({ op: 'solana.at', address: someone, asset: 'usdt' }), { amount: '0' });
  await assert.rejects(engine({ op: 'solana.at', address: '0x1234', asset: 'usdc' }));
  w.sol.set(someone, 890_881);
  assert.deepEqual(await engine({ op: 'solana.at', address: someone, asset: 'sol' }), { amount: '890881' });
  assert.deepEqual(await engine({ op: 'solana.at', address: RELAYER, asset: 'sol' }), { amount: '0' });
  await assert.rejects(engine({ op: 'solana.at', address: someone, asset: 'doge' }));
});

const { address } = (await engine({ op: 'solana.open', id: 'solana:test', seed: randomBytes(32).toString('hex') })) as { address: string };

await ok('with nothing there, nothing is sent', async () => {
  assert.equal((await engine({ op: 'solana.putBack', id: 'solana:test', asset: 'usdc' })).state, 'none');
  assert.equal(w.sent.length, 0);
});

await ok('all of it goes back in one deposit the relay’s own rules accept', async () => {
  w.at.set(address, 49_750_000n);
  const said = await engine({ op: 'solana.putBack', id: 'solana:test', asset: 'usdc' }).then(() => 'sent', (e: Error) => e.message);
  assert.doesNotMatch(said, /may still go through/i, 'a refusal before the send read as maybe sent');
  assert.equal(w.sent.length, 1, said);
  const verdict = checkSponsoredTransaction(w.sent[0]!, RELAYER);
  assert.ok(verdict.ok, verdict.reason);
  assert.equal(verdict.kind, 'deposit');
  assert.equal(verdict.depositor, address);
  // The amount is in the deposit's own bytes, little end first.
  const amount = new Uint8Array(8);
  new DataView(amount.buffer).setBigUint64(0, 49_750_000n, true);
  assert.ok(Buffer.from(getTransactionDecoder().decode(w.sent[0]!).messageBytes).includes(Buffer.from(amount)), 'the deposit is for another amount');
});

await ok('the least of each coin is the least the relay moves', () => {
  assert.deepEqual({ sol: LEAST_SOL_PUT_BACK, usdc: LEAST_PUT_BACK, usdt: LEAST_PUT_BACK, zec: LEAST_PUT_BACK }, { ...RELAYED_DEPOSIT_MIN });
});

await ok('the engine tells what waits at the account, and says when it could not look', async () => {
  w.sol.set(address, 420_000_000);
  assert.deepEqual(await engine({ op: 'solana.waiting', id: 'solana:test' }), { waiting: { sol: '420000000', usdc: '49750000', usdt: '0', zec: '0' } });
  w.down = true;
  await assert.rejects(engine({ op: 'solana.waiting', id: 'solana:test' }), /slow to answer/);
  w.down = false;
  await assert.rejects(engine({ op: 'solana.waiting', id: 'solana:other' }), /not open/);
});

await ok('SOL goes in by the same rules, all of it, and none under the least', async () => {
  const before = w.sent.length;
  const said = await engine({ op: 'solana.putBack', id: 'solana:test', asset: 'sol' }).then(() => 'sent', (e: Error) => e.message);
  assert.equal(w.sent.length, before + 1, said);
  const wire = w.sent[before]!;
  const verdict = checkSponsoredTransaction(wire, RELAYER);
  assert.ok(verdict.ok, verdict.reason);
  assert.equal(verdict.kind, 'deposit');
  assert.equal(verdict.depositor, address);
  const amount = new Uint8Array(8);
  new DataView(amount.buffer).setBigUint64(0, 420_000_000n, true);
  assert.ok(Buffer.from(getTransactionDecoder().decode(wire).messageBytes).includes(Buffer.from(amount)), 'the deposit is for another amount');
  w.sol.set(address, 999_999);
  assert.equal((await engine({ op: 'solana.putBack', id: 'solana:test', asset: 'sol' })).state, 'none');
  assert.equal(w.sent.length, before + 1);
});

console.log(`selftest-solana-public: ${n} passed`);
process.exit(0);
