// An opt-in, short-lived testnet channel. Never use a backup key or v1
// view grant here. The endpoints agree on fresh device keys and a wallet
// signature. The transport stores only versioned, authenticated ciphertext.
import { manifest } from './scopes';
import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import { Buffer } from 'buffer';
import { formatUnits, recoverMessageAddress, type Hex } from 'viem';
import { bytes, digest, hex, publicPart, shared } from '../../lib/phoneProtocol';
import { randomBytes } from '../vault/random';
import type { BackupServer } from '../backupWrite';
import { keysFromSecret, type RecoveryKeys } from '../recovery';
import { chainId, pool, usdc, type Session, type Action } from './approval';

export type Selection = Readonly<{ units: string; commitments: string }>;
export type Pair = Session & { browser: string; expires: number; native?: Selection; portfolio?: true };
export type SignedPair = { pair: Pair; signature: Hex };
const text = (s: string) => new TextEncoder().encode(s);
const word = /^[0-9a-f]{64}$/;
export function linkMessage(pair: Pair) {
  const { device, browser, owner, wallet, expires } = pair;
  if (
    ![device, browser, wallet].every((v) => typeof v === 'string' && word.test(v)) ||
    browser === device ||
    !/^0x[a-f0-9]{40}$/.test(owner) ||
    !Number.isSafeInteger(expires) ||
    expires <= Date.now() ||
    expires > Date.now() + 86400000
  )
    throw Error('Invalid device session');
  if (pair.portfolio !== undefined && pair.portfolio !== true) throw Error('Invalid sync permission');
  const sync = pair.portfolio
    ? [
        'Sync balances and activity both ways on Base Sepolia, Ethereum Sepolia, Robinhood testnet and Tempo Moderato.',
        'Display assets ' + manifest,
      ]
    : [];
  if (pair.native !== undefined) {
    const selection = pair.native;
    if (
      !selection ||
      typeof selection.units !== 'string' ||
      !/^[1-9]\d{0,36}$/.test(selection.units) ||
      typeof selection.commitments !== 'string' ||
      !word.test(selection.commitments)
    )
      throw Error('Invalid device selection');
    return [
      'Gloam Wallet • Native spending v1 • Spend only on Base Sepolia testnet',
      'Give this device spending access to ' +
        formatUnits(BigInt(selection.units), 6) +
        ' test USDC and its change.',
      'The phone can pay without browser approval. Copied notes can still be spent after disconnect or expiry.',
      'Only approve your own device. Check the device identifier on your phone.',
      ...sync,
      'Device ' + device,
      'Browser ' + browser,
      'Account ' + owner,
      'Wallet ' + wallet,
      'Chain ' + chainId,
      'Vault ' + pool,
      'Token ' + usdc,
      'Selected notes ' + selection.commitments,
      'Sync ends ' + new Date(expires).toISOString(),
    ].join('\n');
  }
  return [
    pair.portfolio
      ? 'Gloam Wallet • Testnet sync • Payments only on Base Sepolia'
      : 'Gloam Wallet • Base Sepolia testnet only',
    'Sync private activity with this device. Each payment requires a separate approval.',
    ...sync,
    owner,
    wallet,
    device,
    browser,
    chainId,
    pool,
    expires,
  ].join('\n');
}

