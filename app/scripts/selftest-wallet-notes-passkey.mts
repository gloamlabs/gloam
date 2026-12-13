/**
 * Self-test: wallet notes, passkey only (NEXT_PUBLIC_WALLET_NOTES=passkey, or
 * "1", "true", "on", "yes"; lib/walletNotesFlag, lib/walletNotes).
 *
 * Runs the app's own storage, account, passkey and note code with an in-memory
 * browser and a stand-in authenticator that answers WebAuthn's PRF extension
 * (one fixed secret per passkey, as a real one has). Covers:
 *  - the flag's values: off, passkey only, and "wallet" (the signature offered too)
 *  - passkey only: the wallet's signature is refused and never asked for, and
 *    nothing is stored
 *  - made with a passkey: the root is sealed at rest, the Gloam address becomes
 *    the passkey's (the old one still opens), new notes are derived from it
 *  - a reload keeps it with no passkey prompt, and the bind is announced (the
 *    card reads its status when the wallet reconnects, before the bind)
 *  - another device with the same passkey gets the same keys, rebuilds the
 *    balance from a simulated chain and opens payments to the address; a
 *    different passkey is refused where one is stored, and finds nothing on a
 *    fresh device
 *  - a root made earlier from a wallet signature (flag "wallet") is not used in
 *    passkey only, and turning on with a passkey replaces it
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-wallet-notes-passkey.mts
 */
