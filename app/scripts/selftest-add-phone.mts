/**
 * Adding a phone (lib/addPhoneProtocol, api/phone-add): both devices derive one
 * slot from the same wallet, the code catches typos and binds the key, the
 * mailbox holds one envelope, and only the phone with the right code opens it.
 *
 * PHONE_MODULE=/abs/path/mobile/src/lib/addPhoneProtocol.ts runs the phone's
 * copy on the phone's side, and checks the two files are the same.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import * as web from "../src/lib/addPhoneProtocol";

process.env.GLOAM_PARTNERS_STORE = "memory";
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
const { POST } = await import("../src/app/api/phone-add/route");
const phone: typeof web = process.env.PHONE_MODULE ? await import(pathToFileURL(process.env.PHONE_MODULE).href) : web;
if (process.env.PHONE_MODULE) {
  const mine = readFileSync(fileURLToPath(new URL("../src/lib/addPhoneProtocol.ts", import.meta.url)), "utf8");
  assert.equal(readFileSync(process.env.PHONE_MODULE, "utf8"), mine, "the phone's protocol file differs from the web's");
}

let ip = 0;
async function call(body: object, sameIp = true) {
  const res = await POST(
    new Request("http://localhost/api/phone-add", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": sameIp ? "10.0.0.1" : `10.0.1.${++ip}` },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, body: (await res.json()) as { envelope?: web.AddEnvelope } };
}

const wallet = privateKeyToAccount(generatePrivateKey());
const owner = wallet.address.toLowerCase();
const at = Date.now();

// the phone starts
const device = randomBytes(32);
const request: web.AddRequest = { at, pub: phone.publicPart(device), owner };
const code = phone.newCode(randomBytes(8));
assert.ok(phone.codeLooksRight(code));
const part = phone.addLinkPart(request);
assert.deepEqual(web.parseAddLink(part, at), request);
assert.equal(web.parseAddLink(part, at + web.ADD_LIFETIME), null, "an old link is refused");
assert.equal(web.parseAddLink(part + "0", at), null);
assert.match(web.addMessage(request), /can spend it/);

// every single mistyped digit is caught
for (let i = 0; i < 8; i++) {
  for (let d = 0; d <= 9; d++) {
    if (String(d) === code[i]) continue;
    assert.equal(web.codeLooksRight(code.slice(0, i) + d + code.slice(i + 1)), false, `typo at ${i}`);
  }
}

// both sign the same message with the same wallet: the same slot
async function channel(mod: typeof web) {
  const sig = await wallet.signMessage({ message: mod.addMessage(request) });
  return { sig, ...mod.addChannel(request, sig.slice(2, 66), sig.slice(66, 130)) };
}
const fromPhone = await channel(phone);
const fromWeb = await channel(web);
assert.deepEqual({ slot: fromPhone.slot, salt: fromPhone.salt }, { slot: fromWeb.slot, salt: fromWeb.salt });
// the other s of the same signature gives the same slot
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const otherS = (N - BigInt("0x" + fromWeb.sig.slice(66, 130))).toString(16).padStart(64, "0");
assert.equal(web.addChannel(request, fromWeb.sig.slice(2, 66), otherS).slot, fromWeb.slot);
// another wallet signing the same request lands somewhere else
const stranger = privateKeyToAccount(generatePrivateKey());
const theirs = await stranger.signMessage({ message: web.addMessage(request) });
assert.notEqual(web.addChannel(request, theirs.slice(2, 66), theirs.slice(66, 130)).slot, fromWeb.slot);

// the browser seals the backup keys
const { slot, salt } = fromWeb;
const browser = randomBytes(32);
const browserPub = web.publicPart(browser);
const handoff: web.Handoff = {
  v: 1,
  owner,
  source: "passkey",
  id: randomBytes(32).toString("hex"),
  write: randomBytes(32).toString("hex"),
  key: randomBytes(32).toString("base64"),
  receive: "gloamr1.MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEexampleexampleexampleexample",
  at: Date.now(),
};
const envelope = web.sealHandoff(web.addKey(browser, request.pub, salt, code), browserPub, handoff, randomBytes(12));
assert.equal(envelope.blob.includes(handoff.write), false);

// the mailbox: one envelope per slot, read with the slot, gone when done
assert.equal((await call({ op: "read", slot })).status, 404);
assert.equal((await call({ op: "put", slot: "x".repeat(64), envelope })).status, 400);
assert.equal((await call({ op: "put", slot, envelope: { ...envelope, at: Date.now() - web.ADD_LIFETIME - 1 } })).status, 400);
assert.equal((await call({ op: "put", slot, envelope })).status, 200);
assert.equal((await call({ op: "put", slot, envelope })).status, 409, "a second envelope is refused");
const got = await call({ op: "read", slot });
assert.equal(got.status, 200);
assert.deepEqual(got.body.envelope, envelope);

// the phone opens it with its own key and the code
const opened = phone.openHandoff(phone.addKey(device, envelope.pub, salt, code), owner, got.body.envelope!);
assert.deepEqual(opened, handoff);
// a wrong code, another wallet or a changed envelope never opens
const wrong = code.slice(0, 7) === "0000000" ? "11111117" : phone.newCode(randomBytes(8));
if (wrong !== code) assert.throws(() => phone.openHandoff(phone.addKey(device, envelope.pub, salt, wrong), owner, envelope));
assert.throws(() => phone.openHandoff(phone.addKey(device, envelope.pub, salt, code), stranger.address.toLowerCase(), envelope));
assert.throws(() => phone.openHandoff(phone.addKey(device, envelope.pub, salt, code), owner, { ...envelope, at: envelope.at + 1 }));

// someone who can rebuild the slot (the signature's maker) but has no code can't forge one
const forger = randomBytes(32);
const forged = web.sealHandoff(web.addKey(forger, request.pub, salt, phone.newCode(randomBytes(8))), web.publicPart(forger), { ...handoff, id: "f".repeat(64) }, randomBytes(12));
assert.throws(() => phone.openHandoff(phone.addKey(device, forged.pub, salt, code), owner, forged));

assert.equal((await call({ op: "done", slot })).status, 200);
assert.equal((await call({ op: "read", slot })).status, 404);
assert.equal((await call({ op: "nope", slot })).status, 400);

// the phone turning an envelope down: the browser reads 410, never "added"
const other = "ab".repeat(32);
assert.equal((await call({ op: "refuse", slot: other })).status, 404, "nothing to turn down, nothing written");
assert.equal((await call({ op: "read", slot: other })).status, 404);
assert.equal((await call({ op: "put", slot: other, envelope })).status, 200);
assert.equal((await call({ op: "refuse", slot: other })).status, 200);
assert.equal((await call({ op: "read", slot: other })).status, 410);
assert.equal((await call({ op: "put", slot: other, envelope })).status, 409, "a turned-down slot takes no second envelope");

// a browser signed in to another wallet: the link's second slot, no signature
const secretOpen = randomBytes(32).toString("hex");
const asked: web.AddRequest = { ...request, open: secretOpen };
const longPart = phone.addLinkPart(asked);
assert.deepEqual(web.parseAddLink(longPart, at), asked, "the long link carries the open secret");
assert.deepEqual(web.parseAddLink(part, at), request, "a short link still reads, with no open secret");
const fromPhoneOpen = phone.openChannel(asked);
const fromWebOpen = web.openChannel(asked);
assert.deepEqual(fromPhoneOpen, fromWebOpen, "both sides reach the same second slot");
assert.notEqual(fromWebOpen.slot, slot, "the second slot is not the signed one");
assert.notEqual(fromWebOpen.salt, salt);
assert.notDeepEqual(web.openChannel({ ...asked, open: randomBytes(32).toString("hex") }), fromWebOpen, "another secret, another slot");
assert.throws(() => web.openChannel(request), "no secret, no second slot");
const viaOther: web.Handoff = { ...handoff, from: "0x" + "c".repeat(40), at: Date.now() };
const otherBrowser = randomBytes(32);
const openEnvelope = web.sealHandoff(web.addKey(otherBrowser, asked.pub, fromWebOpen.salt, code), web.publicPart(otherBrowser), viaOther, randomBytes(12));
const openedOther = phone.openHandoff(phone.addKey(device, openEnvelope.pub, fromPhoneOpen.salt, code), owner, openEnvelope);
assert.equal(openedOther.from, viaOther.from, "the phone sees which wallet sent it");
// the open slot's salt never opens what was sealed for the signed one, and the other way round
assert.throws(() => phone.openHandoff(phone.addKey(device, envelope.pub, fromPhoneOpen.salt, code), owner, envelope));
assert.throws(() => phone.openHandoff(phone.addKey(device, openEnvelope.pub, salt, code), owner, openEnvelope));
// holding the link without the code is not enough
const linkHolder = randomBytes(32);
const guessed = web.sealHandoff(web.addKey(linkHolder, asked.pub, fromWebOpen.salt, phone.newCode(randomBytes(8))), web.publicPart(linkHolder), viaOther, randomBytes(12));
assert.throws(() => phone.openHandoff(phone.addKey(device, guessed.pub, fromPhoneOpen.salt, code), owner, guessed));
// Solana and Starknet senders read; anything else is refused
for (const from of ["7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV", "0x" + "1".repeat(64)]) {
  const e = web.sealHandoff(web.addKey(otherBrowser, asked.pub, fromWebOpen.salt, code), web.publicPart(otherBrowser), { ...viaOther, from }, randomBytes(12));
  assert.equal(phone.openHandoff(phone.addKey(device, e.pub, fromPhoneOpen.salt, code), owner, e).from, from);
}
const badFrom = web.sealHandoff(web.addKey(otherBrowser, asked.pub, fromWebOpen.salt, code), web.publicPart(otherBrowser), { ...viaOther, from: "<script>" }, randomBytes(12));
assert.throws(() => phone.openHandoff(phone.addKey(device, badFrom.pub, fromPhoneOpen.salt, code), owner, badFrom));

// the Solana and Starknet private accounts ride along as seeds, and only well-formed ones open
const seedHex = () => randomBytes(32).toString("hex");
const withChains: web.Handoff = { ...handoff, at: Date.now(), chains: [{ chain: "solana", seed: seedHex() }, { chain: "starknet", seed: seedHex() }] };
const chainEnvelope = web.sealHandoff(web.addKey(browser, request.pub, salt, code), browserPub, withChains, randomBytes(12));
assert.deepEqual(phone.openHandoff(phone.addKey(device, chainEnvelope.pub, salt, code), owner, chainEnvelope).chains, withChains.chains);
const sealWith = (chains: unknown) =>
  web.sealHandoff(web.addKey(browser, request.pub, salt, code), browserPub, { ...handoff, at: Date.now(), chains } as web.Handoff, randomBytes(12));
const one = seedHex();
for (const bad of [
  "nope",
  [{ chain: "ethereum", seed: seedHex() }],
  [{ chain: "solana", seed: "zz".repeat(32) }],
  [{ chain: "solana", seed: one.toUpperCase() }],
  [{ chain: "solana", seed: one.slice(2) }],
  [{ chain: "solana", seed: one, index: 0 }],
  [{ chain: "solana", seed: one }, { chain: "starknet", seed: one }],
  Array.from({ length: web.MAX_CHAIN_SEEDS + 1 }, () => ({ chain: "solana", seed: seedHex() })),
]) {
  const e = sealWith(bad);
  assert.throws(() => phone.openHandoff(phone.addKey(device, e.pub, salt, code), owner, e), `refused: ${JSON.stringify(bad).slice(0, 60)}`);
}
// an empty list opens (nothing kept in that browser)
const none = sealWith([]);
assert.deepEqual(phone.openHandoff(phone.addKey(device, none.pub, salt, code), owner, none).chains, []);

// what the browser sends: only kept mainnet accounts of the signed-in wallets (lib/addPhoneChains)
{
  const { chainSeedsToSend, chainsToBring } = await import("../src/lib/addPhoneChains");
  const solKeep = await import("../src/lib/solanaRings/keep");
  const snKeep = await import("../src/lib/starknetPrivacy/keep");
  const memDb = () => {
    const m = new Map<string, unknown>();
    return { get: async (k: string) => m.get(k), put: async (k: string, v: unknown) => void m.set(k, v), del: async (k: string) => void m.delete(k) };
  };
  const memStorage = (init: Record<string, string>) => {
    const m = new Map(Object.entries(init));
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      key: (i: number) => [...m.keys()][i] ?? null,
      get length() {
        return m.size;
      },
    };
  };
  const solAddr = "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV";
  const solSeed = randomBytes(32);
  const snSeed = randomBytes(32);
  const solDb = memDb();
  const snDb = memDb();
  await solKeep.keepAccount(solDb, { network: "mainnet", owner: solAddr, index: 1, seed: new Uint8Array(solSeed) });
  await snKeep.keepStarknetAccount(snDb, { network: "mainnet", owner, index: 0, seed: new Uint8Array(snSeed) });
  const storage = memStorage({
    [solKeep.WALLET_KEY]: JSON.stringify({ name: "Gloam account", address: solAddr }),
    "gloam:solana-opened:v1": JSON.stringify({ mainnet: { [solAddr]: 1 } }),
  });
  const sources = (over: Partial<{ solNet: "mainnet" | "devnet"; snNet: "mainnet" | "sepolia" }> = {}) => ({
    solana: { db: solDb, storage, network: over.solNet ?? "mainnet" },
    starknet: { db: snDb, network: over.snNet ?? "mainnet" },
  });
  const sent = await chainSeedsToSend({ evm: wallet.address }, sources());
  assert.deepEqual(sent, [
    { chain: "starknet", seed: snSeed.toString("hex") },
    { chain: "solana", seed: solSeed.toString("hex") },
  ]);
  assert.deepEqual(await chainSeedsToSend({ evm: stranger.address }, sources()), [{ chain: "solana", seed: solSeed.toString("hex") }], "another EVM wallet's Starknet account stays");
  assert.deepEqual(await chainSeedsToSend({ evm: null }, sources({ solNet: "devnet", snNet: "sepolia" })), [], "test networks never ride to the phone");
  assert.deepEqual(await chainSeedsToSend({ evm: wallet.address }, { solana: { db: null, storage: null, network: "mainnet" }, starknet: { db: null, network: "mainnet" } }), []);
  // the Gloam account's Solana account rides along even when another Solana wallet was connected since
  const gloamSol = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  const gloamSeed = randomBytes(32);
  await solKeep.keepAccount(solDb, { network: "mainnet", owner: gloamSol, index: 0, seed: new Uint8Array(gloamSeed) });
  const both = await chainSeedsToSend({ evm: wallet.address, solana: gloamSol }, sources());
  assert.deepEqual(both.map((c) => c.chain), ["starknet", "solana", "solana"]);
  assert.equal(both[2].seed, gloamSeed.toString("hex"));
  assert.deepEqual(await chainSeedsToSend({ evm: null, solana: solAddr }, sources()), [{ chain: "solana", seed: solSeed.toString("hex") }], "the same wallet twice goes once");
  // said before the code: what goes, and a Solana account opened here before that isn't open now
  assert.deepEqual(await chainsToBring({ evm: wallet.address }, sources()), { going: ["starknet", "solana"], solanaClosed: false });
  await solKeep.forgetAccount(solDb, { network: "mainnet", owner: solAddr, index: 1 });
  assert.deepEqual(await chainsToBring({ evm: wallet.address }, sources()), { going: ["starknet"], solanaClosed: true });
  assert.deepEqual(await chainsToBring({ evm: null }, { solana: { db: solDb, storage: memStorage({}), network: "mainnet" }, starknet: { db: null, network: "mainnet" } }), { going: [], solanaClosed: false }, "never opened here: nothing to say");
  // what it sends opens on the phone
  const fromBrowser = sealWith(sent);
  assert.deepEqual(phone.openHandoff(phone.addKey(device, fromBrowser.pub, salt, code), owner, fromBrowser).chains, sent);
}

console.log("add-phone self-test: ok");
