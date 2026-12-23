/**
 * Self-test: Send from your wallet on Solana (lib/solanaRings/publicSend, the
 * client's quotePublicSend, buildPublicSend and sendFromWallet, and the RPC
 * proxy's one extra shape), and the cash out that no longer lands back in the
 * wallet it came from.
 *
 * A tester claimed a link into a Gloam account and could not get the money to
 * another wallet: Cash out started on the Gloam account, and there was no way
 * to send from that wallet, so every try came back to it. Now:
 *
 *  - where it may go: a Solana address, never a program, a listed mint, the
 *    sending wallet or the person's private account;
 *  - the fee: one signature and a priority fee within its floor and cap, plus
 *    the rent of a token account the send opens; the unit price never makes
 *    Solana charge more than shown;
 *  - SOL: what to add says exactly how much (rounded up to 0.0001 SOL) and
 *    always leaves the wallet able to pay and stay rent-exempt; a SOL send is
 *    refused when it overdraws, leaves dust or pays a new address too little,
 *    and Max leaves the wallet empty, which Solana takes;
 *  - the proxy: what the client builds passes (SOL, a token, a token that
 *    opens the recipient's account); anything else is refused (a second
 *    transfer, a memo, a second signer, a lookup table, another authority or
 *    funder, an unlisted mint or wrong decimals, an account opened for someone
 *    else, a transfer to oneself or of nothing, a third compute instruction,
 *    an approve or a plain transfer); Gloam's pool transactions still pass;
 *  - the client against a fake chain: a token account or a program as the
 *    recipient is refused, Solana not answering stops it, a missing token
 *    account is opened and its rent counted; a wallet that only signs has its
 *    send go through the proxy and land; a wallet that sends itself is waited on;
 *  - the screens: Cash out starts empty with "My wallet" a tap away, names
 *    where it goes on the button and in the success, says it is public there;
 *    the send is on Solana's action list; no em dash, no privacy claim.
 *
 * No network. Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-solana-public-send.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase58Decoder,
  getBase64Decoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Instruction,
  type Transaction,
} from "@solana/kit";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};

const env = process.env as Record<string, string | undefined>;
env.NEXT_PUBLIC_SOLANA_RINGS_ENABLED = "1";
env.NEXT_PUBLIC_SOLANA_RINGS_NETWORK = "mainnet";
const ORIGIN = "http://localhost:3999";
{
  const store = new Map<string, string>();
  Object.assign(globalThis, {
    location: { origin: ORIGIN },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) },
  });
}

const ps = await import("../src/lib/solanaRings/publicSend");
const config = await import("../src/lib/solanaRings/config");
const proxy = await import("../src/lib/solanaRings/proxyPolicy");
const relayPolicy = await import("../src/lib/solanaRings/relayPolicy");
const client = await import("../src/lib/solanaRings/client");
const { getAssociatedTokenAddress } = await import("@heliuslabs/spr/addresses");

let n = 0;
const ok = (cond: unknown, msg: string) => {
  assert.ok(cond, msg);
  n++;
};
const eq = <T,>(a: T, b: T, msg: string) => {
  assert.deepEqual(a, b, msg);
  n++;
};

const assets = config.ringsAssets("mainnet");
const SOL = assets.find((a) => a.id === "sol")!;
const USDC = assets.find((a) => a.id === "usdc")!;
const USDT = assets.find((a) => a.id === "usdt")!;
const sender = await generateKeyPairSigner();
const friend = await generateKeyPairSigner();
const other = await generateKeyPairSigner();
const privateAccount = (await generateKeyPairSigner()).address;
const TOKEN = ps.SPL_TOKEN_PROGRAM as Address;
const lifetime = { blockhash: getBase58Decoder().decode(new Uint8Array(32).fill(7)), lastValidBlockHeight: 1_000n };

// ---------------------------------------------------------------- where it may go

console.log("Where a send may go");
eq(ps.solanaSendTargetProblem("", sender.address), null, "nothing typed: nothing said yet");
eq(ps.solanaSendTargetProblem("0x52908400098527886E0F7030069857D2E4169EE7", sender.address), "Not a Solana address", "an EVM address is not a Solana address");
eq(ps.solanaSendTargetProblem("not an address", sender.address), "Not a Solana address", "words are not an address");
for (const p of ["11111111111111111111111111111111", ps.SPL_TOKEN_PROGRAM, ps.SPL_TOKEN_2022_PROGRAM, ps.ATA_PROGRAM, "So11111111111111111111111111111111111111112", USDC.mint!, USDT.mint!]) {
  eq(ps.solanaSendTargetProblem(p, sender.address), config.SOLANA_NOT_A_WALLET_MESSAGE, `a program or a mint is refused: ${p.slice(0, 8)}`);
}
ok(/this wallet/.test(ps.solanaSendTargetProblem(sender.address, sender.address) ?? ""), "the sending wallet itself is refused");
ok(/private account/.test(ps.solanaSendTargetProblem(privateAccount, sender.address, privateAccount) ?? ""), "the private account is Add privately, not a send");
eq(ps.solanaSendTargetProblem(` ${friend.address} `, sender.address, privateAccount), null, "any other wallet passes, spaces trimmed");

// ---------------------------------------------------------------- the fee

console.log("The fee");
eq(ps.sendPriorityFee(null, 30_000), ps.SEND_PRIORITY_FLOOR, "no price known: the floor");
eq(ps.sendPriorityFee(1, 30_000), ps.SEND_PRIORITY_FLOOR, "a tiny price: still the floor");
eq(ps.sendPriorityFee(10_000_000, 80_000), ps.SEND_PRIORITY_CAP, "a huge price: never over the cap");
eq(ps.sendPriorityFee(500_000, 30_000), 18_000n, "a middle price: 20% headroom, in lamports");
for (const [price, units] of [[null, 5_000], [123_456, 30_000], [999_999, 80_000], [7, 5_000]] as const) {
  const priority = ps.sendPriorityFee(price, units);
  const unit = ps.sendUnitPrice(priority, units);
  const charged = (unit * BigInt(units) + 999_999n) / 1_000_000n;
  ok(charged <= priority, `the unit price never charges more than shown (${price}, ${units}): ${charged} <= ${priority}`);
}
eq(ps.sendUnits(SOL, true), ps.SEND_UNITS.sol, "SOL needs no token account");
eq(ps.sendUnits(USDC, false), ps.SEND_UNITS.token, "a token to an account that exists");
eq(ps.sendUnits(USDC, true), ps.SEND_UNITS.tokenOpening, "a token that opens it asks for more units");
eq(ps.publicSendCost({ priority: 10_000n, opensAccount: true, asset: SOL }), { network: 15_000n, rent: 0n, total: 15_000n }, "SOL: a signature and the priority fee, no rent");
eq(ps.publicSendCost({ priority: 10_000n, opensAccount: false, asset: USDC }), { network: 15_000n, rent: 0n, total: 15_000n }, "a token to an existing account: no rent");
eq(ps.publicSendCost({ priority: 10_000n, opensAccount: true, asset: USDC }), { network: 15_000n, rent: 2_039_280n, total: 2_054_280n }, "a token that opens the account pays its rent once");

// ---------------------------------------------------------------- SOL the wallet needs

console.log("SOL for the fee");
const RENT = config.RENT_EXEMPT_WALLET_LAMPORTS;
eq(ps.solToAdd(10_000_000n, 2_054_280n), 0n, "a wallet with enough adds nothing");
eq(ps.solToAdd(15_000n, 15_000n), 0n, "a wallet left empty is fine");
eq(ps.solToAdd(0n, 2_054_280n), 3_000_000n, "an empty wallet opening a USDC account: 0.003 SOL");
eq(ps.solToAdd(0n, 15_000n), 1_000_000n, "an empty wallet, existing account: 0.001 SOL");
for (let i = 0; i < 400; i++) {
  const lamports = BigInt(Math.floor(Math.random() * 4_000_000));
  const cost = 5_000n + BigInt(Math.floor(Math.random() * 2_100_000));
  const add = ps.solToAdd(lamports, cost);
  if (!config.walletPaysFee(lamports + add, cost)) assert.fail(`after adding ${add} to ${lamports}, ${cost} can be paid`);
  if (add > 0n && add % 100_000n !== 0n) assert.fail("what to add reads in 0.0001 SOL steps");
  if (add >= 100_000n && config.walletPaysFee(lamports + add - 100_000n, cost) && lamports + add - 100_000n - cost >= RENT) assert.fail("never asks a step more than needed");
}
n++;
console.log("  400 random wallets: adding what it says always pays the fee, in plain steps");
const msg = ps.addSolMessage(3_000_000n, "your Gloam account");
eq(msg, "Add at least 0.003 SOL to your Gloam account for the network fee, then try again.", "it says exactly what to add and where");
eq(ps.maxSolSend(1_000_000n, 15_000n), 985_000n, "Max: all of it less the fee");
eq(ps.maxSolSend(10_000n, 15_000n), 0n, "less than the fee: nothing");
eq(ps.solSendProblem({ lamports: 1_000_000n, amount: 985_000n, network: 15_000n, recipientExists: true }), null, "Max leaves the wallet empty, which Solana takes");
ok(/At most 0\.000985 SOL/.test(ps.solSendProblem({ lamports: 1_000_000n, amount: 990_000n, network: 15_000n, recipientExists: true }) ?? ""), "more than it holds with the fee says the most");
ok(/leaves too little/.test(ps.solSendProblem({ lamports: 1_000_000n, amount: 500_000n, network: 15_000n, recipientExists: true }) ?? ""), "dust left behind is refused before Solana refuses it");
ok(/new address needs at least 0\.00089088 SOL/.test(ps.solSendProblem({ lamports: 5_000_000n, amount: 100_000n, network: 15_000n, recipientExists: false }) ?? ""), "a new address paid in SOL needs the rent-exempt minimum");
eq(ps.solSendProblem({ lamports: 5_000_000n, amount: 100_000n, network: 15_000n, recipientExists: true }), null, "a small SOL send to a used wallet is fine");

// ---------------------------------------------------------------- the shape the proxy forwards

console.log("The proxy's shape");
type Q = Parameters<typeof client.buildPublicSend>[0];
function quote(asset: typeof SOL, amount: bigint, opensAccount: boolean, to: Address = friend.address): Q {
  const units = ps.sendUnits(asset, opensAccount);
  const priority = ps.sendPriorityFee(50_000, units);
  return { asset, from: sender.address, to, amount, recipientExists: true, opensAccount, units, priority, cost: ps.publicSendCost({ priority, opensAccount, asset }), lamports: 10_000_000n };
}
const b64 = (w: Uint8Array) => getBase64Decoder().decode(w);
const passes = (w: Uint8Array) => ps.isPublicSendWire(w) && proxy.ringsTxAllowed([b64(w), { encoding: "base64" }]);
const solWire = await client.buildPublicSend(quote(SOL, 1_000_000n, false), lifetime);
const usdcWire = await client.buildPublicSend(quote(USDC, 25_000_000n, false), lifetime);
const usdcOpenWire = await client.buildPublicSend(quote(USDC, 25_000_000n, true), lifetime);
ok(passes(solWire), "a SOL send the client builds passes");
ok(passes(usdcWire), "a USDC send to an existing account passes");
ok(passes(usdcOpenWire), "a USDC send that opens the recipient's account passes");
ok(passes(await client.buildPublicSend(quote(USDT, 1n, true), lifetime)), "USDT too, down to one unit");
ok(ps.isPublicSendBase64(b64(usdcOpenWire)) && !ps.isPublicSendBase64("not base64 at all!"), "read from base64 as the proxy gets it");
ok(!proxy.ringsTxAllowed([b64(usdcWire)]), "a send without base64 encoding stays refused");

const budget = (units = 30_000, price = 100_000n): Instruction[] => [
  { programAddress: ps.COMPUTE_BUDGET_PROGRAM as Address, data: Uint8Array.of(2, ...new Uint8Array(new Uint32Array([units]).buffer)) },
  { programAddress: ps.COMPUTE_BUDGET_PROGRAM as Address, data: Uint8Array.of(3, ...new Uint8Array(new BigUint64Array([price]).buffer)) },
];
const u64 = (v: bigint) => new Uint8Array(new BigUint64Array([v]).buffer);
const u32 = (v: number) => new Uint8Array(new Uint32Array([v]).buffer);
const ata = (owner: Address, mint: string, program: Address = TOKEN) => getAssociatedTokenAddress(owner, mint as Address, program);
const [srcAta, dstAta, otherAta] = await Promise.all([ata(sender.address, USDC.mint!), ata(friend.address, USDC.mint!), ata(other.address, USDC.mint!)]);
function transferChecked(o: { source?: Address; mint?: string; dest?: Address; authority?: Address; amount?: bigint; decimals?: number; tag?: number } = {}): Instruction {
  return {
    programAddress: TOKEN,
    accounts: [
      { address: o.source ?? srcAta, role: AccountRole.WRITABLE },
      { address: (o.mint ?? USDC.mint!) as Address, role: AccountRole.READONLY },
      { address: o.dest ?? dstAta, role: AccountRole.WRITABLE },
      { address: o.authority ?? sender.address, role: o.authority && o.authority !== sender.address ? AccountRole.READONLY_SIGNER : AccountRole.READONLY_SIGNER },
    ],
    data: Uint8Array.of(o.tag ?? 12, ...u64(o.amount ?? 5_000_000n), o.decimals ?? USDC.decimals),
  };
}
function openAta(o: { funder?: Address; account?: Address; owner?: Address; mint?: string } = {}): Instruction {
  return {
    programAddress: ps.ATA_PROGRAM as Address,
    accounts: [
      { address: o.funder ?? sender.address, role: AccountRole.WRITABLE_SIGNER },
      { address: o.account ?? dstAta, role: AccountRole.WRITABLE },
      { address: o.owner ?? friend.address, role: AccountRole.READONLY },
      { address: (o.mint ?? USDC.mint!) as Address, role: AccountRole.READONLY },
      { address: ps.SYSTEM_PROGRAM as Address, role: AccountRole.READONLY },
      { address: TOKEN, role: AccountRole.READONLY },
    ],
    data: Uint8Array.of(1),
  };
}
function systemTransfer(to: Address = friend.address, lamports = 1_000_000n, from: Address = sender.address): Instruction {
  return {
    programAddress: ps.SYSTEM_PROGRAM as Address,
    accounts: [
      { address: from, role: AccountRole.WRITABLE_SIGNER },
      { address: to, role: AccountRole.WRITABLE },
    ],
    data: Uint8Array.of(...u32(2), ...u64(lamports)),
  };
}
function wire(ixs: Instruction[], o: { payer?: Address; version?: "legacy" | 0 | 1; lookup?: Record<string, Address[]> } = {}): Uint8Array {
  let m = pipe(
    createTransactionMessage({ version: (o.version ?? 0) as 0 }),
    (m) => setTransactionMessageFeePayer(o.payer ?? sender.address, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime as never, m),
    (m) => appendTransactionMessageInstructions(ixs, m)
  );
  if (o.lookup) m = compressTransactionMessageUsingAddressLookupTables(m as never, o.lookup as never) as never;
  return new Uint8Array(getTransactionEncoder().encode(compileTransaction(m as never) as Transaction));
}
ok(passes(wire([...budget(), transferChecked()])), "a hand-built USDC send in the same shape passes");
ok(passes(wire([transferChecked()], { version: "legacy" })), "a legacy one with no compute budget passes");
ok(passes(wire([...budget(), systemTransfer()])), "a hand-built SOL send passes");
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr" as Address;
const refused: [string, Uint8Array][] = [
  ["two transfers", wire([...budget(), transferChecked(), transferChecked({ dest: otherAta })])],
  ["a token transfer and a SOL transfer", wire([transferChecked(), systemTransfer()])],
  ["a memo beside the transfer", wire([...budget(), transferChecked(), { programAddress: MEMO, data: new TextEncoder().encode("hi") }])],
  ["only a memo", wire([{ programAddress: MEMO, data: new TextEncoder().encode("hi") }])],
  ["only compute budget", wire(budget())],
  ["a second signer (another authority)", wire([transferChecked({ authority: other.address, source: otherAta, dest: dstAta })])],
  ["a second signer (SOL from someone else)", wire([systemTransfer(friend.address, 1_000_000n, other.address)])],
  ["another fee payer", wire([transferChecked()], { payer: other.address })],
  ["a lookup table", wire([...budget(), transferChecked()], { lookup: { [address("AddressLookupTab1e1111111111111111111111111")]: [dstAta] } })],
  ["an unlisted mint", wire([transferChecked({ mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" })])],
  ["the wrong decimals", wire([transferChecked({ decimals: 9 })])],
  ["nothing sent", wire([transferChecked({ amount: 0n })])],
  ["a token transfer to its own account", wire([transferChecked({ dest: srcAta })])],
  ["SOL to itself", wire([systemTransfer(sender.address)])],
  ["SOL of nothing", wire([systemTransfer(friend.address, 0n)])],
  ["a token Approve", wire([transferChecked({ tag: 4 })])],
  ["an account opened, paid by someone else", wire([openAta({ funder: other.address }), transferChecked()])],
  ["an account opened for another destination", wire([openAta({ account: otherAta, owner: other.address }), transferChecked()])],
  ["an account opened for an unlisted mint", wire([openAta({ mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" }), transferChecked()])],
  ["two accounts opened", wire([openAta(), openAta(), transferChecked()])],
  ["three compute instructions", wire([...budget(), ...budget().slice(0, 1), transferChecked()])],
  ["a version 1 message", wire([transferChecked()], { version: 1 })],
];
for (const [what, w] of refused) {
  ok(!ps.isPublicSendWire(w) && !proxy.ringsTxAllowed([b64(w), { encoding: "base64" }]), `refused: ${what}`);
}
{
  // Gloam's own transactions are unchanged.
  const pool = wire([{ programAddress: relayPolicy.SHIELDED_POOL_PROGRAM as Address, data: Uint8Array.of(16, 1, 2) }]);
  ok(proxy.ringsTxAllowed([b64(pool), { encoding: "base64" }]) && !ps.isPublicSendWire(pool), "a pool transaction still passes, and is not a public send");
  const plain = wire([{ programAddress: ps.SYSTEM_PROGRAM as Address, data: Uint8Array.of(16, 1, 2) }]);
  ok(!proxy.ringsTxAllowed([b64(plain), { encoding: "base64" }]), "a System call that isn't a transfer stays refused");
}

// ---------------------------------------------------------------- the client against a fake chain

console.log("The client");
type Acct = { owner: string; executable?: boolean; lamports: number } | null;
const chain = new Map<string, Acct>();
let sent: string[] = [];
let rpcDown = false;
/** How a send goes wrong: its answer lost after Solana took it, or refused for good. */
let sendAnswer: "ok" | "lost" | "refused" = "ok";
let blockhashGood = true;
let bridgeTries = 0;
const REFUSED = "Solana refused it, so nothing left your wallet. Check you hold enough, then try again.";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  const u = String(url);
  const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  if (u.endsWith("/api/solana/relay")) return json({ on: true, funded: true, relayer: other.address, network: "mainnet", priorityMicroLamports: 50_000 });
  if (u.endsWith("/api/solana/rpc")) {
    const call = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
    const reply = (result: unknown) => json({ jsonrpc: "2.0", id: call.id, result });
    if (rpcDown) return json({ jsonrpc: "2.0", id: call.id, error: { code: -32603, message: "down" } });
    switch (call.method) {
      case "getMultipleAccounts":
        return reply({ value: (call.params[0] as string[]).map((a) => (chain.get(a) ? { ...chain.get(a), data: ["", "base64"] } : null)) });
      case "getLatestBlockhash":
        return reply({ value: { blockhash: lifetime.blockhash, lastValidBlockHeight: 1_000 } });
      case "sendTransaction": {
        if (!proxy.ringsTxAllowed(call.params)) return json({ jsonrpc: "2.0", id: call.id, error: { code: -32602, message: "not Gloam's" } });
        if (sendAnswer === "refused") {
          blockhashGood = false;
          return json({ jsonrpc: "2.0", id: call.id, error: { code: -32002, message: "Transaction simulation failed" } });
        }
        sent.push(call.params[0] as string);
        if (sendAnswer === "lost") throw new Error("The operation timed out");
        return reply("sig");
      }
      case "getSignatureStatuses":
        return reply({ value: [sendAnswer === "refused" ? null : { slot: 9, confirmations: 1, err: null, confirmationStatus: "confirmed" }] });
      case "isBlockhashValid":
        return reply({ value: blockhashGood });
    }
    return json({ jsonrpc: "2.0", id: call.id, error: { code: -32601, message: call.method } });
  }
  if (u.endsWith("/api/bridge/solana-send")) {
    bridgeTries++;
    return json({ ok: false, error: { message: REFUSED } });
  }
  throw new Error(`unexpected fetch ${u}`);
}) as typeof fetch;

