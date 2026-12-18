import * as LocalAuthentication from 'expo-local-authentication';
import { AppState } from 'react-native';
import { formatUnits } from 'viem';
import { whilePrompting } from '../../security/prompting';
import { digest, publicPart } from '../../lib/phoneProtocol';
import { createNativeKeyStore } from '../vault/keyStore.native';
import { randomBytes } from '../vault/random';
import type { RelayServer } from '../spend';
import type { BackupServer } from '../backupWrite';
import { channel, type SignedPair, type Channel } from './channel';
import { deviceRelay } from './payment';
import { requestId, type Request } from './approval';
import { activity, type Event } from './activity';

// Isolated credential. Never replace a view grant, a recovery key, or a
// different phone's key. Only a user-initiated link may create a new one.
export function testPhone(owner: string, receiveAddress: string, unlocked: () => boolean) {
  const wallet = digest(receiveAddress);
  const storage = createNativeKeyStore('gloam.testnet.device.v1.' + digest(owner + '/' + wallet));
  let current: Channel | undefined;
  let epoch = 0;
  const active = () => unlocked() && AppState.currentState === 'active';
  function check() {
    if (
      !active() ||
      !/^0x[0-9a-f]{40}$/.test(owner) ||
      !/^gloamr(?:1\.[\w-]{122}|2\.[\w-]{1666}|3\.[\w-]{28})$/.test(receiveAddress)
    )
      throw Error('Open the same test wallet');
  }
  async function begin() {
    check();
    const key = (await storage.get()) ?? randomBytes(32);
    try {
      check();
      await storage.set(key);
      check();
      return { device: publicPart(key), wallet, owner };
    } finally {
      key.fill(0);
    }
  }
  async function connect(grant: SignedPair, server: BackupServer) {
    check();
    const turn = ++epoch;
    current?.close();
    const key = await storage.get();
    if (!key) throw Error('Pair this phone first');
    try {
      const c = await channel({
        grant,
        server,
        role: 'device',
        secret: key,
        expected: { device: publicPart(key), owner, wallet },
        active: () => turn === epoch && active(),
      });
      c.check();
      current = c;
      return c;
    } finally {
      key.fill(0);
    }
  }
  async function disconnect() {
    ++epoch;
    current?.close();
    current = undefined;
    await storage.clear();
  }
  return { begin, connect, disconnect };
}

// Separate from the preview biometric helper. A phone without enrollment
// cannot silently confirm a payment. Caller first displays the full review.
export async function confirmPayment(c: Channel, r: Request, relay: RelayServer) {
  const original = requestId(r);
  return deviceRelay(
    c,
    r,
    async (details) => {
      if (!(await LocalAuthentication.hasHardwareAsync()) || !(await LocalAuthentication.isEnrolledAsync()))
        return false;
      c.check();
      const result = await whilePrompting(() =>
        LocalAuthentication.authenticateAsync({
          promptMessage:
            'Send ' +
            formatUnits(BigInt(details.units), 6) +
            ' test USDC to ' +
            details.recipient.slice(0, 12) +
            '…' +
            details.recipient.slice(-8) +
            ' on Base Sepolia',
          cancelLabel: 'Cancel',
          biometricsSecurityLevel: 'strong',
          disableDeviceFallback: true,
        }),
      );
      return result.success && original === requestId(details);
    },
    relay,
  );
}

export function followOnPhone(
  c: Channel,
  local: () => Promise<Event[]>,
  apply: (events: Event[]) => void,
  failed: () => void,
) {
  const journal = activity(c);
  let stop: (() => void) | undefined;
  const update = () => {
    stop?.();
    stop = AppState.currentState === 'active' ? journal.follow(local, apply, failed) : undefined;
  };
  const sub = AppState.addEventListener('change', update);
  update();
  return () => {
    sub.remove();
    stop?.();
  };
}