import assert from "node:assert/strict";
import { createHmac, createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { countEvents, localStorage, resetBrowser } from "./browser-shim.mjs";
import { encodeAbiParameters, encodeEventTopics, parseAbi, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.NEXT_PUBLIC_WALLET_NOTES;
delete process.env.NEXT_PUBLIC_PQ_ADDRESSES;
process.env.NEXT_PUBLIC_BNB_ENABLED = "1";
process.env.NEXT_PUBLIC_BNB_POOL = "0x89d3042390204f57b8b4F8949D3c2203E4002164";
process.env.NEXT_PUBLIC_BNB_DEPLOY_BLOCK = "134300000";
process.env.NEXT_PUBLIC_BNB_LIVE_SINCE = "19 November 2026";

const win = globalThis.window as unknown as Record<string, unknown>;
win.setTimeout = setTimeout;
win.clearTimeout = clearTimeout;
globalThis.fetch = (async (url: string | URL) => {
  throw new Error(`selftest-wallet-notes-passkey: no network calls allowed (${String(url)})`);
}) as typeof fetch;

/* ------------------------------------------------------------ a stand-in authenticator */

/** Passkeys on the person's synced account: credential id (hex) to the secret its PRF keys from. */
const passkeys = new Map<string, Buffer>();
/** The passkey the person picks when asked for "the one you made before". */
let picks: string | null = null;
const seen = { create: 0, get: 0, rpIds: new Set<string>(), salts: new Set<string>() };
const hex = (b: ArrayBuffer | Uint8Array) => Buffer.from(b instanceof ArrayBuffer ? new Uint8Array(b) : b).toString("hex");
const prfOf = (id: string, salt: Uint8Array) => createHmac("sha256", passkeys.get(id)!).update(salt).digest();
const arrayBuf = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

type PkOptions = { publicKey: { rp?: { id: string }; rpId?: string; allowCredentials?: { id: ArrayBuffer }[]; extensions: { prf: { eval: { first: Uint8Array } } } } };
const credentials = {
  async create({ publicKey }: PkOptions) {
    seen.create++;
    seen.rpIds.add(publicKey.rp!.id);
    seen.salts.add(hex(publicKey.extensions.prf.eval.first));
    const id = randomBytes(16);
    passkeys.set(id.toString("hex"), randomBytes(32));
    picks = id.toString("hex");
    // like many authenticators: PRF is enabled at creation, its output only comes on sign-in
    return { rawId: arrayBuf(id), getClientExtensionResults: () => ({ prf: { enabled: true } }) };
  },
  async get({ publicKey }: PkOptions) {
    seen.get++;
    seen.rpIds.add(publicKey.rpId!);
    const salt = publicKey.extensions.prf.eval.first;
    seen.salts.add(hex(salt));
    const id = publicKey.allowCredentials?.[0] ? hex(publicKey.allowCredentials[0].id) : picks;
    if (!id || !passkeys.has(id)) throw new DOMException("No passkey", "NotAllowedError");
    return { rawId: arrayBuf(Buffer.from(id, "hex")), getClientExtensionResults: () => ({ prf: { results: { first: arrayBuf(prfOf(id, salt)) } } }) };
  },
};
win.PublicKeyCredential = function PublicKeyCredential() {};
Object.defineProperty(globalThis.navigator, "credentials", { value: credentials, configurable: true });

const WALLET_NOTES_SALT = createHash("sha256").update("gloam/wallet-notes/prf/v1").digest();

/* ------------------------------------------------------------ the app */

// The SDK as the app's own modules load it (one instance: the note secret source is module state).
const sdk = createRequire(import.meta.url)("@gloamtrade/sdk") as typeof import("@gloamtrade/sdk");
const flags = await import("../src/lib/walletNotesFlag");
const slot = await import("../src/lib/accountSlot");
const scope = await import("../src/lib/accountScope");
const vault = await import("../src/lib/noteVault");
const shield = await import("../src/lib/shield");
const nets = await import("../src/lib/networks");
const receive = await import("../src/lib/receiveTag");
const wn = await import("../src/lib/walletNotes");
scope.setPageReload(() => undefined);

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}
async function rejectsWith(p: Promise<unknown>, code: string, msg: string) {
  await assert.rejects(p, (e: unknown) => (e as { code?: string }).code === code, msg);
}

const BNB = nets.getNetwork("bnb-mainnet");
assert.ok(BNB.pool && BNB.payMemo, "BNB Chain is on for this test, with its memo board");
const POOL = BNB.pool as Address;
const USDC = "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d" as Address;
// Published test key: never funded.
const ME = privateKeyToAccount("0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318");
let signatures = 0;
const signer = () => ({
  address: ME.address,
  sign: (message: string) => {
    signatures++;
    return ME.signMessage({ message });
  },
});

async function newPage() {
  await vault.notesSettled();
  await slot.unbindSlot();
  await scope.signInAs(null);
}
async function signIn(address: Address) {
  await scope.signInAs(address);
  await vault.unlockNoteVault();
  // lib/accountScope starts wallet notes after the bind without waiting: let it finish
  await new Promise((r) => setTimeout(r, 20));
}
const flag = (v: string | null) => {
  if (v === null) delete process.env.NEXT_PUBLIC_WALLET_NOTES;
  else process.env.NEXT_PUBLIC_WALLET_NOTES = v;
};
const walletNotesKeys = () => {
  const out: string[] = [];
  for (let i = 0; i < localStorage.length; i++) if (localStorage.key(i)!.startsWith("gloam.walletnotes")) out.push(localStorage.key(i)!);
  return out;
};
const keysFor = async (id: string) => (await sdk.passkeyWalletNotes({ account: ME.address.toLowerCase(), prf: prfOf(id, WALLET_NOTES_SALT) })).keys;

/* ------------------------------------------------------------ a small chain: deposits only */

const POOL_ABI = parseAbi(["event Shielded(bytes32 indexed commitment, address indexed asset, uint256 amount, uint256 leafIndex, address indexed from)"]);
type RawLog = { address: Address; topics: Hex[]; data: Hex; blockNumber: bigint; transactionHash: Hex; logIndex: number; removed: false };
const chain = { pool: [] as RawLog[], leaves: 0, block: 134_500_000n };
async function shieldOnChain(from: Address, secret: bigint, amount: bigint) {
  const commitment = sdk.fieldToHex(await sdk.noteCommitmentPoseidon(secret, amount, USDC)) as Hex;
  const tx = toHex(++chain.block, { size: 32 });
  const topics = encodeEventTopics({ abi: POOL_ABI, eventName: "Shielded", args: { commitment, asset: USDC, from } }) as Hex[];
  const data = encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [amount, BigInt(chain.leaves++)]);
  chain.pool.push({ address: POOL, topics, data, blockNumber: chain.block, transactionHash: tx, logIndex: 0, removed: false });
  return commitment;
}
/** A read-only client over the chain above: the calls readWalletScanEvents makes. */
const client = {
  chain: { id: 56 },
  async getBlockNumber() {
    return chain.block;
  },
  async getLogs(args: { event?: unknown; fromBlock: bigint; toBlock: bigint }) {
    if (args.event) return []; // the memo board: no payments here
    return chain.pool.filter((l) => l.blockNumber >= args.fromBlock && l.blockNumber <= args.toBlock);
  },
} as unknown as Parameters<typeof wn.rebuildFromChain>[0];