chain.set(sender.address, { owner: ps.SYSTEM_PROGRAM, lamports: 5_000_000 });
chain.set(friend.address, { owner: ps.SYSTEM_PROGRAM, lamports: 2_000_000 });
{
  const q = await client.quotePublicSend(sender.address, USDC, friend.address, 25_000_000n);
  ok(q.opensAccount && q.cost.rent === ps.TOKEN_ACCOUNT_RENT_LAMPORTS, "their USDC account is missing: the send opens it and counts its rent");
  ok(q.recipientExists && q.lamports === 5_000_000n, "it reads the recipient and the wallet's SOL");
  eq(q.priority, ps.sendPriorityFee(50_000, ps.SEND_UNITS.tokenOpening), "at the network's price now");
  chain.set(dstAta, { owner: ps.SPL_TOKEN_PROGRAM, lamports: 2_039_280 });
  const q2 = await client.quotePublicSend(sender.address, USDC, friend.address, 25_000_000n);
  ok(!q2.opensAccount && q2.cost.rent === 0n, "once it is there: no rent");
  const qs = await client.quotePublicSend(sender.address, SOL, other.address, 1_000_000n);
  ok(!qs.recipientExists && !qs.opensAccount, "SOL to a fresh address: no account to open, the address is new");
}
await assert.rejects(client.quotePublicSend(sender.address, USDC, dstAta, 1n), /token account or a program/);
n++;
console.log("  a token account pasted as the wallet is refused before anything is signed");
chain.set(ps.ATA_PROGRAM, { owner: "BPFLoaderUpgradeab1e11111111111111111111111", executable: true, lamports: 1 });
await assert.rejects(client.quotePublicSend(sender.address, USDC, ps.ATA_PROGRAM as Address, 1n), /token account or a program/);
n++;
rpcDown = true;
await assert.rejects(client.quotePublicSend(sender.address, USDC, friend.address, 1n), /slow to answer/);
rpcDown = false;
n++;
console.log("  Solana not answering stops it (fail closed)");

