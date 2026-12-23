/**
 * Which private accounts on their own chains this phone opens, and from what
 * (money/chains/ChainsProvider): the Solana and Stellar codes in the recovery backup, codes
 * typed here (./codes keptCodes), and account seeds gloam.trade sent with Add
 * this phone (./codes keptSeeds). The same account reached two ways is listed
 * once, under the first: its id comes from its seed, never from the code.
 */
import { sha256 } from '@noble/hashes/sha2';

import type { KeptCodes } from './codes';
import { CHAIN_KEYS, fromHex, seedFromRoot, toHex, type ChainKey } from './keys';

/** Where this phone got an account: the recovery backup, a typed code, or gloam.trade with Add this phone. */
export type SourceKind = 'backup' | 'code' | 'browser';
/** `secret`: a code's 16 bytes (hex), or for a `browser` source the account seed itself. */
export type Source = { chain: ChainKey; id: string; secret: string; source: SourceKind };
export type Kept = { codes: KeptCodes; seeds: KeptCodes };
/** The codes a passkey's recovery backup carries. gloam.trade keeps Starknet's out of it. */
export type BackupCodes = Partial<Record<ChainKey, readonly { secret: string }[]>>;

/** The app's name for an account: a hash of its seed, never the seed. */
export const idOf = (chain: ChainKey, seed: Uint8Array) => `${chain}:${toHex(sha256(seed)).slice(0, 24)}`;

/** The account seed a source opens. Zero it after use. */
export const seedOf = (s: Pick<Source, 'chain' | 'secret' | 'source'>) => (s.source === 'browser' ? fromHex(s.secret) : seedFromRoot(s.chain, fromHex(s.secret), 'code'));

export function sourcesFrom(backup: BackupCodes | undefined, kept: Kept): Source[] {
  const out = new Map<string, Source>();
  const add = (chain: ChainKey, secret: string, source: SourceKind) => {
    const seed = seedOf({ chain, secret, source });
    const id = idOf(chain, seed);
    seed.fill(0);
    if (!out.has(id)) out.set(id, { chain, id, secret, source });
  };
  for (const c of CHAIN_KEYS) for (const e of backup?.[c] ?? []) add(c, e.secret, 'backup');
  for (const c of CHAIN_KEYS) for (const s of kept.codes[c]) add(c, s, 'code');
  for (const c of CHAIN_KEYS) for (const s of kept.seeds[c]) add(c, s, 'browser');
  return [...out.values()];
}
