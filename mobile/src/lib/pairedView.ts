import { Buffer } from 'buffer';
import { asyncStorage } from '@/money/vault/notes';
import { GLOAM_ORIGIN } from '@/money/config';
import { pendingStore, phoneStore } from './phoneStore';
import { decryptView, digest, shared, type Envelope, type Grant } from './phoneProtocol';

export type Device = Grant & { last: number };
const cache = (g: Grant) => 'gloam.encrypted.view.v1:' + digest(g.write);
export async function loadDevice(owner: string): Promise<Device | null> {
  const data = await phoneStore(owner).get();
  if (!data) return null;
  try {
    const g: Device = JSON.parse(Buffer.from(data).toString('utf8'));
    if (g.owner !== owner || !Number.isSafeInteger(g.last)) throw Error('Wrong device');
    return g;
  } finally {
    data.fill(0);
  }
}
export async function forgetPhone(owner: string) {
  const g = await loadDevice(owner);
  await pendingStore(owner).clear();
  await phoneStore(owner).clear();
  if (g) await asyncStorage().remove(cache(g));
}
export async function cachedView(g: Device) {
  const data = await asyncStorage().get(cache(g));
  if (!data) return;
  return decryptView(g, JSON.parse(data), g.last - 1);
}
export async function remember(g: Device, packet: Envelope) {
  await asyncStorage().set(cache(g), JSON.stringify(packet));
  await phoneStore(g.owner).set(Buffer.from(JSON.stringify({ ...g, last: packet.at }), 'utf8'));
}
export function accept(
  owner: string,
  write: string,
  salt: string,
  secret: Uint8Array,
  packet: Envelope,
  since: number,
) {
  const g = { owner, write, pub: packet.pub, key: shared(secret, packet.pub, salt), last: packet.at };
  const view = decryptView(g, packet, since - 1);
  return { g, view };
}
export async function relay(write: string, op: 'read' | 'stop', after: number) {
  const task = new AbortController();
  const timer = setTimeout(() => task.abort(), 15000);
  try {
    const response = await fetch(GLOAM_ORIGIN + '/api/phone-view', {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: task.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op, id: digest(write), after, ...(op === 'stop' ? { write } : {}) }),
    });
    const data = await response.json();
    if (data?.v !== 1) throw Error('Sync unavailable');
    if (response.status === 410) return 'gone';
    if (response.status === 404 && op === 'read') return 'missing';
    if (response.status !== 200) throw Error('Sync unavailable');
    if (op === 'stop' || data.same === true) return 'same';
    if (!data.packet) throw Error('Invalid update');
    return data.packet as Envelope;
  } finally {
    clearTimeout(timer);
  }
}
