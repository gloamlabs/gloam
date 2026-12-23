// Identical in app/src/lib and mobile/src/lib. Checked by the add-phone self-tests.
//
// Adding a phone to a Gloam wallet: the browser that holds the wallet's backup
// keys hands them to the Gloam app, once, so the phone opens the same backup
// (the same notes, receive key and history) and works on its own after that.
//
//  1. The phone makes an X25519 key and an 8-digit code (random, with a check
//     digit), signs addMessage with its Gloam wallet and shows the code. Its
//     public key travels in a link fragment, never to a server.
//  2. The browser, signed in to the same wallet, signs the same message: both
//     sides now derive one mailbox slot (addChannel). The person types the code.
//  3. The browser seals the backup keys to a key from X25519 and the code
//     (addKey) and leaves them in the slot, with the Solana and Starknet
//     private accounts it has open (chains). The phone opens them, checks them
//     against the backup itself, keeps them, and clears the slot.
//
// The wallet signature only proves both sides are the same wallet. Its maker
// (Turnkey, for a Gloam wallet) could rebuild the slot, but not open what is in
// it (no X25519 secret) or forge it (no code: it is shown on the phone and typed
// into the page, and reaches no server). Never log or store a Handoff.
//
// A browser signed in to another wallet (the one someone used on gloam.trade
// before the Gloam app, say) can't sign as the phone's wallet. It uses a second
// slot instead (openChannel), from a random secret in the link. Anyone holding
// the link reaches that slot, but what lands there opens only with the code, and
// the phone always shows where it came from and asks before keeping it.
import { gcm } from "@noble/ciphers/aes.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base64, base64urlnopad as b64 } from "@scure/base";
import { bytesToHex, hexToBytes, type Hex } from "viem";

const text = (v: string) => new TextEncoder().encode(v);
const hex = (v: Uint8Array) => bytesToHex(v).slice(2);
const bytes = (h: string) => hexToBytes(("0x" + h) as Hex);
const word = /^[a-f0-9]{64}$/;
const ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/** A request (and the keys sent for it) lives this long. */
export const ADD_LIFETIME = 10 * 60_000;
/** The link fragment's name: https://www.gloam.trade/app#gloam-add-phone=… */
export const ADD_LINK_KEY = "gloam-add-phone";

/** `open`: the secret behind the slot for a browser on another wallet (openChannel). */
export type AddRequest = { at: number; pub: string; owner: string; open?: string };

/** `at.pub.owner[.open]`, the part of the link after `#gloam-add-phone=`. */
export function addLinkPart(r: AddRequest): string {
  return `${r.at}.${r.pub}.${r.owner}${r.open ? `.${r.open}` : ""}`;
}

export function parseAddLink(part: string, now = Date.now()): AddRequest | null {
  const m = /^(\d{13})\.([a-f0-9]{64})\.(0x[a-f0-9]{40})(?:\.([a-f0-9]{64}))?$/.exec(part);
  if (!m) return null;
  const at = Number(m[1]);
  if (Math.abs(now - at) >= ADD_LIFETIME) return null;
  return { at, pub: m[2], owner: m[3], ...(m[4] ? { open: m[4] } : {}) };
}

export function addFresh(at: number, now = Date.now()): boolean {
  return Number.isSafeInteger(at) && now >= at - 60_000 && now - at < ADD_LIFETIME;
}

/** What both devices sign. It says plainly that the phone can spend. */
export function addMessage(r: AddRequest): string {
  if (!/^0x[a-f0-9]{40}$/.test(r.owner) || !word.test(r.pub) || !Number.isSafeInteger(r.at)) {
    throw Error("Start again on your phone.");
  }
  return [
    "Gloam: add a phone to this wallet (v1, gloam.trade)",
    r.owner,
    `${r.at}.${r.pub}`,
    "The phone will hold your private balance and can spend it.",
    "Only sign if you started this in the Gloam app on your own phone.",
  ].join("\n");
}