function fakeWallet(mode: "sign" | "send") {
  const account = { address: sender.address, publicKey: new Uint8Array(32), chains: ["solana:mainnet"], features: [] };
  let asked = 0;
  const features: Record<string, unknown> = {};
  if (mode === "sign") {
    features["solana:signTransaction"] = {
      signTransaction: async ({ transaction }: { transaction: Uint8Array }) => {
        asked++;
        const { getTransactionDecoder } = await import("@solana/kit");
        const tx = getTransactionDecoder().decode(transaction);
        const [sigs] = await sender.signTransactions([tx as never]);
        return [{ signedTransaction: new Uint8Array(getTransactionEncoder().encode({ ...tx, signatures: { ...tx.signatures, ...sigs } } as never)) }];
      },
    };
  } else {
    features["solana:signAndSendTransaction"] = {
      signAndSendTransaction: async () => {
        asked++;
        return [{ signature: new Uint8Array(64).fill(9) }];
      },
    };
  }
  const wallet = { name: "Test wallet", icon: "", wallet: { version: "1.0.0", name: "Test wallet", icon: "", chains: ["solana:mainnet"], accounts: [account], features } };
  return { main: { wallet: wallet as never, account: { address: sender.address, account: account as never } }, asked: () => asked };
}
{
  sent = [];
  const w = fakeWallet("sign");
  const steps: string[] = [];
  const q = await client.quotePublicSend(sender.address, USDC, friend.address, 25_000_000n);
  const sig = await client.sendFromWallet(w.main, q, "mainnet", { onStep: (s) => steps.push(s) });
  ok(w.asked() === 1 && sent.length === 1, "a wallet that only signs: asked once, and the proxy sends it");
  ok(ps.isPublicSendBase64(sent[0]!), "what went out is the one public-send shape");
  ok(sig.length > 60 && steps.join() === "sending,waiting", "it lands, and the page hears sending then waiting (Sent)");
}
{
  sent = [];
  const w = fakeWallet("send");
  const q = await client.quotePublicSend(sender.address, SOL, friend.address, 1_000_000n);
  const sig = await client.sendFromWallet(w.main, q, "mainnet");
  ok(w.asked() === 1 && sent.length === 0 && sig === getBase58Decoder().decode(new Uint8Array(64).fill(9)), "a wallet that sends itself: waited on, never sent again by the page");
}
{
  // Solana took it and the answer was lost; the second way then says refused. It landed, so the page says so.
  sent = [];
  sendAnswer = "lost";
  const w = fakeWallet("sign");
  const steps: string[] = [];
  const q = await client.quotePublicSend(sender.address, USDC, friend.address, 25_000_000n);
  const sig = await client.sendFromWallet(w.main, q, "mainnet", { onStep: (s) => steps.push(s) });
  ok(sig.length > 60 && w.asked() === 1 && bridgeTries === 1, "a send whose answer was lost is found on Solana, never reported as refused");
  ok(!steps.includes("waiting"), "and the page never said Sent before Solana did");
}
{
  // Refused for good: the refusal is said only once its blockhash is gone, and the wallet isn't asked again.
  sent = [];
  sendAnswer = "refused";
  const w = fakeWallet("sign");
  const q = await client.quotePublicSend(sender.address, USDC, friend.address, 25_000_000n);
  await assert.rejects(client.sendFromWallet(w.main, q, "mainnet"), (e: Error) => e.message === REFUSED);
  ok(w.asked() === 1 && sent.length === 0, "a real refusal says why, once it can no longer land");
  sendAnswer = "ok";
  blockhashGood = true;
}
globalThis.fetch = realFetch;
for (const text of [client.SEND_FAILED, client.SEND_NOT_CONFIRMED, client.SEND_DIDNT_LAND, msg]) {
  ok(!/[\u2014\u2013]|happy to/i.test(text), `no em dash, no stock phrase: "${text}"`);
  ok(!/hidden|anonymous|private sender|untraceable/i.test(text), `no privacy claim: "${text}"`);
}

