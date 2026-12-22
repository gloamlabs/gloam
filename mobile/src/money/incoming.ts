/**
 * Payments to this account's Gloam address that gloam.trade hasn't saved to
 * the backup yet, read from each network's payment-message board
 * (GloamPayMemo; @gloamtrade/sdk incoming.ts, app/src/lib/autoReceive.ts).
 *
 * A payer posts the payment's code sealed to the payee's address (gloam2t.…).
 * The phone opens each sealed code with the account's receive keys, in the
 * SDK's exact formats: ECDH P-256, HKDF-SHA256 and AES-256-GCM for a gloamr1
 * address, plus ML-KEM-768 for a post-quantum gloamr2 one (a key with its
 * mlkemSeed), so only codes sealed to this account count. Then it checks the
 * vault has seen the commitment the board names.
 *
 Anyone who knows the address can post to the board, so a payment found here
 * counts for nothing until the money engine checks that the code's secret and
 * amount really open the commitment the vault holds (receiveOpen.ts). Until
 * then the amount stays hidden and it shows as "Arriving".
 *
 * Both of a network's vaults post to the same board. A payment made since the
 * move names the new vault; one made before it (or by an app that hasn't moved
 * yet) names the old one. Either is taken, and checked against the vault it
 * names.
 *
 * Read only. No node is asked about a payment's note or its block: the vault's own
 * history answers (./vaultState), and the date comes from a grid of blocks that is
 * the same for everyone (./blockClock). Each network is read from where the
 * last read stopped, the first read a week back (three days on Base and BNB
 * Chain, whose older logs come through gloam.trade's proxy: ./logReads).
 */
import { readPaymentPart, type PaymentPart } from './prover/multiNote.generated';

import { gcm } from '@noble/ciphers/aes.js';
import { p256 } from '@noble/curves/nist.js';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { createPublicClient, fallback, http, type Hex, type PublicClient } from 'viem';

import { blockClock } from './blockClock';
import { MONEY_NETWORKS, networkOfNote, oldVaultNetwork, type MoneyNetwork } from './config';
import { logClient, logParallel, RANGE_ERROR } from './logReads';
import { b64urlDecode } from './names';
import type { BackupIdentity } from './recovery';
import { readVault, vaultHolds } from './vaultState';

const SEALED_PREFIX = 'gloam2t.';
const PACKAGE_PREFIX = 'gloam1.';
const HKDF_INFO = new TextEncoder().encode('gloam-pay-to-tag-v1');
const HKDF_INFO_PQ = new TextEncoder().encode('gloam-pay-to-tag-v2');
/** The first two bytes of a ticket sealed to a gloamr2 address, then the sender's P-256 point (65) and the ML-KEM-768 ciphertext (1088). */
const PQ_MARK = [0xff, 0x02] as const;
const MLKEM_CIPHERTEXT = 1088;

const memoEvent = {
  type: 'event',
  name: 'PaymentMemo',
  inputs: [
    { name: 'paymentCommitment', type: 'bytes32', indexed: true },
    { name: 'memo', type: 'bytes', indexed: false },
  ],
} as const;

function utf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
  return decodeURIComponent(Array.from(bytes, (b) => `%${b.toString(16).padStart(2, '0')}`).join(''));
}

/** The private scalar d of a receive key (JWK, base64url). */
function scalarOf(jwk: JsonWebKey): Uint8Array | null {
  if (!jwk?.d || jwk.crv !== 'P-256') return null;
  try {
    const d = b64urlDecode(jwk.d);
    return d.length === 32 ? d : null;
  } catch {
    return null;
  }
}

/**
 * Opens a gloam2t. code with one receive key, or null when it was sealed to
 * someone else (or is not a sealed code). Same layout as the SDK's sealer:
 * 2-byte length, the sender's one-time P-256 key (SPKI), a 12-byte IV, then
 * AES-256-GCM with a key from HKDF-SHA256(ECDH x, no salt, "gloam-pay-to-tag-v1").
 */
export function openSealed(sealed: string, jwk: JsonWebKey): string | null {
  const s = sealed.trim();
  if (!s.startsWith(SEALED_PREFIX)) return null;
  const d = scalarOf(jwk);
  if (!d) return null;
  try {
    const raw = b64urlDecode(s.slice(SEALED_PREFIX.length));
    if (raw.length < 2 + 12 + 16) return null;
    const len = (raw[0] << 8) | raw[1];
    if (raw.length < 2 + len + 12 + 1 || len < 65) return null;
    const spki = raw.slice(2, 2 + len);
    const point = spki.slice(spki.length - 65);
    if (point[0] !== 0x04) return null;
    const shared = p256.getSharedSecret(d, point, true).slice(1);
    const key = hkdf(sha256, shared, new Uint8Array(0), HKDF_INFO, 32);
    const iv = raw.slice(2 + len, 2 + len + 12);
    const plain = gcm(key, iv).decrypt(raw.slice(2 + len + 12));
    return utf8(plain).trimEnd();
  } catch {
    return null;
  }
}

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of parts) {
    out.set(x, at);
    at += x.length;
  }
  return out;
};

