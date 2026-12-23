/**
 * Payment requests on Stellar, and a private address as a link: what one
 * carries and how it reads back. Pure (no storage, no network), so
 * scripts/selftest-stellar-requests.mts holds every rule here.
 *
 * A request asks to be paid into a private account on Stellar, with an amount
 * (or none, and the payer chooses), a note and a name. Nothing about it goes
 * on chain: it only fills in Pay for the payer, who checks it and presses Pay
 * privately. A payment there carries no note, so the note and the name are
 * only shown to the payer, and the name is never trusted on its own.
 *
 *   https://www.gloam.trade/app/vault?tab=move&mode=pay#xlmreq=<body>
 *
 * A private address is 1,684 characters: too many for a QR code a phone reads
 * well, and no camera app knows what to do with it. So Receive's QR is this
 * link with no amount. The body is written two ways, the same bytes: base58 to
 * copy and send, and plain digits for a QR code, which packs digits tighter
 * than letters (121 modules a side instead of 137).
 *
 * Body:
 *   [0]  version, 1
 *   [1]  network: 0 mainnet, 1 testnet
 *   [2]  token: 0, USDC
 *   [3]  flags (bit 0: an amount follows)
 *   [u64 amount, little-endian, base units]
 *   [33 bytes: the address's P-256 point, compressed] [1184: its ML-KEM key]
 *   [6 bytes: the address's own check, which names its vault (keys.ts wrap)]
 *   [1 byte length][note, UTF-8]  [1 byte length][name, UTF-8]
 *   [4 bytes: FNV-1a 32 over "xlmreq" and all before, so a cut or mistyped
 *    link is refused and no other Gloam link's body reads as one]
 */
import { p256 } from "@noble/curves/nist.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { cleanText, PAYMENT_NOTE_MAX } from "../paymentNote";
import { base58, unbase58 } from "../starknetPrivacy/claimLink";
import type { StellarNetwork } from "../stellarNet";
import type { StellarVault } from "./deployment";
import { receiveTag, recipient } from "./keys";
import { REQUEST_KEY, requestBodyFromHash } from "./links";

/** The most a note and a name in a request say, as on the other networks (lib/paymentRequest). */
export const REQUEST_NOTE_MAX = PAYMENT_NOTE_MAX;
export const REQUEST_NAME_MAX = 40;

const VERSION = 1;
const NETWORKS: readonly StellarNetwork[] = ["mainnet", "testnet"];
const POINT = 33, KEM = 1184, CHECK = 6;
const U64_MAX = (1n << 64n) - 1n;

export type StellarRequest = {
  /** The private address to pay, whole. */
  to: string;
  /** Base units; null lets the payer choose. */
  amount: bigint | null;
  note: string;
  name: string;
};

export type StellarRequestRead =
  | { ok: true; request: StellarRequest }
  /** "damaged": cut short, mistyped or not Gloam's. "unknown": a newer link. "network": another Stellar network's. "vault": an address from another Gloam vault. */
  | { ok: false; why: "damaged" | "unknown" | "network" | "vault" };

