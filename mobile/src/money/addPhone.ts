/**
 * "Add this phone": the phone's side of lib/addPhoneProtocol.
 *
 * The phone signs a request with its Gloam wallet, shows a code and opens
 * gloam.trade/app#gloam-add-phone=… (here or on another device). The browser,
 * signed in to the same wallet, seals its backup keys to the phone. The phone
 * opens them, checks them against the backup itself (it opens, it is this
 * account's, its receive key is the one the browser named) and only then keeps
 * them (./walletKeys), with the Solana and Starknet private accounts the
 * browser had open (money/chains/codes keptSeeds). Nothing here moves money or
 * changes the backup.
 *
 * A browser signed in to another wallet (the one someone used on gloam.trade
 * before the app) sends to the link's second slot instead. What comes from there
 * says so (`other`), and the phone asks the person before keeping it.
 */
import { Buffer } from 'buffer';

import {
  ADD_LINK_KEY,
  addChannel,
  addFresh,
  addKey,
  addLinkPart,
  addMessage,
  codeLooksRight,
  newCode,
  openChannel,
  openHandoff,
  publicPart,
  validEnvelope,
  type AddRequest,
  type ChainSeed,
} from '@/lib/addPhoneProtocol';

import { GLOAM_ORIGIN } from './config';
import { isMoved } from './backupWrite';
import { fetchBackup, openBackup, receiveTagOf } from './recovery';
import { timedFetch } from './timedFetch';
import type { KeyStore } from './vault/keyStore';
import { randomBytes } from './vault/random';
import { fromB64 } from './vault/seal';
import type { JoinedKeys } from './walletKeys';

/** `slot`/`salt`: the browser on this wallet. `openSlot`/`openSalt`: a browser on another one. */
export type PendingAdd = { secret: Uint8Array; request: AddRequest; code: string; slot: string; salt: string; openSlot: string; openSalt: string };
type Sign = (message: string) => Promise<{ r: string; s: string }>;

export type AddFailure = 'code' | 'expired' | 'missing' | 'mismatch' | 'unreadable';
export class AddPhoneError extends Error {
  constructor(
    message: string,
    readonly kind: AddFailure,
  ) {
    super(message);
    this.name = 'AddPhoneError';
  }
}

export async function startAdd(owner: string, sign: Sign, random: (n: number) => Uint8Array = randomBytes): Promise<PendingAdd> {
  const secret = random(32);
  try {
    const open = Buffer.from(random(32)).toString('hex');
    const request: AddRequest = { at: Date.now(), pub: publicPart(secret), owner: owner.toLowerCase(), open };
    const code = newCode(random(8));
    const sig = await sign(addMessage({ at: request.at, pub: request.pub, owner: request.owner }));
    const other = openChannel(request);
    return { secret, request, code, ...addChannel(request, sig.r, sig.s), openSlot: other.slot, openSalt: other.salt };
  } catch (e) {
    secret.fill(0);
    throw e;
  }
}

/** The page the browser finishes on. The request rides in the fragment, which no server sees. */
export function addLink(p: PendingAdd, origin = GLOAM_ORIGIN): string {
  return `${origin}/app#${ADD_LINK_KEY}=${addLinkPart(p.request)}`;
}

export type Mailbox = (body: { op: 'read' | 'done' | 'refuse'; slot: string }) => Promise<{ status: number; envelope?: unknown }>;

export const mailbox: Mailbox = async (body) => {
  const res = await timedFetch(`${GLOAM_ORIGIN}/api/phone-add`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
  });
  if (res.status !== 200) return { status: res.status };
  const json = res.json as { envelope?: unknown } | null;
  // Cut short: asked again on the next look, never read as an empty mailbox.
  if (!json) throw new Error('Incomplete answer from gloam.trade');
  return { status: 200, envelope: json.envelope };
};

type Lookup = typeof fetchBackup;

export type Arrived = {
  joined: JoinedKeys;
  /** The backup's receive address, gloamr1 form. */
  receive: string | null;
  /** Sent by a browser signed in to another wallet: ask before keeping it. */
  other: boolean;
  /** That wallet's address, as the browser named it. Display only. */
  from: string | null;
  /** Solana and Starknet private accounts the browser had open, as their seeds (kept with the wallet). */
  chains: ChainSeed[];
};

/**
 * Null while no browser has sent anything. Otherwise the wallet's keys,
 * checked against the backup they open, and its receive address (gloamr1 form);
 * or an AddPhoneError. Never keeps anything: the caller does (asking first when
 * `other`), then calls finishAdd.
 */
