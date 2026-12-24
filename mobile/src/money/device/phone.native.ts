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
import { asyncStorage } from '../vault/notes';
import { nativePayments, type NativePorts } from './nativePayments';
import { portfolio } from './balance';
import { watchMirror } from './mirror';
import { deviceRelay } from './payment';
import { requestId, type Request } from './approval';
import { activity, type Event } from './activity';

// Isolated credential. Never replace a view grant, a recovery key, or a
// different phone's key. Only a user-initiated link may create a new one.
export function testPhone(
  owner: string,
  receiveAddress: string,
  unlocked: () => boolean,
  mode: 'review' | 'native' = 'review',
) {
  const wallet = digest(receiveAddress);
  const scope = mode === 'native' ? 'gloam.testnet.device.native.v1.' : 'gloam.testnet.device.v1.';
  const storage = createNativeKeyStore(scope + digest(owner + '/' + wallet));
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
  async function begin(restoreOnly = false) {
    check();
    const existing = await storage.get();
    if (!existing && restoreOnly) throw Error('Missing device key');
    const key = existing ?? randomBytes(32);
    try {
      check();
      if (!existing) await storage.set(key);
      check();
      return { device: publicPart(key), wallet, owner };
    } finally {
      key.fill(0);
    }
  }
  async function connect(grant: SignedPair, server: BackupServer) {
    check();
    if ((mode === 'native') !== (grant.pair.native !== undefined)) throw Error('Choose the correct pairing mode');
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
      return (await biometric(c, details)) && original === requestId(details);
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
  return inForeground(() => journal.follow(local, apply, failed));
}

type FollowPortfolio = ReturnType<typeof portfolio>['follow'];
export function followTestNetworks(c: Channel, ...args: Parameters<FollowPortfolio>) {
  const sync = portfolio(c);
  return inForeground(() => sync.follow(...args));
}

function inForeground(start: () => () => void) {
  let stop: (() => void) | undefined;
  const update = () => {
    stop?.();
    stop = AppState.currentState === 'active' ? start() : undefined;
  };
  const sub = AppState.addEventListener('change', update);
  update();
  return () => {
    sub.remove();
    stop?.();
  };
}

export async function waitForForeground() {
  // iOS can suspend JS timers during the Face ID sheet. Resume on the
  // foreground event itself, and fail closed on background or timeout.
  if (AppState.currentState === 'inactive') {
    await new Promise<void>((resolve, reject) => {
      const finish = (active: boolean) => {
        sub.remove();
        clearTimeout(timer);
        if (active) resolve();
        else reject(Error('Wallet locked'));
      };
      const sub = AppState.addEventListener('change', state => {
        if (state !== 'inactive') finish(state === 'active');
      });
      const timer = setTimeout(() => finish(false), 5000);
      // An event may have landed between the first check and subscription.
      if (AppState.currentState !== 'inactive') finish(AppState.currentState === 'active');
    });
  }
  if (AppState.currentState !== 'active') throw Error('Wallet locked');
}

async function biometric(c: Channel, details: Readonly<Request>, prepareLocal?: () => void) {
  c.check();
  const [hardware, enrolled] = await Promise.all([
    LocalAuthentication.hasHardwareAsync(),
    LocalAuthentication.isEnrolledAsync(),
  ]);
  if (!hardware || !enrolled) return false;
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

  // Subscribe before doing any local work. Never transmit, unlock the
  // journal or complete approval until the actual foreground event.
  const resumed = waitForForeground();
  if (result.success && AppState.currentState === 'inactive') {
    try { prepareLocal?.(); } catch { /* the normal path seals on demand */ }
  }
  await resumed;
  c.check();
  return result.success;
}

// Only a new spending grant may construct this adapter. Keep native backing
// stores out of preview, view-only and ordinary wallet namespaces.
export function openNativeTestWallet(c: Channel, ports: Omit<NativePorts, 'confirm' | 'keys' | 'blobs'> & {
  sealTransfer?: (body: Record<string, unknown>) => void;
}) {
  const keys = createNativeKeyStore('gloam.testnet.native.journal.' + c.id);
  const payments = nativePayments(c, {
    ...ports,
    keys,
    blobs: asyncStorage(),
    confirm: (details, transfer) => biometric(c, details, transfer ? () => ports.sealTransfer?.(transfer) : undefined),
  });
  function follow(apply: Parameters<typeof watchMirror>[3], failed: () => void) {
    return inForeground(() => watchMirror(c, ports, payments.localEvents, apply, failed));
  }
  return {
    localEvents: payments.localEvents,
    prepare: payments.prepare,
    send: payments.send,
    resume: payments.resume,
    pending: payments.pending,
    follow,
  };
}