/* ------------------------------------------------------------ the flag */

await test("the flag's values: off, passkey only, or the wallet's signature too", () => {
  for (const v of [undefined, "", "0", "off", "false", "no", "maybe", "wallets"]) assert.equal(flags.walletNotesModeFrom(v), "off", `${v} is off`);
  for (const v of ["passkey", "PASSKEY", " passkey ", "1", "true", "On", "yes"]) assert.equal(flags.walletNotesModeFrom(v), "passkey", `${v} is passkey only`);
  for (const v of ["wallet", "Wallet"]) assert.equal(flags.walletNotesModeFrom(v), "wallet");
  flag("1");
  assert.ok(flags.walletNotesOn() && !flags.walletNotesSignatureOn(), '"1" is passkey only');
  flag("wallet");
  assert.ok(flags.walletNotesOn() && flags.walletNotesSignatureOn());
  flag(null);
  assert.ok(!flags.walletNotesOn() && !flags.walletNotesSignatureOn());
});

/* ------------------------------------------------------------ passkey only */

await test("passkey only: the wallet's signature is refused and never asked for, nothing stored", async () => {
  flag("passkey");
  await signIn(ME.address);
  await rejectsWith(wn.turnOnWithWallet(signer()), "unsupported", "no wallet root");
  await rejectsWith(wn.reopenWithWallet(signer(), "0x00000000000000000000000000000000"), "unsupported", "no wallet reopen");
  assert.equal(signatures, 0, "the wallet was never asked to sign");
  assert.deepEqual(await wn.walletNotesStatus(), { on: false });
  assert.deepEqual(walletNotesKeys(), []);
  assert.equal(sdk.noteSecretSource(), null);
  assert.equal(await wn.walletDepositSecret(BNB), undefined, "new notes stay random until a passkey is made");
});

let first = "";
let keys: Awaited<ReturnType<typeof keysFor>>;
let randomTag = "";
let oldTicket = "";

await test("made with a passkey: sealed, the Gloam address is the passkey's, the old one opens, notes derive", async () => {
  randomTag = (await receive.getOrCreateReceiveIdentity()).tag;
  oldTicket = await receive.encryptTicketForTag("gloam1.to-old-address", randomTag);
  await wn.turnOnWithPasskey("create");
  first = picks!;
  keys = await keysFor(first);
  assert.deepEqual([...seen.rpIds], ["gloam.trade"], "the passkey is for gloam.trade");
  assert.deepEqual([...seen.salts], [WALLET_NOTES_SALT.toString("hex")], "with the wallet-notes PRF input, not the backup's");
  const st = await wn.walletNotesStatus();
  assert.ok(st.on && st.kind === "passkey" && st.check === keys.check, "on, with a passkey");
  const stored = localStorage.getItem(walletNotesKeys()[0]!)!;
  assert.ok(vault.isSealedValue(stored), "sealed");
  assert.ok(!stored.includes(keys.check.slice(2)) && !/root|deposits|passkey/.test(stored), "nothing readable at rest");
  const tag = (await receive.getOrCreateReceiveIdentity()).tag;
  assert.equal(tag, (await keys.receiveKey(0)).classicTag, "the passkey's Gloam address");
  assert.notEqual(tag, randomTag, "the address changed once");
  assert.equal(await receive.decryptTicketWithLocalTag(oldTicket), "gloam1.to-old-address", "the old address still opens");
  assert.notEqual(sdk.noteSecretSource(), null, "the source is installed");
  assert.equal(await wn.walletDepositSecret(BNB), await keys.depositSecret(56, POOL, 0), "a deposit's secret is derived");
  assert.equal(signatures, 0, "no wallet signature");
});

