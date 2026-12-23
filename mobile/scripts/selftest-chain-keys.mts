/**
 * Solana and Starknet private-account seeds on the phone (src/money/chains/keys.ts)
 * match gloam.trade's, computed here with WebCrypto the way the web does
 * (app/src/lib/solanaRings/gloamRoot accountSeedFromRoot, backupCodeFor;
 * @gloamtrade/sdk starknetSeedFromGloamRoot):
 *
 *  - seeds from a code root and a passkey root, both chains, indexes 0 and 3
 *  - a code the web makes reads back to its secret, with dashes, spaces, case
 *    and O/I/L stand-ins; a typo, a wrong length and a stray character fail
 *  - the backup's `solana` list: malformed entries and repeats left out
 *
 * Run: npx tsx scripts/selftest-chain-keys.mts
 */
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { SOLANA_ASSETS } from '@gloamtrade/sdk/solana';
import { STARKNET_ASSETS, starknetSeedFromGloamRoot } from '@gloamtrade/sdk/starknet';

import { MAIN_VAULT } from '../../app/src/lib/stellarPrivate/deployment';
import { CHAIN_ASSETS, OPEN_CHAINS, STELLAR_OPEN, chainList, chainNamed } from '../src/money/chains/assets';

import { noCodes } from '../src/money/chains/codes';
import { backupCodeFor, ownerCodesIn, secretFromBackupCode, seedFromRoot, solanaCodesIn } from '../src/money/chains/keys';
import { sourcesFrom } from '../src/money/chains/sources';

const subtle = webcrypto.subtle;
const STELLAR_SALT = /ROOT_SALT = utf8ToBytes\("([^"]+)"\)/.exec(readFileSync(new URL('../../app/src/lib/stellarPrivate/account.ts', import.meta.url), 'utf8'))![1]!;
const enc = new TextEncoder();
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

// Solana's as the web has it; Stellar's is the same under its own name (app/src/lib/stellarPrivate/account ROOT_SALT, read below).
async function webSolanaSeed(root: Uint8Array, kind: string, index: number, salt = 'gloam/solana-account/root/v1') {
  const key = await subtle.importKey('raw', root, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(salt), info: enc.encode(`${kind}/account/${index}`) }, key, 256));
}

async function webCode(secret: Uint8Array) {
  const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const d = new Uint8Array(await subtle.digest('SHA-256', new Uint8Array([...enc.encode('gloam/solana-backup-code/v1:'), ...secret])));
  const bytes = new Uint8Array([...secret, ...d.slice(0, 4)]);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.match(/.{4}/g)!.join('-');
}

for (let i = 0; i < 20; i++) {
  const root = webcrypto.getRandomValues(new Uint8Array(i % 2 ? 16 : 32));
  for (const kind of ['code', 'passkey'] as const) {
    for (const index of [0, 3]) {
      assert.equal(hex(seedFromRoot('solana', root, kind, index)), hex(await webSolanaSeed(root, kind, index)), 'solana seed');
      assert.equal(hex(seedFromRoot('starknet', root, kind, index)), hex(await starknetSeedFromGloamRoot(root, kind, index)), 'starknet seed');
      assert.equal(hex(seedFromRoot('stellar', root, kind, index)), hex(await webSolanaSeed(root, kind, index, STELLAR_SALT)), 'stellar seed');
    }
  }
  assert.notEqual(hex(seedFromRoot('solana', root, 'code')), hex(seedFromRoot('starknet', root, 'code')), 'chains differ');
}

for (let i = 0; i < 50; i++) {
  const secret = webcrypto.getRandomValues(new Uint8Array(16));
  const code = await webCode(secret);
  assert.equal(backupCodeFor(secret), code, 'phone writes the web code');
  assert.equal(hex(secretFromBackupCode(code)!), hex(secret), 'code reads back');
  assert.equal(hex(secretFromBackupCode(` ${code.toLowerCase().replace(/-/g, ' ')} `)!), hex(secret), 'spaces and case');
  const lookalike = code.replace(/0/g, 'O').replace(/1/g, 'l');
  assert.equal(hex(secretFromBackupCode(lookalike)!), hex(secret), 'O and l stand-ins');
  const at = code.search(/[A-Z2-9]/);
  const typo = code.slice(0, at) + (code[at] === 'A' ? 'B' : 'A') + code.slice(at + 1);
  assert.equal(secretFromBackupCode(typo), null, 'typo fails');
  assert.equal(secretFromBackupCode(code.slice(0, -1)), null, 'short fails');
  assert.equal(secretFromBackupCode(code.slice(0, -1) + 'U'), null, 'U is not in a code');
}

