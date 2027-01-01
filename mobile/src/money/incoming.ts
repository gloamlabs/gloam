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
 * the same for everyone (./blockClock).
 *
 * The first read takes the messages from gloam.trade's copy of each vault's
 * history (./vaultCopy, already downloaded for the balance): all of them, so a
 * payment that landed while the app was closed for weeks still counts, and only the
 * blocks after the copy come from the chain. Later reads start where the last one
 * stopped. A copy could leave a message out, so recheckIncoming() then reads the
 * last week (three days on Base and BNB Chain) from the chain itself. With no copy,
 * the first read is that same stretch of the chain (./logReads).
 */
import { readPaymentPart, type PaymentPart } from './prover/multiNote.generated';

import { gcm } from '@noble/ciphers/aes.js';
import { p256 } from '@noble/curves/nist.js';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { createPublicClient, type Hex, type PublicClient } from 'viem';

import { blockClock } from './blockClock';
import { MONEY_NETWORKS, networkOfNote, oldVaultNetwork, type MoneyNetwork } from './config';
import { logClient, logParallel, RANGE_ERROR } from './logReads';
import { b64urlDecode } from './names';
import { nodesOf } from './nodes';
import type { BackupIdentity } from './recovery';
import { digits, vaultCopy, word } from './vaultCopy';
import { asyncStorage, type BlobStore } from './vault/notes';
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

type ReceiveKey = Pick<BackupIdentity, 'publicSpkiB64' | 'privateJwk' | 'mlkemSeed'>;
const scopeOf = (keys: ReceiveKey[]) => keys.map((k) => `${k.publicSpkiB64}${k.mlkemSeed ? '+pq' : ''}`).join('|');

/** What each message opened to, per receive key set: opening is slow math, and the balance and History read the same messages. In memory only. */
const openings = new Map<string, Map<string, string | null>>();

