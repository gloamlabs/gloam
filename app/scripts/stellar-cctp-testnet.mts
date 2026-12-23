/**
 * Live, on testnets with throwaway keys made here: USDC from a private Stellar balance to Arc
 * testnet and back, through the app's own engine (lib/stellarPrivate/cctpClient), its routes
 * (api/stellar/cctp) and Circle. Arc testnet takes USDC as gas, so the cash out pays for the way
 * back. No existing wallet, key or money is used. The routes run in this process with a relay key
 * made here; the only page left out is the screen itself.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/stellar-cctp-testnet.mts testnet
 */
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { Asset, Keypair, Networks, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk/base";
import { Server } from "@stellar/stellar-sdk/rpc";
import { createPublicClient, createWalletClient, defineChain, encodeFunctionData, erc20Abi, http, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

if (process.argv[2] !== "testnet") throw Error("Say testnet: this sends real testnet transactions.");
const local = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? local("./server-only-stub.cjs") : resolve.call(this, req, ...rest);
};
// The proof files as this checkout serves them, where the page and the relay look for them.
const CIRCUITS = "https://www.gloam.trade/circuits";
const online = globalThis.fetch;
globalThis.fetch = async (u, init) => String(u).startsWith(CIRCUITS)
  ? new Response(await readFile(local("../public/circuits" + String(u).slice(CIRCUITS.length))))
  : online(u, init);
const main = Keypair.random();
Object.assign(process.env, {
  GLOAM_PARTNERS_STORE: "memory", GLOAM_RATE_LIMIT_KEY: randomBytes(32).toString("hex"), NEXT_PUBLIC_STELLAR_TESTNET: "1",
  GLOAM_STELLAR_RELAYER_SECRET: main.secret(), STELLAR_RELAY_CHANNELS: "4",
});

// What a route leaves for after its answer (next/server `after`): run here, or dropped as if the server had stopped.
Object.assign(globalThis, { AsyncLocalStorage }); // Next's own server sets this before anything loads.
type Scope = { run<T>(store: unknown, f: () => T): T };
const { workAsyncStorage } = (await import("next/dist/server/app-render/work-async-storage.external.js")) as unknown as { workAsyncStorage: Scope };
const { workUnitAsyncStorage } = (await import("next/dist/server/app-render/work-unit-async-storage.external.js")) as unknown as { workUnitAsyncStorage: Scope };
const afters: Promise<unknown>[] = [];
let dropAfter = false;
const scope = { afterContext: { after: (task: unknown) => { if (!dropAfter) afters.push(typeof task === "function" ? (task as () => Promise<unknown>)() : Promise.resolve(task)); } } };

const { activate, balances } = await import("../src/lib/stellarWallet");
type SignTrust = import("../src/lib/stellarWallet").SignTrust;
const { currentVault } = await import("../src/lib/stellarPrivate/deployment");
const { cashOutFeeBps, execute, statement } = await import("../src/lib/stellarPrivate/flow");
type Intent = import("../src/lib/stellarPrivate/flow").Intent;
type Request_ = import("../src/lib/stellarPrivate/flow").Request;
const { openAccount } = await import("../src/lib/stellarPrivate/keys");
const { makeMove } = await import("../src/lib/stellarPrivate/moves");
const { httpRelay } = await import("../src/lib/stellarPrivate/relayClient");
const { loadFiles, proveLocal } = await import("../src/lib/stellarPrivate/proofEngine");
const { outCosts, forwardFeeOf, stellarCctp, CCTP_PATHS } = await import("../src/lib/stellarPrivate/cctp");
const { checkEvmBurn, evmBurn } = await import("../src/lib/stellarPrivate/cctpIn");
const { contractBalances } = await import("../src/lib/stellarPrivate/flow");
const client = await import("../src/lib/stellarPrivate/cctpClient");
const { evmMessenger } = await import("../src/lib/cctp");

const handlers: Record<string, { GET?: (r: Request) => Promise<Response>; POST?: (r: Request) => Promise<Response> }> = {
  [CCTP_PATHS.info]: await import("../src/app/api/stellar/cctp/route"),
  [CCTP_PATHS.message]: await import("../src/app/api/stellar/cctp/message/route"),
  [CCTP_PATHS.receive]: await import("../src/app/api/stellar/cctp/receive/route"),
  [CCTP_PATHS.out]: await import("../src/app/api/stellar/cctp/cash-out/route"),
  [CCTP_PATHS.send]: await import("../src/app/api/stellar/cctp/send/route"),
  "/api/stellar/relay": await import("../src/app/api/stellar/relay/route"),
};
/** The page's fetch: Gloam's routes answer in this process. The origin is where the relay reads the circuits from. */
const forgets = new Set<string>();
const fetcher = (async (u: unknown, init?: RequestInit) => {
  const url = new URL(String(u), "https://www.gloam.trade");
  const route = handlers[url.pathname]!;
  if (url.pathname === CCTP_PATHS.send && init?.body && forgets.has((JSON.parse(String(init.body)) as { address?: string }).address ?? ""))
    return Response.json({ ok: false, error: { code: "unknown_exit", message: "Gloam has no record of that address." } }, { status: 404 });
  const { signal: _signal, credentials: _c, cache: _k, referrerPolicy: _p, ...rest } = init ?? {};
  void _signal; void _c; void _k; void _p;
  const req = new Request(url, rest);
  return workAsyncStorage.run(scope, () => workUnitAsyncStorage.run({ type: "request" }, () => (init?.method === "POST" ? route.POST! : route.GET!)(req)));
}) as typeof fetch;
const r = { fetcher };

const started = Date.now();
const say = (...a: unknown[]) => console.log(((Date.now() - started) / 1000).toFixed(0).padStart(4) + "s", ...a);
const signal = new AbortController().signal;
const vault = currentVault("testnet")!, cctp = stellarCctp("testnet");
const arc = cctp.chains.find((c) => c.chainId === 5042002)!;
const usdcAsset = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
assert.equal(usdcAsset.contractId(Networks.TESTNET), vault.assets.USDC);
const rpc = new Server("https://soroban-testnet.stellar.org");
say("vault", vault.contract, "factory", cctp.exitFactory);

assert.ok((await client.readCctpInfo("testnet", r)).on, "the routes answer here");

const wallet = Keypair.random();
await Promise.all([main, wallet].map((k) => activate(k.publicKey(), signal)));
const buy = new TransactionBuilder(await rpc.getAccount(wallet.publicKey()), { networkPassphrase: Networks.TESTNET, fee: "1000" })
  .addOperation(Operation.changeTrust({ asset: usdcAsset }))
  .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "400", destination: wallet.publicKey(), destAsset: usdcAsset, destAmount: "7", path: [] }))
  .setTimeout(120).build();
