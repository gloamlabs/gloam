import { formatUnits, hexToBytes, type Hex } from "viem";
import { base64urlnopad } from "@scure/base";
import type { UnifiedTotals } from "./unifiedBalance";

// Matched by the native client. This signature is specific to a random,
// one-time request. Never sign a recovery message or transmit a signature.
export function viewMessage(address: string, request: string) {
  if (!/^0x[0-9a-f]{40}$/i.test(address) || !/^[0-9a-f]{64}$/.test(request)) throw Error("Invalid request");
  return ["Gloam mobile balance view v1", address.toLowerCase(), request,
    "Encrypt one read-only balance snapshot for my phone. No payments or approvals."].join("\n");
}

export async function sealMobileView(address: string, request: string, signature: Hex, totals: UnifiedTotals) {
  const aad = new TextEncoder().encode(viewMessage(address, request));
  if (!/^0x[0-9a-f]{130}$/i.test(signature) || !totals.assetCount || totals.pending) throw Error("View unavailable");
  const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const s = BigInt("0x" + signature.slice(66, 130));
  if (!s || s >= order) throw Error("Invalid signature");
  const low = (s > order / 2n ? order - s : s).toString(16).padStart(64, "0");
  const rs = hexToBytes(`0x${signature.slice(2,66)}${low}`);
  const rawKey = await crypto.subtle.digest("SHA-256", new Uint8Array(rs));
  rs.fill(0);
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt"]);
  new Uint8Array(rawKey).fill(0);
  // Whitelist only the amounts shown on Home. No notes, keys, account
  // addresses, transaction history or backup material in this envelope.
  const rows = totals.lines.flatMap(line => line.assets.map(a =>
    [line.chainId, a.symbol, formatUnits(a.amount, a.decimals), a.usd]));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = new TextEncoder().encode(JSON.stringify({ at: Date.now(), rows }));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, bytes);
  bytes.fill(0);
  const data = base64urlnopad.encode(new Uint8Array([...iv, ...new Uint8Array(sealed)]));
  if (data.length > 8192) throw Error("View too large");
  return "gloam://balance-sync#" + request + "." + data;
}
