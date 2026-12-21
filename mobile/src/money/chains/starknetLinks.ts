/**
 * Starknet claim links, as gloam.trade makes them (lib/starknetPrivacy/claimLink
 * and lib/claimLock there): gloam.trade/c#sn=<base58>. Versions 1 and 3 carry
 * the 16 bytes the link's one-time account comes from as they are (the SDK
 * reads and claims those). Versions 2 and 4 carry them sealed with a phrase:
 * scrypt (N 2^17, r 8, p 1) over the phrase, salted with the lock's context and
 * the link's own salt, gives an AES-256-GCM key and nonce; the tag is 96 bits
 * and the link's head is bound to the seal. Opening one with its phrase gives
 * the claim back, which is claimed as an unlocked link.
 *
 * Locked body, 59 bytes: version (2 or 4), network (0 mainnet, 1 sepolia,
 * 2 devnet), token index, amount (u64 little-endian, shown before unlocking),
 * salt (16), the sealed secret (16 and a 12-byte tag), and an FNV-1a 32 check
 * over the first 55. Pure (no network, no storage): the chains engine uses it,
 * and scripts/selftest-starknet-links.mts checks it against links gloam.trade made.
 */

export const STARKNET_LINK = /#sn=([1-9A-HJ-NP-Za-km-z]+)/;
export const WRONG_PHRASE = 'Wrong phrase. Check it with the person who sent the link.';
export const MISTYPED_LINK = 'That link is cut short or mistyped. Ask the person who sent it for it again.';

/** The lock's settings. Changing any is a new link version: links already sent were locked with these. */
export const STARKNET_LOCK = { context: 'gloam/starknet-claim-lock/v2', N: 2 ** 17, r: 8, p: 1, dkLen: 44 } as const;

const NETWORKS = ['mainnet', 'sepolia', 'devnet'] as const;
export type StarknetLinkNetwork = (typeof NETWORKS)[number];
const LOCKED_BYTES = 59;
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** The base58 body of a Starknet claim link in `text` (a link, or text with one in it), or null. */
export function starknetLinkBody(text: string): string | null {
  const m = String(text ?? '').match(STARKNET_LINK);
  return m ? m[1]! : null;
}

/** Whether `text` holds a Starknet claim link (locked or not). */
export function isStarknetLinkText(text: string): boolean {
  return starknetLinkBody(text) !== null;
}

/** Base58 (Bitcoin's alphabet) to bytes, or null for anything that isn't. */
export function base58Bytes(s: string): Uint8Array | null {
  if (!s || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(s)) return null;
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(ALPHABET.indexOf(c));
  const out: number[] = [];
  while (n > 0n) {
    out.push(Number(n & 255n));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== '1') break;
    out.push(0);
  }
  return Uint8Array.from(out.reverse());
}

/** FNV-1a 32, little-endian: a link's check. */
export function fnv1a(bytes: Uint8Array): Uint8Array {
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return Uint8Array.of(h & 255, (h >>> 8) & 255, (h >>> 16) & 255, h >>> 24);
}

export type LockedStarknetLink = { bytes: Uint8Array; network: StarknetLinkNetwork; token: number; amount: bigint; seed?: 2 };

/** A locked body: what it shows before its phrase opens it, or null when it isn't one (cut, mistyped, unlocked). */
export function readLockedStarknetBody(body: string): LockedStarknetLink | null {
  const b = base58Bytes(body.trim());
  if (!b || b.length !== LOCKED_BYTES || (b[0] !== 2 && b[0] !== 4)) return null;
  const sum = fnv1a(b.subarray(0, LOCKED_BYTES - 4));
  if (!sum.every((x, i) => x === b[LOCKED_BYTES - 4 + i])) return null;
  const network = NETWORKS[b[1]!];
  if (!network) return null;
  const amount = new DataView(b.buffer, b.byteOffset).getBigUint64(3, true);
  return { bytes: b, network, token: b[2]!, amount, ...(b[0] === 4 ? { seed: 2 as const } : {}) };
}

/** The phrase as it is locked and unlocked: NFKC, straight quotes, one space for any run, trimmed, lower case. */
export function lockPhrase(phrase: string): string {
  return String(phrase ?? '')
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export type Scrypt = (password: Uint8Array, salt: Uint8Array, opts: { N: number; r: number; p: number; dkLen: number }) => Promise<Uint8Array>;
export type OpenedStarknetLink = { network: StarknetLinkNetwork; token: number; amount: bigint; secret: Uint8Array; seed?: 2 };

/**
 * A locked link opened with `phrase`: its claim, or null when the phrase is
 * wrong (or the link was changed). Throws only for an empty phrase or a body
 * that isn't a locked link. The phrase and the key are used here only.
 */
export async function openLockedStarknetLink(body: string, phrase: string, scrypt: Scrypt, subtle: SubtleCrypto): Promise<OpenedStarknetLink | null> {
  const locked = readLockedStarknetBody(body);
  if (!locked) throw new Error(MISTYPED_LINK);
  const tidy = lockPhrase(phrase);
  if (!tidy) throw new Error('Enter the phrase.');
  const enc = new TextEncoder();
  const head = locked.bytes.slice(0, 27);
  const ctx = enc.encode(`${STARKNET_LOCK.context}\n`);
  const salt = new Uint8Array(ctx.length + 16);
  salt.set(ctx);
  salt.set(head.subarray(11, 27), ctx.length);
  const { N, r, p, dkLen } = STARKNET_LOCK;
  const out = await scrypt(enc.encode(tidy), salt, { N, r, p, dkLen });
  try {
    const key = await subtle.importKey('raw', out.slice(0, 32), { name: 'AES-GCM' }, false, ['decrypt']);
    const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: out.slice(32, 44), additionalData: head, tagLength: 96 }, key, locked.bytes.slice(27, 55)));
    if (plain.length !== 16) return null;
    return { network: locked.network, token: locked.token, amount: locked.amount, secret: plain, ...(locked.seed ? { seed: locked.seed } : {}) };
  } catch {
    return null;
  } finally {
    out.fill(0);
  }
}
