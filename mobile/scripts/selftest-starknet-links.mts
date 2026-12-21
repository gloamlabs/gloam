/**
 * Starknet claim links on the phone (src/money/chains/starknetLinks.ts),
 * against links gloam.trade's own code made (lib/starknetPrivacy/claimLink
 * lockClaimBody and claimBody, 21 December 2026):
 *
 *  - a locked link (versions 2 and 4) reads back its network, token and amount
 *    before it is opened; an unlocked one, a cut one or a changed one does not
 *    read as locked
 *  - the right phrase opens it, however it is spaced, cased or quoted, and
 *    gives the same secret gloam.trade sealed; a wrong phrase gives nothing
 *  - the opened claim makes exactly the unlocked link gloam.trade would
 *  - a link is found in any text that holds one; anything else is not one
 *
 * Run: npx tsx scripts/selftest-starknet-links.mts
 */
import assert from 'node:assert/strict';
import { scryptAsync } from '@noble/hashes/scrypt';
import { starknetClaimBody } from '@gloamtrade/sdk/starknet';

import { base58Bytes, isStarknetLinkText, lockPhrase, openLockedStarknetLink, readLockedStarknetBody, starknetLinkBody } from '../src/money/chains/starknetLinks.ts';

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

await ok('a link is found in any text that holds one; anything else is not one', () => {
  assert.equal(starknetLinkBody(`Here you go https://www.gloam.trade/c#sn=${UNLOCKED} enjoy`), UNLOCKED);
  assert.equal(starknetLinkBody(`gloam.trade/c#sn=${LOCKED}`), LOCKED);
  assert.ok(isStarknetLinkText(`https://gloam.trade/c#sn=${UNLOCKED}`));
  assert.ok(!isStarknetLinkText('https://www.gloam.trade/c#claim=gloam1=abc'));
  assert.ok(!isStarknetLinkText('https://www.gloam.trade/c#sol=abc'));
  assert.ok(!isStarknetLinkText('https://www.gloam.trade/c#Ab3d9'));
  assert.deepEqual(base58Bytes('11'), Uint8Array.of(0, 0));
  assert.equal(base58Bytes('0OIl'), null);
});

console.log(`selftest-starknet-links: ${n} checks passed`);
