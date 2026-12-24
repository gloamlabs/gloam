// The local fork has no public relay. Its temporary, single-device credential
// is provisioned through the app container, never a deep link or build flag.
import { gcm } from '@noble/ciphers/aes.js';
import { Buffer } from 'buffer';
import { bytes, hex } from '../../lib/phoneProtocol';
import { randomBytes } from '../vault/random';
import type { BackupServer } from '../backupWrite';
import type { SignedPair } from './channel';

export type Setup = {
  host: string;
  key: string;
  owner: string;
  address: string;
  recipient: string;
  expires: number;
};
export type Packet = { iv: string; body: string };
export function pack(key: string, scope: string, data: unknown): Packet {
  const iv = randomBytes(12);
  const body = gcm(bytes(key), iv, Buffer.from(scope)).encrypt(Buffer.from(JSON.stringify(data)));
  return { iv: hex(iv), body: Buffer.from(body).toString('base64') };
}
export function unpack<T>(key: string, scope: string, p: Packet): T {
  if (!/^[a-f0-9]{24}$/.test(p.iv) || typeof p.body !== 'string' || p.body.length > 8_000_000)
    throw Error('Invalid test message');
  const raw = gcm(bytes(key), bytes(p.iv), Buffer.from(scope)).decrypt(Buffer.from(p.body, 'base64'));
  try {
    return JSON.parse(Buffer.from(raw).toString('utf8')) as T;
  } finally {
    raw.fill(0);
  }
}

export function labTransport(setup: Setup, active: () => boolean) {
  if (
    !/^http:\/\/(?:127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+):\d+$/.test(
      setup.host,
    ) ||
    !/^[a-f0-9]{64}$/.test(setup.key) ||
    !Number.isSafeInteger(setup.expires)
  )
    throw Error('Invalid test setup');
  function check() {
    if (!active() || Date.now() >= setup.expires) throw Error('Test session locked or expired');
  }
  // A single local QA envelope can be sealed while iOS dismisses Face ID.
  // This is CPU-only. No transport, persistent writes, or approval capability.
  let prepared: { arg: string; packet: Packet; at: number } | undefined;
  function clearPrepared() { prepared = undefined; }
  function sealTransfer(arg: Record<string, unknown>) {
    check();
    if (arg.action !== 'transfer') return;
    const at = Date.now();
    const packet = pack(setup.key, 'wallet-lab/request', { op: 'relay', arg, at });
    prepared = { arg: JSON.stringify(arg), packet, at };
  }
  function takePacket(op: string, arg: unknown) {
    const at = Date.now();
    if (op === 'relay' && prepared) {
      const saved = prepared;
      clearPrepared();
      // The authoritative body comes from the authenticated journal after
      // approval. Only an exact match may consume this single-use envelope.
      if (at >= saved.at && at - saved.at < 10_000 && saved.arg === JSON.stringify(arg)) return saved.packet;
    }
    return pack(setup.key, 'wallet-lab/request', { op, arg, at });
  }
  async function call<T>(op: string, arg: unknown): Promise<T> {
    check();
    const packet = takePacket(op, arg);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), op === 'relay' ? 120000 : 25000);
    try {
      const res = await fetch(setup.host + '/lab', {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/octet-stream' },
        body: JSON.stringify(packet),
      });
      if (!res.ok) throw Error('Local test host unavailable');
      const result = unpack<{ ok: boolean; value: T }>(
        setup.key,
        'wallet-lab/reply/' + packet.iv,
        await res.json(),
      );
      check();
      if (!result.ok) throw Error('The test host rejected this step');
      return result.value;
    } finally {
      clearTimeout(timer);
    }
  }
  const server: BackupServer = { get: (id) => call('get', id), put: (body) => call('put', body) };
  return { call, server, sealTransfer, clearPrepared, enroll: (device: string) => call<SignedPair>('enroll', device) };
}
