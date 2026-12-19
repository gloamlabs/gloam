/**
 * Claim links in the backup, in the web's own record shape
 * (app/src/lib/sentLinks.ts). A link holds its money until someone claims it,
 * so the code may be the only copy: the phone puts the links it sends in the
 * backup, as the web does, and lists the ones the web sent, so either side can
 * take back a link the other sent.
 *
 * Pure (no storage, no network): scripts/selftest-sent-links.mts runs it in Node.
 */
import type { Move } from '@/data/mock';

import { usdOf } from './balance';
import { networkOfNote } from './config';
import { coinFamily } from './history';
import type { PhoneNote } from './vault/seal';

/** The web's SentLink, field for field. The code is the money. */
export type SentLinkRecord = {
  id: string;
  code: string;
  kind: 'link' | 'address';
  chainId: number;
  pool: string;
  asset: string;
  symbol: string;
  amountWei: string;
  createdAt: number;
  locked: boolean;
  nullifier?: string;
  note?: string;
  takenBackAt?: number;
  usedAt?: number;
};

const CODE_RE = /^(gloam1|gloam1e|gloam2t)\.[A-Za-z0-9_\-.]+$/;
const HEX32_RE = /^0x[0-9a-fA-F]{64}$/;
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const NOTE_MAX = 280;

const kindOf = (code: string): SentLinkRecord['kind'] => (code.startsWith('gloam2t.') ? 'address' : 'link');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
const cleanNote = (v: unknown) => {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, NOTE_MAX);
  return t || undefined;
};

/** The code in a claim URL (gloam.trade/c#gloam1.…), or null. */
export function codeOfUrl(url: string): string | null {
  const hash = url.indexOf('#');
  if (hash < 0) return null;
  const code = url.slice(hash + 1).trim();
  return CODE_RE.test(code) ? code : null;
}

/** The record for a claim link this phone sent, or null when the note is not one. */
export function linkFromNote(n: PhoneNote, symbol: string): SentLinkRecord | null {
  if (!n?.link || !n.id?.startsWith('pay-')) return null;
  const code = codeOfUrl(n.link);
  if (!code || !ADDR_RE.test(n.pool ?? '') || !ADDR_RE.test(n.asset ?? '')) return null;
  if (!/^\d+$/.test(n.amountWei ?? '') || !num(n.chainId) || !num(n.createdAt)) return null;
  const note = cleanNote(n.note);
  return {
    id: n.id,
    code,
    kind: kindOf(code),
    chainId: n.chainId,
    pool: n.pool!,
    asset: n.asset,
    symbol: symbol.slice(0, 16),
    amountWei: n.amountWei,
    createdAt: n.createdAt,
    locked: code.startsWith('gloam1e.'),
    ...(n.nullifier && HEX32_RE.test(n.nullifier) ? { nullifier: n.nullifier } : {}),
    ...(note ? { note } : {}),
  };
}

/** The backup's links, keeping only whole records; kind and locked follow the code (as the web reads them). */
export function parseLinks(value: unknown): SentLinkRecord[] {
  if (!Array.isArray(value)) return [];
  const out: SentLinkRecord[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const code = typeof r.code === 'string' ? r.code.trim() : '';
    if (!CODE_RE.test(code) || typeof r.id !== 'string' || !r.id) continue;
    const chainId = num(r.chainId);
    const createdAt = num(r.createdAt);
    if (!chainId || !createdAt) continue;
    if (typeof r.pool !== 'string' || !ADDR_RE.test(r.pool)) continue;
    if (typeof r.asset !== 'string' || !ADDR_RE.test(r.asset)) continue;
    if (typeof r.amountWei !== 'string' || !/^\d+$/.test(r.amountWei)) continue;
    const note = cleanNote(r.note);
    const takenBackAt = num(r.takenBackAt);
    const usedAt = num(r.usedAt);
    out.push({
      id: r.id,
      code,
      kind: kindOf(code),
      chainId,
      pool: r.pool,
      asset: r.asset,
      symbol: typeof r.symbol === 'string' && r.symbol ? r.symbol.slice(0, 16) : '',
      amountWei: r.amountWei,
      createdAt,
      locked: code.startsWith('gloam1e.'),
      ...(typeof r.nullifier === 'string' && HEX32_RE.test(r.nullifier) ? { nullifier: r.nullifier } : {}),
      ...(note ? { note } : {}),
      ...(takenBackAt ? { takenBackAt } : {}),
      ...(usedAt ? { usedAt } : {}),
    });
  }
  return out;
}

/** History's id for a link another device sent: lnk- plus the record's id. */
export const LINK_MOVE = 'lnk-';
export const linkMoveId = (r: Pick<SentLinkRecord, 'id'>) => `${LINK_MOVE}${r.id}`;

/**
 * The backup's links this phone didn't send (its own are already in history),
 * as history rows, newest first. A link to a Gloam address reads as a private
 * payment; a link in a coin with no price yet is left out, as for every move.
 */
export function linkMoves(links: SentLinkRecord[], mine: Set<string>, prices: Record<string, number>): Move[] {
  const out: Move[] = [];
  const seen = new Set<string>();
  for (const r of links) {
    if (mine.has(r.code) || seen.has(r.code)) continue;
    const net = networkOfNote({ chainId: r.chainId, pool: r.pool });
    if (!net) continue;
    const value = usdOf(net, r.asset, BigInt(r.amountWei), prices);
    if (!value || BigInt(r.amountWei) <= 0n) continue;
    seen.add(r.code);
    out.push({
      id: linkMoveId(r),
      kind: 'out',
      who: r.kind === 'address' ? 'Private payment' : 'Claim link',
      at: r.createdAt,
      usd: value.usd,
      coin: coinFamily(value.symbol) ?? 'USDC',
      symbol: value.symbol,
      network: net.name,
      ...(r.note ? { note: r.note } : {}),
    });
  }
  return out.sort((a, b) => b.at - a.at);
}
