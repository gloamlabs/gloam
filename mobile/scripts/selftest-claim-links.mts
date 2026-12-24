/**
 * Claim links on the phone (src/money/chains/claimLinks.ts), against links
 * gloam.trade's own code made on 21 December 2026 (Starknet:
 * lib/starknetPrivacy/claimLink lockClaimBody and claimBody; Solana:
 * lib/solanaRings/claimLink encodeClaim, lockClaim and claimSeed) and on 24
 * December 2026 (Stellar: lib/stellarPrivate/claimLink claimBody and
 * lockedClaimBody; the engine's own reading of them is in selftest-stellar-engine):
 *
 *  - a locked link (versions 2 and 4) reads back its network, token and amount
 *    before it is opened; an unlocked one, a cut one or a changed one does not
 *    read as locked
 *  - the right phrase opens it, however it is spaced, cased or quoted, and
 *    gives the same secret gloam.trade sealed; a wrong phrase gives nothing
 *  - the opened claim makes exactly the unlocked link gloam.trade would
 *  - a link is found in any text that holds one, with its network; anything
 *    else is not one
 *  - what a link says on its face (token, amount, whether it is locked) reads at
 *    once on both networks, and nothing does for one that is cut or changed
 *  - Solana: an unlocked link reads back its token, amount and secret, and
 *    gives the same one-time account seed gloam.trade derives; a locked one
 *    opens with its phrase to the very link gloam.trade would make; a cut,
 *    changed or newer link is refused
 *
 * Run: npx tsx scripts/selftest-claim-links.mts
 */
import assert from 'node:assert/strict';
import { scryptAsync } from '@noble/hashes/scrypt';
import { starknetClaimBody } from '@gloamtrade/sdk/starknet';

import {
  base58Bytes,
  base58Text,
  claimLinkHead,
  claimLinkIn,
  lockPhrase,
  openLockedSolanaLink,
  openLockedStarknetLink,
  readLockedStarknetBody,
  readSolanaBody,
  solanaBody,
  solanaClaimSeed,
  starknetLinkBody,
} from '../src/money/chains/claimLinks.ts';

let n = 0;
const ok = async (name: string, f: () => void | Promise<void>) => {
  await f();
  n++;
  console.log(`ok  ${name}`);
};

// Made with gloam.trade's code: secret[i] = (i*37+11) & 255, salt[i] = (i*13+200) & 255, 12.5 USDC on mainnet.
const SECRET = Uint8Array.from({ length: 16 }, (_, i) => (i * 37 + 11) & 255);
const LOCKED = '5f8FmjhYE9ELzgL5AcqzLd1pv9Py1De1b32xFhZQ239eimWY7vn4PY7dWPH6S5G66NChoExLJ3LAkSMU'; // phrase '  Blue  “Harbor” Seven '
const LOCKED_V4 = 'AKFVf3yc5iK56ZeAmxujkFnG6LVqGaCFj4BjZNTtaLgyEgNia2D1TN2qeN28jozwKkupKAdt4uvpT6Cn'; // phrase 'blue "harbor" seven'
const UNLOCKED = 'tJ9Nxe1jVRCnF84UqMjEjoi9aYjr5zwJ44651nkNA';
const UNLOCKED_V3 = '3etRTpXAiosDYhqyj15NMscVvExd2Z9MhknTY6ogxq';
const subtle = globalThis.crypto.subtle;

await ok('a locked link reads back what it shows before it is opened', () => {
  const v2 = readLockedStarknetBody(LOCKED)!;
  assert.equal(v2.network, 'mainnet');
  assert.equal(v2.token, 0);
  assert.equal(v2.amount, 12_500_000n);
  assert.equal(v2.seed, undefined);
  assert.equal(readLockedStarknetBody(LOCKED_V4)!.seed, 2);
});

await ok("an unlocked, cut or changed link doesn't read as locked", () => {
  assert.equal(readLockedStarknetBody(UNLOCKED), null);
  assert.equal(readLockedStarknetBody(LOCKED.slice(0, -2)), null);
  const changed = LOCKED.slice(0, 20) + (LOCKED[20] === 'a' ? 'b' : 'a') + LOCKED.slice(21);
  assert.equal(readLockedStarknetBody(changed), null);
  assert.equal(readLockedStarknetBody('not base58 0OIl'), null);
});

await ok('the phrase is tidied as gloam.trade tidies it', () => {
  assert.equal(lockPhrase('  Blue  “Harbor” Seven '), 'blue "harbor" seven');
  assert.equal(lockPhrase('It’s\tHERE'), "it's here");
  assert.equal(lockPhrase('   '), '');
});

await ok('the right phrase opens it and gives the secret gloam.trade sealed', async () => {
  const a = await openLockedStarknetLink(LOCKED, 'blue "harbor" seven', scryptAsync, subtle);
  assert.ok(a);
  assert.deepEqual(a.secret, SECRET);
  assert.equal(a.amount, 12_500_000n);
  const b = await openLockedStarknetLink(LOCKED_V4, 'BLUE “harbor”   seven', scryptAsync, subtle);
  assert.ok(b);
  assert.deepEqual(b.secret, SECRET);
  assert.equal(b.seed, 2);
});

