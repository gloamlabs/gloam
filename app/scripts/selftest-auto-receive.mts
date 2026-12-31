/**
 * Self-test: a payment to your Gloam address lands in your private balance on
 * its own (lib/autoReceive), with nothing tapped.
 *
 * HeisRae's report, 23 Nov 2026: a payroll to two Gloam addresses on Ethereum
 * said paid, but both accounts showed zero. The payments were in the vault and
 * their codes on the memo board; the app only looked for them when Receive was
 * opened on that network, and then waited for a Claim tap.
 *
 * Here, against a fake chain:
 *  - a payment encrypted to this account's address is saved to the balance as
 *    a claimed payment (so the relay secures it next), and the page is told
 *  - one for another address, one whose code doesn't match the commitment it
 *    names, one not in the vault and one already spent are all left alone;
 *    the spent one, posted since the last read, is said to be moved back
 *  - a first read, or one from the board's start, says nothing of what it
 *    finds spent (history, most of it secured long ago)
 *  - a second pass is paced, never saves the same payment twice, and reads on
 *    from where the last one stopped
 *  - the parts of a payment sent from several of the payer's balances land
 *    as one payment, their amounts added up (lib/multiNotePay)
 *  - the same payment code paid in on two networks is two payments, each
 *    counted, secured and said on its own
 *  - signed out, nothing is read or saved
 *  - whether a payment is in the vault, and spent, is looked up in the vault's
 *    logs here (lib/vaultState): no read to the chain names one note
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-auto-receive.mts
 */
import assert from "node:assert/strict";
import { localStorage } from "./browser-shim.mjs";
import { encodeAbiParameters, encodeEventTopics, getAddress, type Address, type Hex, type Log } from "viem";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
const win = globalThis.window as unknown as Record<string, unknown>;
win.setTimeout = setTimeout;
win.clearTimeout = clearTimeout;
globalThis.fetch = (async (url: string | URL) => {
  throw new Error(`selftest-auto-receive: no network calls allowed (${String(url)})`);
}) as typeof fetch;

localStorage.setItem("gloam.network", "ethereum-mainnet");

const slot = await import("../src/lib/accountSlot");
const scope = await import("../src/lib/accountScope");
// on in every browser (document exists there); the shim has none, so it is turned on here
slot.enforceAccountScope(true);
// a sign-out reloads the page in a browser; here the next "page" just carries on
scope.setPageReload(() => {});
const vault = await import("../src/lib/noteVault");
const receive = await import("../src/lib/receiveTag");
const pkg = await import("../src/lib/notePackage");
const poseidon = await import("../src/lib/poseidon");
const notePos = await import("../src/lib/notePoseidon");
const memo = await import("../src/lib/payMemo");
const nets = await import("../src/lib/networks");
const auto = await import("../src/lib/autoReceive");
const sweep = await import("../src/lib/claimSweep");
const shield = await import("../src/lib/shield");
const vaultHistory = await import("../src/lib/vaultHistory");

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const ME = getAddress("0x1111111111111111111111111111111111111111");
const POOL = getAddress("0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194");
const BOARD = getAddress("0x8699D015087dE6D25d55d5ceB63b34b9d773f135");
const ETH = "0x0000000000000000000000000000000000000000" as Address;
const NET = {
  ...nets.getNetwork("ethereum-mainnet"),
  pool: POOL,
  deployBlock: 100n,
  payMemo: { address: BOARD, deployBlock: 100n, emitsPoster: false },
};

const memoEvent = memo.payMemoAbi.find((x) => x.type === "event")!;
const memoEventNoPoster = {
  type: "event",
  name: "PaymentMemo",
  inputs: [
    { name: "paymentCommitment", type: "bytes32", indexed: true },
    { name: "memo", type: "bytes", indexed: false },
  ],
} as const;
void memoEvent;

/** A chain: logs on the board, which commitments the vault holds and which are spent. */
const chain = { head: 1000n, logs: [] as (Log & { blockNumber: bigint })[], inVault: new Set<string>(), spent: new Set<string>(), reads: [] as [bigint, bigint][] };
/** Reads that named one note (a nullifier or a commitment): none may reach the chain. */
const noteReads: string[] = [];
const word = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
/**
 * The vault's logs as the chain gives them: a Shielded for each note it holds and a
 * Transferred for each spend. Every read of the vault gets all of them, set in the
 * read's first block, so a pass's few blocks read again also see what changed since.
 */