/** The ML-KEM-768 secret key a receive key's 64-byte seed makes (SDK mlkemKeys), cached: key generation is the slow part. */
const mlkemSecrets = new Map<string, Uint8Array>();
function mlkemSecretOf(seed: string): Uint8Array | null {
  const hit = mlkemSecrets.get(seed);
  if (hit) return hit;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(seed)) return null;
    const bytes = b64urlDecode(seed);
    if (bytes.length !== 64) return null;
    const secret = ml_kem768.keygen(bytes).secretKey;
    mlkemSecrets.set(seed, secret);
    return secret;
  } catch {
    return null;
  }
}

/** The receive key's own P-256 point, uncompressed (0x04 | x | y), from its JWK. */
function jwkPoint(jwk: JsonWebKey): Uint8Array | null {
  try {
    const x = b64urlDecode(jwk.x ?? '');
    const y = b64urlDecode(jwk.y ?? '');
    return x.length === 32 && y.length === 32 ? concat(Uint8Array.of(4), x, y) : null;
  } catch {
    return null;
  }
}

/**
 * Opens a gloam2t. code sealed to a post-quantum address (gloamr2) with one
 * receive key and its ML-KEM seed, or null when it was sealed to someone else
 * or is not in that layout. The SDK's openSealedTicket: the AES-256-GCM key is
 * HKDF-SHA256 (empty salt) over ML-KEM's shared secret then ECDH's, with info
 * "gloam-pay-to-tag-v2" | sender's point | payee's point | SHA-256(ciphertext).
 */
export function openSealedPq(sealed: string, jwk: JsonWebKey, mlkemSeed: string): string | null {
  const s = sealed.trim();
  if (!s.startsWith(SEALED_PREFIX)) return null;
  const d = scalarOf(jwk);
  if (!d) return null;
  try {
    const raw = b64urlDecode(s.slice(SEALED_PREFIX.length));
    if (raw[0] !== PQ_MARK[0] || raw[1] !== PQ_MARK[1]) return null;
    const at = 2 + 65 + MLKEM_CIPHERTEXT;
    if (raw.length < at + 12 + 16 + 1) return null;
    const ephemPoint = raw.slice(2, 2 + 65);
    const ciphertext = raw.slice(2 + 65, at);
    const payeePoint = jwkPoint(jwk);
    const secret = mlkemSecretOf(mlkemSeed);
    if (!payeePoint || !secret || ephemPoint[0] !== 0x04) return null;
    const ecdh = p256.getSharedSecret(d, ephemPoint, true).slice(1);
    const kem = ml_kem768.decapsulate(ciphertext, secret);
    const info = concat(HKDF_INFO_PQ, ephemPoint, payeePoint, sha256(ciphertext));
    const key = hkdf(sha256, concat(kem, ecdh), new Uint8Array(0), info, 32);
    const plain = gcm(key, raw.slice(at, at + 12)).decrypt(raw.slice(at + 12));
    return utf8(plain).trimEnd();
  } catch {
    return null;
  }
}

/** Opens a sealed code with any of these receive keys, in whichever layout it was sealed. */
export function openWithKeys(sealed: string, keys: Pick<BackupIdentity, 'privateJwk' | 'mlkemSeed'>[]): string | null {
  for (const k of keys) {
    const opened = openSealed(sealed, k.privateJwk) ?? (k.mlkemSeed ? openSealedPq(sealed, k.privateJwk, k.mlkemSeed) : null);
    if (opened !== null) return opened;
  }
  return null;
}

export type OpenedPackage = { pool: string; asset: string; amountWei: string; commitment: string; chainId?: number; note?: string; part?: PaymentPart; secret?: string };

/**
 * The fields of a gloam1. note package. The secret (`k`) is kept in memory only,
 * to open the payment in the money engine (receiveOpen.ts); it is never shown,
 * logged or sent.
 */
