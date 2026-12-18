// The web's three encodings of one receive key. Only public bytes reach Base.
// Never assume the short form has already been published.
import { p256 } from '@noble/curves/nist.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { base64urlnopad as b64 } from '@scure/base';
import { bytesToHex, concatHex, getContractAddress, hexToBytes, toHex, type Address, type Hex } from 'viem';

import type { BackupIdentity } from './recovery';

type Reader = { getCode(args: { address: Address }): Promise<Hex | undefined> };

// @gloamtrade/sdk 0.16 SHORT_ADDRESS_STORES[1] and proofPartAddress.
const stage = '0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2';
export function receiveForms(identity: BackupIdentity) {
  const { privateJwk: jwk, mlkemSeed, publicSpkiB64 } = identity;
  const secret = b64.decode(jwk.d ?? '');
  const point = (() => {
    try { return p256.getPublicKey(secret, false); }
    finally { secret.fill(0); }
  })();
  const spki = concatHex(['0x3059301306072a8648ce3d020106082a8648ce3d030107034200', bytesToHex(point)]);
  if (b64.encode(hexToBytes(spki)) !== publicSpkiB64 || b64.encode(point.slice(1, 33)) !== jwk.x || b64.encode(point.slice(33)) !== jwk.y) {
    throw new Error('The receive key does not match this backup.');
  }
  const classic = 'gloamr1.' + publicSpkiB64;
  if (mlkemSeed === undefined) return { classic, full: classic, reference: null };
  const seed = b64.decode(mlkemSeed);
  const publicKey = (() => {
    try {
      if (seed.length !== 64) throw new Error('Invalid receive key');
      const pair = ml_kem768.keygen(seed);
      pair.secretKey.fill(0);
      return pair.publicKey;
    } finally { seed.fill(0); }
  })();
  const body = new Uint8Array([...point, ...publicKey]);
  const full = 'gloamr2.' + b64.encode(body);
  const code = concatHex(['0x00', bytesToHex(body)]);
  const bytecode = concatHex(['0x61', toHex(body.length + 1, { size: 2 }), '0x80600c6000396000f3', code]);
  const address = getContractAddress({ opcode: 'CREATE2', from: stage, bytecode, salt: toHex(0n, { size: 32 }) });
  const short = 'gloamr3.' + b64.encode(new Uint8Array([1, ...hexToBytes(address)]));
  return { classic, full, reference: { short, address, code } };
}

export async function payableAddress(identity: BackupIdentity, base: Reader): Promise<string> {
  return (await resolveReceive(identity, base)).tag;
}

// Only public address forms leave the resolver. An unpublished short form
// is useful for comparing keys, never for displaying a payment destination.
export async function resolveReceive(identity: BackupIdentity, base: Reader) {
  const { classic, full, reference } = receiveForms(identity);
  const forms = reference ? [classic, full, reference.short] : [classic];
  if (reference) {
    const code = await base.getCode({ address: reference.address }).catch(() => undefined);
    if (code?.toLowerCase() === reference.code) return { tag: reference.short, forms };
  }
  return { tag: full, forms };
}

// A passkey can open a different private account even after email sign-in.
// Bind an explicit switch to the exact public address copied by the user.
export function matchesReceiveAddress(identity: BackupIdentity | null | undefined, expected: string) {
  if (!identity || !expected.trim()) return false;
  const { full, reference, classic } = receiveForms(identity);
  const tag = expected.trim();
  return tag === full || tag === reference?.short || tag === classic;
}