await ok('a wrong phrase gives nothing, and an empty one is refused', async () => {
  assert.equal(await openLockedStarknetLink(LOCKED, 'blue harbor seven', scryptAsync, subtle), null);
  await assert.rejects(openLockedStarknetLink(LOCKED, '  ', scryptAsync, subtle), /Enter the phrase/);
  await assert.rejects(openLockedStarknetLink(UNLOCKED, 'x', scryptAsync, subtle), /cut short or mistyped/);
});

await ok('the opened claim makes exactly the unlocked link gloam.trade would', async () => {
  const a = (await openLockedStarknetLink(LOCKED, 'blue "harbor" seven', scryptAsync, subtle))!;
  assert.equal(starknetClaimBody(a), UNLOCKED);
  const b = (await openLockedStarknetLink(LOCKED_V4, 'blue "harbor" seven', scryptAsync, subtle))!;
  assert.equal(starknetClaimBody(b), UNLOCKED_V3);
});

// Solana, made with gloam.trade's code from the same secret and salt.
const SOL_UNLOCKED = 'tJC1g98ZH95SsJymHt7MgjDEKd4p6e1WYxLCnca9J'; // 12.5 USDC
const SOL_LOCKED = '5f8NhqjrQtH43TfUg4evf5bqd1sZNB9rj1zHC44TzDvrASV4SPp11ze7TR49EoWg6qXE2YXKK8MH3Nag'; // phrase '  Blue  “Harbor” Seven '
const SOL_SOL = 'tJANCsX5G4znKxpDc9ZoAETzVZmQbFCLbsNQtjCP8'; // 0.25 SOL
const SOL_SEED = '0360c1f5abe05aa968603e6e420ca46fc43dd93e0fe7aa2c80dc182d8c4ab12f';
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

await ok('a link is found in any text that holds one, with its network; anything else is not one', () => {
  assert.equal(starknetLinkBody(`Here you go https://www.gloam.trade/c#sn=${UNLOCKED} enjoy`), UNLOCKED);
  assert.equal(starknetLinkBody(`gloam.trade/c#sn=${LOCKED}`), LOCKED);
  assert.deepEqual(claimLinkIn(`https://gloam.trade/c#sn=${UNLOCKED}`), { chain: 'starknet', body: UNLOCKED });
  assert.deepEqual(claimLinkIn(`Take this: https://www.gloam.trade/c#sol=${SOL_UNLOCKED}`), { chain: 'solana', body: SOL_UNLOCKED });
  assert.equal(claimLinkIn('https://www.gloam.trade/c#claim=gloam1=abc'), null);
  assert.equal(claimLinkIn(`https://www.gloam.trade/app/vault?tab=move&mode=pay#solreq=${SOL_UNLOCKED}`), null);
  assert.equal(claimLinkIn('https://www.gloam.trade/c#Ab3d9'), null);
  assert.deepEqual(base58Bytes('11'), Uint8Array.of(0, 0));
  assert.equal(base58Bytes('0OIl'), null);
  assert.equal(base58Text(base58Bytes(SOL_LOCKED)!), SOL_LOCKED);
});

await ok('Solana: an unlocked link reads back, and gives the one-time account seed gloam.trade derives', async () => {
  const r = readSolanaBody(SOL_UNLOCKED);
  assert.equal(r.kind, 'open');
  if (r.kind !== 'open') return;
  assert.equal(r.network, 'mainnet');
  assert.equal(r.asset, 'usdc');
  assert.equal(r.amount, 12_500_000n);
  assert.deepEqual(r.secret, SECRET);
  assert.equal(hex(await solanaClaimSeed(r.secret, 'mainnet', subtle)), SOL_SEED);
  assert.notEqual(hex(await solanaClaimSeed(r.secret, 'devnet', subtle)), SOL_SEED);
  const s = readSolanaBody(SOL_SOL);
  assert.ok(s.kind === 'open' && s.asset === 'sol' && s.amount === 250_000_000n);
  assert.equal(solanaBody({ network: 'mainnet', asset: 'usdc', amount: 12_500_000n, secret: SECRET }), SOL_UNLOCKED);
});

await ok('Solana: a locked link opens with its phrase to the link gloam.trade would make', async () => {
  const r = readSolanaBody(SOL_LOCKED);
  assert.ok(r.kind === 'locked' && r.asset === 'usdc' && r.amount === 12_500_000n);
  assert.equal(await openLockedSolanaLink(SOL_LOCKED, 'BLUE “harbor” seven', scryptAsync, subtle), SOL_UNLOCKED);
  assert.equal(await openLockedSolanaLink(SOL_LOCKED, 'blue harbor seven', scryptAsync, subtle), null);
  // each chain's lock is its own: the same phrase never opens the other chain's link
  assert.equal(await openLockedStarknetLink(SOL_LOCKED, 'blue "harbor" seven', scryptAsync, subtle), null);
  assert.equal(await openLockedSolanaLink(LOCKED, 'blue "harbor" seven', scryptAsync, subtle), null);
});