/** openWithKeys for one set of keys, each message opened once. */
export function openerFor(keys: ReceiveKey[]): (sealed: string) => string | null {
  const scope = scopeOf(keys);
  const run = epoch;
  let kept = openings.get(scope);
  if (!kept) openings.set(scope, (kept = new Map()));
  const mine = kept;
  return (sealed) => {
    let opened = mine.get(sealed);
    if (opened === undefined) {
      opened = openWithKeys(sealed, keys);
      if (run === epoch) mine.set(sealed, opened);
    }
    return opened;
  };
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

/** A 32-byte word as one spelling, or null for something else. */
const norm = (v: string): string | null => {
  try {
    return BigInt(v).toString(16);
  } catch {
    return null;
  }
};
const sameWord = (a: string, b: string) => norm(a) !== null && norm(a) === norm(b);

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
  return createPublicClient({ transport: nodesOf(net, { timeout: 15_000, retryCount: 1 }) }) as PublicClient;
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

/** One message on the board: the note it names and its text. */
type Message = { commitment: string; text: string; block: bigint | null };

/** Where each network's read stopped, so the next read is only the new blocks. In memory, per receive key set. */
const cursors = new Map<string, bigint>();
const found = new Map<string, Incoming[]>();
/** The messages already gone through, per slot: note -> texts. */
const handled = new Map<string, Map<string, Set<string>>>();
/** Slots whose older messages came from gloam.trade's copy, with its last block: the chain itself is still to be read up to there. */
const unread = new Map<string, bigint>();
/** The reads under way, per slot, and a count that moves on at sign out so a late one keeps nothing. */
const reading = new Map<string, Promise<void>>();
let rechecking: Promise<number> | null = null;
let epoch = 0;

/** The board's messages between two blocks, from the chain, a few ranges at a time: quicker than one by one, gentler on public RPCs than all at once. */
async function boardMessages(c: PublicClient, net: MoneyNetwork, from: bigint, to: bigint, head: bigint, live: () => boolean = () => true): Promise<Message[]> {
  const ranges: [bigint, bigint][] = [];
  for (let start = from; start <= to; start += net.logSpan) ranges.push([start, start + net.logSpan - 1n > to ? to : start + net.logSpan - 1n]);
  const out: Message[] = [];
  const many = logParallel(net, PARALLEL);
  for (let i = 0; i < ranges.length && live(); i += many) {
    const part = await Promise.all(ranges.slice(i, i + many).map(([a, b]) => memoLogs(logClient(net, c, a, head), net.memo!.address, a, b)));
    for (const log of part.flat()) {
      if (!log.args.paymentCommitment || !log.args.memo) continue;
      try {
        out.push({ commitment: log.args.paymentCommitment, text: utf8(hexBytes(log.args.memo)).trim(), block: log.blockNumber });
      } catch {
        // not text: not a code
      }
    }
  }
  return out;
}

/** The board's messages in gloam.trade's copies of the network's vaults, and the last block they reach, or null without one. */
async function copiedMessages(net: MoneyNetwork, head: bigint): Promise<{ messages: Message[]; to: bigint } | null> {
  const [copy, old] = await Promise.all([vaultCopy(net, net.pool, false), net.legacy ? vaultCopy(net, net.legacy.pool, true) : null]);
  if (!copy) return null;
  const messages: Message[] = [];
  for (const m of [...copy.memos, ...(old?.memos ?? [])]) {
    // What a slower node doesn't have yet is read from the chain once it does.
    if (word(m.c) && typeof m.m === 'string' && digits(m.bn) && BigInt(m.bn) <= head) messages.push({ commitment: m.c, text: m.m.trim(), block: BigInt(m.bn) });
  }
  return { messages, to: copy.toBlock < head ? copy.toBlock : head };
}

type Checks = { read: Set<string>; when: (block: bigint) => number | null };

/**
 * Both of a network's vaults and its block times, read up to `head`. Anyone can post
 * a message to an address, and whoever runs the node can watch what a phone asks next,
 * so these are read whenever the board holds a message at all, before any is opened:
 * one that turns out to be ours is then checked and dated here, and asks nothing more.
 */
async function readChecks(c: PublicClient, net: MoneyNetwork, head: bigint): Promise<Checks> {
  const out: Checks = { read: new Set(), when: () => null };
  const old = oldVaultNetwork(net);
  await Promise.all([
    blockClock(net, head).then((at) => (out.when = at), () => undefined),
    ...[net, ...(old ? [old] : [])].map((v) => readVault(c, v, head).then(() => out.read.add(v.pool.toLowerCase()), () => undefined)),
  ]);
  return out;
}

/** Goes through messages not seen yet: the payments among them that are sealed to these keys and in the vault they name. */
async function take(c: PublicClient, net: MoneyNetwork, nets: MoneyNetwork[], open: (sealed: string) => string | null, messages: Message[], head: bigint, seen: Map<string, Set<string>>, checks?: Promise<Checks> | null): Promise<{ payments: Incoming[]; seen: Map<string, Set<string>> }> {
  const payments: Incoming[] = [];
  const now = new Map<string, Set<string>>();
  if (!messages.length) return { payments, seen: now };
  const { read, when } = await (checks ?? readChecks(c, net, head));
  let opened = 0;
  for (const m of messages) {
    const note = norm(m.commitment);
    if (note === null || seen.get(note)?.has(m.text) || now.get(note)?.has(m.text)) continue;
    // Opening is slow, synchronous math: hand the thread back now and then so the screen keeps answering.
    if (++opened % 2 === 0) await new Promise((r) => setTimeout(r, 0));
    const text = open(m.text);
    const pack = text ? readPackage(text) : null;
    // The vault the payment names: this network's new one or its old one, nothing else.
    const vault = pack && (pack.chainId === undefined || pack.chainId === net.chainId) ? networkOfNote({ chainId: net.chainId, pool: pack.pool }, nets) : null;
    if (pack && vault && sameWord(pack.commitment, m.commitment)) {
      // Not read this time: this pass ends here and the next one starts over, rather than ask about this note alone.
      if (!read.has(vault.pool.toLowerCase())) throw new Error('Could not read the vault');
      // Not in the vault yet: left out of what was gone through, so a later look can still count it.
      if (!(await vaultHolds(c, vault, m.commitment, head))) continue;
      payments.push({
        commitment: m.commitment as Hex,
        network: net.name,
        chainId: net.chainId,
        pool: vault.pool,
        asset: pack.asset,
        amountWei: pack.amountWei,
        at: (m.block !== null ? when(m.block) : null) ?? Date.now(),
        ...(pack.part ? { part: pack.part } : {}),
        ...(pack.note ? { note: pack.note } : {}),
        ...(pack.secret ? { secret: pack.secret } : {}),
      });
    }
    const texts = now.get(note);
    if (texts) texts.add(m.text);
    else now.set(note, new Set([m.text]));
  }
  return { payments, seen: now };
}

/**
 * One code for a note: the note it names and what would open it. Anyone can post a message that
 * names a note somebody else paid in, with a made-up secret, so a note can have several codes and
 * only the one that opens it counts (receiveOpen.ts). None of them stands in for another.
 */
export const codeKey = (p: Pick<Incoming, 'chainId' | 'pool' | 'commitment' | 'asset' | 'amountWei' | 'secret'>) =>
  `${p.chainId}:${p.pool.toLowerCase()}:${norm(p.commitment)}:${p.asset.toLowerCase()}:${p.amountWei}:${p.secret ? norm(p.secret) : ''}`;

/** Adds what a pass found to the slot; returns how many codes are new. */
function keep(slot: string, got: { payments: Incoming[]; seen: Map<string, Set<string>> }): number {
  const mine = found.get(slot) ?? [];
  const have = new Set(mine.map(codeKey));
  const fresh = got.payments.filter((p) => !have.has(codeKey(p)) && have.add(codeKey(p)));
  found.set(slot, [...mine, ...fresh]);
  const all = handled.get(slot) ?? new Map<string, Set<string>>();
  for (const [note, texts] of got.seen) all.set(note, new Set([...(all.get(note) ?? []), ...texts]));
  handled.set(slot, all);
  return fresh.length;
}

/**
 * Payments sealed to these receive keys, in the vault, and not in the backup
 * (`known`: the notes the backup already has, each by its noteKey). Newest first.
 * A note can come more than once, with different codes: openIncoming (receiveOpen.ts)
 * says which one opens it.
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
  const scope = scopeOf(keys);
  const open = openerFor(usable);
  const out: Incoming[] = [];
  const read = async (net: MoneyNetwork, slot: string) => {
    const run = epoch;
    try {
      const c = clientFor(net);
      const head = await c.getBlockNumber();
      const last = cursors.get(slot);
      const copied = last === undefined ? await copiedMessages(net, head) : null;
      const since = last ?? copied?.to;
      // A few blocks again each time, in case the last ones were reorganised away.
      const from = since !== undefined ? (since > 64n ? since - 64n : 0n) : await startBlock(c, net, head);
      // With messages already in hand the vaults are read whatever the chain adds: at the same time, then.
      const checks = copied?.messages.length ? readChecks(c, net, head) : null;
      const messages = [...(copied?.messages ?? []), ...(await boardMessages(c, net, from, head, head))];
      const got = await take(c, net, nets, open, messages, head, handled.get(slot) ?? new Map(), checks);
      // Signed out while this was read: it belongs to no one now.
      if (run !== epoch) return;
      cursors.set(slot, head);
      if (copied) unread.set(slot, copied.to);
      keep(slot, got);
      report?.(net.name, head - from + 1n, null);
    } catch (e) {
      // A network that can't be read this time keeps what it showed before.
      report?.(net.name, 0n, e);
    }
  };
  // By network too: one code can be paid in on two, and holding one says nothing of the other.
  const has = new Set([...known].map((k) => `${k.slice(0, k.indexOf(':'))}:${norm(k.slice(k.indexOf(':') + 1))}`));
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
      for (const m of found.get(slot) ?? []) if (!has.has(`${m.chainId}:${norm(m.commitment)}`)) out.push(m);
    }),
  );
  return out.sort((a, b) => b.at - a.at);
}

/**
 * How far each network's board was read from the chain and held nothing the copy
 * didn't: the next start compares only the blocks after it. The boards are public
 * and the same for everyone, so this says nothing about the account.
 */
const COMPARED = 'gloam.boards-compared.v1';
let store: BlobStore | null = null;
let compared: Promise<Map<number, bigint>> | null = null;

function comparedTo(): Promise<Map<number, bigint>> {
  compared ??= (async () => {
    try {
      const j = JSON.parse((await (store ??= asyncStorage()).get(COMPARED)) ?? '{}') as Record<string, unknown>;
      return new Map(Object.entries(j).filter((e): e is [string, string] => digits(e[0]) && digits(e[1])).map(([k, v]) => [Number(k), BigInt(v)]));
    } catch {
      return new Map<number, bigint>();
    }
  })();
  return compared;
}

async function markCompared(chainId: number, to: bigint): Promise<void> {
  const all = await comparedTo();
  if ((all.get(chainId) ?? 0n) >= to) return;
  all.set(chainId, to);
  await (store ??= asyncStorage()).set(COMPARED, JSON.stringify(Object.fromEntries([...all].map(([k, v]) => [k, v.toString()])))).catch(() => undefined);
}

/** For the self-tests: the app opened again, on this storage. */
export function resetCompared(on: BlobStore | null = null) {
  store = on;
  compared = null;
}

/**
 * The boards' last week (three days on Base and BNB Chain) read from the chain
 * itself, where the first scan took it from gloam.trade's copy, so a message the
 * copy left out still counts. Quiet and one network at a time, for after the first
 * scan has answered; what an earlier start compared isn't read again. Returns how
 * many payments it added; the next scan lists them.
 * A network that can't be read is tried again next time.
 */
export function recheckIncoming(keys: BackupIdentity[], nets: MoneyNetwork[] = MONEY_NETWORKS): Promise<number> {
  const usable = keys.filter((k) => scalarOf(k.privateJwk));
  const scope = scopeOf(keys);
  const due = usable.length ? nets.filter((net) => net.memo && unread.has(`${scope}:${net.chainId}`)) : [];
  if (rechecking || !due.length) return rechecking ?? Promise.resolve(0);
  const run = epoch;
  const live = () => run === epoch;
  const open = openerFor(usable);
  const going = (async () => {
    let added = 0;
    for (const net of due) {
      const slot = `${scope}:${net.chainId}`;
      const to = unread.get(slot);
      if (!live() || to === undefined) break;
      try {
        const c = clientFor(net);
        const head = await c.getBlockNumber();
        const done = (await comparedTo()).get(net.chainId);
        // A short stretch since the last comparison is inside the window whatever the chain's pace.
        const near = done !== undefined && to - done <= net.logSpan * BigInt(PARALLEL);
        const start = near ? done! + 1n : await startBlock(c, net, head);
        const messages = await boardMessages(c, net, done !== undefined && done >= start ? done + 1n : start, to, head, live);
        const seen = handled.get(slot) ?? new Map<string, Set<string>>();
        const left = messages.filter((m) => !seen.get(norm(m.commitment) ?? '')?.has(m.text));
        const got = await take(c, net, nets, open, left, head, seen);
        if (!live()) break;
        added += keep(slot, got);
        unread.delete(slot);
        if (!left.length) await markCompared(net.chainId, to).catch(() => undefined);
      } catch {
        // tried again after the next scan
      }
    }
    return live() ? added : 0;
  })().finally(() => {
    if (rechecking === going) rechecking = null;
  });
  rechecking = going;
  return going;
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
  rechecking = null;
  reading.clear();
  cursors.clear();
  found.clear();
  handled.clear();
  unread.clear();
  openings.clear();
}