buy.sign(wallet);
const bought = await rpc.sendTransaction(buy);
for (let i = 0; i < 20 && (await rpc.getTransaction(bought.hash)).status !== "SUCCESS"; i++) await new Promise((x) => setTimeout(x, 1500));
const usdcOf = async () => Math.round(Number((await balances(wallet.publicKey(), signal))!.usdc) * 1e7);
assert.equal(await usdcOf(), 70_000_000, "bought 7 test USDC");

const files = new Map<string, ReturnType<typeof loadFiles>>();
const prove: Request_["prove"] = async (job) => {
  if (!files.has(job.circuit)) files.set(job.circuit, loadFiles(job.circuit, CIRCUITS));
  return proveLocal(job, await files.get(job.circuit)!);
};
const sign: SignTrust = async (xdr) => { const tx = new Transaction(xdr, Networks.TESTNET); tx.sign(wallet); return tx.toXDR(); };
const seed = new Uint8Array(randomBytes(32));
const keys = openAccount(seed, vault);
const run = (intent: Intent, own: Partial<Request_> = {}) =>
  execute({ keys, intent, prove, signal, from: wallet.publicKey(), relay: httpRelay("/api/stellar/relay", fetcher), progress: () => {}, pending: () => {}, ...own }, sign);
const spendable = async () => (await statement(keys, signal)).notes.reduce((n, x) => n + x.amount, 0n);
say("shielded 7 USDC", await run({ kind: "shield", symbol: "USDC", amount: 70_000_000n }));

const arcChain = defineChain({ id: arc.chainId, name: "Arc testnet", nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 }, rpcUrls: { default: { http: ["https://arc-testnet.drpc.org"] } } });
const person = privateKeyToAccount(generatePrivateKey());
const arcRead = createPublicClient({ chain: arcChain, transport: http() });
const arcUsdc = `0x${arc.usdc.slice(-40)}` as Hex;
const onArc = () => arcRead.readContract({ address: arcUsdc, abi: erc20Abi, functionName: "balanceOf", args: [person.address] });

/** A browser's storage. */
const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const feeBps = await cashOutFeeBps(vault);
/** What the Cash out screen does, up to the money being at the exit. */
async function cashOut(value: bigint, store: Awaited<ReturnType<typeof client.exitStore>>) {
  const info = await client.readCctpInfo("testnet", r);
  const forward = forwardFeeOf(info, arc.domain);
  assert.ok(info.on && forward, "Gloam's route answers with Circle's fee");
  const shown = outCosts(value, feeBps, forward)!;
  const { costs, exit } = await client.planOut({ keys, dest: arc, typed: person.address, value, arrives: shown.arrives, feeBps, store, ...r });
  const hash = await makeMove({
    symbol: "USDC", asset: vault.assets.USDC!,
    read: async () => (await statement(keys, signal)).notes,
    run: (intent) => run(intent, intent.kind === "arrange" ? {} : { relay: exit.relay(), proved: exit.proved }),
  }, { kind: "cash", amount: costs.gross, to: exit.to, feeBps });
  return { hash, costs, exit };
}

