/**
 * Backup codes typed on this phone for private accounts on their own chains,
 * kept in the Keychain or Keystore per signed-in account (chainCodeStore), as
 * their 16-byte secrets: { v: 1, solana: [hex], starknet: [hex], stellar: [hex] }
 * (a list missing from an older one is empty). A code is never replaced or
 * dropped by adding another; the person may hold several.
 *
 * And the account seeds gloam.trade sent with Add this phone (keptSeeds,
 * chainSeedStore, the same shape with 32-byte seeds): accounts opened there
 * with a passkey or a browser wallet, which this phone can't ask for them.
 */
import { Buffer } from 'buffer';

import type { KeyStore } from '../vault/keyStore';
import { chainCodeStore, chainSeedStore } from '../walletKeyStore';
import { CHAIN_KEYS, type ChainKey } from './keys';

export type KeptCodes = Record<ChainKey, string[]>;
/** A list per chain, made from what `f` gives each. */
const perChain = (f: (chain: ChainKey) => string[]) => Object.fromEntries(CHAIN_KEYS.map((c) => [c, f(c)])) as KeptCodes;
export const noCodes = (): KeptCodes => perChain(() => []);

const SECRET_HEX = /^[0-9a-f]{32}$/;
const SEED_HEX = /^[0-9a-f]{64}$/;

export function decodeCodes(raw: Uint8Array | null, pattern: RegExp = SECRET_HEX): KeptCodes {
  if (!raw) return noCodes();
  try {
    const p = JSON.parse(Buffer.from(raw).toString('utf8')) as { v?: unknown } & Partial<Record<ChainKey, unknown>>;
    if (p?.v !== 1) return noCodes();
    const list = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && pattern.test(x)))] : []);
    return perChain((c) => list(p[c]));
  } catch {
    return noCodes();
  }
}

export function encodeCodes(c: KeptCodes): Uint8Array {
  return new Uint8Array(Buffer.from(JSON.stringify({ v: 1, ...perChain((k) => c[k]) }), 'utf8'));
}

export function keptCodesIn(store: (owner: string) => KeyStore) {
  return {
    get: async (owner: string) => decodeCodes(await store(owner).get()),
    /** Adds `secretHex` for `chain`; resolves to what is kept afterwards. */
    add: async (owner: string, chain: ChainKey, secretHex: string): Promise<KeptCodes> => {
      if (!SECRET_HEX.test(secretHex)) throw new Error('That is not a backup code.');
      const kept = decodeCodes(await store(owner).get());
      if (kept[chain].includes(secretHex)) return kept;
      const next = { ...kept, [chain]: [...kept[chain], secretHex] };
      await store(owner).set(encodeCodes(next));
      return next;
    },
    clear: (owner: string) => store(owner).clear(),
  };
}

export const keptCodes = keptCodesIn(chainCodeStore);

export type SentSeed = { chain: ChainKey; seed: string };

export function keptSeedsIn(store: (owner: string) => KeyStore) {
  return {
    get: async (owner: string) => decodeCodes(await store(owner).get(), SEED_HEX),
    /** Adds every well-formed seed in `list` not kept yet; resolves to what is kept afterwards. */
    addAll: async (owner: string, list: readonly SentSeed[]): Promise<KeptCodes> => {
      const kept = decodeCodes(await store(owner).get(), SEED_HEX);
      const next = perChain((c) => [...kept[c]]);
      let changed = false;
      for (const c of list) {
        if (!CHAIN_KEYS.includes(c.chain) || !SEED_HEX.test(c.seed) || next[c.chain].includes(c.seed)) continue;
        next[c.chain].push(c.seed);
        changed = true;
      }
      if (changed) await store(owner).set(encodeCodes(next));
      return next;
    },
    clear: (owner: string) => store(owner).clear(),
  };
}

export const keptSeeds = keptSeedsIn(chainSeedStore);
