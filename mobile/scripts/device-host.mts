import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { writeFileSync, chmodSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mailbox } from './device-mailbox.mts';
import { type testDevices } from './device-test-kit.mts';
import { publicPart } from '../src/lib/phoneProtocol';
import { receiveForms } from '../src/money/receiveAddress';
import { channel, linkMessage, type SignedPair } from '../src/money/device/channel';
import { pack, unpack, type Setup, type Packet } from '../src/money/device/labTransport';
import { fundMirror, selection, watchMirror, type VaultReader } from '../src/money/device/mirror';
import type { Event } from '../src/money/device/activity';
import type { PhoneNote } from '../src/money/vault/seal';
import type { RelayServer } from '../src/money/spend';

type Options = {
  webRoot?: string;
  devices: Awaited<ReturnType<typeof testDevices>>;
  reader: VaultReader;
  inputs: PhoneNote[];
  deposits: Event[];
  recipient: string;
  relay: RelayServer;
  path: (commitment: string) => Promise<unknown>;
  raw: (method: string, params?: unknown[]) => Promise<unknown>;
  unlock: () => Promise<Uint8Array>;
  fetchBackup: (id: string) => Promise<{ c: string } | null>;
};

export async function serveDevice(o: Options) {
  const ip = process.env.GLOAM_LAB_IP ?? '127.0.0.1';
  if (!/^(127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(ip))
    throw Error('Use a local interface');
  const dir = mkdtempSync(join(tmpdir(), 'gloam-qa-'));
  chmodSync(dir, 0o700);
  const local = mailbox(join(dir, 'mailbox.db'));
  let server = local.server;
  let endBrowser: (() => Promise<void>) | undefined;
  const key = randomBytes(32).toString('hex'),
    browser = randomBytes(32);
  const address = receiveForms(o.devices.identity).reference!.short;
  const expires = Date.now() + 4 * 3600000;
  let grant: SignedPair | undefined,
    reserved = '',
    stop: (() => void) | undefined;
  let setupTask: Promise<SignedPair> | undefined;
  async function enroll(device: string) {
    if (!/^[a-f0-9]{64}$/.test(device) || (reserved && reserved !== device)) throw Error('Wrong device');
    reserved = device;
    if (grant) return grant;
    if (!setupTask)
      setupTask = (async () => {
        if (o.webRoot) {
          // The isolated browser receives a disposable identity and test
          // deposits only. Only the encrypted sync mailbox is routed to iOS.
          const { browserPeer } = await import('./web-peer-test.mts');
          const web = await browserPeer({
            root: o.webRoot,
            dir,
            phone: { device, expires },
            devices: o.devices,
            raw: o.raw,
            net: o.reader.net,
            inputs: o.inputs,
            deposits: o.deposits,
          });
          endBrowser = web.close;
          server = web.server;
          grant = web.grant;
          return web.grant;
        }
        const pair = {
          ...o.devices.web.pair,
          browser: publicPart(browser),
          device,
          expires,
          native: selection(o.inputs),
          portfolio: true as const,
        };
        const signed = { pair, signature: await o.devices.sign(linkMessage(pair)) };
        const c = await channel({
          grant: signed,
          secret: browser,
          role: 'browser',
          expected: pair,
          server,
          active: () => Date.now() < expires,
        });
        await fundMirror(
          c,
          o.reader,
          o.inputs.map((n) => n.commitment),
          o.unlock,
          o.fetchBackup,
        );
        let last = '';
        stop = watchMirror(
          c,
          o.reader,
          async () => o.deposits,
          (s) => {
            const state = JSON.stringify([s.units, s.events.map((e) => e.status)]);
            if (last !== state) {
              console.log(
                'Desktop observed',
                s.events.length,
                'events. Confirmed test payments',
                s.events.filter((e) => e.kind === 'send' && e.status === 'confirmed').length,
              );
              last = state;
            }
          },
          () => console.log('Desktop refresh delayed'),
          5000,
        );
        grant = signed;
        return signed;
      })().catch((e) => {
        setupTask = undefined;
        throw e;
      });
    return setupTask;
  }
  const methods = new Set([
    'eth_chainId',
    'eth_blockNumber',
    'eth_getBlockByNumber',
    'eth_getBlockByHash',
    'eth_call',
    'eth_getTransactionReceipt',
    'eth_getTransactionByHash',
    'eth_getLogs',
    'eth_getCode',
    'eth_estimateGas',
    'eth_gasPrice',
  ]);
  async function handle(op: string, arg: unknown) {
    if (op === 'enroll' && typeof arg === 'string') return enroll(arg);
    if (!grant) throw Error('Not linked');
    if (op === 'get' && typeof arg === 'string') return server.get(arg);
    if (op === 'put') return server.put(arg as Parameters<typeof server.put>[0]);
    if (op === 'path' && typeof arg === 'string' && /^0x[0-9a-f]{64}$/i.test(arg)) return o.path(arg);
    if (op === 'relay') {
      const body = arg as Record<string, unknown>;
      if (body.chainId !== 84532 || !['transfer', 'memo'].includes(String(body.action)))
        throw Error('Test payments only');
      return o.relay.post(body);
    }
    if (op === 'rpc') {
      const { method, params } = arg as { method: string; params: unknown[] };
      if (methods.has(method)) return o.raw(method, params);
    }
    if (
      op === 'status' &&
      ['opened', 'reopened', 'review', 'restored', 'confirmed', 'locked', 'retry', 'cancelled'].includes(
        String(arg),
      )
    ) {
      console.log('Phone', String(arg));
      return true;
    }
    throw Error('Invalid request');
  }
  const used = new Map<string, number>();
  const listener = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (
        req.url !== '/lab' ||
        req.method !== 'POST' ||
        req.headers.origin ||
        req.headers['content-type'] !== 'application/octet-stream'
      )
        throw Error();
      const parts: Buffer[] = [];
      let size = 0;
      for await (const buf of req) {
        size += buf.length;
        if (size > 8000000) throw Error();
        parts.push(buf);
      }
      const p = JSON.parse(Buffer.concat(parts).toString('utf8')) as Packet;
      const { op, arg, at } = unpack<{ op: string; arg: unknown; at: number }>(key, 'wallet-lab/request', p);
      const now = Date.now();
      if (now >= expires || !Number.isSafeInteger(at) || Math.abs(now - at) > 120000 || used.has(p.iv))
        throw Error();
      for (const [nonce, t] of used) if (now > t + 120000) used.delete(nonce);
      used.set(p.iv, at);
      let value;
      try {
        value = { ok: true, value: await handle(op, arg) };
      } catch {
        console.log('Rejected test operation', String(op).slice(0, 12));
        value = { ok: false };
      }
      res.end(JSON.stringify(pack(key, 'wallet-lab/reply/' + p.iv, value)));
    } catch {
      res.writeHead(403);
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, ip, () => resolve());
  });
  const where = listener.address();
  if (!where || typeof where === 'string') throw Error('No listener');
  const setup: Setup = {
    host: 'http://' + ip + ':' + where.port,
    owner: o.devices.owner,
    address,
    recipient: o.recipient,
    key,
    expires,
  };
  const file = join(dir, 'wallet-lab.json');
  writeFileSync(file, JSON.stringify(setup), { mode: 0o600, flag: 'wx' });
  console.log('QA provision file', file);
  await new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, expires - Date.now())));
  stop?.();
  listener.close();
  local.close();
  await endBrowser?.();
  browser.fill(0);
}
