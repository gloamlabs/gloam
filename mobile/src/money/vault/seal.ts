/**
 * Notes at rest on the phone. A note's secret is the money, so the list is
 * sealed with AES-256-GCM under a key that lives only in this phone's secure
 * storage (iOS Keychain / Android Keystore, ./keyStore), and the sealed text sits
 * in the app's ordinary storage. Without the key, the stored text says nothing
 * about the notes or their amounts.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { Buffer } from 'buffer';
import { randomBytes } from './random';

import type { NameRefundInfo } from '../nameClaim';
import type { SwapRefundInfo } from '../prover/types';
import type { TripPaid } from '../farBuy';
import type { CrossingRecord } from '../crossing';
import type { BackupNote } from '../recovery';

export { randomBytes } from './random';

const AAD = new TextEncoder().encode('gloam/phone-notes/v1');

export function toB64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

export function fromB64(s: string): Uint8Array {
  return new Uint8Array(Buffer.from(s, 'base64'));
}

function utf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
  return decodeURIComponent(Array.from(bytes, (b) => `%${b.toString(16).padStart(2, '0')}`).join(''));
}

/** A note the phone keeps: the web's note fields, plus a deposit still on its way. */
export type PhoneNote = BackupNote & {
  /** Local retry marker for an incoming payment, never a recovery credential. */
  pendingBackupId?: string;
  bound?: boolean;
  scheme?: 'poseidon';
  from?: string;
  txHash?: string;
  /** Saved before the deposit was sent; out of the balance until the vault shows it (as on the web). */
  sweepPending?: boolean;
  /**
   * A payment sent or a cash out made from this phone, kept for its history
   * only: no secret, never in the balance (pay-/out- ids), never in the backup
   * (the web doesn't record them there either).
   */
  sent?: {
    kind: 'out' | 'cashout';
    /** Who it went to. For a cash out to another network this was Relay's one-time deposit address until `entered` came. */
    to: string;
    /** `to` is the address as it was entered, so it can be offered again. */
    entered?: true;
    /** A cash out that landed on another network: its name. */
    land?: string;
    /** The same cash out's order at the bridge, so its receipt can say whether it arrived (money/crossing). */
    cross?: CrossingRecord;
    /** The buy on another network it was the start of (money/farBuy). */
    trip?: string;
    /** What a payday's gas came to, paid to Gloam (money/payrollGas). */
    cost?: true;
  };
  /** On a deposit: the buy on another network it was a step of (money/farBuy). */
  trip?: string;
  /**
   * On a payment sent (pay- ids): the sealed message its payee finds it by, kept
   * from before the send until the memo board has it (spend.ts finishSends). With
   * the relay's ticket for it once there is one, and how often it was tried.
   */
  memoOwed?: { memo: `0x${string}`; ticket?: string; tries?: number; at?: number };
  /** On a payment sent, or a deposit: it was refused or reverted, or let go of while the vault didn't show it, so history leaves it out unless the vault shows it after all. */
  sendFailed?: boolean;
  /** A claim link sent from this phone (gloam.trade/c#...): the payment's own note, kept so it can be taken back while unclaimed. */
  link?: string;
  /** A swap's new note or refund note (sw-, swr-): the note it came from, as the web keeps it (settled together). */
  sweptFrom?: { id: string; nullifier: string };
  /** On a swap's refund note: what finishing the refund needs (web LocalNote vaultSwap), so gloam.trade can finish it too. */
  vaultSwap?: SwapRefundInfo;
  /** On a refund note this phone made: the SDK's recovery record, so the phone can finish the refund itself. */
  swapRecovery?: unknown;
  /** A refund found waiting at its swap's escrow: on its way back, or held while the vault has no room (web refundHeld). */
  refundHeld?: 'returning' | 'blocked';
  /** On a name claim's refund note (nmr- ids): the claim it was made for, as the web keeps it, plus its escrow. */
  nameClaim?: NameRefundInfo;
  /**
   * When this note last backed a proof of funds (ms): its nullifier is in that proof, so
   * a cash out, swap or name claim of the whole note moves it to a fresh note first
   * (web LocalNote fundsProofAt, cashOutSplit spendPlanFor).
   */
  fundsProofAt?: number;
  /** A name claimed from this phone (name- ids): history only, never counted. */
  claimedName?: string;
  /** A swap made from this phone (swap- ids): history only, never counted. */
  swapped?: { fromAsset: string; fromWei: string; toAsset: string; toWei: string; refunded?: boolean; toWallet?: boolean; /** Paid from another network: which buy it was, and what left there for it (money/farBuy). */ trip?: TripPaid };
};

/** base64(IV(12) | ciphertext+tag), AES-256-GCM, AAD "gloam/phone-notes/v1". */
export function sealNotes(key: Uint8Array, notes: PhoneNote[]): string {
  if (key.length !== 32) throw new Error('A notes key is 32 bytes');
  const iv = randomBytes(12);
  const ct = gcm(key, iv, AAD).encrypt(new TextEncoder().encode(JSON.stringify({ v: 1, notes })));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return toB64(out);
}

/** Opens what sealNotes made; throws on a wrong key or any changed byte. */
/** Not the key these notes were sealed with. */
export class WrongKey extends Error {}

export function openNotes(key: Uint8Array, blob: string): PhoneNote[] {
  const raw = fromB64(blob);
  let plain: Uint8Array;
  try {
    plain = gcm(key, raw.slice(0, 12), AAD).decrypt(raw.slice(12));
  } catch {
    throw new WrongKey("These notes don't open with this key");
  }
  const p = JSON.parse(utf8(plain)) as { v: number; notes: PhoneNote[] };
  if (p?.v !== 1 || !Array.isArray(p.notes)) throw new Error('Unexpected notes format');
  return p.notes;
}
