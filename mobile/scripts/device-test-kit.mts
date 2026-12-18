import { randomBytes } from 'node:crypto';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { channel, linkMessage } from '../src/money/device/channel';
import { publicPart, digest } from '../src/lib/phoneProtocol';
import { newIdentity, b64url } from '../src/money/backupCreate';
import { receiveForms } from '../src/money/receiveAddress';
import type { BackupServer } from '../src/money/backupWrite';

export function localMailbox() {
  const db = new Map<string, { c: string; n: number; t: number; w: string }>();
  const server: BackupServer = {
    get: async (k) => db.get(k) ?? null,
    put: async ({ id, write, c, n }) => {
      const old = db.get(id);
      if (old && old.w !== digest(write)) return { status: 403 };
      if ((old?.n ?? 0) + 1 !== n) return { status: 409 };
      if (c.length > 512000) throw Error('Test record too large');
      const t = Date.now();
      db.set(id, { c, n, t, w: digest(write) });
      return { status: 200, data: { n, t } };
    },
  };
  return { db, server };
}
export async function testDevices(options: { portfolio?: true } = {}) {
  const { db, server } = localMailbox();
  const account = privateKeyToAccount(generatePrivateKey());
  const owner = account.address.toLowerCase() as `0x${string}`;
  const identity = { ...newIdentity(), mlkemSeed: b64url(randomBytes(64)) };
  const address = receiveForms(identity).reference!.short;
  const browserKey = randomBytes(32),
    phoneKey = randomBytes(32);
  const pair = {
    ...options,
    owner,
    wallet: digest(address),
    device: publicPart(phoneKey),
    browser: publicPart(browserKey),
    expires: Date.now() + 3600000,
  };
  const sign = (message: string) => account.signMessage({ message });
  const grant = { pair, signature: await sign(linkMessage(pair)) };
  let live = true;
  const base = { grant, server, expected: pair, active: () => live };
  const web = await channel({ ...base, role: 'browser', secret: browserKey });
  const mobile = () => channel({ ...base, role: 'device', secret: phoneKey });
  return {
    db,
    server,
    web,
    phone: await mobile(),
    owner,
    identity,
    base,
    phoneKey,
    mobile,
    sign,
    lock: () => {
      live = false;
    },
  };
}
