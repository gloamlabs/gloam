/**
 * Claim links on Stellar: what a link carries and how it reads back. Pure (no
 * SDK, no storage, no network), so scripts/selftest-stellar-claim-links.mts
 * holds every rule here; ./claim says how one is paid, claimed and taken back.
 *
 * A claim link is a one-time private account in Gloam's vault on Stellar. The
 * link carries the 16 random bytes that account comes from (claimSeed), so
 * whoever opens the link holds it: they move what it holds into their own
 * private account, and the sender, who kept the link, can do the same to take
 * back one nobody used. The bytes exist nowhere else.
 *
 *   https://www.gloam.trade/c#xlm=<base58>
 *
 * It rides in the fragment, which browsers never send to a server, and which
 * analytics cut (lib/analyticsClean). No other Gloam link is "xlm" (./links).
 *
 * Body, 35 bytes:
 *   [0]      version, 1
 *   [1]      network: 0 mainnet, 1 testnet
 *   [2]      token: 0, USDC
 *   [3..7]   the vault: the first bytes of its contract's SHA-256
 *   [7..15]  amount, u64 little-endian, base units: for the pages to show; the
 *            claim moves whatever the account holds
 *   [15..31] the secret
 *   [31..35] check: FNV-1a 32 over "xlm" and all before, so a cut or mistyped
 *            link is refused instead of opening an empty account
 *
 * Locked with a phrase (lib/claimLock) it is version 2, 63 bytes:
 *   [1..15]  as in version 1, shown before unlocking
 *   [15..31] salt
 *   [31..59] the secret sealed with the phrase
 *   [59..63] check
 */
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { LOCK_SALT_BYTES, LOCK_SEALED_BYTES, newLockSalt, openSecret, sealSecret } from "../claimLock";
import { base58, unbase58 } from "../starknetPrivacy/claimLink";
import type { StellarNetwork } from "../stellarNet";
import type { StellarVault } from "./deployment";
import { CLAIM_KEY, claimBodyFromHash } from "./links";

export const SECRET_BYTES = 16;
const OPEN = 1, LOCKED = 2;
const HEAD = 15;
const OPEN_BYTES = HEAD + SECRET_BYTES + 4;
const LOCKED_BYTES = HEAD + LOCK_SALT_BYTES + LOCK_SEALED_BYTES + 4;
const NETWORKS: readonly StellarNetwork[] = ["mainnet", "testnet"];
const U64_MAX = (1n << 64n) - 1n;
/** What a lock on a Stellar link is bound to: never another chain's. */
const LOCK_CONTEXT = "gloam/stellar-claim-lock/v1";
/** Never an account's own salt (./account): a link's secret opens nothing but its link. */
const SEED_SALT = "gloam/stellar-claim/v1";

/** What a link shows, locked or not. */
type Shown = {
  network: StellarNetwork;
  /** Which of Gloam's vaults it is in (vaultId). */
  vault: string;
  /** Base units, what was sent. */
  amount: bigint;
};
export type StellarClaim = Shown & { secret: Uint8Array };
export type StellarLink = { body: string } & ({ claim: StellarClaim; locked?: undefined } | { claim?: undefined; locked: Shown });

const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const vaultBytes = (contract: string) => sha256(utf8ToBytes(contract)).slice(0, 4);
export const vaultId = (vault: Pick<StellarVault, "contract">): string => hexOf(vaultBytes(vault.contract));