/** The mailbox slot and channel salt both devices derive from their signatures of addMessage. */
export function addChannel(r: AddRequest, sigR: string, sigS: string): { slot: string; salt: string } {
  const parts = [sigR, sigS].map((v) => {
    if (!/^(0x)?[0-9a-f]{1,64}$/i.test(v)) throw Error("Signature unavailable");
    const n = BigInt("0x" + v.replace(/^0x/i, ""));
    if (!n || n >= ORDER) throw Error("Signature unavailable");
    return n;
  });
  // wallets disagree on s; the low form is the same for all of them
  const low = parts[1] > ORDER / 2n ? ORDER - parts[1] : parts[1];
  const rs = bytes([parts[0], low].map((v) => v.toString(16).padStart(64, "0")).join(""));
  try {
    const salt = sha256(text(`gloam/add-phone/v1/${r.owner}/${r.at}.${r.pub}`));
    const derive = (name: string) => hex(hkdf(sha256, rs, salt, text(name), 32));
    return { slot: derive("slot"), salt: derive("channel") };
  } finally {
    rs.fill(0);
  }
}

/**
 * The slot and channel salt for a browser signed in to another wallet: from the
 * link's own secret, with no signature. The phone asks before keeping anything
 * that arrives here (see the top of this file).
 */
export function openChannel(r: AddRequest): { slot: string; salt: string } {
  if (!r.open || !word.test(r.open) || !word.test(r.pub) || !Number.isSafeInteger(r.at)) {
    throw Error("Start again on your phone.");
  }
  const secret = bytes(r.open);
  try {
    const salt = sha256(text(`gloam/add-phone/v1/open/${r.owner}/${r.at}.${r.pub}`));
    const derive = (name: string) => hex(hkdf(sha256, secret, salt, text(name), 32));
    return { slot: derive("slot"), salt: derive("channel") };
  } finally {
    secret.fill(0);
  }
}

/** Where the slot is kept: the server sees this, never the slot itself. */
export const slotId = (slot: string) => hex(sha256(text(slot)));

function luhn(digits: string): number {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return (10 - (sum % 10)) % 10;
}

/** Seven random digits and a check digit, from at least 8 random bytes. */
export function newCode(random: Uint8Array): string {
  if (random.length < 8) throw Error("Need 8 random bytes");
  let n = 0n;
  for (const b of random.slice(0, 8)) n = (n << 8n) | BigInt(b);
  const seven = (n % 10_000_000n).toString().padStart(7, "0");
  return seven + luhn(seven);
}

/** Eight digits whose check digit fits: catches a mistyped digit before anything is sent. */
export function codeLooksRight(code: string): boolean {
  return /^\d{8}$/.test(code) && luhn(code.slice(0, 7)) === Number(code[7]);
}

export const publicPart = (secret: Uint8Array) => hex(x25519.getPublicKey(secret));

/** The key the backup keys are sealed with: X25519 between the two devices, bound to the code. */
export function addKey(secret: Uint8Array, otherPub: string, salt: string, code: string): Uint8Array {
  if (!word.test(otherPub) || !word.test(salt) || !codeLooksRight(code)) throw Error("Start again on your phone.");
  const dh = x25519.getSharedSecret(secret, bytes(otherPub));
  try {
    return hkdf(sha256, dh, bytes(salt), text("gloam/add-phone/v1/keys/" + code), 32);
  } finally {
    dh.fill(0);
  }
}

/**
 * A Solana or Starknet private account the browser had open: its 32-byte account
 * seed (hex), never the passkey output, backup code or wallet signature it came
 * from, which would open every account index.
 */
export type ChainSeed = { chain: "solana" | "starknet"; seed: string };
/** At most this many ride along: one account per chain per wallet, with room to spare. */
export const MAX_CHAIN_SEEDS = 4;

/** The wallet's backup keys, as the browser keeps them (app/src/lib/recovery.ts RecoveryKeys). */
export type Handoff = {
  v: 1;
  owner: string;
  source: "passkey" | "wallet";
  /** Backup id, write token (hex) and AES-256-GCM key (base64). */
  id: string;
  write: string;
  key: string;
  /** The backup's current receive key, gloamr1 form, for the phone to check against the backup. */
  receive: string | null;
  at: number;
  /** The wallet the browser is signed in to, when it isn't the phone's. Shown on the phone; proves nothing. */
  from?: string;
  /** The Solana and Starknet private accounts the browser had open for this wallet. Phones before Dec 2026 leave them. */
  chains?: ChainSeed[];
};