function vaultLogs(fromBlock: bigint): Log[] {
  const at = (i: number, k: string) => ({
    address: POOL,
    blockNumber: fromBlock,
    blockHash: `0x${"cd".repeat(32)}`,
    transactionHash: word(10_000 + i),
    transactionIndex: 0,
    logIndex: i,
    removed: false,
    k,
  });
  const out: Log[] = [];
  let i = 0;
  for (const c of chain.inVault) {
    const topics = encodeEventTopics({ abi: vaultHistory.POOL_HISTORY_ABI, eventName: "Shielded", args: { commitment: c as Hex, asset: ETH, from: ME } });
    const data = encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [1n, BigInt(i)]);
    out.push({ ...at(i++, "s"), topics, data } as never);
  }
  for (const n of chain.spent) {
    const topics = encodeEventTopics({ abi: vaultHistory.POOL_HISTORY_ABI, eventName: "Transferred", args: { nullifier: n as Hex } });
    const data = encodeAbiParameters([{ type: "bytes32[2]" }], [[word(20_000 + i), word(30_000 + i)]]);
    out.push({ ...at(i++, "t"), topics, data } as never);
  }
  return out;
}
const client = {
  getBlockNumber: async () => chain.head,
  getLogs: async (a: { address: Address; fromBlock: bigint; toBlock: bigint }) => {
    if (a.address.toLowerCase() === POOL.toLowerCase()) return vaultLogs(a.fromBlock);
    if (a.address.toLowerCase() !== BOARD.toLowerCase()) return [];
    chain.reads.push([a.fromBlock, a.toBlock]);
    return chain.logs.filter((l) => l.blockNumber >= a.fromBlock && l.blockNumber <= a.toBlock);
  },
  readContract: async (a: { functionName: string; args: [Hex] }) => {
    if (["isSpent", "spent", "commitmentSeen"].includes(a.functionName)) noteReads.push(`${a.functionName}(${a.args[0]})`);
    throw new Error(`unexpected read ${a.functionName}`);
  },
} as never;

let logIndex = 0;
/** Posts a code on the board for `commitment` at `block`, like a payer does after the transfer. */
function post(commitment: Hex, ticket: string, block: bigint) {
  const topics = encodeEventTopics({ abi: [memoEventNoPoster], eventName: "PaymentMemo", args: { paymentCommitment: commitment } });
  const data = encodeAbiParameters([{ type: "bytes" }], [memo.ticketToMemoBytes(ticket)]);
  chain.logs.push({
    address: BOARD,
    topics: topics as [Hex, ...Hex[]],
    data,
    blockNumber: block,
    blockHash: `0x${"ab".repeat(32)}`,
    transactionHash: `0x${(logIndex + 1).toString(16).padStart(64, "0")}`,
    transactionIndex: 0,
    logIndex: logIndex++,
    removed: false,
  } as never);
}

/** A payment of `wei` ETH: its note's secret and commitment, as a payer makes them. */
async function payment(wei: bigint, note?: string, part?: { id: string; index: number; count: number }, on: { chainId: number; secret?: Hex } = { chainId: 1 }) {
  const secret = on.secret ?? poseidon.fieldToHex(BigInt(`0x${Buffer.from(crypto.getRandomValues(new Uint8Array(31))).toString("hex")}`)) as Hex;
  const commitment = poseidon.fieldToHex(await notePos.noteCommitmentPoseidon(poseidon.hexToField(secret), wei, ETH)) as Hex;
  const nullifier = poseidon.fieldToHex(await notePos.noteNullifierPoseidon(poseidon.hexToField(secret), poseidon.hexToField(commitment))) as Hex;
  const plain = pkg.encodeNotePackage(pkg.buildNotePackage({ pool: POOL, asset: ETH, amountWei: wei.toString(), secret, commitment, chainId: on.chainId, ...(note ? { note } : {}), ...(part ? { part } : {}) }));
  return { secret, commitment: commitment.toLowerCase() as Hex, nullifier: nullifier.toLowerCase() as Hex, plain };
}