export function readPackage(text: string): OpenedPackage | null {
  const s = text.trim();
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(s.startsWith(PACKAGE_PREFIX) ? utf8(b64urlDecode(s.slice(PACKAGE_PREFIX.length))) : s);
  } catch {
    return null;
  }
  const pack = {
    pool: String(o.pool ?? o.p ?? ''),
    asset: String(o.asset ?? o.a ?? '0x0000000000000000000000000000000000000000'),
    amountWei: String(o.amountWei ?? o.w ?? ''),
    commitment: String(o.commitment ?? o.c ?? ''),
  };
  if (!/^0x[0-9a-fA-F]{40}$/.test(pack.pool) || !/^0x[0-9a-fA-F]{40}$/.test(pack.asset)) return null;
  if (!/^\d{1,39}$/.test(pack.amountWei) || !/^0x[0-9a-fA-F]{1,64}$/.test(pack.commitment)) return null;
  const ch = o.ch ?? o.chainId;
  const note = typeof (o.note ?? o.n) === 'string' ? String(o.note ?? o.n).slice(0, 80) : undefined;
  const secret = String(o.secret ?? o.k ?? '');
  return {
    ...pack,
    ...(readPaymentPart(o.pt) ? { part: readPaymentPart(o.pt)! } : {}),
    ...(typeof ch === 'number' && Number.isSafeInteger(ch) && ch > 0 ? { chainId: ch } : {}),
    ...(note ? { note } : {}),
    ...(/^0x[0-9a-fA-F]{1,64}$/.test(secret) ? { secret } : {}),
  };
}

const sameWord = (a: string, b: string) => {
  try {
    return BigInt(a) === BigInt(b);
  } catch {
    return false;
  }
};

export type Incoming = {
  commitment: Hex;
  network: string;
  chainId: number;
  pool: string;
  asset: string;
  amountWei: string;
  at: number;
  note?: string; part?: PaymentPart;
  /** The payment's secret, from the sealed code: memory only, for opening it (receiveOpen.ts). */
  secret?: string;
};

type MemoLog = { args: { paymentCommitment?: Hex; memo?: Hex }; blockNumber: bigint | null };

async function memoLogs(c: PublicClient, board: `0x${string}`, from: bigint, to: bigint, depth = 0): Promise<MemoLog[]> {
  try {
    return (await c.getLogs({ address: board, event: memoEvent, fromBlock: from, toBlock: to })) as unknown as MemoLog[];
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    if (!RANGE_ERROR.test(text) || to <= from || depth >= 12) throw e;
    const mid = from + (to - from) / 2n;
    return [...(await memoLogs(c, board, from, mid, depth + 1)), ...(await memoLogs(c, board, mid + 1n, to, depth + 1))];
  }
}

function clientFor(net: MoneyNetwork): PublicClient {
  return createPublicClient({ transport: fallback(net.rpc.map((u) => http(u, { timeout: 15_000, retryCount: 1 }))) }) as PublicClient;
}

/** The first block to read: the network's lookback from the head, never before the board existed. */
async function startBlock(c: PublicClient, net: MoneyNetwork, head: bigint): Promise<bigint> {
  const board = net.memo!.deployBlock;
  const probe = head > 10_000n ? head - 10_000n : 0n;
  const [a, b] = await Promise.all([c.getBlock({ blockNumber: probe }), c.getBlock({ blockNumber: head })]);
  const secPerBlock = Math.max(0.05, Number(b.timestamp - a.timestamp) / Number(head - probe || 1n));
  const back = BigInt(Math.ceil(net.lookbackSec / secPerBlock));
  const from = head > back ? head - back : 0n;
  return from > board ? from : board;
}

/** Log queries in flight per network. */
const PARALLEL = 4;

/** Where each network's read stopped, so the next read is only the new blocks. In memory, per receive key set. */
const cursors = new Map<string, bigint>();
const found = new Map<string, Incoming[]>();
/** The reads under way, per slot, and a count that moves on at sign out so a late one keeps nothing. */
const reading = new Map<string, Promise<void>>();
let epoch = 0;

/**
 * Payments sealed to these receive keys, in the vault, and not in the backup
 * (`known`: the commitments the backup already has). Newest first.
 */