export async function channel(input: {
  grant: SignedPair;
  secret: Uint8Array;
  role: 'browser' | 'device';
  expected: Session;
  active: () => boolean;
  server: BackupServer;
}) {
  const { server, active, role, expected } = input;
  const copy = { ...input.grant.pair };
  if (copy.native !== undefined) copy.native = Object.freeze({ ...copy.native });
  const pair = Object.freeze(copy);
  const message = linkMessage(pair);
  const signer = await recoverMessageAddress({ message, signature: input.grant.signature });
  if (
    !active() ||
    signer.toLowerCase() !== pair.owner ||
    pair.owner !== expected.owner ||
    pair.wallet !== expected.wallet ||
    pair.device !== expected.device ||
    publicPart(input.secret) !== pair[role]
  )
    throw Error('Device and wallet do not match');
  const id = digest(message);
  const other = role === 'device' ? 'browser' : 'device';
  const root = bytes(shared(input.secret, pair[other], id));
  let ended = false;
  function check() {
    if (ended || !active() || Date.now() >= pair.expires) throw Error('Device session ended');
  }
  function credentials(name: string) {
    check();
    const derive = (label: string) =>
      hkdf(sha256, root, bytes(id), text('Gloam Wallet/testnet/v1/' + name + '/' + label), 32);
    return { slot: hex(derive('slot')), write: hex(derive('write')), key: derive('key') };
  }
  // A separate, temporary backup for this grant only. No passkey, receive
  // key or ordinary wallet storage identifiers are shared with the phone.
  async function withMirror<T>(fn: (keys: RecoveryKeys, server: BackupServer) => Promise<T>) {
    if (!pair.native) throw Error('Native spending requires a new grant');
    const seed = credentials('native-v1/notes').key;
    const keys = keysFromSecret(seed);
    seed.fill(0);
    const name = 'native-v1/mirror';
    try {
      const result = await fn(keys, {
        get: async (slot) => {
          if (slot !== keys.id) throw Error('Wrong device backup');
          const { n, value } = await read<string>(name);
          return value === null ? null : { c: value, n, t: 0 };
        },
        put: async (b) => {
          if (b.id !== keys.id || b.write !== keys.write) throw Error('Wrong device backup');
          return (await put(name, b.n - 1, b.c))
            ? { status: 200, data: { n: b.n, t: Date.now() } }
            : { status: 409 };
        },
      });
      check();
      return result;
    } finally {
      keys.key.fill(0);
    }
  }
  const high = new Map<string, number>();
  async function read<T>(name: string) {
    const { slot, key } = credentials(name);
    try {
      const data = await server.get(slot);
      check();
      const n = data?.n ?? 0;
      if (!Number.isSafeInteger(n) || n < (high.get(slot) ?? 0) || (data && n === 0))
        throw Error('Stale device record');
      if (!data) return { n, value: null };
      const raw = Buffer.from(data.c, 'base64');
      const plain = gcm(key, raw.subarray(0, 12), text(slot + '/' + n)).decrypt(raw.subarray(12));
      try {
        const value = JSON.parse(Buffer.from(plain).toString('utf8')) as T;
        high.set(slot, n);
        return { n, value };
      } finally {
        plain.fill(0);
      }
    } finally {
      key.fill(0);
    }
  }
  async function put(name: string, previous: number, value: unknown) {
    const { slot, key, write } = credentials(name);
    const n = previous + 1;
    const iv = randomBytes(12);
    const plain = text(JSON.stringify(value));
    try {
      const c = Buffer.concat([iv, gcm(key, iv, text(slot + '/' + n)).encrypt(plain)]).toString('base64');
      if (c.length > 512000) throw Error('Device page too large');
      const res = await server.put({ id: slot, c, n, write, v: 2 });
      check();
      if (res.status === 409) return false;
      if (res.status !== 200 || res.data?.n !== n) throw Error('Device save failed');
      high.set(slot, Math.max(n, high.get(slot) ?? 0));
      return true;
    } finally {
      key.fill(0);
      plain.fill(0);
    }
  }
  // Version one only. A timeout is ambiguous, so never submit on a failed reservation.
  async function reserve(request: string, index: number, action: Action) {
    if (role !== 'device' || !word.test(request) || !Number.isInteger(index) || index < 0 || index >= 5)
      throw Error('Invalid payment step');
    return put('used/' + request + '/' + index + '/' + action, 0, true);
  }
  async function send(request: string, data: unknown) {
    if (!word.test(request)) throw Error('Invalid exchange');
    const body = JSON.stringify(data);
    const hash = digest(body);
    const chunks = body.match(/[\s\S]{1,240000}/g);
    if (!chunks || chunks.length > 16) throw Error('Invalid exchange size');
    const prefix = role + '/' + request + '/';
    for (let i = 0; i < chunks.length; i++) {
      const key = prefix + hash + '/' + i;
      if (!(await put(key, 0, chunks[i])) && (await read(key)).value !== chunks[i])
        throw Error('Exchange conflict');
    }
    if (
      !(await put(prefix + 'ready', 0, { hash, count: chunks.length })) &&
      (await read<{ hash: string }>(prefix + 'ready')).value?.hash !== hash
    )
      throw Error('Request already answered');
  }
  async function receive<T>(request: string): Promise<T | null> {
    if (!word.test(request)) throw Error('Invalid exchange');
    const prefix = other + '/' + request + '/';
    const { value } = await read<{ hash: string; count: number }>(prefix + 'ready');
    if (!value) return null;
    const { hash, count } = value;
    if (!word.test(hash) || !Number.isInteger(count) || count < 1 || count > 16)
      throw Error('Invalid exchange size');
    let body = '';
    for (let i = 0; i < count; i++) {
      const part = (await read<string>(prefix + hash + '/' + i)).value;
      if (typeof part !== 'string') throw Error('Incomplete exchange');
      body += part;
    }
    if (digest(body) !== hash) throw Error('Invalid exchange');
    return JSON.parse(body) as T;
  }
  return {
    pair,
    id,
    role,
    check,
    read,
    put,
    withMirror,
    reserve,
    send,
    receive,
    close: () => {
      ended = true;
      root.fill(0);
    },
  };
}
export type Channel = Awaited<ReturnType<typeof channel>>;