// ---------------------------------------------------------------- how a wait reads (lib/waitProgress)

console.log("How a wait reads");
const wp = await import("../src/lib/waitProgress");
const wait = (steps: string[], at: number, detail?: string, sent?: boolean) => ({ steps, at, detail, sent });
eq(wp.shortStep(wait(["Confirm in Gloam account", "Sending on Solana"], 0)), "Confirm in Gloam account", "an ask in the wallet keeps its name");
eq(wp.shortStep(wait(["Paying privately", "Updating your private balance"], 0)), "Preparing", "a long step reads as one word");
eq(wp.shortStep(wait(["Paying privately", "Updating"], 0, "Sending to Solana")), "Sending", "handing it over reads Sending");
eq(wp.shortStep(wait(["Paying privately", "Updating"], 0, "Waiting for Solana to confirm", true)), "Sent", "Sent once it was taken");
eq(wp.shortStep(wait(["Paying privately", "Updating"], 0, "Waiting for Solana to confirm")), "Preparing", "never Sent before it was taken");
eq(wp.shortStep(wait(["Claiming it privately"], 0, undefined, true)), "Claiming", "a claim is never Sent");
eq(wp.shortStep(wait(["Taking it back on Stellar"], 0, undefined, true)), "Taking it back", "nor is a take back");
eq(wp.shortStep(wait(["Making the proof", "Confirm in Freighter", "Waiting for Stellar"], 2)), "Confirming", "a signed add never goes back to Preparing");
const legs = ["On its way to Stellar", "Arriving on Stellar", "Making the proof", "Confirm in Freighter", "Waiting for Stellar"];
eq(legs.map((_, i) => wp.shortStep(wait(legs, i))).join(), "On its way,Arriving,Preparing,Confirm in Freighter,Confirming", "a bring-in still to be added is never Sent");
eq(wp.shortStep(wait(legs, 0, "Checking that transaction")), "Checking", "nor on its way before it is found");
eq(wp.shortStep(wait(["On its way to Starknet"], 0, undefined, true)), "Sent", "one Gloam finishes alone is Sent");
eq(wp.shortStep(wait(["Adding"], 0, "It didn't reach Solana. Confirm it again in Phantom")), "Confirm again", "a second ask is short too");
eq(wp.shortStep(wait(["Setting up"], 0, "Sign once more, so Gloam knows your wallet signs the same way each time")), "Confirm in your wallet", "a long ask is cut to a short one");
ok(["Preparing", "Sending", "Sent", "Checking", "Confirm again", "Confirm in your wallet"].every((w) => w.split(" ").length <= 4), "every word on a button is short");
eq([wp.blocksLeft("3 more blocks"), wp.blocksLeft("One more block"), wp.blocksLeft("A few more blocks"), wp.blocksLeft(undefined)], [3, 1, null, null], "blocks read from the wait's words");
{
  const steps = ["Waiting for Starknet", "Paying privately"];
  const a = wp.waitProgress(wait(steps, 0), { left: 10, first: 10 });
  const b = wp.waitProgress(wait(steps, 0), { left: 4, first: 10 });
  const c = wp.waitProgress(wait(steps, 1));
  const d = wp.waitProgress(wait(steps, 1, undefined, true));
  ok(a < b && b < c && c <= d, `the bar only moves forward as blocks and steps go by (${a.toFixed(2)} < ${b.toFixed(2)} < ${c.toFixed(2)} <= ${d.toFixed(2)})`);
  ok(wp.waitProgress(wait(steps, 0, undefined, true)) >= 0.7, "Sent is most of the way");
  ok([a, b, c, d].every((p) => p > 0 && p < 1), "never empty, never full: the done screen is full");
}