const owner = '8kvtHN7Ygt53MQPSvhcKMWBVtkrV57qsxMV68oSdRWkd';
const s = 'ab'.repeat(16);
const got = solanaCodesIn({ solana: [{ owner, secret: s }, { owner, secret: 'cd'.repeat(16) }, { owner: '0xabc', secret: s }, { owner: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', secret: 'XYZ' }, null] });
assert.equal(got.length, 1);
assert.equal(got[0].owner, owner);
assert.equal(got[0].secret, s);
assert.deepEqual(solanaCodesIn({ notes: [] }), []);
assert.deepEqual(solanaCodesIn(null), []);

// Starknet's and Stellar's codes in a backup: for a Gloam wallet's address, one each.
const wallet = `0x${'ab'.repeat(20)}`;
assert.deepEqual(
  ownerCodesIn({ starknet: { codes: [] }, stellar: { links: [], codes: [{ owner: wallet, secret: s }, { owner: wallet, secret: 'cd'.repeat(16) }, { owner, secret: s }, { owner: wallet.toUpperCase(), secret: s }, { owner: `0x${'1'.repeat(40)}`, secret: 'short' }, null] } }, 'stellar'),
  [{ owner: wallet, secret: s }],
);
for (const none of [null, {}, { stellar: null }, { stellar: {} }, { stellar: { codes: 'x' } }, { solana: [{ owner, secret: s }] }]) for (const c of ['starknet', 'stellar'] as const) assert.deepEqual(ownerCodesIn(none, c), []);
assert.deepEqual(ownerCodesIn({ starknet: { codes: [{ owner: wallet, secret: s }] } }, 'starknet'), [{ owner: wallet, secret: s }]);
assert.deepEqual(sourcesFrom({ starknet: [{ secret: s }] }, { codes: noCodes(), seeds: noCodes() }).map((x) => [x.chain, x.source]), [['starknet', 'backup']], 'Starknet comes back from the backup too');
const from = sourcesFrom({ solana: [{ secret: s }], stellar: [{ secret: s }] }, { codes: { ...noCodes(), stellar: [s] }, seeds: noCodes() });
assert.deepEqual(from.map((x) => [x.chain, x.source]), [['solana', 'backup'], ['stellar', 'backup']], 'a code in the backup and typed here opens one account');
assert.notEqual(from[0]!.id.slice(7), from[1]!.id.slice(8), 'one code, a different account on each chain');

// The app's asset lists are the SDK's mainnet ones, in the same order.
const pick = (a: { id: string; symbol: string; decimals: number }) => ({ id: a.id, symbol: a.symbol, decimals: a.decimals });
assert.deepEqual(CHAIN_ASSETS.solana.map(pick), SOLANA_ASSETS.mainnet.map(pick), 'solana assets');
assert.deepEqual(CHAIN_ASSETS.starknet.map(pick), STARKNET_ASSETS.mainnet.map(pick), 'starknet assets');

// Stellar opens here only once the app this phone's engine is made from names a mainnet vault, never before.
assert.equal(STELLAR_OPEN, MAIN_VAULT !== null, 'STELLAR_OPEN follows MAIN_VAULT');
assert.equal(OPEN_CHAINS.includes('stellar'), STELLAR_OPEN);
assert.equal(chainList(['solana', 'starknet']), 'Solana and Starknet');
assert.equal(chainList(['solana', 'starknet', 'stellar'], 'or'), 'Solana, Starknet or Stellar');
assert.equal(chainNamed('Stellar'), 'stellar');
assert.equal(chainNamed('Base'), null);

console.log('chain keys: seeds match the web on both chains, codes read back, backup list filtered, asset lists match the SDK');