async function otherTag(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  return `gloamr1.${Buffer.from(spki).toString("base64url")}`;
}

const mine = () => vault.getAllNotes().filter((n) => n.pool.toLowerCase() === POOL.toLowerCase());
const events: unknown[] = [];
(globalThis.window as unknown as EventTarget).addEventListener(auto.PAYMENTS_RECEIVED_EVENT, (e) => events.push((e as CustomEvent).detail));
const movedBack: { chainId: number; amountWei: string }[][] = [];
(globalThis.window as unknown as EventTarget).addEventListener(sweep.PAYMENTS_MOVED_BACK_EVENT, (e) => movedBack.push((e as CustomEvent).detail));

await scope.signInAs(ME);
await vault.unlockNoteVault();
const myTag = (await receive.getOrCreateReceiveIdentity()).tag;

await test("a payment to my Gloam address lands in my balance with nothing tapped", async () => {
  const p = await payment(3_000_000_000_000_000n, "1st week tip");
  chain.inVault.add(p.commitment);
  post(p.commitment, await receive.encryptTicketForTag(p.plain, myTag), 500n);

  const landed = await auto.receiveWaitingPayments(NET as never, ME, { client, force: true });
  assert.equal(landed.length, 1);
  assert.equal(landed[0]!.label, "<0.01 ETH", "two places, cut down: 0.003 ETH reads <0.01");
  assert.equal(landed[0]!.note, "1st week tip");
  assert.equal(landed[0]!.networkKey, "ethereum-mainnet");
  const saved = mine();
  assert.equal(saved.length, 1, "saved to the balance");
  const n = saved[0]!;
  assert.equal(n.commitment.toLowerCase(), p.commitment);
  assert.equal(n.nullifier?.toLowerCase(), p.nullifier);
  assert.equal(n.amountWei, "3000000000000000");
  assert.equal(n.status, "open");
  assert.ok(sweep.isClaimedNote(n), "as a claimed payment");
  assert.ok(sweep.isUnsecuredClaim(n), "which the relay secures next (secureClaimsInBackground)");
  assert.equal(n.unfunded, false, "the vault said it holds it, so it counts at once");
  assert.equal(sweep.claimsToSecure([n]).length, 1, "and the background secure picks it up");
  assert.equal(n.id, auto.receivedNoteId(n, p.commitment), "its id comes from the payment, the same in every tab");
  assert.equal(events.length, 1, "the page is told");
  assert.equal(landed[0]!.noteId, n.id, "with the note, so the page can say once it is secured");
  assert.equal(localStorage.getItem([...Array(localStorage.length).keys()].map((i) => localStorage.key(i)!).find((k) => k.startsWith("gloam.receive.cursor.v1"))!), "1000", "read up to the head");
});

await test("payments that aren't mine, aren't real or aren't there are left alone", async () => {
  const before = mine().length;
  // for someone else's address
  const other = await payment(5n);
  chain.inVault.add(other.commitment);
  post(other.commitment, await receive.encryptTicketForTag(other.plain, await otherTag()), 1100n);
  // a real code posted under a commitment it doesn't open
  const real = await payment(7n);
  chain.inVault.add(real.commitment);
  const wrong = `0x${"12".repeat(32)}` as Hex;
  chain.inVault.add(wrong);
  post(wrong, await receive.encryptTicketForTag(real.plain, myTag), 1101n);
  // not in the vault
  const ghost = await payment(9n);
  post(ghost.commitment, await receive.encryptTicketForTag(ghost.plain, myTag), 1102n);
  // already spent (taken back, or claimed on another device)
  const gone = await payment(11n);
  chain.inVault.add(gone.commitment);
  chain.spent.add(gone.nullifier);
  post(gone.commitment, await receive.encryptTicketForTag(gone.plain, myTag), 1103n);
  // not even a code
  post(`0x${"34".repeat(32)}`, "gloam2t.garbage", 1104n);

  chain.head = 1200n;
  const landed = await auto.receiveWaitingPayments(NET as never, ME, { client, force: true });
  assert.deepEqual(landed, []);
  assert.equal(mine().length, before, "nothing saved");
  assert.deepEqual(movedBack, [[{ chainId: 1, pool: POOL, asset: ETH, amountWei: "11" }]], "the spent one, posted since the last read, is said to be moved back");
});

