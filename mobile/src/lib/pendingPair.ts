import { Buffer } from 'buffer';
import type { KeyStore } from '@/money/vault/keyStore';
import { bytes, hex, lifetime, publicPart } from './phoneProtocol';
import { pendingStore } from './phoneStore';

export type Pending = { secret: Uint8Array; request: string; at: number; code: string; write: string; salt: string };

// The browser switch may outlive the React tree. Keep the temporary handshake
// separate from both the wallet and the permanent paired-view credential.
// Never persist a wallet signature or a plaintext view.
export function pendingPair(owner: string, store: KeyStore = pendingStore(owner)) {
  return {
    async save(p: Pending) {
      const raw = Buffer.from(JSON.stringify({ ...p, owner, secret: hex(p.secret) }), 'utf8');
      try {
        await store.set(raw);
      } finally {
        raw.fill(0);
      }
    },
    async resume(now = Date.now()): Promise<Pending | undefined> {
      const raw = await store.get();
      if (!raw) return;
      try {
        const p = JSON.parse(Buffer.from(raw).toString('utf8'));
        const word = (x: unknown) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
        if (
          p.owner !== owner ||
          !Number.isSafeInteger(p.at) ||
          now < p.at ||
          now - p.at >= lifetime ||
          !word(p.secret) ||
          !word(p.write) ||
          !word(p.salt) ||
          typeof p.code !== 'string' ||
          !/^\d{8}$/.test(p.code)
        ) {
          throw Error('Invalid or expired pairing');
        }
        const secret = bytes(p.secret);
        if (p.request !== p.at + '.' + publicPart(secret)) {
          secret.fill(0);
          throw Error('Pairing key mismatch');
        }
        return { secret, request: p.request, at: p.at, code: p.code, write: p.write, salt: p.salt };
      } catch {
        await store.clear();
        return;
      } finally {
        raw.fill(0);
      }
    },
    clear: () => store.clear(),
  };
}