// ---------------------------------------------------------------- the screens (source)

console.log("The screens");
const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
const vault = src("components/app/SolanaVault.tsx");
const spend = vault.slice(vault.indexOf("function SolanaSpendView"), vault.indexOf("// ---------------------------------------------------------------- Send from your wallet"));
const send = vault.slice(vault.indexOf("function SolanaSendView"), vault.indexOf("// ---------------------------------------------------------------- Receive"));
ok(/const \[to, setTo\] = useState\(from\?\.to \?\? ""\);/.test(spend) && /const from = kind === "cashout" \? carried : null;/.test(spend) && !/useState\(kind === "cashout" \? own/.test(spend), "Cash out starts empty, never on the wallet it came from");
ok((vault.match(/carried = \{/g) ?? []).length === 1 && /sol\.error\.message === SOLANA_NO_PRIVATE_ACCOUNT_MESSAGE && \(\s*<CashOutInstead to=\{target\} onOpen=\{\(\) => \(carried = \{ to: target, assetId: asset\.id \}\)\}/.test(spend), "an address comes along from Pay only once it is known to have no private account");
ok(/target === tried && sol\.error\?\.kind === "pay"/.test(spend), "and only the address that answer was about");
ok(/carried = null;\s*\}, \[\]\);/.test(spend), "for that one step");
ok(/onClick=\{\(\) => setTo\(own\)\}[\s\S]{0,120}My wallet/.test(spend), "\"My wallet\" is one tap away");
ok(spend.includes('"Paste any Solana address"') && spend.includes('"To any Solana wallet"'), "the To field invites any address");
ok(spend.includes("`Cash out to ${walletName}`") && spend.includes("`Cash out to ${shortSol(target)}`"), "the button names where it goes");
ok(spend.includes("It went to {walletName}") && spend.includes("`It went to ${shortSol(target)}, public there like any Solana transfer.`"), "the success names where it went, and that it is public there");
ok(spend.includes("Public at the address it reaches"), "the note says a cash out is public at that address");
ok(/<FadingHint key=\{target\}>/.test(spend) && !/bg-warn-soft[^"]*"[^>]*>\s*This is/.test(spend), "cashing out to your own wallet is a light hint that fades, not a banner");
ok(/kind="send"/.test(send) && send.includes("solanaSendTargetProblem(target, from, sol.address)") && send.includes("addSolMessage(add, walletName)"), "Send from your wallet checks the address and says what SOL to add");
ok(/fresh\?\.error[\s\S]{0,80}"Check the address"[\s\S]{0,80}!q[\s\S]{0,40}"Checking the address"[\s\S]{0,80}add > 0n[\s\S]{0,40}"Add SOL for the network fee"/.test(send), "its button waits on the read, and never goes with too little SOL");
ok(/if \(id === "send"\) return sol\.main \? <SolanaSendView \/> : <SolanaGate \/>;/.test(vault), "a public send needs only the wallet, not the private account");
// Money in the public wallet and none private: said on Home, and on Pay and Cash out with both ways it moves.
{
  const { createElement: h } = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { EmptyBalanceCard, publicMoneyLine } = await import("../src/components/app/SolanaParts");
  const { ringsAssets } = await import("../src/lib/solanaRings/config");
  const said = (main: string, rest: string | null, hidden = false) => publicMoneyLine({ main, rest }, hidden);
  ok(said("$50.75", null) === "Your $50.75 is in your public wallet below. Add it to make it private.", "Home says where the money is");
  ok(said("$50.74", "+ 0.02 SOL") === "Your $50.74 + 0.02 SOL is in your public wallet below. Add it to make it private.", "with what has no price yet");
  ok(said("$50.75", null, true) === "Your money is in your public wallet below. Add it to make it private.", "and no figure while amounts are hidden");
  ok(said("$0.00", null) === null && said("$0.00", null, true) === null, "nothing said of an empty wallet");
  const held = { asset: ringsAssets("mainnet").find((a) => a.id === "usdc")!, raw: 50_740_000n };
  const empty = (p: Partial<Parameters<typeof EmptyBalanceCard>[0]>) => renderToString(h(EmptyBalanceCard, { kind: "cashout", held, hidden: false, onReceive: () => {}, ...p }));
  const words = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, "|");
  const links = (html: string) => [...html.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => `${m[2]} ${m[1]!.replace(/&amp;/g, "&")}`).join(", ");
  const out = empty({});
  ok(words(out).includes("You have 50.74 USDC in your public wallet."), "an empty Cash out says what the wallet holds");
  ok(links(out) === "Send publicly /app/vault?tab=send&asset=usdc, Add privately /app/vault?tab=shield&asset=usdc", "with Send publicly, then Add privately, for that asset");
  ok(links(empty({ kind: "pay" })) === "Add privately /app/vault?tab=shield&asset=usdc, Send publicly /app/vault?tab=send&asset=usdc", "Pay leads with adding it");
  const sealed = words(empty({ hidden: true }));
  ok(!sealed.includes("50.74") && sealed.includes("USDC in your public wallet."), "hidden amounts stay hidden");
  const bare = empty({ held: null });
  ok(words(bare).includes("Add money first, or share your private address to get paid.") && />Receive<\/button>/.test(bare) && links(bare) === "Add money /app/vault?tab=shield", "with an empty wallet too, the screen it was");
  // Pay's way to a wallet outside Gloam: Cash out.
  const { AnyAddressChoice, CashOutInstead } = await import("../src/components/app/SolanaVault");
  const any = renderToString(h(AnyAddressChoice));
  ok(/^<a[^>]*href="\/app\/vault\?tab=move&amp;mode=cashout"/.test(any) && words(any).includes("Any Solana address") && words(any).includes("It arrives as public money"), "Pay offers any Solana address, said to arrive as public money, through Cash out");
  ok(/<\/div>\s*<AnyAddressChoice \/>\s*\{byLink && \(/.test(spend) && /kind === "pay" && !SOLANA_CLAIM_LINKS_ENABLED && <AnyAddressChoice \/>/.test(spend), "under its two private choices, or under the address while claim links are off");
  const instead = renderToString(h(CashOutInstead, { to: "7Gh4nW2pKqYd5cRtLm9sVbXeJ8uFzA3iToPqN6kDx9Qa", onOpen: () => {} }));
  ok(links(instead.replace(/<!-- -->/g, "")) === "Cash out to 7Gh4...x9Qa /app/vault?tab=move&mode=cashout", "a wallet with no private account gets Cash out to it, and its address stays out of the address bar");
  const { ringsErrorMessage } = await import("../src/lib/solanaRings/client");
  const { SOLANA_NO_PRIVATE_ACCOUNT_MESSAGE } = await import("../src/lib/solanaRings/config");
  ok(ringsErrorMessage({ code: "WALLET_BUILD_TRANSFER", causeCode: "WALLET_RECIPIENT_NOT_REGISTERED" }) === SOLANA_NO_PRIVATE_ACCOUNT_MESSAGE, "the same words Pay looks for");
  const home = src("components/app/SolanaPortfolioView.tsx");
  ok(home.includes("publicMoneyLine(walletParts, hidden) ??"), "Home shows that line while the private balance is empty");
  ok(/r\.raw > 0n && \(\s*<IntentLink href=\{sendAssetHref\(r\.id\)\}[^>]*>\s*Send publicly/.test(home), "a wallet row with money in it can be sent publicly from Home");
  ok(/get\("asset"\);[\s\S]{0,160}ringsAssets\(\)\.find\(\(a\) => a\.id === want\)/.test(send), "and the send opens on that asset");
}
const { SOLANA_VAULT_ACTIONS, missingOnSolana } = await import("../src/lib/solanaRings/vaultActions");
ok(SOLANA_VAULT_ACTIONS.some((a) => a.id === "send") && missingOnSolana("send") === null, "Public send is on Solana's action list");
const HIDES_WHO = /\b(hide|hides|hidden|private|anonymous|untraceable)\b[^.]*\b(sender|recipient|who paid|whom)\b/i;
for (const f of ["components/app/SolanaVault.tsx", "lib/solanaRings/publicSend.ts", "lib/solanaRings/vaultActions.ts"]) {
  const code = src(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  ok(!code.includes("\u2014") && !/happy to/i.test(code), `${f}: no em dash`);
  ok(!code.split(/(?<=[.!?])\s+/).some((s) => HIDES_WHO.test(s)), `${f}: never says who is hidden`);
  ok(!/Helius|Turnkey|StarkWare/.test(code.replace(/import[^;]+;/g, "").replace(/@heliuslabs\/spr[^"]*/g, "")), `${f}: names no provider on screen`);
}

// Starknet's cash out, the same fixes (components/app/StarknetVault).
{
  const sv = src("components/app/StarknetVault.tsx");
  const snSpend = sv.slice(sv.indexOf("function StarknetSpendView"), sv.indexOf("// ---------------------------------------------------------------- Receive"));
  ok(/const \[to, setTo\] = useState\(""\);/.test(snSpend), "Starknet: Cash out starts empty");
  ok(/const mine = !pay && sn\.native \? sn\.native\.address : null;/.test(snSpend) && /setTo\(mine\)[\s\S]{0,120}My Starknet wallet/.test(snSpend), "Starknet: a connected Starknet wallet is one tap away");
  ok(snSpend.includes("`Cash out to ${shortStark(to)}`") && snSpend.includes('"Cash out to your Starknet wallet"'), "Starknet: the button names where it goes");
  ok(snSpend.includes("Public at that address") && !snSpend.includes("never which account it came from"), "Starknet: a cash out is public at that address, with no claim about the sender");
  ok(snSpend.includes("public there like any transfer"), "Starknet: the success says it is public there");
  ok(/<FadingHint key=\{to\}/.test(snSpend), "Starknet: your own wallet is a light hint that fades");
  const parts = src("components/app/StarknetParts.tsx");
  ok(/shortStep\(task!\)/.test(parts) && !/task!\.steps\[task!\.at\]/.test(parts), "Starknet: the button says a word, never the step's sentence");
  ok(/placeholder="0\.00"/.test(parts) && /onClick=\{\(e\) => focusAmountFrom\(e, id\)\}/.test(parts), "Starknet: the amount reads as an input, and a tap on its card focuses it");
}
{
  const sp = src("components/app/SolanaParts.tsx");
  ok(/placeholder="0\.00"/.test(sp) && /onClick=\{\(e\) => focusAmountFrom\(e, id\)\}/.test(sp) && sp.includes("caret-foreground") && sp.includes("focus:border-foreground"), "Solana: the amount reads as an input (0.00, a caret, an underline that firms), a tap on its card focuses it");
  ok(/role="progressbar"/.test(sp) && /aria-valuenow=\{Math\.round\(p \* 100\)\}/.test(sp) && !/animate-(pulse|ping)|indeterminate/.test(sp.slice(sp.indexOf("export function SolanaSteps"), sp.indexOf("export function SolanaActionButton"))), "the wait is a determinate bar, never an endless loader");
}

console.log(`selftest-solana-public-send: ${n} checks passed`);
process.exit(0);