export async function checkAdd(
  p: PendingAdd,
  { box = mailbox, lookup = fetchBackup, now = Date.now() }: { box?: Mailbox; lookup?: Lookup; now?: number } = {},
): Promise<Arrived | null> {
  if (!addFresh(p.request.at, now)) throw new AddPhoneError('This request expired. Start again.', 'expired');
  let got = await box({ op: 'read', slot: p.slot });
  let other = false;
  if (got.status === 404) {
    got = await box({ op: 'read', slot: p.openSlot });
    other = true;
  }
  if (got.status === 404) return null;
  if (got.status === 410) throw new AddPhoneError('This request was already turned down. Start again.', 'expired');
  if (got.status !== 200) throw new Error(`The server answered ${got.status}`);
  if (!validEnvelope(got.envelope, now)) throw new AddPhoneError('What arrived was unreadable. Start again.', 'unreadable');
  let opened;
  const key = addKey(p.secret, got.envelope.pub, other ? p.openSalt : p.salt, p.code);
  try {
    opened = openHandoff(key, p.request.owner, got.envelope, now);
  } catch {
    throw new AddPhoneError("The code didn't match. Start again and type the code shown here.", 'code');
  } finally {
    key.fill(0);
  }
  const keys = { id: opened.id, write: opened.write, key: fromB64(opened.key) };
  const remote = await lookup(keys.id);
  if (!remote) throw new AddPhoneError("This wallet's backup wasn't found. Check backup is on at gloam.trade, then start again.", 'missing');
  let payload;
  try {
    payload = openBackup(keys, remote.c);
  } catch {
    throw new AddPhoneError("These keys don't open the backup. Start again.", 'unreadable');
  }
  if (isMoved(payload)) throw new AddPhoneError('That backup moved. Open gloam.trade, check backup is on, then start again.', 'missing');
  const receive = receiveTagOf(payload);
  if (opened.receive !== null && receive !== opened.receive) {
    throw new AddPhoneError('The wallet on gloam.trade just changed. Start again.', 'mismatch');
  }
  // The wallet gloam.trade was signed in with: this account's own, or the other one it named.
  const wallet = other ? opened.from : p.request.owner;
  const from = typeof wallet === 'string' && /^0x[0-9a-fA-F]{40}$/.test(wallet) ? { from: wallet as `0x${string}` } : {};
  return { joined: { source: opened.source, keys, ...from }, receive, other, from: other ? (opened.from ?? null) : null, chains: opened.chains ?? [] };
}

/** Clears the mailbox: the browser sees it gone and says the phone was added. Both slots: an empty one stays empty. */
export async function finishAdd(p: PendingAdd, box: Mailbox = mailbox): Promise<void> {
  await Promise.all([p.slot, p.openSlot].map((slot) => box({ op: 'done', slot }).catch(() => undefined)));
}

/** Tells the browser this phone turned the keys down, so it never says the phone was added. Marks only a slot holding something. */
export async function refuseAdd(p: PendingAdd, box: Mailbox = mailbox): Promise<void> {
  await Promise.all([p.slot, p.openSlot].map((slot) => box({ op: 'refuse', slot }).catch(() => undefined)));
}

/** The waiting request in secure storage, so a switch to the browser (or a restart) doesn't lose it. */
export function pendingAdd(store: KeyStore) {
  return {
    async save(p: PendingAdd) {
      const raw = Buffer.from(
        JSON.stringify({ ...p, secret: Buffer.from(p.secret).toString('hex') }),
        'utf8',
      );
      try {
        await store.set(new Uint8Array(raw));
      } finally {
        raw.fill(0);
      }
    },
    async resume(owner: string, now = Date.now()): Promise<PendingAdd | null> {
      const raw = await store.get();
      if (!raw) return null;
      try {
        const p = JSON.parse(Buffer.from(raw).toString('utf8'));
        const word = (x: unknown) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
        const r = p?.request;
        if (
          !r ||
          r.owner !== owner.toLowerCase() ||
          !addFresh(r.at, now) ||
          !word(p.secret) ||
          !word(p.slot) ||
          !word(p.salt) ||
          !word(r.open) ||
          !word(p.openSlot) ||
          !word(p.openSalt) ||
          typeof p.code !== 'string' ||
          !codeLooksRight(p.code)
        ) {
          throw Error('Expired or invalid');
        }
        const secret = new Uint8Array(Buffer.from(p.secret, 'hex'));
        if (publicPart(secret) !== r.pub) {
          secret.fill(0);
          throw Error('Key mismatch');
        }
        return {
          secret,
          request: { at: r.at, pub: r.pub, owner: r.owner, open: r.open },
          code: p.code,
          slot: p.slot,
          salt: p.salt,
          openSlot: p.openSlot,
          openSalt: p.openSalt,
        };
      } catch {
        await store.clear().catch(() => undefined);
        return null;
      } finally {
        raw.fill(0);
      }
    },
    clear: () => store.clear(),
  };
}