await test("a reload keeps it, with no passkey prompt, and the bind is announced", async () => {
  const prompts = seen.create + seen.get;
  const events = countEvents(wn.WALLET_NOTES_EVENT);
  await newPage();
  // Settings reads the status as soon as the wallet reconnects, before the account is bound
  assert.deepEqual(await wn.walletNotesStatus(), { on: false }, "before the bind there is nothing to read");
  const announced = events();
  await signIn(ME.address);
  assert.ok(events() > announced, "the bind is announced, so the card reads its status again");
  const st = await wn.walletNotesStatus();
  assert.ok(st.on && st.kind === "passkey" && st.check === keys.check);
  assert.equal((await receive.getOrCreateReceiveIdentity()).tag, (await keys.receiveKey(0)).classicTag, "the same address");
  assert.equal(await wn.walletDepositSecret(BNB), await keys.depositSecret(56, POOL, 1), "the deposit index carries on");
  assert.equal(seen.create + seen.get, prompts, "the root is sealed on the device: no prompt per session");
});

await test("another device with the same passkey gets the same keys and rebuilds the balance", async () => {
  await shieldOnChain(ME.address, await keys.depositSecret(56, POOL, 0), 50_000000n);
  await shieldOnChain(privateKeyToAccount(sdk.fieldToHex(7n) as Hex).address, await sdk.randomSecretField(), 9_000000n);
  await shieldOnChain(ME.address, await keys.depositSecret(56, POOL, 1), 20_000000n);
  const toMe = await receive.encryptTicketForTag("gloam1.paid-to-passkey-address", (await keys.receiveKey(0)).classicTag);
  resetBrowser();
  await newPage();
  await signIn(ME.address);
  assert.deepEqual(await wn.walletNotesStatus(), { on: false }, "nothing on this device yet");
  assert.deepEqual(shield.loadWalletNotes(ME.address, BNB), []);
  picks = first; // the person picks the passkey that synced here
  await wn.turnOnWithPasskey("use");
  const st = await wn.walletNotesStatus();
  assert.ok(st.on && st.check === keys.check, "the same root");
  assert.equal((await receive.getOrCreateReceiveIdentity()).tag, (await keys.receiveKey(0)).classicTag, "the same Gloam address");
  assert.equal(await receive.decryptTicketWithLocalTag(toMe), "gloam1.paid-to-passkey-address", "a payment to it opens here");
  const r = await wn.rebuildFromChain(client, BNB);
  const notes = shield.loadWalletNotes(ME.address, BNB);
  assert.equal(r.added, 2);
  assert.equal(notes.reduce((s, n) => s + BigInt(n.amountWei), 0n), 70_000000n, "50 + 20, and not the stranger's 9");
  assert.equal(await wn.walletDepositSecret(BNB), await keys.depositSecret(56, POOL, 2), "past the indices the chain shows");
  assert.equal(signatures, 0, "no wallet signature");
});

await test("a different passkey: refused where one is stored, finds nothing on a fresh device", async () => {
  const other = randomBytes(16).toString("hex");
  passkeys.set(other, randomBytes(32));
  picks = other;
  await rejectsWith(wn.turnOnWithPasskey("use"), "mismatch", "another passkey than the stored one");
  assert.equal((await wn.walletNoteKeysNow())?.check, keys.check, "the stored root is untouched");
  resetBrowser();
  await newPage();
  await signIn(ME.address);
  await wn.turnOnWithPasskey("use");
  assert.equal((await wn.rebuildFromChain(client, BNB)).added, 0, "another root's notes are not this one's");
});

await test("a root made before from the wallet's signature is not used in passkey only", async () => {
  resetBrowser();
  flag("wallet");
  await newPage();
  await signIn(ME.address);
  await wn.turnOnWithWallet(signer());
  const walletCheck = (await sdk.setUpWalletNotes(signer())).keys.check;
  const before = await wn.walletNotesStatus();
  assert.ok(before.on && before.kind === "wallet" && before.check === walletCheck);
  flag("passkey");
  await newPage();
  await signIn(ME.address);
  assert.deepEqual(await wn.walletNotesStatus(), { on: false }, "not on");
  assert.equal(await wn.walletNoteKeysNow(), null, "its keys are not used");
  assert.equal(sdk.noteSecretSource(), null, "no source from it");
  assert.equal(await wn.walletDepositSecret(BNB), undefined);
  picks = first;
  await wn.turnOnWithPasskey("use");
  const after = await wn.walletNotesStatus();
  assert.ok(after.on && after.kind === "passkey" && after.check === keys.check, "a passkey replaces it");
});

console.log(`selftest-wallet-notes-passkey: ${passed} passed`);
process.exit(0);
