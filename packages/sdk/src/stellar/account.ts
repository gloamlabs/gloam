// Copied from app/src/lib/stellarPrivate/account.ts by scripts/vendor-stellar.mjs. Edit it there.
/**
 * The seed of a private account on Stellar (keys.ts openAccount), made the way Solana's and
 * Starknet's are, so signing in brings it back and there is nothing extra to write down:
 *
 *  - someone who connects their own wallet: that wallet's signature of a fixed text
 *    (seedFromWallet). The same wallet reopens the same account on any device.
 *  - someone with a Gloam wallet (email, Google, passkey): the wallet's root, a passkey's PRF
 *    output or the backup code (seedFromGloamRoot). Turnkey signs for a Gloam wallet, so a
 *    signature of it is never the key.
 *
 * Each seed is HKDF-SHA256 with a salt of its own, so a signature or a root made for another
 * chain never opens this account, or the other way round. The public Stellar wallet that adds
 * money (Freighter, say) is never part of it.
 *
 * Changing a salt, an info string or the text changes everyone's account.
 * Checked by scripts/selftest-stellar-relay.mts.
 */
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { evmSignatureBytes } from "./evmSignature.js";
import { WalletError } from "./stellarWallet.js";

const WALLET_SALT = utf8ToBytes("gloam/stellar-account/v1");
const ROOT_SALT = utf8ToBytes("gloam/stellar-account/root/v1");

export type StellarRootKind = "passkey" | "code";

function checkIndex(index: number): void {
  if (!Number.isSafeInteger(index) || index < 0 || index > 1_000_000) throw new WalletError("Invalid account index.");
}

/** The text a main wallet signs to open private account `index` on Stellar. Never change it. */
export function stellarAccountMessage(index: number): string {
  checkIndex(index);
  return `Gloam private account on Stellar\n\nSign to open your private account. This signature is its key: only sign it on gloam.trade.\n\nVersion: 1\nAccount: ${index}`;
}

/** The seed from a main wallet's signature of stellarAccountMessage(index): 65 bytes from an EVM wallet, 64 from a Solana one. */
export function seedFromWalletSignature(signature: Uint8Array, index: number): Uint8Array {
  checkIndex(index);
  if (signature.length !== 64 && signature.length !== 65) throw new WalletError("A wallet signature is 64 or 65 bytes.");
  return hkdf(sha256, signature, WALLET_SALT, utf8ToBytes(`account/${index}`), 32);
}

/** The seed from a Gloam wallet's root (passkey PRF output or backup code). */
export function seedFromGloamRoot(root: Uint8Array, kind: StellarRootKind, index: number): Uint8Array {
  checkIndex(index);
  if (root.length < 16) throw new WalletError("That key is too short to open a private account.");
  return hkdf(sha256, root, ROOT_SALT, utf8ToBytes(`${kind}/account/${index}`), 32);
}

/**
 * The seed from an EVM wallet. When `isNew` says the account has never been used, the wallet
 * signs a second time and must sign the same way: one that signs differently each time (some
 * MPC and smart wallets) would open an account no later signature reopens.
 */
export async function seedFromWallet(
  sign: (message: string) => Promise<string>,
  index: number,
  isNew: (seed: Uint8Array) => Promise<boolean>,
  beforeSecond?: () => void,
): Promise<Uint8Array> {
  return seedSignedTwice(async (message) => evmSignatureBytes(await sign(message)), index, isNew, beforeSecond);
}

/** The same from any wallet that hands back its signature's bytes: a Stellar wallet's 64 (Freighter). */
export async function seedSignedTwice(
  sign: (message: string) => Promise<Uint8Array>,
  index: number,
  isNew: (seed: Uint8Array) => Promise<boolean>,
  beforeSecond?: () => void,
): Promise<Uint8Array> {
  const once = async () => {
    const bytes = await sign(stellarAccountMessage(index));
    try { return seedFromWalletSignature(bytes, index); } finally { bytes.fill(0); }
  };
  const first = await once();
  try {
    if (!(await isNew(first))) return first;
    beforeSecond?.();
    const second = await once();
    const same = second.every((x, i) => x === first[i]);
    second.fill(0);
    if (!same) throw new WalletError("This wallet signs differently each time, so it can’t hold a private account here. Use another wallet, or sign in with email or a passkey.");
    return first;
  } catch (e) {
    first.fill(0);
    throw e;
  }
}