// ------------------------------------------------------------------ out, start to end
const store = await client.exitStore(keys, memory());
let at = Date.now();
const one = await cashOut(40_000_000n, store);
say("cash out landed at the exit", one.hash, one.exit.id, `(${((Date.now() - at) / 1000).toFixed(0)}s with splitting the note)`);
at = Date.now();
const sent = await client.carryOut(keys, one.exit.terms, store, (burn) => say("sent on", burn, `(${((Date.now() - at) / 1000).toFixed(0)}s)`), r);
assert.ok(sent.burn && sent.delivered, "Circle delivered it");
say("delivered on Arc", `(${((Date.now() - at) / 1000).toFixed(0)}s after the cash out)`);
await Promise.all(afters);
assert.equal(await onArc(), one.costs.arrives / 10n, "exactly what the screen said");
assert.equal(await client.sendOn(keys, one.exit.terms, store, r), sent.burn, "asked again, it answers the same burn");
assert.deepEqual(await client.onTheirWay(keys, store), []);
assert.deepEqual(await client.openExits(keys, store, r), [], "nothing is left on the way");

// ------------------------------------------------------------------ out, stopped half way, then found by another device
dropAfter = true;
const two = await cashOut(20_000_000n, store);
dropAfter = false;
say("a second cash out landed, and everything after it stopped", two.hash, two.exit.id);
const again = openAccount(seed, vault), blank = await client.exitStore(again, memory());
const [found] = await client.openExits(again, blank, r);
assert.deepEqual([found!.exit, found!.amount, found!.terms, found!.to?.toLowerCase()], [two.exit.id, two.costs.net, two.exit.terms, person.address.toLowerCase()]);
say("the same account on another device finds it, with its terms from Gloam");
forgets.add(two.exit.id);
const [lost] = await client.openExits(again, blank, r);
assert.equal(lost!.terms, null);
at = Date.now();
assert.deepEqual(await client.findLost(again, lost!, { dest: arc, typed: person.address }), two.exit.terms);
say("and without Gloam's record, from the address alone", `(${Date.now() - at} ms)`);
const [a, b] = await Promise.all([client.sendOn(again, two.exit.terms, blank, r), client.sendOn(keys, two.exit.terms, store, r)]);
assert.equal(a, b, "two devices at once: one burn");
const before = await onArc();
assert.equal((await client.followOut(keys, a!, two.exit.id, store, r)).status, "delivered");
assert.equal((await onArc()) - before, two.costs.arrives / 10n);
assert.equal((await contractBalances(vault, "USDC", [one.exit.id, two.exit.id])).size, 0);
say("sent on once and delivered", a);

// ------------------------------------------------------------------ in
const amount = 3_000_000n;
const info = await client.readCctpInfo("testnet", r);
const bps = info.sources.find((s) => s.domain === arc.domain)!.fastBps!;
const terms = { cctp, source: arc, to: wallet.publicKey(), amount, bps };
const burn = evmBurn(terms);
checkEvmBurn(burn, terms);
const arcWallet = createWalletClient({ account: person, chain: arcChain, transport: http() });
const send = async (to: Hex, data: Hex) => {
  const hash = await arcWallet.sendTransaction({ to, data });
  assert.equal((await arcRead.waitForTransactionReceipt({ hash })).status, "success");
  return hash;
};
await send(arcUsdc, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [evmMessenger(arc) as Hex, amount] }));
const tx = await send(burn.to as Hex, burn.data);
say("burned 3 USDC on Arc", tx);
const kept = memory(), pending = { domain: arc.domain, chainId: arc.chainId, tx, amount: String(amount), to: wallet.publicKey(), at: Date.now() };
client.keepPendingIn("testnet", pending, kept);
at = Date.now();
const [waiting] = client.pendingIns("testnet", kept);
const had = await usdcOf();
const landed = await client.deliverIn("testnet", waiting!, arc, (n) => say(n ? "arriving on Stellar" : "waiting for Circle"), r);
assert.deepEqual([landed.to, landed.amount], [wallet.publicKey(), amount * 10n]);
assert.equal((await usdcOf()) - had, Number(landed.amount));
say("in the Stellar wallet", landed.hash, `(${((Date.now() - at) / 1000).toFixed(0)}s)`);
assert.deepEqual(await client.deliverIn("testnet", waiting!, arc, () => {}, r), landed, "asked again, it answers the same and pays nothing twice");
assert.equal((await usdcOf()) - had, Number(landed.amount));
const private0 = await spendable();
say("added privately", await run({ kind: "shield", symbol: "USDC", amount: landed.amount }));
assert.equal((await spendable()) - private0, landed.amount);
await Promise.all(afters);
say("relay spent", (10_000 - Number((await balances(main.publicKey(), signal))!.xlm)).toFixed(2), "test XLM, its sending accounts included");
say("done");
