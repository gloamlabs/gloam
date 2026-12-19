/**
 * The backup keys of the wallet this phone joined from gloam.trade ("Add this
 * phone", ./addPhone). They open and save to the same backup the browser uses,
 * so the phone is a full wallet: the same notes, receive key and history. Kept
 * in the Keychain or Keystore, on this device only, per account.
 *
 * They come first when the balance opens (MoneyProvider): before a passkey
 * secret or the wallet's signature, which may open an older copy.
 */
import { Buffer } from 'buffer';

import type { RecoveryKeys } from './recovery';
import type { KeyStore } from './vault/keyStore';
import { fromB64, toB64 } from './vault/seal';
import { walletKeyStore } from './walletKeyStore';

/**
 * `from`: the wallet gloam.trade was signed in with when it added this phone, so the phone can read
 * that wallet's public deposits and cash outs (./walletActivity). Read only, never a key.
 */
export type JoinedKeys = { source: 'passkey' | 'wallet'; keys: RecoveryKeys; from?: `0x${string}` };

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const word = /^[a-f0-9]{64}$/;

export function encodeJoined(j: JoinedKeys): Uint8Array {
  const from = j.from && ADDRESS.test(j.from) ? { from: j.from } : {};
  return new Uint8Array(Buffer.from(JSON.stringify({ v: 1, source: j.source, id: j.keys.id, write: j.keys.write, key: toB64(j.keys.key), ...from }), 'utf8'));
}

export function decodeJoined(raw: Uint8Array): JoinedKeys {
  const p = JSON.parse(Buffer.from(raw).toString('utf8'));
  const key = typeof p?.key === 'string' ? fromB64(p.key) : new Uint8Array();
  if (p?.v !== 1 || (p.source !== 'passkey' && p.source !== 'wallet') || !word.test(p.id) || !word.test(p.write) || key.length !== 32) {
    throw new Error('The saved wallet keys are unreadable. Add this phone again from gloam.trade.');
  }
  return { source: p.source, keys: { id: p.id, write: p.write, key }, ...(typeof p.from === 'string' && ADDRESS.test(p.from) ? { from: p.from as `0x${string}` } : {}) };
}

export function joinedKeysIn(store: (owner: string) => KeyStore) {
  return {
    /** Throws on a locked keychain: a joined phone must never quietly open another backup instead. */
    get: async (address: string): Promise<JoinedKeys | null> => {
      const raw = await store(address).get();
      if (!raw) return null;
      try {
        return decodeJoined(raw);
      } finally {
        raw.fill(0);
      }
    },
    set: async (address: string, j: JoinedKeys): Promise<void> => {
      const raw = encodeJoined(j);
      try {
        await store(address).set(raw);
      } finally {
        raw.fill(0);
      }
    },
    clear: (address: string) => store(address).clear(),
  };
}

export const walletKeys = joinedKeysIn(walletKeyStore);
