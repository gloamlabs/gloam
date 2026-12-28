/**
 * The backup codes of private accounts on their own chains, in the recovery backup,
 * the way gloam.trade keeps them there (app/src/lib/recovery, solanaRings/gloamCodes,
 * ownerCodes): Solana's under `solana` as { owner: the Gloam wallet's Solana address,
 * secret }, Starknet's under `starknet.codes` and Stellar's under `stellar.codes` as
 * { owner: the Gloam wallet, secret }. One per owner, and a code there is never
 * replaced: the account it opens may hold money. So filing one answers with the
 * code the backup holds afterwards, which is the one to open.
 *
 * Only a backup a passkey opens carries them, as on the web: a Gloam wallet's own
 * signature opens the other kind, and Turnkey can make that signature.
 */
import { changeBackup, recoveryServer, type BackupServer } from '../backupWrite';
import type { BackupPayload, RecoveryKeys } from '../recovery';
import type { KeptCodes } from './codes';
import { CHAIN_KEYS, ownerCodesIn, solanaCodesIn, type ChainKey } from './keys';

export type OwnedCode = { owner: string; secret: string };
export type CodesHeld = Partial<Record<ChainKey, readonly OwnedCode[]>>;
/** Who a code on each chain is filed under: missing where this account has no such address yet. */
export type CodeOwners = Partial<Record<ChainKey, string>>;

/** Which backups may carry codes. */
export const codesRideIn = (key: 'passkey' | 'signature' | null | undefined) => key === 'passkey';

const SECRET_HEX = /^[0-9a-f]{32}$/;
const OWNER: Record<ChainKey, RegExp> = { solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, starknet: /^0x[0-9a-f]{40}$/, stellar: /^0x[0-9a-f]{40}$/ };

/** The codes a backup carries, by chain. */
export const codesIn = (payload: unknown): Record<ChainKey, OwnedCode[]> => ({ solana: solanaCodesIn(payload), starknet: ownerCodesIn(payload, 'starknet'), stellar: ownerCodesIn(payload, 'stellar') });

/** The backup with this code in it, every other field as it was (null: nothing to change), and the code it then holds for `owner`. */
export function withCode(payload: BackupPayload, chain: ChainKey, { owner, secret }: OwnedCode): { next: BackupPayload | null; holds: string } {
  if (!OWNER[chain].test(owner) || !SECRET_HEX.test(secret)) throw new Error('That is not a backup code.');
  const had = codesIn(payload)[chain].find((e) => e.owner === owner);
  if (had) return { next: null, holds: had.secret };
  const all = payload as BackupPayload & Record<string, unknown>;
  const listed = (v: unknown) => (Array.isArray(v) ? v : []);
  if (chain === 'solana') return { next: { ...all, solana: [...listed(all.solana), { owner, secret }] } as BackupPayload, holds: secret };
  const there = all[chain] && typeof all[chain] === 'object' && !Array.isArray(all[chain]) ? (all[chain] as { codes?: unknown }) : {};
  return { next: { ...all, [chain]: { ...there, codes: [...listed(there.codes), { owner, secret }] } } as BackupPayload, holds: secret };
}

/** Files a code in the newest copy of the backup. Resolves to the code it holds for that owner once saved: this one, or the one that was there. */
export async function fileCode(keys: RecoveryKeys, key: 'passkey' | 'signature', chain: ChainKey, code: OwnedCode, server: BackupServer = recoveryServer, now: () => number = Date.now): Promise<string> {
  if (!codesRideIn(key)) throw new Error("This backup doesn't carry codes.");
  let holds = '';
  await changeBackup(
    keys,
    (payload) => {
      const r = withCode(payload, chain, code);
      holds = r.holds;
      return r.next;
    },
    server,
    now,
  );
  return holds;
}

/** `held` with a code just filed, without waiting for the next read. */
export function heldWith(held: CodesHeld | undefined, chain: ChainKey, code: OwnedCode): CodesHeld {
  const list = held?.[chain] ?? [];
  return list.some((e) => e.owner === code.owner) ? { ...held } : { ...held, [chain]: [...list, code] };
}

/** Codes kept on this phone that the backup has room for and lacks: the oldest on each chain, since it holds one per owner. */
export function owedCodes(kept: KeptCodes, held: CodesHeld | undefined, owners: CodeOwners): (OwnedCode & { chain: ChainKey })[] {
  return CHAIN_KEYS.flatMap((chain) => {
    const owner = owners[chain];
    const there = held?.[chain] ?? [];
    if (!owner || there.some((e) => e.owner === owner)) return [];
    const secret = kept[chain].find((s) => !there.some((e) => e.secret === s));
    return secret ? [{ chain, owner, secret }] : [];
  });
}