await test("paced, never twice, and read on from where it stopped", async () => {
  const before = mine().length;
  const reads = chain.reads.length;
  assert.deepEqual(await auto.receiveWaitingPayments(NET as never, ME, { client }), [], "a second pass inside a minute does nothing");
  assert.equal(chain.reads.length, reads, "and reads nothing");

  const p = await payment(4_000_000_000_000_000n);
  chain.inVault.add(p.commitment);
  post(p.commitment, await receive.encryptTicketForTag(p.plain, myTag), 1250n);
  chain.head = 1300n;
  const landed = await auto.receiveWaitingPayments(NET as never, ME, { client, force: true });
  assert.equal(landed.length, 1, "the new one lands");
  assert.equal(mine().length, before + 1, "and only it: the first is not saved again");
  const last = chain.reads[chain.reads.length - 1]!;
  assert.ok(last[0] >= 1200n - 64n && last[0] < 1200n, `read from the last head, a little back for reorgs (from ${last[0]})`);

  // the whole board again, as after cleared storage: still nothing twice
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i)!;
    if (k.startsWith("gloam.receive.cursor.v1")) localStorage.removeItem(k);
  }
  assert.deepEqual(await auto.receiveWaitingPayments(NET as never, ME, { client, force: true }), []);
  assert.equal(mine().length, before + 1);
  assert.equal(movedBack.length, 1, "a read from the board's start says nothing of the spent one again");
});

await test("the label names the coin of the network it landed on", async () => {
  // shown: Ethereum. A payment of native coin on BNB Chain is BNB, not ETH
  assert.equal(auto.receivedLabel({ chainId: 56, primaryAsset: { symbol: "BNB", address: null, decimals: 18 } } as never, "500000000000000000", ETH), "0.50 BNB");
  assert.equal(auto.receivedLabel({ chainId: 1, primaryAsset: { symbol: "ETH", address: null, decimals: 18 } } as never, "3000000000000000", ETH), "<0.01 ETH");
});

await test("another tab saving the same payment mid-pass leaves one note", async () => {
  const p = await payment(6_000_000_000_000_000n);
  chain.inVault.add(p.commitment);
  post(p.commitment, await receive.encryptTicketForTag(p.plain, myTag), 1310n);
  // the other tab saves it while this pass opens the board's codes (after it listed the notes here)
  const subtle = crypto.subtle as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const real = subtle.decrypt!;
  let saved = false;
  Object.defineProperty(subtle, "decrypt", { configurable: true, writable: true, value: async (...a: unknown[]) => {
    if (!saved) {
      saved = true;
      // the other tab, on older code, saved it under an id of its own
      await shield.saveLocalNote({
        id: `imp-${Date.now()}-other`,
        chainId: 1,
        pool: POOL,
        asset: ETH,
        amountWei: "6000000000000000",
        commitment: p.commitment,
        secret: p.secret,
        nullifier: p.nullifier,
        bound: true,
        scheme: "poseidon",
        from: ME,
        createdAt: Date.now(),
        status: "open",
        source: "local",
      } as never);
    }
    return real.apply(crypto.subtle, a);
  } });
  chain.head = 1320n;
  try {
    await auto.receiveWaitingPayments(NET as never, ME, { client, force: true });
  } finally {
    delete subtle.decrypt;
  }
  assert.ok(saved, "the other tab saved it mid-pass");
  assert.equal(mine().filter((n) => n.commitment.toLowerCase() === p.commitment).length, 1, "one note for one payment");
});

