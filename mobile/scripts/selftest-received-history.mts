/**
 * receivedHistory: payments to this account's addresses, from board messages.
 * A message counts only when it opens with one of the account's keys, its
 * secret/amount/token open the note it names (the engine) and the vault holds
 * that note. Checks run once per message; notes the phone lists stay out.
 */
import { MONEY_NETWORKS } from '../src/money/config';
import { receivedMoves, type ReceivedChecks } from '../src/money/receivedHistory';
import type { BoardMessage } from '../src/money/walletActivity';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};

const subtle = globalThis.crypto.subtle;
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The SDK's sealToReceiveTag, byte for byte (packages/sdk/src/receiveTag.ts). */
async function seal(plaintext: string, theirSpki: Uint8Array): Promise<string> {
  const theirPub = await subtle.importKey('spki', theirSpki, ECDH, false, []);
  const ephem = await subtle.generateKey(ECDH, true, ['deriveBits']);
  const ephemSpki = new Uint8Array(await subtle.exportKey('spki', ephem.publicKey));
  const bits = await subtle.deriveBits({ name: 'ECDH', public: theirPub }, ephem.privateKey, 256);
  const base = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  const aes = await subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('gloam-pay-to-tag-v1') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const raw = new TextEncoder().encode(plaintext);
  const padded = new Uint8Array(Math.min(Math.ceil(raw.length / 512) * 512, 1177)).fill(0x20);
  padded.set(raw);
  const cipher = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, aes, padded));
  const out = new Uint8Array(2 + ephemSpki.length + 12 + cipher.length);
  out[0] = (ephemSpki.length >> 8) & 0xff;
  out[1] = ephemSpki.length & 0xff;
  out.set(ephemSpki, 2);
  out.set(iv, 2 + ephemSpki.length);
  out.set(cipher, 2 + ephemSpki.length + 12);
  return `gloam2t.${b64url(out)}`;
}


const mine = await subtle.generateKey(ECDH, true, ['deriveBits']);
const myJwk = (await subtle.exportKey('jwk', mine.privateKey)) as JsonWebKey;
const mySpki = new Uint8Array(await subtle.exportKey('spki', mine.publicKey));
const other = await subtle.generateKey(ECDH, true, ['deriveBits']);
const otherSpki = new Uint8Array(await subtle.exportKey('spki', other.publicKey));
const key = { publicSpkiB64: b64url(mySpki), privateJwk: myJwk };

const base = MONEY_NETWORKS.find((n) => n.name === 'Base')!;
const usdc = base.stables.find((t) => t.symbol === 'USDC')!;
const C1 = `0x${'1b'.repeat(32)}`;
const C2 = `0x${'2c'.repeat(32)}`;
const C3 = `0x${'3d'.repeat(32)}`;
const packOf = (c: string, w: string, extra: Record<string, unknown> = {}) =>
  `gloam1.${b64url(new TextEncoder().encode(JSON.stringify({ v: 1, t: 'gloam-private-note', s: 'poseidon', p: base.pool, a: usdc.address, w, k: `0x${'0a'.repeat(31)}`, c, ch: base.chainId, ...extra })))}`;
const msg = (commitment: string, text: string, block = 100n): BoardMessage => ({ chainId: base.chainId, network: base.name, commitment: commitment as `0x${string}`, text, block });

// The engine stand-in: the note a secret and amount make is whatever the table says.
const notes = new Map<string, string>([[`12500000`, C1], [`3000000`, C2], [`999`, C3]]);
let opens = 0;
const seenIn = new Set([C1, C2]);
const checksOf = (): ReceivedChecks => ({
  open: async (_secret, amount) => {
    opens++;
    return { commitment: notes.get(amount.toString()) ?? `0x${'ff'.repeat(32)}` };
  },
  seen: async (_net, c) => seenIn.has(c),
  time: async (_chain, block) => Number(block) * 1000,
});
const coin = (s: string) => (s === 'USDC' ? ('USDC' as const) : undefined);

const messages = [
  msg(C1, await seal(packOf(C1, '12500000', { n: 'Invoice 042' }), mySpki), 200n),
  msg(C2, await seal(packOf(C2, '3000000'), mySpki), 300n),
  // to someone else's address
  msg(C1, await seal(packOf(C1, '12500000'), otherSpki), 400n),
  // a code naming another note than the one it is posted for
  msg(C2, await seal(packOf(C1, '12500000'), mySpki), 500n),
  // a forged amount: opens with my key, but the engine says it makes another note
  msg(C1, await seal(packOf(C1, '50000000'), mySpki), 600n),
  // a note the vault doesn't hold
  msg(C3, await seal(packOf(C3, '999'), mySpki), 700n),
  // not a code at all
  msg(C1, 'hello', 800n),
];

const rows = await receivedMoves(messages, [key], new Set(), {}, coin, checksOf());
ok(rows.length === 2, `two real payments, found ${rows.length}`);
ok(rows[0]!.at === 300_000 && rows[1]!.at === 200_000, 'newest first, at the block time');
const first = rows.find((r) => r.usd === 12.5)!;
ok(first && first.kind === 'in' && first.who === 'Private payment' && first.note === 'Invoice 042' && first.network === 'Base' && first.symbol === 'USDC', 'the row reads like a received payment, with its note');
ok(first.id === `rx-${base.chainId}-${C1}`, 'stable id from the note');

const before = opens;
const again = await receivedMoves(messages, [key], new Set(), {}, coin, checksOf());
ok(again.length === 2 && opens === before, 'checked once per message: no second engine run');

const known = await receivedMoves(messages, [key], new Set([`${base.chainId}:${C1}`]), {}, coin, checksOf());
ok(known.length === 1 && known[0]!.usd === 3, 'a payment the phone lists from its notes stays out');
const elsewhere = new Set<string>();
ok((await receivedMoves(messages, [key], new Set([`1:${C1}`]), {}, coin, checksOf(), undefined, elsewhere)).length === 2, 'the same code held on another network hides nothing here');
ok([...elsewhere].sort().join() === [`${base.chainId}:${C1}`, `${base.chainId}:${C2}`].sort().join(), 'each is marked as seen on its own network');

ok((await receivedMoves(messages, [], new Set(), {}, coin, checksOf())).length === 0, 'no keys, nothing');

// Parts of one payment come together as one row.
const part = (i: number) => packOf(i === 1 ? C1 : C2, i === 1 ? '12500000' : '3000000', { pt: 'abcdef12.' + i + '.2' });
const partKey = { publicSpkiB64: key.publicSpkiB64 + 'x', privateJwk: myJwk };
const parts = await receivedMoves([msg(C1, await seal(part(1), mySpki), 900n), msg(C2, await seal(part(2), mySpki), 901n)], [partKey], new Set(), {}, coin, checksOf());
ok(parts.length === 1 && parts[0]!.usd === 15.5 && parts[0]!.parts?.count === 2 && parts[0]!.parts.complete, `two parts, one row (${JSON.stringify(parts.map((p) => [p.usd, p.parts]))})`);

console.log(`received-history self-test: ${checks} checks passed`);
