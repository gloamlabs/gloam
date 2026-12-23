/**
 * "Add this phone" (src/money/addPhone.ts, src/money/walletKeys.ts), with a
 * stand-in browser doing what app/src/components/app/AddPhone.tsx does:
 *
 *  - the phone and the browser, one wallet, reach the same mailbox slot
 *  - the phone opens the keys, checks them against the real sealed backup and
 *    its receive key, and returns them; nothing is kept by checkAdd itself
 *  - a wrong code, a missing backup, keys that don't open it, another receive
 *    key and an expired request all fail with their own reason
 *  - the waiting request survives in secure storage, for this account only
 *  - the joined keys round-trip through secure storage
 *  - Solana and Starknet account seeds the browser sends come through, are
 *    kept per account (money/chains/codes keptSeeds) and list once
 *    (money/chains/sources)
 *
 * Run: npx tsx scripts/selftest-add-phone.mts
 */
import assert from 'node:assert/strict';
import { randomBytes as nodeRandom } from 'node:crypto';

import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { ADD_LIFETIME, addChannel, addKey, addMessage, openChannel, parseAddLink, publicPart, sealHandoff, type AddEnvelope, type Handoff } from '../src/lib/addPhoneProtocol';
import { AddPhoneError, addLink, checkAdd, finishAdd, pendingAdd, refuseAdd, startAdd, type Mailbox } from '../src/money/addPhone';
import { sealBackup } from '../src/money/backupWrite';
import { keysFromSecret, type BackupPayload } from '../src/money/recovery';
import type { KeyStore } from '../src/money/vault/keyStore';
import { toB64 } from '../src/money/vault/seal';
import { joinedKeysIn } from '../src/money/walletKeys';
import { decodeCodes, encodeCodes, keptSeedsIn } from '../src/money/chains/codes';
import { seedFromRoot } from '../src/money/chains/keys';
import { idOf, seedOf, sourcesFrom } from '../src/money/chains/sources';

const random = (n: number) => new Uint8Array(nodeRandom(n));
const memoryStore = (): KeyStore & { raw: () => Uint8Array | null } => {
  let held: Uint8Array | null = null;
  return {
    get: async () => (held ? held.slice() : null),
    set: async (k) => {
      held = k.slice();
    },
    clear: async () => {
      held = null;
    },
    raw: () => held,
  };
};

const wallet = privateKeyToAccount(generatePrivateKey());
const owner = wallet.address.toLowerCase();
const sign = async (message: string) => {
  const sig = await wallet.signMessage({ message });
  return { r: sig.slice(2, 66), s: sig.slice(66, 130) };
};