function check(bytes: Uint8Array): Uint8Array {
  let h = 0x811c9dc5;
  for (const b of concatBytes(utf8ToBytes(CLAIM_KEY), bytes)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return Uint8Array.of(h & 255, (h >>> 8) & 255, (h >>> 16) & 255, h >>> 24);
}
const checked = (head: Uint8Array) => base58(concatBytes(head, check(head)));

function headOf(version: number, vault: Pick<StellarVault, "network" | "contract">, amount: bigint): Uint8Array {
  if (amount <= 0n || amount > U64_MAX) throw new Error("That amount can't go in a link.");
  const b = new Uint8Array(HEAD);
  b.set([version, NETWORKS.indexOf(vault.network), 0]);
  b.set(vaultBytes(vault.contract), 3);
  new DataView(b.buffer).setBigUint64(7, amount, true);
  return b;
}

/** A fresh secret for a new link. */
export const newClaimSecret = (): Uint8Array => crypto.getRandomValues(new Uint8Array(SECRET_BYTES));

/** The link's body. */
export function claimBody(vault: Pick<StellarVault, "network" | "contract">, amount: bigint, secret: Uint8Array): string {
  if (secret.length !== SECRET_BYTES) throw new Error("A claim secret is 16 bytes.");
  return checked(concatBytes(headOf(OPEN, vault, amount), secret));
}

/** The same link locked with `phrase`, which is used here and kept nowhere. */
export async function lockedClaimBody(vault: Pick<StellarVault, "network" | "contract">, amount: bigint, secret: Uint8Array, phrase: string): Promise<string> {
  const salt = newLockSalt();
  const head = concatBytes(headOf(LOCKED, vault, amount), salt);
  return checked(concatBytes(head, await sealSecret({ context: LOCK_CONTEXT, head, salt, phrase, secret })));
}

function openBody(body: string): Uint8Array | null {
  const b = unbase58(body.trim());
  if (!b || b.length !== (b[0] === OPEN ? OPEN_BYTES : b[0] === LOCKED ? LOCKED_BYTES : -1)) return null;
  return check(b.subarray(0, -4)).every((x, i) => x === b[b.length - 4 + i]) ? b : null;
}

/** A body back to what it carries, or null when it isn't one (cut short, mistyped, a newer kind). */
export function readClaimBody(body: string): StellarLink | null {
  const b = openBody(body);
  const network = b && NETWORKS[b[1]!];
  if (!b || !network || b[2] !== 0) return null;
  const shown: Shown = { network, vault: hexOf(b.subarray(3, 7)), amount: new DataView(b.buffer, b.byteOffset).getBigUint64(7, true) };
  if (shown.amount === 0n) return null;
  return b[0] === OPEN ? { body: body.trim(), claim: { ...shown, secret: b.slice(HEAD, HEAD + SECRET_BYTES) } } : { body: body.trim(), locked: shown };
}

/** The link in a fragment ("#xlm=..."), or null. */
export function linkFromHash(hash: string): StellarLink | null {
  const body = claimBodyFromHash(hash);
  return body ? readClaimBody(body) : null;
}

/** A locked link opened with its phrase, or null when the phrase is wrong. Never stored. */
export async function unlockClaimBody(body: string, phrase: string): Promise<StellarClaim | null> {
  const link = readClaimBody(body);
  if (!link?.locked) return null;
  const b = openBody(body)!;
  const head = b.subarray(0, HEAD + LOCK_SALT_BYTES);
  const secret = await openSecret({ context: LOCK_CONTEXT, head, salt: head.subarray(HEAD), phrase, sealed: b.subarray(head.length, -4) });
  return secret && { ...link.locked, secret };
}

/** What a link's network is called. Not ../stellarNet's: that brings the Stellar SDK, and the page a link lands on needs none. */
export const LINK_NETWORK: Record<StellarNetwork, string> = { mainnet: "Stellar", testnet: "Stellar testnet" };

/** Why this app can't open a link, or null when it can. */
export function linkProblem(link: Pick<Shown, "network" | "vault">, vault: Pick<StellarVault, "network" | "contract"> | null): string | null {
  if (!vault) return "Claiming on Stellar isn't open in Gloam yet. Keep the link: it stays good.";
  if (link.network !== vault.network) return `This link is for ${LINK_NETWORK[link.network]}, which this app doesn't run.`;
  return link.vault === vaultId(vault) ? null : "This link is from an earlier version of Gloam on Stellar. Ask the person who sent it for a new one.";
}

export const claimUrl = (body: string, origin = "https://www.gloam.trade"): string => `${origin}/c#${CLAIM_KEY}=${body}`;
/** Where a link opens in the app: Receive, which claims it. No ?net=: that names an EVM network. */
export const appClaimPath = (body: string): string => `/app/vault?tab=move&mode=receive#${CLAIM_KEY}=${body}`;

/** The one-time account's seed (keys.ts openAccount). It names its network, so a testnet link opens nothing on mainnet. */
export function claimSeed(secret: Uint8Array, network: StellarNetwork): Uint8Array {
  if (secret.length !== SECRET_BYTES) throw new Error("A claim secret is 16 bytes.");
  return hkdf(sha256, secret, utf8ToBytes(SEED_SALT), utf8ToBytes(`account/${network}`), 32);
}