function check(bytes: Uint8Array): Uint8Array {
  let h = 0x811c9dc5;
  for (const b of concatBytes(utf8ToBytes(REQUEST_KEY), bytes)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return Uint8Array.of(h & 255, (h >>> 8) & 255, (h >>> 16) & 255, h >>> 24);
}

/** `text` cleaned to `max` characters, then cut by whole characters until its length fits one byte. */
function cleanBytes(text: string, max: number): Uint8Array {
  let chars = Array.from(cleanText(text, max));
  let out = utf8ToBytes(chars.join(""));
  while (out.length > 255) {
    chars = chars.slice(0, -1);
    out = utf8ToBytes(chars.join("").trim());
  }
  return out;
}

/** The request's bytes. Throws, in words, on an address of another vault or an amount of zero. */
export function requestBytes(r: StellarRequest, vault: StellarVault): Uint8Array {
  const { point, kem } = recipient(r.to, vault);
  if (r.amount !== null && (r.amount <= 0n || r.amount > U64_MAX)) throw new Error("Enter an amount above zero, or leave it empty.");
  const amount = new Uint8Array(r.amount === null ? 0 : 8);
  if (r.amount !== null) new DataView(amount.buffer).setBigUint64(0, r.amount, true);
  const note = cleanBytes(r.note, REQUEST_NOTE_MAX);
  const name = cleanBytes(r.name, REQUEST_NAME_MAX);
  const head = concatBytes(
    Uint8Array.of(VERSION, NETWORKS.indexOf(vault.network), 0, r.amount === null ? 0 : 1),
    amount,
    p256.Point.fromBytes(point).toBytes(true),
    kem,
    hexToBytes(r.to.trim().slice(-2 * CHECK)),
    Uint8Array.of(note.length),
    note,
    Uint8Array.of(name.length),
    name,
  );
  return concatBytes(head, check(head));
}

/** The body to copy and send. */
export const requestText = (bytes: Uint8Array): string => base58(bytes);
/** The body for a QR code. The first byte is the version, never zero, so the number gives back every byte. */
export const requestDigits = (bytes: Uint8Array): string => BigInt("0x" + bytesToHex(bytes)).toString();

function bodyBytes(body: string): Uint8Array | null {
  const t = body.trim();
  if (!/^[0-9]+$/.test(t)) return unbase58(t);
  const hex = BigInt(t).toString(16);
  return hexToBytes(hex.length % 2 ? "0" + hex : hex);
}

/** A body back to its request, for `vault` (the one Pay pays into). */
export function readRequest(body: string, vault: StellarVault): StellarRequestRead {
  const no = (why: "damaged" | "unknown" | "network" | "vault") => ({ ok: false as const, why });
  const bytes = bodyBytes(body);
  if (!bytes || bytes.length < 4 + POINT + KEM + CHECK + 2 + 4) return no("damaged");
  const head = bytes.subarray(0, bytes.length - 4);
  if (!check(head).every((x, i) => x === bytes[head.length + i])) return no("damaged");
  if (head[0] !== VERSION) return no(head[0]! > VERSION ? "unknown" : "damaged");
  const network = NETWORKS[head[1]!];
  if (!network || head[2] !== 0 || head[3]! & ~1) return no("unknown");
  if (network !== vault.network) return no("network");
  let at = 4;
  const take = (n: number): Uint8Array | null => (at + n <= head.length ? head.slice(at, (at += n)) : null);
  let amount: bigint | null = null;
  if (head[3]! & 1) {
    const b = take(8);
    if (!b) return no("damaged");
    amount = new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true);
    if (amount === 0n) return no("damaged");
  }
  const point = take(POINT), kem = take(KEM), own = take(CHECK);
  if (!point || !kem || !own) return no("damaged");
  let to: string;
  try {
    to = receiveTag(p256.Point.fromBytes(point).toBytes(false), kem, vault);
  } catch {
    return no("damaged");
  }
  // The address's own check covers its vault: one from another vault can't be paid here.
  if (to.slice(-2 * CHECK) !== bytesToHex(own)) return no("vault");
  const text = (max: number): string | null => {
    const len = take(1);
    const raw = len && take(len[0]!);
    if (!raw) return null;
    try {
      return cleanText(new TextDecoder("utf-8", { fatal: true }).decode(raw), max);
    } catch {
      return null;
    }
  };
  const note = text(REQUEST_NOTE_MAX);
  const name = text(REQUEST_NAME_MAX);
  if (note === null || name === null || at !== head.length) return no("damaged");
  return { ok: true, request: { to, amount, note, name } };
}

/** The link: Pay on Stellar, filled in. No ?net=: that names an EVM network. */
export function requestUrl(body: string, origin = "https://www.gloam.trade"): string {
  return `${origin.replace(/\/+$/, "")}/app/vault?tab=move&mode=pay#${REQUEST_KEY}=${body}`;
}

/** The link to copy and the same one for a QR code. */
export function requestLinks(r: StellarRequest, vault: StellarVault, origin?: string): { url: string; qr: string } {
  const bytes = requestBytes(r, vault);
  return { url: requestUrl(requestText(bytes), origin), qr: requestUrl(requestDigits(bytes), origin) };
}

/** What Pay does with the request in a fragment: fill it in, or say why it can't. */
export type StellarRequestOnPay = { body: string; request: StellarRequest; problem: null } | { body: string; request: null; problem: string };

export function requestForPay(hash: string, vault: StellarVault): StellarRequestOnPay | null {
  const body = requestBodyFromHash(hash);
  if (!body) return null;
  const r = readRequest(body, vault);
  if (r.ok) return { body, request: r.request, problem: null };
  const here = vault.network === "mainnet" ? "Stellar" : "Stellar testnet";
  const problem = {
    damaged: "This link is cut off or damaged. Ask them to send it again.",
    unknown: "This link is from a newer Gloam. Reload the page and try again.",
    network: `This link is for another Stellar network, and this is Gloam on ${here}.`,
    vault: "This link holds an address from an earlier Gloam vault on Stellar. Ask them for a new one.",
  }[r.why];
  return { body, request: null, problem };
}