function validChains(v: unknown): v is ChainSeed[] {
  if (!Array.isArray(v) || v.length > MAX_CHAIN_SEEDS) return false;
  const seen = new Set<string>();
  for (const c of v as ChainSeed[]) {
    if (!c || typeof c !== "object" || Object.keys(c).length !== 2) return false;
    if ((c.chain !== "solana" && c.chain !== "starknet") || typeof c.seed !== "string" || !word.test(c.seed)) return false;
    if (seen.has(c.seed)) return false;
    seen.add(c.seed);
  }
  return true;
}

/** An EVM or Starknet address, or a Solana one. */
const WALLET = /^(0x[0-9a-fA-F]{40,64}|[1-9A-HJ-NP-Za-km-z]{32,44})$/;

export type AddEnvelope = { pub: string; at: number; blob: string };
export const MAX_ENVELOPE = 16_000;

const aad = (owner: string, pub: string, at: number) => text(`add-phone-v1/${owner}/${pub}/${at}`);

export function sealHandoff(key: Uint8Array, browserPub: string, h: Handoff, iv: Uint8Array): AddEnvelope {
  if (iv.length !== 12 || !word.test(browserPub)) throw Error("Invalid handoff");
  const ciphertext = gcm(key, iv, aad(h.owner, browserPub, h.at)).encrypt(text(JSON.stringify(h)));
  const data = new Uint8Array(12 + ciphertext.length);
  data.set(iv);
  data.set(ciphertext, 12);
  const blob = b64.encode(data);
  if (blob.length > MAX_ENVELOPE) throw Error("Handoff too large");
  return { pub: browserPub, at: h.at, blob };
}

export function validEnvelope(e: unknown, now = Date.now()): e is AddEnvelope {
  const v = e as AddEnvelope;
  return (
    !!v &&
    typeof v.pub === "string" &&
    word.test(v.pub) &&
    addFresh(v.at, now) &&
    typeof v.blob === "string" &&
    v.blob.length <= MAX_ENVELOPE &&
    /^[\w-]{40,}$/.test(v.blob)
  );
}

/** Opens the sealed keys, or throws: a wrong code, another wallet, or anything malformed. */
export function openHandoff(key: Uint8Array, owner: string, e: AddEnvelope, now = Date.now()): Handoff {
  if (!validEnvelope(e, now)) throw Error("Invalid handoff");
  const data = b64.decode(e.blob);
  const plain = gcm(key, data.slice(0, 12), aad(owner, e.pub, e.at)).decrypt(data.slice(12));
  try {
    const h = JSON.parse(utf8(plain)) as Handoff;
    let keyLength = 0;
    try {
      keyLength = typeof h.key === "string" ? base64.decode(h.key).length : 0;
    } catch {
      keyLength = 0;
    }
    if (
      h?.v !== 1 ||
      h.owner !== owner ||
      h.at !== e.at ||
      (h.source !== "passkey" && h.source !== "wallet") ||
      !word.test(h.id) ||
      !word.test(h.write) ||
      keyLength !== 32 ||
      !(h.from === undefined || (typeof h.from === "string" && WALLET.test(h.from))) ||
      !(h.chains === undefined || validChains(h.chains)) ||
      !(h.receive === null || (typeof h.receive === "string" && /^gloamr1\.[A-Za-z0-9+/=_-]{40,200}$/.test(h.receive)))
    ) {
      throw Error("Invalid handoff");
    }
    return h;
  } finally {
    plain.fill(0);
  }
}

/** UTF-8 bytes to text; Hermes may not have TextDecoder. */
function utf8(data: Uint8Array): string {
  if (typeof TextDecoder !== "undefined") return new TextDecoder().decode(data);
  let out = "";
  for (let i = 0; i < data.length; ) {
    const b = data[i++];
    let cp = b;
    if (b >= 0xf0)
      cp = ((b & 0x07) << 18) | ((data[i++] & 0x3f) << 12) | ((data[i++] & 0x3f) << 6) | (data[i++] & 0x3f);
    else if (b >= 0xe0) cp = ((b & 0x0f) << 12) | ((data[i++] & 0x3f) << 6) | (data[i++] & 0x3f);
    else if (b >= 0xc0) cp = ((b & 0x1f) << 6) | (data[i++] & 0x3f);
    out += String.fromCodePoint(cp);
  }
  return out;
}
