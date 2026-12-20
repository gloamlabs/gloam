/**
 * Which Solana and Starknet private accounts this phone opens, and from what
 * (money/chains/ChainsProvider): the Solana codes in the recovery backup, codes
 * typed here (./codes keptCodes), and account seeds gloam.trade sent with Add
 * this phone (./codes keptSeeds). The same account reached two ways is listed
 * once, under the first: its id comes from its seed, never from the code.
 */
import { sha256 } from '@noble/hashes/sha2';

import type { KeptCodes } from './codes';
import { fromHex, seedFromRoot, toHex, type ChainKey } from './keys';

/** Where this phone got an account: the recovery backup, a typed code, or gloam.trade with Add this phone. */
export type SourceKind = 'backup' | 'code' | 'browser';
/** `secret`: a code's 16 bytes (hex), or for a `browser` source the account seed itself. */
export type Source = { chain: ChainKey; id: string; secret: string; source: SourceKind };
export type Kept = { codes: KeptCodes; seeds: KeptCodes };

/** The app's name for an account: a hash of its seed, never the seed. */
export const idOf = (chain: ChainKey, seed: Uint8Array) => `${chain}:${toHex(sha256(seed)).slice(0, 24)}`;

/** The account seed a source opens. Zero it after use. */
export const seedOf = (s: Pick<Source, 'chain' | 'secret' | 'source'>) => (s.source === 'browser' ? fromHex(s.secret) : seedFromRoot(s.chain, fromHex(s.secret), 'code'));

export function sourcesFrom(backup: { owner: string; secret: string }[] | undefined, kept: Kept): Source[] {
  const out = new Map<string, Source>();
  const add = (chain: ChainKey, secret: string, source: SourceKind) => {
    const seed = seedOf({ chain, secret, source });
    const id = idOf(chain, seed);
    seed.fill(0);
    if (!out.has(id)) out.set(id, { chain, id, secret, source });
  };
  for (const e of backup ?? []) add('solana', e.secret, 'backup');
  for (const s of kept.codes.solana) add('solana', s, 'code');
  for (const s of kept.codes.starknet) add('starknet', s, 'code');
  for (const s of kept.seeds.solana) add('solana', s, 'browser');
  for (const s of kept.seeds.starknet) add('starknet', s, 'browser');
  return [...out.values()];
}
