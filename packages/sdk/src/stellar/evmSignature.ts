// Copied from app/src/lib/evmSignature.ts by scripts/vendor-stellar.mjs. Edit it there.
const toBig = (b: Uint8Array): bigint => BigInt("0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(""));

/** secp256k1's group order: an EVM signature's s is canonical below half of it (EIP-2). */
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/**
 * An EVM wallet's 65-byte signature (r, s, v) in one form, so the same key
 * opens the same account whatever wallet app signs with it: wallets disagree
 * on how they write v (27/28, or 0/1 from some hardware and mobile wallets,
 * never on r and s), and a few return the high-s twin of the same signature.
 * v becomes 27/28 and s the low one (its v flipped with it). A signature
 * already in that form, as MetaMask, Rabby and Coinbase Wallet write it, is
 * returned unchanged, so no account opened with one moves. Any other length
 * or v is returned as it came.
 */
export function evmSignatureBytes(signature: string): Uint8Array {
  const h = signature.startsWith("0x") ? signature.slice(2) : signature;
  if (h.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(h)) throw new Error("That isn't a wallet signature.");
  const b = new Uint8Array(h.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  if (b.length !== 65) return b;
  let v = b[64]!;
  if (v === 0 || v === 1) v += 27;
  if (v !== 27 && v !== 28) return b;
  let s = toBig(b.subarray(32, 64));
  if (s > SECP256K1_N >> 1n) {
    s = SECP256K1_N - s;
    v = v === 27 ? 28 : 27;
  }
  const out = new Uint8Array(65);
  out.set(b.subarray(0, 32), 0);
  out.set(Uint8Array.from(s.toString(16).padStart(64, "0").match(/../g)!, (x) => parseInt(x, 16)), 32);
  out[64] = v;
  b.fill(0);
  return out;
}
