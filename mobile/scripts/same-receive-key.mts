/**
 * Are two Gloam addresses the same receive key?
 *
 *   npx tsx scripts/same-receive-key.mts <address> <address>
 *
 * gloamr1 (P-256 only), gloamr2 (P-256 plus ML-KEM-768) and gloamr3 (the short
 * form of a gloamr2, kept on Base) can all name one key. This reads only public
 * data: a gloamr3 is looked up on Base, then every address is reduced to its
 * gloamr1 form, which is the P-256 key itself. Same gloamr1, same key; a gloamr2
 * also has to carry the same ML-KEM half to be the same full address.
 */
import { classicReceiveTag, resolveReceiveTag } from '@gloamtrade/sdk';

async function full(tag: string): Promise<string> {
  return tag.startsWith('gloamr3.') ? resolveReceiveTag(tag) : tag;
}

const [a, b] = process.argv.slice(2);
if (!a || !b) {
  console.error('usage: tsx scripts/same-receive-key.mts <address> <address>');
  process.exit(2);
}
const [fa, fb] = await Promise.all([full(a.trim()), full(b.trim())]);
const [ca, cb] = [classicReceiveTag(fa), classicReceiveTag(fb)];
if (!ca || !cb) {
  console.error('Not a Gloam address:', !ca ? a : b);
  process.exit(2);
}
const short = (t: string) => `${t.slice(0, 16)}…${t.slice(-6)}`;
console.log('first  P-256 key:', short(ca));
console.log('second P-256 key:', short(cb));
if (ca !== cb) {
  console.log('DIFFERENT keys: these are two separate private wallets.');
  process.exit(1);
}
const pq = [fa, fb].filter((t) => t.startsWith('gloamr2.'));
if (pq.length === 2 && pq[0] !== pq[1]) {
  console.log('SAME P-256 key, but different post-quantum halves.');
  process.exit(1);
}
console.log(pq.length === 2 ? 'SAME key, same full post-quantum address.' : 'SAME key (one address is the older form without the post-quantum half).');