// the wallet's backup on gloam.trade, as the browser keeps it
const backupKeys = keysFromSecret(random(32));
const spki = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE' + toB64(random(64)).replace(/=+$/, '');
const payload: BackupPayload = {
  v: 1,
  savedAt: Date.now(),
  notes: [],
  receive: { current: { v: 1, createdAt: 1, publicSpkiB64: spki, privateJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y', d: 'd' } } },
};
const server = new Map<string, { c: string; n: number; t: number }>([[backupKeys.id, { c: sealBackup(backupKeys, payload), n: 1, t: Date.now() }]]);
const lookup = async (id: string) => server.get(id) ?? null;

// the mailbox, with the route's rules: one envelope per slot
const slots = new Map<string, AddEnvelope>();
const refused = new Set<string>();
const box: Mailbox = async ({ op, slot }) => {
  if (op === 'done') {
    slots.delete(slot);
    return { status: 200 };
  }
  if (op === 'refuse') {
    if (!slots.has(slot)) return { status: 404 };
    refused.add(slot);
    return { status: 200 };
  }
  if (refused.has(slot)) return { status: 410 };
  const e = slots.get(slot);
  return e ? { status: 200, envelope: e } : { status: 404 };
};

/** What the browser does once the person typed `code`. */
async function browserSends(part: string, code: string, h: Partial<Handoff> = {}) {
  const r = parseAddLink(part);
  assert.ok(r, 'the link parses on the web');
  const sig = await wallet.signMessage({ message: addMessage(r) });
  const { slot, salt } = addChannel(r, sig.slice(2, 66), sig.slice(66, 130));
  const secret = random(32);
  const at = Date.now();
  const envelope = sealHandoff(
    addKey(secret, r.pub, salt, code),
    publicPart(secret),
    { v: 1, owner: r.owner, source: 'passkey', id: backupKeys.id, write: backupKeys.write, key: toB64(backupKeys.key), receive: `gloamr1.${spki}`, at, ...h },
    random(12),
  );
  assert.equal(slots.has(slot), false);
  slots.set(slot, envelope);
  return slot;
}

/** A browser signed in to another wallet: no signature, the link's second slot. */
function otherWalletSends(part: string, code: string, h: Partial<Handoff> = {}) {
  const r = parseAddLink(part);
  assert.ok(r?.open, 'the link carries the second slot');
  const { slot, salt } = openChannel(r);
  const secret = random(32);
  const at = Date.now();
  const envelope = sealHandoff(
    addKey(secret, r.pub, salt, code),
    publicPart(secret),
    { v: 1, owner: r.owner, source: 'wallet', id: backupKeys.id, write: backupKeys.write, key: toB64(backupKeys.key), receive: `gloamr1.${spki}`, at, ...h },
    random(12),
  );
  slots.set(slot, envelope);
  return slot;
}

const linkPart = (link: string) => link.slice(link.indexOf('#gloam-add-phone=') + '#gloam-add-phone='.length);

// 1. the happy path
{
  const p = await startAdd(owner, sign, random);
  const link = addLink(p, 'https://www.gloam.trade');
  assert.match(link, /^https:\/\/www\.gloam\.trade\/app#gloam-add-phone=\d{13}\.[a-f0-9]{64}\.0x[a-f0-9]{40}\.[a-f0-9]{64}$/);
  assert.equal(await checkAdd(p, { box, lookup }), null, 'nothing sent yet');
  const slot = await browserSends(linkPart(link), p.code);
  assert.equal(slot, p.slot, 'phone and browser reach the same slot');
  const got = await checkAdd(p, { box, lookup });
  assert.ok(got);
  assert.equal(got.receive, `gloamr1.${spki}`);
  assert.equal(got.joined.source, 'passkey');
  assert.equal(got.joined.keys.id, backupKeys.id);
  assert.equal(got.joined.keys.write, backupKeys.write);
  assert.deepEqual(got.joined.keys.key, backupKeys.key);
  assert.ok(slots.has(slot), 'checkAdd keeps nothing and clears nothing');
  assert.equal(got.other, false, 'from this wallet: no question to ask');
  assert.equal(got.from, null);
  assert.deepEqual(got.chains, [], 'a browser with no Solana or Starknet account sends none');
}

// 1a. the Solana and Starknet accounts the browser had open come with it
{
  const p = await startAdd(owner, sign, random);
  const chains = [
    { chain: 'solana' as const, seed: Buffer.from(random(32)).toString('hex') },
    { chain: 'starknet' as const, seed: Buffer.from(random(32)).toString('hex') },
  ];
  await browserSends(linkPart(addLink(p)), p.code, { chains });
  const got = await checkAdd(p, { box, lookup });
  assert.deepEqual(got?.chains, chains);
  await finishAdd(p, box);

  // kept per account in secure storage, never twice, bad ones left out
  const stores = new Map<string, ReturnType<typeof memoryStore>>();
  const seeds = keptSeedsIn((who) => stores.get(who) ?? stores.set(who, memoryStore()).get(who)!);
  const kept = await seeds.addAll(owner, [...chains, chains[0], { chain: 'solana', seed: 'zz'.repeat(32) }, { chain: 'ethereum' as 'solana', seed: chains[0].seed }]);
  assert.deepEqual(kept, { solana: [chains[0].seed], starknet: [chains[1].seed], stellar: [] });
  assert.deepEqual(await seeds.get(owner), kept);
  assert.deepEqual(await seeds.get('0x' + 'd'.repeat(40)), { solana: [], starknet: [], stellar: [] }, 'another account on this phone sees none');
  const more = Buffer.from(random(32)).toString('hex');
  assert.deepEqual((await seeds.addAll(owner, [{ chain: 'solana', seed: more }])).solana, [chains[0].seed, more], 'adding keeps what was there');
  await seeds.clear(owner);
  assert.deepEqual(await seeds.get(owner), { solana: [], starknet: [], stellar: [] });
  // the typed-code store never reads a seed list, and the seed store never a code list
  assert.deepEqual(decodeCodes(encodeCodes({ solana: [chains[0].seed], starknet: [], stellar: [] })), { solana: [], starknet: [], stellar: [] });
  // a list kept before Stellar was one of them reads back whole
  assert.deepEqual(decodeCodes(new TextEncoder().encode(JSON.stringify({ v: 1, solana: ['ab'.repeat(16)], starknet: [] }))), { solana: ['ab'.repeat(16)], starknet: [], stellar: [] });

  // an account sent as a seed and also kept as its code lists once, as the code
  const code = Buffer.from(random(16)).toString('hex');
  const fromCode = seedFromRoot('starknet', Buffer.from(code, 'hex'), 'code');
  const list = sourcesFrom(undefined, {
    codes: { solana: [], starknet: [code], stellar: [] },
    seeds: { solana: [chains[0].seed], starknet: [Buffer.from(fromCode).toString('hex'), chains[1].seed], stellar: [] },
  });
  assert.deepEqual(
    list.map((x) => [x.chain, x.source]),
    [
      ['starknet', 'code'],
      ['solana', 'browser'],
      ['starknet', 'browser'],
    ],
  );
  const seedBack = seedOf(list[1]);
  assert.equal(Buffer.from(seedBack).toString('hex'), chains[0].seed, 'a browser source opens its seed as sent');
  assert.equal(list[1].id, idOf('solana', seedBack));
}

// 1b. a browser on another wallet (MetaMask, say): the second slot, and the phone asks
{
  const p = await startAdd(owner, sign, random);
  const from = '0x' + 'c'.repeat(40);
  const slot = otherWalletSends(linkPart(addLink(p)), p.code, { from });
  assert.equal(slot, p.openSlot);
  const got = await checkAdd(p, { box, lookup });
  assert.ok(got);
  assert.equal(got.other, true, 'it says it came from another wallet');
  assert.equal(got.from, from);
  assert.equal(got.joined.source, 'wallet');
  // a claim of coming from this very wallet changes nothing: the second slot always asks
  const q = await startAdd(owner, sign, random);
  otherWalletSends(linkPart(addLink(q)), q.code, { from: owner });
  assert.equal((await checkAdd(q, { box, lookup }))?.other, true);
  // turning it down marks that slot only, and done clears both
  const t = await startAdd(owner, sign, random);
  otherWalletSends(linkPart(addLink(t)), t.code);
  await refuseAdd(t, box);
  assert.ok(refused.has(t.openSlot));
  assert.equal(refused.has(t.slot), false, 'an empty slot is left alone');
  await finishAdd(p, box);
  assert.equal(slots.has(p.openSlot), false);
}

async function failsWith(kind: string, setup: (p: Awaited<ReturnType<typeof startAdd>>, part: string) => Promise<unknown>, at?: number) {
  const p = await startAdd(owner, sign, random);
  await setup(p, linkPart(addLink(p)));
  await assert.rejects(checkAdd(p, { box, lookup, now: at }), (e: unknown) => e instanceof AddPhoneError && e.kind === kind, kind);
}

// 2. every way it can go wrong
const otherCode = (code: string) => (code === '00000000' ? '11111117' : '00000000');
await failsWith('code', (p, part) => browserSends(part, otherCode(p.code)));
await failsWith('missing', (p, part) => browserSends(part, p.code, { id: 'a'.repeat(64) }));
await failsWith('unreadable', (p, part) => browserSends(part, p.code, { key: toB64(random(32)) }));
await failsWith('mismatch', (p, part) => browserSends(part, p.code, { receive: 'gloamr1.MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEsomeoneelsesomeoneelsesomeoneelse' }));
await failsWith('expired', async () => undefined, Date.now() + ADD_LIFETIME + 1);
// the wrong code in the second slot is refused like anywhere else
await failsWith('code', (p, part) => Promise.resolve(otherWalletSends(part, otherCode(p.code))));
{
  // a handoff sealed for another wallet never opens here
  const p = await startAdd(owner, sign, random);
  const stranger = privateKeyToAccount(generatePrivateKey());
  const r = parseAddLink(linkPart(addLink(p)))!;
  const sig = await stranger.signMessage({ message: addMessage(r) });
  assert.notEqual(addChannel(r, sig.slice(2, 66), sig.slice(66, 130)).slot, p.slot);
}

{
  // turned down once, a request never opens again
  const p = await startAdd(owner, sign, random);
  await browserSends(linkPart(addLink(p)), p.code);
  await refuseAdd(p, box);
  await assert.rejects(checkAdd(p, { box, lookup }), (e: unknown) => e instanceof AddPhoneError && e.kind === 'expired');
}

// 3. the waiting request in secure storage
{
  const store = memoryStore();
  const saved = pendingAdd(store);
  const p = await startAdd(owner, sign, random);
  await saved.save(p);
  const back = await saved.resume(owner);
  assert.ok(back);
  assert.deepEqual(back.request, p.request);
  assert.equal(back.code, p.code);
  assert.equal(back.slot, p.slot);
  assert.equal(back.openSlot, p.openSlot);
  assert.equal(back.openSalt, p.openSalt);
  assert.deepEqual(back.secret, p.secret);
  assert.equal(await pendingAdd(store).resume('0x' + '1'.repeat(40)), null, 'another account never resumes it');
  assert.equal(store.raw(), null, 'and it is cleared');
  await saved.save(p);
  assert.equal(await saved.resume(owner, Date.now() + ADD_LIFETIME + 1), null, 'an expired request is dropped');
}

// 4. the joined keys in secure storage
{
  const stores = new Map<string, ReturnType<typeof memoryStore>>();
  const keys = joinedKeysIn((o) => {
    if (!stores.has(o)) stores.set(o, memoryStore());
    return stores.get(o)!;
  });
  assert.equal(await keys.get(owner), null);
  await keys.set(owner, { source: 'wallet', keys: backupKeys });
  const back = await keys.get(owner);
  assert.deepEqual(back, { source: 'wallet', keys: { id: backupKeys.id, write: backupKeys.write, key: backupKeys.key } });
  await stores.get(owner)!.set(new TextEncoder().encode('{"v":1,"source":"passkey","id":"x"}'));
  await assert.rejects(keys.get(owner), /Add this phone again/);
}

console.log('add-phone (phone) self-test: ok');
