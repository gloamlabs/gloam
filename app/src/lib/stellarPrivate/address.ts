/**
 * Stellar addresses read as text, without the Stellar SDK or any key: enough
 * to know a saved or used address is whole (lib/savedAddresses,
 * lib/cashOutRecipients), which every network's screens load. What may be paid
 * is checked again where it is paid (keys.ts recipient, stellarWallet
 * validateAddress). scripts/selftest-cashout-recipients.mts holds the two to
 * the same answers.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { base32 } from "@scure/base";
import { MAIN_VAULT, VAULTS } from "./deployment";

/** CRC-16/XMODEM, the check a Stellar address ends with. */
function crc16(bytes: Uint8Array): number {
  let c = 0;
  for (const b of bytes) {
    c ^= b << 8;
    for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}

/** A public Stellar account ("G..."), or null when it isn't one or a character is wrong. */
export function publicAddress(text: string): string | null {
  const t = text.trim();
  if (!/^G[A-Z2-7]{55}$/.test(t)) return null;
  const b = base32.decode(t);
  return b[0] === 6 << 3 && crc16(b.subarray(0, 33)) === (b[33]! | (b[34]! << 8)) ? t : null;
}

const PRIVATE = /^(gst1|gs1)\.([\w-]{1666})\.([0-9a-f]{12})$/;

/** A private address of one of Gloam's vaults on Stellar, whole, or null. */
export function privateAddress(text: string): string | null {
  const t = text.trim();
  const m = PRIVATE.exec(t);
  if (!m) return null;
  const network = m[1] === "gs1" ? "mainnet" : "testnet";
  return [...VAULTS, ...(MAIN_VAULT ? [MAIN_VAULT] : [])].some(
    (v) => v.network === network && bytesToHex(sha256(utf8ToBytes(`gloam/stellar/${network}/v1/${v.contract}/receive/${m[1]}.${m[2]}`))).startsWith(m[3]!),
  )
    ? t
    : null;
}
