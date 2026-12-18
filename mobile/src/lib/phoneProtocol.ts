// Identical on native and web. The signing key only proves the same wallet
// participated. A separate ephemeral DH exchange keeps the feed private even
// from a signer which retains the signature. No wallet secrets in links.
import { gcm } from "@noble/ciphers/aes.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base64urlnopad as b64 } from "@scure/base";
import { bytesToHex, hexToBytes, type Hex } from "viem";

const text = (v: string) => new TextEncoder().encode(v);
export const hex = (v: Uint8Array) => bytesToHex(v).slice(2);
export const bytes = (h: string) => hexToBytes(("0x" + h) as Hex);
export const digest = (s: string) => hex(sha256(text(s)));
export const lifetime = 5 * 60_000;
export const maxBlob = 2_500_000;
export type Line = { network: string; symbol: string; quantity: string; usd: number | null };
export type Entry = { id: string; network: string; symbol: string; quantity: string; at: number; kind: string };
export type View = { owner: string; at: number; lines: Line[]; history: Entry[] };
export type Envelope = { pub: string; at: number; blob: string };
export type Grant = { owner: string; pub: string; key: string; write: string };
const word = /^[a-f0-9]{64}$/;
export function validRequest(request: string, now = Date.now()) {
  return /^\d{13}\.[a-f0-9]{64}$/.test(request) && Math.abs(now - Number(request.slice(0, 13))) < lifetime;
}
export function message(owner: string, request: string) {
  if (!/^0x[a-f0-9]{40}$/.test(owner) || !validRequest(request)) throw Error("Start pairing again.");
  return [
    "Gloam phone pairing v1 on gloam.trade",
    owner,
    request,
    "Link this phone to view private balances and history. No payments or approvals.",
    "Only sign if you started pairing in your own Gloam app.",
  ].join("\n");
}
export function proof(request: string, r: string, s: string) {
  const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const parts = [r, s].map((v) => {
    if (!/^(0x)?[0-9a-f]{1,64}$/i.test(v)) throw Error("Signature unavailable");
    const n = BigInt("0x" + v.replace(/^0x/i, ""));
    if (!n || n >= order) throw Error("Signature unavailable");
    return n;
  });
  const low = parts[1] > order / 2n ? order - parts[1] : parts[1];
  const salt = sha256(text("gloam/phone/v1/" + request));
  const rs = bytes([parts[0], low].map((v) => v.toString(16).padStart(64, "0")).join(""));
  const derive = (name: string) => hex(hkdf(sha256, rs, salt, text(name), 32));
  const write = derive("write");
  const code = String(parseInt(derive("compare").slice(0, 12), 16) % 100000000).padStart(8, "0");
  const result = { write, code, salt: derive("channel") };
  rs.fill(0);
  return result;
}
export function shared(secret: Uint8Array, pub: string, salt: string) {
  if (!word.test(pub)) throw Error("Invalid device");
  const dh = x25519.getSharedSecret(secret, bytes(pub));
  try {
    return hex(hkdf(sha256, dh, bytes(salt), text("gloam/phone/v1/view"), 32));
  } finally {
    dh.fill(0);
  }
}
export const publicPart = (secret: Uint8Array) => hex(x25519.getPublicKey(secret));
const aad = (g: Grant, at: number) => text(["view-v1", g.owner, g.pub, digest(g.write), at].join("/"));
export function encryptView(g: Grant, view: View, iv: Uint8Array): Envelope {
  if (iv.length !== 12 || view.owner !== g.owner) throw Error("Invalid view");
  const ciphertext = gcm(bytes(g.key), iv, aad(g, view.at)).encrypt(text(JSON.stringify(view)));
  const data = new Uint8Array(12 + ciphertext.length);
  data.set(iv);
  data.set(ciphertext, 12);
  const blob = b64.encode(data);
  if (blob.length > maxBlob) throw Error("View too large");
  return { pub: g.pub, at: view.at, blob };
}
function amount(v: Line | Entry) {
  return (
    v &&
    typeof v.network === "string" &&
    v.network.length <= 60 &&
    typeof v.symbol === "string" &&
    v.symbol.length <= 64 &&
    typeof v.quantity === "string" &&
    /^\d{1,78}(\.\d{1,36})?$/.test(v.quantity)
  );
}
export function decryptView(g: Grant, packet: Envelope, after: number, now = Date.now()): View {
  if (
    packet.pub !== g.pub ||
    !Number.isSafeInteger(packet.at) ||
    packet.at <= after ||
    packet.at > now + lifetime ||
    typeof packet.blob !== "string" ||
    packet.blob.length > maxBlob
  )
    throw Error("Invalid update");
  const data = b64.decode(packet.blob);
  const plain = gcm(bytes(g.key), data.slice(0, 12), aad(g, packet.at)).decrypt(data.slice(12));
  try {
    const v: View = JSON.parse(utf8(plain));
    if (
      v.owner !== g.owner ||
      v.at !== packet.at ||
      !Array.isArray(v.lines) ||
      !Array.isArray(v.history) ||
      !v.lines.every((l) => amount(l) && (l.usd === null || (Number.isFinite(l.usd) && l.usd >= 0))) ||
      !v.history.every(
        (e) =>
          amount(e) &&
          word.test(e.id) &&
          Number.isSafeInteger(e.at) &&
          typeof e.kind === "string" &&
          e.kind.length <= 56,
      )
    )
      throw Error("Invalid view");
    return v;
  } finally {
    plain.fill(0);
  }
}

/** UTF-8 bytes to text; Hermes may not have TextDecoder. */
function utf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== "undefined") return new TextDecoder().decode(bytes);
  let out = "";
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i++];
    let cp = b;
    if (b >= 0xf0)
      cp = ((b & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
    else if (b >= 0xe0) cp = ((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
    else if (b >= 0xc0) cp = ((b & 0x1f) << 6) | (bytes[i++] & 0x3f);
    out += String.fromCodePoint(cp);
  }
  return out;
}