export async function scanIncoming(
  keys: BackupIdentity[],
  known: Set<string>,
  nets: MoneyNetwork[] = MONEY_NETWORKS,
  /** Called once per network with how many blocks were read, or the error (for the selftest). */
  report?: (network: string, blocks: bigint, error: unknown) => void,
  /** How long to wait for a slow network before answering with the others; its read goes on, and the next scan has what it found. */
  waitMs = 20_000,
): Promise<Incoming[]> {
  const usable = keys.filter((k) => scalarOf(k.privateJwk));
  if (!usable.length) return [];
  const scope = keys.map((k) => `${k.publicSpkiB64}${k.mlkemSeed ? '+pq' : ''}`).join('|');
  const out: Incoming[] = [];
  const read = async (net: MoneyNetwork, slot: string) => {
    const run = epoch;
    try {
      const c = clientFor(net);
      const head = await c.getBlockNumber();
      const last = cursors.get(slot);
      // A few blocks again each time, in case the last ones were reorganised away.
      const from = last !== undefined ? (last > 64n ? last - 64n : 0n) : await startBlock(c, net, head);
      const mine = [...(found.get(slot) ?? [])];
      const ranges: [bigint, bigint][] = [];
      for (let start = from; start <= head; start += net.logSpan) ranges.push([start, start + net.logSpan - 1n > head ? head : start + net.logSpan - 1n]);
      // A few ranges at a time: quicker than one by one, gentler on public RPCs than all at once.
      const logs: MemoLog[] = [];
      const many = logParallel(net, PARALLEL);
      for (let i = 0; i < ranges.length; i += many) {
        const part = await Promise.all(ranges.slice(i, i + many).map(([a, b]) => memoLogs(logClient(net, c, a, head), net.memo!.address, a, b)));
        logs.push(...part.flat());
      }
      // Anyone can post a message to an address, and whoever runs the node can watch what a phone asks next.
      // So both vaults and the times are read whenever the board holds a message at all, before any is
      // opened: one that turns out to be ours is then checked and dated here, and asks nothing more.
      const read = new Set<string>();
      let when: (block: bigint) => number | null = () => null;
      if (logs.length) {
        const old = oldVaultNetwork(net);
        [when] = await Promise.all([
          blockClock(net, head).catch(() => when),
          ...[net, ...(old ? [old] : [])].map((v) => readVault(c, v, head).then(() => read.add(v.pool.toLowerCase()), () => undefined)),
        ]);
      }
      for (const log of logs) {
        const commitment = log.args.paymentCommitment;
        if (!commitment || !log.args.memo || mine.some((m) => sameWord(m.commitment, commitment))) continue;
        let text: string;
        try {
          text = utf8(hexBytes(log.args.memo)).trim();
        } catch {
          continue;
        }
        const opened = openWithKeys(text, usable);
        const pack = opened ? readPackage(opened) : null;
        if (!pack) continue;
        if (pack.chainId !== undefined && pack.chainId !== net.chainId) continue;
        // The vault the payment names: this network's new one or its old one, nothing else.
        const vault = networkOfNote({ chainId: net.chainId, pool: pack.pool }, nets);
        if (!vault) continue;
        if (!sameWord(pack.commitment, commitment)) continue;
        // Not read this time: this pass ends here and the next one starts over, rather than ask about this note alone.
        if (!read.has(vault.pool.toLowerCase())) throw new Error('Could not read the vault');
        if (!(await vaultHolds(c, vault, commitment, head))) continue;
        mine.push({
          commitment,
          network: net.name,
          chainId: net.chainId,
          pool: vault.pool,
          asset: pack.asset,
          amountWei: pack.amountWei,
          at: (log.blockNumber !== null ? when(log.blockNumber) : null) ?? Date.now(),
          ...(pack.part ? { part: pack.part } : {}),
          ...(pack.note ? { note: pack.note } : {}),
          ...(pack.secret ? { secret: pack.secret } : {}),
        });
      }
      // Signed out while this was read: it belongs to no one now.
      if (run !== epoch) return;
      cursors.set(slot, head);
      found.set(slot, mine);
      report?.(net.name, head - from + 1n, null);
    } catch (e) {
      // A network that can't be read this time keeps what it showed before.
      report?.(net.name, 0n, e);
    }
  };
  await Promise.all(
    nets.map(async (net) => {
      if (!net.memo) return;
      const slot = `${scope}:${net.chainId}`;
      // One read per network at a time: a slow one still going is waited on again, not started twice.
      let going = reading.get(slot);
      if (!going) {
        going = read(net, slot).finally(() => {
          if (reading.get(slot) === going) reading.delete(slot);
        });
        reading.set(slot, going);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([going, new Promise<void>((done) => (timer = setTimeout(done, waitMs)))]).finally(() => clearTimeout(timer));
      for (const m of found.get(slot) ?? []) if (![...known].some((k) => sameWord(k, m.commitment))) out.push(m);
    }),
  );
  return out.sort((a, b) => b.at - a.at);
}

function hexBytes(h: Hex): Uint8Array {
  const s = h.startsWith('0x') ? h.slice(2) : h;
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Forget every cursor and finding (sign out). */
export function resetIncoming() {
  epoch++;
  reading.clear();
  cursors.clear();
  found.clear();
}