await test("keys restored on a new device: payments sent before the restore still land", async () => {
  const backup = await receive.exportReceiveKeys();
  // a payment to this address while the new device didn't hold its key
  const p = await payment(2_000_000_000_000_000n, "salary");
  chain.inVault.add(p.commitment);
  // older than the few blocks every pass reads again, so only a fresh read from the start finds it
  post(p.commitment, await receive.encryptTicketForTag(p.plain, myTag), 1260n);
  // the new device: no receive keys yet
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i)!);
  for (const key of keys) if (key.startsWith("gloam.receive.identity")) localStorage.removeItem(key);
  chain.head = 1340n;
  assert.deepEqual(await auto.receiveWaitingPayments(NET as never, ME, { client, force: true }), [], "without the key nothing opens, and the read moves on");
  // the backup is restored, and the chain moves on
  await receive.importReceiveKeys(backup);
  chain.head = 2000n;
  const landed = await auto.receiveWaitingPayments(NET as never, ME, { client, force: true });
  assert.equal(landed.length, 1, "the restore reads the board again: the payment lands");
  assert.equal(landed[0]!.note, "salary");
  assert.ok(mine().some((n) => n.commitment.toLowerCase() === p.commitment));
});

await test("a payment spent since the last read is said to be moved back, unless a note here came from it", async () => {
  // a payment this account secured on this device, its claim long gone from the store: a note here came from it
  const ours = await payment(15n);
  chain.inVault.add(ours.commitment);
  chain.spent.add(ours.nullifier);
  await shield.saveLocalNote({
    id: `swp-${Date.now()}`,
    chainId: 1,
    pool: POOL,
    asset: ETH,
    amountWei: "15",
    commitment: `0x${"cd".repeat(32)}`,
    secret: `0x${"01".repeat(31)}`,
    bound: true,
    scheme: "poseidon",
    from: ME,
    createdAt: Date.now(),
    status: "open",
    source: "local",
    sweptFrom: { id: auto.receivedNoteId({ chainId: 1, pool: POOL }, ours.commitment), nullifier: ours.nullifier },
  } as never);
  post(ours.commitment, await receive.encryptTicketForTag(ours.plain, myTag), 2010n);
  // and one the sender moved back
  const taken = await payment(17n);
  chain.inVault.add(taken.commitment);
  chain.spent.add(taken.nullifier);
  post(taken.commitment, await receive.encryptTicketForTag(taken.plain, myTag), 2011n);
  const before = movedBack.length;
  chain.head = 2020n;
  assert.deepEqual(await auto.receiveWaitingPayments(NET as never, ME, { client, force: true }), []);
  assert.equal(movedBack.length, before + 1);
  assert.deepEqual(movedBack.at(-1)!.map((p) => p.amountWei), ["17"], "only the one moved back");
  // read again, a little back for reorgs: not said twice
  chain.head = 2030n;
  await auto.receiveWaitingPayments(NET as never, ME, { client, force: true });
  assert.equal(movedBack.length, before + 1);
});

await test("a new page's first read says nothing of what it finds spent", async () => {
  auto.resetAutoReceiveForTest();
  const p = await payment(19n);
  chain.inVault.add(p.commitment);
  chain.spent.add(p.nullifier);
  post(p.commitment, await receive.encryptTicketForTag(p.plain, myTag), 2040n);
  const before = movedBack.length;
  chain.head = 2050n;
  assert.deepEqual(await auto.receiveWaitingPayments(NET as never, ME, { client, force: true }), []);
  assert.equal(movedBack.length, before, "a closed page's gap is history: secured on another device, or long ago");
});

await test("a code with a broken secret, posted to my address, is skipped and the read moves on", async () => {
  // Anyone who knows a Gloam address can post to it. A code that opens with my key but
  // whose secret is not a number used to throw out of the whole pass: the cursor never
  // moved, and no payment to this address landed on that network again.
  const poison = (fields: Record<string, unknown>) =>
    `gloam1.${Buffer.from(JSON.stringify({ v: 1, t: "gloam-private-note", s: "poseidon", p: POOL, a: ETH, w: "1", c: `0x${"56".repeat(32)}`, ch: 1, ...fields })).toString("base64url")}`;
  post(`0x${"56".repeat(32)}`, await receive.encryptTicketForTag(poison({ k: "zz" }), myTag), 2110n);
  post(`0x${"57".repeat(32)}`, await receive.encryptTicketForTag(poison({ k: "1e5" }), myTag), 2111n);
  post(`0x${"58".repeat(32)}`, await receive.encryptTicketForTag(poison({ k: `0x${"ff".repeat(32)}` }), myTag), 2112n);
  const p = await payment(21n);
  chain.inVault.add(p.commitment);
  post(p.commitment, await receive.encryptTicketForTag(p.plain, myTag), 2113n);
  chain.head = 2120n;
  const landed = await auto.receiveWaitingPayments(NET as never, ME, { client, force: true });
  assert.equal(landed.length, 1, "the real payment after the broken codes still lands");
  assert.ok(mine().some((n) => n.commitment.toLowerCase() === p.commitment));
  const cursor = [...Array(localStorage.length).keys()].map((i) => localStorage.key(i)!).find((k) => k.startsWith("gloam.receive.cursor.v1"))!;
  assert.equal(localStorage.getItem(cursor), "2120", "and the read moves on past them");
});