await ok('Solana: a cut, changed or newer link is refused', () => {
  assert.equal(readSolanaBody(SOL_UNLOCKED.slice(0, -1)).kind, 'damaged');
  const changed = SOL_UNLOCKED.slice(0, 10) + (SOL_UNLOCKED[10] === 'a' ? 'b' : 'a') + SOL_UNLOCKED.slice(11);
  assert.equal(readSolanaBody(changed).kind, 'damaged');
  // version 9, whole: from a newer Gloam
  const b = base58Bytes(SOL_UNLOCKED)!;
  b[0] = 9;
  let h = 0x811c9dc5;
  for (const x of b.subarray(0, 27)) h = Math.imul(h ^ x, 0x01000193) >>> 0;
  b.set([h & 255, (h >>> 8) & 255, (h >>> 16) & 255, h >>> 24], 27);
  assert.equal(readSolanaBody(base58Text(b)).kind, 'newer');
});

await ok('what a link was made for reads from the link alone, on both networks', () => {
  const face = (body: string, chain: 'sn' | 'sol') => claimLinkHead(`https://www.gloam.trade/c#${chain}=${body}`);
  assert.deepEqual(face(UNLOCKED, 'sn'), { asset: 'usdc', amount: 12_500_000n, locked: false });
  assert.deepEqual(face(UNLOCKED_V3, 'sn'), { asset: 'usdc', amount: 12_500_000n, locked: false });
  assert.deepEqual(face(LOCKED, 'sn'), { asset: 'usdc', amount: 12_500_000n, locked: true });
  assert.deepEqual(face(LOCKED_V4, 'sn'), { asset: 'usdc', amount: 12_500_000n, locked: true });
  assert.deepEqual(face(SOL_UNLOCKED, 'sol'), { asset: 'usdc', amount: 12_500_000n, locked: false });
  assert.deepEqual(face(SOL_LOCKED, 'sol'), { asset: 'usdc', amount: 12_500_000n, locked: true });
  assert.deepEqual(face(SOL_SOL, 'sol'), { asset: 'sol', amount: 250_000_000n, locked: false });
  assert.equal(face(SOL_UNLOCKED.slice(0, -1), 'sol'), null);
  assert.equal(face(UNLOCKED.slice(0, -1), 'sn'), null);
  assert.equal(claimLinkHead('https://www.gloam.trade/c#abcdefghijklmnopqrstuvwxyz1234'), null);
});

// Stellar, made with gloam.trade's code from the same secret: 12.5 USDC (seven decimals).
const XLM_UNLOCKED = '6nfHFeJAzyVVw44NRhVgWN29MkU19F8uwy7ubesKPSE6ySY';
const XLM_LOCKED = 'XUbx1WjQUe2re4oG4cKSGBkcYH9hdJddQuNLu2NsYwUEUKhyYXUe8u5ByNmNBBKfMUF8zbY12nhBGqTS7q9Uv';
const XLM_TESTNET = '6oyL2jBEwR4k1pnPYARqRoufs5yyZysdE3Kidr7fCrUnRY7';

await ok('Stellar: a link is found, and says what it was made for', () => {
  const link = (body: string) => `https://www.gloam.trade/c#xlm=${body}`;
  assert.deepEqual(claimLinkIn(`Here: ${link(XLM_UNLOCKED)} enjoy`), { chain: 'stellar', body: XLM_UNLOCKED });
  assert.deepEqual(claimLinkHead(link(XLM_UNLOCKED)), { asset: 'usdc', amount: 125_000_000n, locked: false });
  assert.deepEqual(claimLinkHead(link(XLM_LOCKED)), { asset: 'usdc', amount: 125_000_000n, locked: true });
  // a payment request or a private address on Stellar is not a claim link
  assert.equal(claimLinkIn(`https://www.gloam.trade/app/vault?tab=move&mode=pay#xlmreq=${XLM_UNLOCKED}`), null);
});

await ok('Stellar: nothing shows for a cut, changed or testnet link, or one under another name', () => {
  assert.equal(claimLinkHead(`https://www.gloam.trade/c#xlm=${XLM_UNLOCKED.slice(0, -1)}`), null);
  const changed = XLM_UNLOCKED.slice(0, 12) + (XLM_UNLOCKED[12] === 'a' ? 'b' : 'a') + XLM_UNLOCKED.slice(13);
  assert.equal(claimLinkHead(`https://www.gloam.trade/c#xlm=${changed}`), null);
  assert.equal(claimLinkHead(`https://www.gloam.trade/c#xlm=${XLM_TESTNET}`), null);
  assert.equal(claimLinkHead(`https://www.gloam.trade/c#sn=${XLM_UNLOCKED}`), null);
  assert.equal(claimLinkHead(`https://www.gloam.trade/c#xlm=${UNLOCKED}`), null);
});

console.log(`selftest-claim-links: ${n} checks passed`);
