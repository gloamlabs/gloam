/**
 * A Gloam address in a line of text (src/money/tag.ts): two addresses never look the same
 * because of the 36 characters every gloamr1 address shares.
 *
 * Run from mobile/:  npx tsx scripts/selftest-short-tag.mts
 */
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

import { shortAddress } from '../src/money/chains/rules';
import { shortTag } from '../src/money/tag';

let checks = 0;
const ok = (c: unknown, what: string) => {
  assert.ok(c, what);
  checks++;
};

const tags: string[] = [];
for (let i = 0; i < 40; i++) {
  const k = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  tags.push(`gloamr1.${Buffer.from(await webcrypto.subtle.exportKey('spki', k.publicKey)).toString('base64url')}`);
}
const at = (t: string) => t.slice('gloamr1.'.length);
ok(tags.every((t) => at(t).slice(0, 36) === at(tags[0]).slice(0, 36)), 'every address starts with the same 36 characters');
ok(new Set(tags.map((t) => shortTag(t).split('…')[1])).size === tags.length, 'the start shown is its own');
const t = tags[0];
ok(shortTag(t) === `gloamr1…${at(t).slice(36, 44)}…${t.slice(-8)}`, 'eight of its own characters from each side');
ok(shortTag(t, 4) === `gloamr1…${at(t).slice(36, 40)}…${t.slice(-4)}`, 'or four where nothing is paid');
// an address made to match the old short form (the first 14 characters and the last 6) no longer passes
const made = `${t.slice(0, 50)}${'A'.repeat(t.length - 56)}${t.slice(-6)}`;
ok(made.slice(0, 14) === t.slice(0, 14) && made.slice(-6) === t.slice(-6) && shortTag(made) !== shortTag(t), 'a look-alike reads differently');
const pq = `gloamr3.${'AQabcdefghijklmnopqrstuvwxyz'}`;
ok(shortTag(pq) === 'gloamr3…AQabcdef…stuvwxyz', `a short post-quantum one: ${shortTag(pq)}`);
ok(shortTag('gloamr3.short') === 'gloamr3.short' && shortTag('@yomi') === '@yomi', 'a short text stays whole');
ok(shortAddress(t) === shortTag(t), 'People and the lists show the same');
ok(shortAddress('0x7a3f000000000000000000000000000000c21e') === '0x7a3f…c21e', 'a wallet address is as before');

console.log(`selftest-short-tag: ${checks} checks passed`);
process.exit(0);