// The payer makes a payment's secret, and ETH is the same asset everywhere, so one secret can be paid in on two networks.
const BASE = { ...nets.getNetwork("base-mainnet"), pool: POOL, deployBlock: 100n, payMemo: { address: BOARD, deployBlock: 100n, emitsPoster: false } };
const heldOn = (chainId: number, commitment: string) => vault.getAllNotes().filter((n) => n.chainId === chainId && n.commitment.toLowerCase() === commitment);
/** The same secret paid in on Ethereum, then on Base: read on each in turn, with `between` run after the first. */
async function onBoth(wei: bigint, blocks: [bigint, bigint], between: (p: Awaited<ReturnType<typeof payment>>) => Promise<void> = async () => {}) {
  const eth = await payment(wei);
  const base = await payment(wei, undefined, undefined, { chainId: 8453, secret: eth.secret });
  assert.equal(base.commitment, eth.commitment, "one secret, one amount, one asset: one commitment");
  chain.inVault.add(eth.commitment);
  post(eth.commitment, await receive.encryptTicketForTag(eth.plain, myTag), blocks[0]);
  chain.head = blocks[1];
  const first = await auto.receiveWaitingPayments(NET as never, ME, { client, force: true });
  await between(eth);
  const logs = chain.logs;
  chain.logs = [];
  post(base.commitment, await receive.encryptTicketForTag(base.plain, myTag), blocks[0]);
  const second = await auto.receiveWaitingPayments(BASE as never, ME, { client, force: true });
  chain.logs = logs;
  return { eth, first, second };
}

await test("one code paid in on two networks is two payments, and neither takes the other's place", async () => {
  const { eth, first, second } = await onBoth(31n, [2122n, 2124n]);
  assert.deepEqual([first.length, second.length], [1, 1], "both land");
  const [a, b] = [heldOn(1, eth.commitment), heldOn(8453, eth.commitment)];
  assert.deepEqual([a.length, b.length], [1, 1], "both are in the balance");
  assert.notEqual(a[0]!.id, b[0]!.id);
  assert.notEqual(auto.receivedNoteId({ chainId: 1, pool: POOL }, eth.commitment), auto.receivedNoteId({ chainId: 1, pool: BOARD }, eth.commitment), "nor do a network's two vaults share a name");
  assert.deepEqual([first[0]!.noteId, second[0]!.noteId], [a[0]!.id, b[0]!.id], "each said with its own note");
  assert.ok(sweep.isUnsecuredClaim(a[0]!) && sweep.isUnsecuredClaim(b[0]!), "and each is secured on its own");
});

await test("securing it on one network says nothing of the other", async () => {
  const { eth, second } = await onBoth(33n, [2125n, 2126n], async (p) => {
    const note = heldOn(1, p.commitment)[0]!;
    await shield.saveLocalNote({ ...note, id: "swp-33", commitment: `0x${"ce".repeat(32)}`, secret: `0x${"02".repeat(31)}`, sweptFrom: { id: note.id, nullifier: p.nullifier } } as never);
    await shield.updateLocalNote(note.id, { status: "recovered", secured: true });
  });
  assert.equal(second.length, 1);
  const none = { chainId: 1, pool: null } as never;
  await sweep.reconcileClaims(none).catch(() => false);
  assert.equal(heldOn(1, eth.commitment)[0]!.status, "recovered", "the one that was secured stays so");
  const left = heldOn(8453, eth.commitment)[0]!;
  assert.ok(sweep.isUnsecuredClaim(left), "the other still counts, and is still to be secured");
});

await test("the sender moving one back is said, though the same code was secured on another network", async () => {
  const eth = await payment(35n);
  await shield.saveLocalNote({ id: "swp-35", chainId: 1, pool: POOL, asset: ETH, amountWei: "35", commitment: `0x${"cf".repeat(32)}`, secret: `0x${"03".repeat(31)}`, bound: true, scheme: "poseidon", from: ME, createdAt: Date.now(), status: "open", source: "local", sweptFrom: { id: `imp-rx-${eth.commitment}`, nullifier: eth.nullifier } } as never);
  chain.inVault.add(eth.commitment);
  chain.spent.add(eth.nullifier);
  const logs = chain.logs;
  chain.logs = [];
  const before = movedBack.length;
  // on Ethereum it was moved from here, by the name payments had before 31 December 2026
  post(eth.commitment, await receive.encryptTicketForTag(eth.plain, myTag), 2127n);
  chain.head = 2127n;
  await auto.receiveWaitingPayments(NET as never, ME, { client, force: true });
  assert.equal(movedBack.length, before, "moved from here on its own network");
  // one whose move names only the old id
  const named = await payment(36n);
  await shield.saveLocalNote({ id: "swp-36", chainId: 1, pool: POOL, asset: ETH, amountWei: "36", commitment: `0x${"d0".repeat(32)}`, secret: `0x${"04".repeat(31)}`, bound: true, scheme: "poseidon", from: ME, createdAt: Date.now(), status: "open", source: "local", sweptFrom: { id: `imp-rx-${named.commitment}`, nullifier: `0x${"05".repeat(32)}` } } as never);
  chain.inVault.add(named.commitment);
  chain.spent.add(named.nullifier);
  chain.logs = [];
  post(named.commitment, await receive.encryptTicketForTag(named.plain, myTag), 2128n);
  chain.head = 2128n;
  await auto.receiveWaitingPayments(NET as never, ME, { client, force: true });
  assert.equal(movedBack.length, before, "known by the old name too");
  chain.logs = [];
  post(eth.commitment, await receive.encryptTicketForTag((await payment(35n, undefined, undefined, { chainId: 8453, secret: eth.secret })).plain, myTag), 2128n);
  chain.head = 2128n;
  await auto.receiveWaitingPayments(BASE as never, ME, { client, force: true });
  chain.logs = logs;
  assert.deepEqual(movedBack.slice(before).map((l) => l.map((p) => [p.chainId, p.amountWei])), [[[8453, "35"]]], "on Base it was not");
});

await test("a payment saved before under its old name isn't saved again", async () => {
  const p = await payment(37n);
  chain.inVault.add(p.commitment);
  await shield.saveLocalNote({ id: `imp-rx-${p.commitment}`, chainId: 1, pool: POOL, asset: ETH, amountWei: "37", commitment: p.commitment, secret: p.secret, nullifier: p.nullifier, bound: true, scheme: "poseidon", from: ME, createdAt: Date.now(), status: "open", source: "local" } as never);
  post(p.commitment, await receive.encryptTicketForTag(p.plain, myTag), 2129n);
  chain.head = 2129n;
  assert.deepEqual(await auto.receiveWaitingPayments(NET as never, ME, { client, force: true }), []);
  assert.equal(heldOn(1, p.commitment).length, 1, "one payment, counted once");
});

await test("a payment sent from several of the payer's balances lands as one", async () => {
  // lib/multiNotePay: two private payments, each sealed with "part i of 2" of one id
  const id = "0a1b2c3d";
  const a = await payment(2_000_000_000_000_000_000n, "rent", { id, index: 1, count: 2 });
  const b = await payment(500_000_000_000_000_000n, "rent", { id, index: 2, count: 2 });
  const lone = await payment(1_000_000_000_000_000_000n);
  for (const p of [a, b, lone]) chain.inVault.add(p.commitment);
  post(a.commitment, await receive.encryptTicketForTag(a.plain, myTag), 2130n);
  post(lone.commitment, await receive.encryptTicketForTag(lone.plain, myTag), 2131n);
  post(b.commitment, await receive.encryptTicketForTag(b.plain, myTag), 2132n);
  chain.head = 2140n;
  let saves = 0;
  const off = vault.onNotesSaved(() => { saves++; });
  const landed = await auto.receiveWaitingPayments(NET as never, ME, { client, force: true }).finally(off);
  assert.equal(saves, 1, "the three verified notes are persisted together");
  assert.equal(landed.length, 2, "the two parts are one payment, the other payment its own");
  const one = landed.find((p) => p.part)!;
  assert.equal(one.label, "2.50 ETH", "the parts added up");
  assert.equal(one.amountWei, "2500000000000000000");
  assert.deepEqual(one.part, { id, count: 2, indexes: [1, 2], amounts: { 1: "2000000000000000000", 2: "500000000000000000" } });
  assert.equal(one.note, "rent");
  assert.deepEqual([...one.noteIds!].sort(), [a, b].map((x) => auto.receivedNoteId({ chainId: 1, pool: POOL }, x.commitment)).sort(), "both notes, so the page says once both are secured");
  assert.ok(mine().some((n) => n.commitment.toLowerCase() === a.commitment) && mine().some((n) => n.commitment.toLowerCase() === b.commitment), "each part is its own note in the balance");
  assert.equal(landed.find((p) => !p.part)!.label, "1.00 ETH");
});

await test("parts that land in different reads join up, and none is counted twice", async () => {
  const first = { label: "2.00 ETH", network: "Ethereum", networkKey: "ethereum-mainnet" as const, asset: ETH, amountWei: "2000000000000000000", noteId: "a", part: { id: "99aa88bb", count: 3, indexes: [1], amounts: { 1: "2000000000000000000" } } };
  const second = { ...first, label: "0.50 ETH", amountWei: "500000000000000000", noteId: "b", part: { id: "99aa88bb", count: 3, indexes: [2], amounts: { 2: "500000000000000000" } } };
  const other = { ...first, label: "1.00 ETH", amountWei: "1000000000000000000", noteId: "c", part: undefined };
  // the notice keeps what it showed and puts new payments on top (ReceivedNotice)
  const shown = auto.groupReceivedParts([second, other, first]);
  assert.equal(shown.length, 2);
  assert.equal(shown[0]!.amountWei, "2500000000000000000");
  assert.equal(shown[0]!.label, "2.50 ETH");
  assert.deepEqual(shown[0]!.part!.indexes, [1, 2], "part 1 and 2 of 3 so far");
  assert.deepEqual(auto.receivedNoteIds(shown[0]!).sort(), ["a", "b"]);
  const again = auto.groupReceivedParts([second, ...shown]);
  assert.equal(again[0]!.amountWei, "2500000000000000000", "a part reported again adds nothing");
  assert.equal(auto.groupReceivedParts([...shown, second]).length, 2, "whichever comes first");
  assert.equal(auto.groupReceivedParts([...shown, second])[0]!.amountWei, "2500000000000000000");
  const otherPayment = { ...second, part: { ...second.part, id: "11223344" } };
  assert.equal(auto.groupReceivedParts([otherPayment, ...shown]).length, 3, "another payment's part stays its own");
  const otherNet = { ...second, networkKey: "base-mainnet" as const };
  assert.equal(auto.groupReceivedParts([otherNet, ...shown]).length, 3, "and so does the same id on another network");
});

await test("signed out, nothing is read or saved", async () => {
  await vault.notesSettled();
  await slot.unbindSlot();
  await scope.signInAs(null);
  const reads = chain.reads.length;
  const p = await payment(13n);
  chain.inVault.add(p.commitment);
  post(p.commitment, await receive.encryptTicketForTag(p.plain, myTag), 2050n);
  chain.head = 2100n;
  assert.deepEqual(await auto.receiveWaitingPayments(NET as never, ME, { client, force: true }), []);
  assert.equal(chain.reads.length, reads, "the board isn't even read");
});

await test("no pass asked the chain about one note: each was checked against the vault's logs", async () => {
  assert.deepEqual(noteReads, []);
});

console.log(`\n${passed} auto-receive checks passed`);
