/**
 * Off the normal test run: a payroll run that pays its own gas, whole, on a local copy of
 * Base. The live post-quantum vault and verifiers, the live GloamProofStage, real proofs, the
 * app's own engine (lib/payroll), gas steps (lib/payrollGasRun) and relay client, and the
 * relay's own routes with a throwaway key:
 *   a real deposit, the price, the exact amount set aside, its cash out to the treasury, the
 *   pass, then two people paid against it with the shared hourly limit too small for them;
 *   and the same once more with the relay's answer to the cash out lost on the way.
 * Checked on the chain: what the treasury got, that it was paid once a run, both payments in
 * the vault, and that the employer's wallet appears in none of it.
 *
 * Nothing is sent to a real network: every chain call goes to the local copy.
 * FORK_URL picks the RPC it is made from. FORK_PIN=<file> keeps the block and the site's
 * public copies of the vault between runs, so later ones read what anvil saved.
 *
 *   ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/fork-payroll-gas.mts
 */
import "./browser-shim.mts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, encodeFunctionData, formatUnits, http, parseAbi, parseEventLogs, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const FORK = process.env.FORK_URL ?? "https://gateway.tenderly.co/public/base";
const PORT = 8793;
const ANVIL = `http://127.0.0.1:${PORT}`;
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const RICH: Address = "0x498581fF718922c3f8e6A244956aF099B2652b2b"; // Uniswap's pool manager: it holds USDC
const EMPLOYER: Address = "0x00000000000000000000000000000000de90517e";
const ETH_USD = 3_000;

const env = process.env as Record<string, string | undefined>;
for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "CHAINALYSIS_API_KEY"]) delete env[k];
env.SCREENING_CHAINALYSIS_ORACLE = "0";
env.GLOAM_PARTNERS_STORE = "memory";
env.NEXT_PUBLIC_MAINNET_ENABLED = "1";
env.NEXT_PUBLIC_PQ_VAULTS = "1";
env.GLOAM_RPC_URL_8453 = ANVIL;
env.GLOAM_RELAYER_PRIVATE_KEY = generatePrivateKey();
const RELAY = privateKeyToAccount(env.GLOAM_RELAYER_PRIVATE_KEY as Hex).address;
window.localStorage.setItem("gloam.network", "base-mainnet");

const t0 = Date.now();
const say = (s: string) => console.log(`${String(Math.round((Date.now() - t0) / 1000)).padStart(4)}s  ${s}`);

type Leaves = { items: { c: string[] }[]; leafCount: number; toBlock: string };
const real = globalThis.fetch;
const pinFile = env.FORK_PIN;
let pin: { block: string; live: Leaves; history: unknown };
if (pinFile && existsSync(pinFile)) pin = JSON.parse(readFileSync(pinFile, "utf8"));
else {
  const site = async (path: string) => (await real(`https://www.gloam.trade/api/${path}?network=base-mainnet`)).json();
  const [live, history] = await Promise.all([site("vault-leaves") as Promise<Leaves>, site("vault-history")]);
  pin = { block: (await createPublicClient({ transport: http(FORK) }).getBlockNumber()).toString(), live, history };
  if (pinFile) writeFileSync(pinFile, JSON.stringify(pin));
}

const anvil = spawn(`${homedir()}/.foundry/bin/anvil`, ["--fork-url", FORK, "--fork-block-number", pin.block, "--port", String(PORT), "--block-time", "2", "--mixed-mining", "--disable-min-priority-fee", "--silent"], { stdio: "ignore" });
process.on("exit", () => anvil.kill("SIGTERM"));

// ---------------------------------------------------------------- where every call goes

/** Base's own tip, not the 1 gwei anvil suggests (about 170 times Base's gas price). */
const TIP = 1_000_000n;
type Rpc = { id: number; method: string; params?: unknown[] };
const ask = async (r: Rpc) => (await real(ANVIL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(r) })).json();
async function chain(body: string): Promise<Response> {
  const asked = JSON.parse(body) as Rpc | Rpc[];
  const one = async (r: Rpc) => {
    if (r.method === "eth_maxPriorityFeePerGas") return { jsonrpc: "2.0", id: r.id, result: toHex(TIP) };
    if (r.method === "eth_gasPrice") {
      const { result } = (await ask({ ...r, method: "eth_getBlockByNumber", params: ["latest", false] })) as { result: { baseFeePerGas: Hex } };
      return { jsonrpc: "2.0", id: r.id, result: toHex(BigInt(result.baseFeePerGas) + TIP) };
    }
    // what anvil fills in for a send carries its own tip too
    if (r.method === "eth_fillTransaction") return ask({ ...r, params: [{ maxPriorityFeePerGas: toHex(TIP), ...(r.params![0] as object) }, ...r.params!.slice(1)] });
    return ask(r);
  };
  return Response.json(Array.isArray(asked) ? await Promise.all(asked.map(one)) : await one(asked));
}

/** The next cash out's answer is lost after the relay sent it, as when a connection drops. */
let loseCashOut = false;
let capAfterCashOut: string | null = null;
const seen = { transfers: 0, passes: 0, cashOuts: 0 };
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const to = String(input instanceof Request ? input.url : input);
  const at = new URL(to, "http://gloam.local");
  const headers = new Headers(init?.headers);
  headers.set("x-forwarded-for", "198.51.100.7");
  const local = () => new Request(`http://localhost${at.pathname}`, { method: "POST", headers, body: init?.body });
  if (at.pathname === "/api/relay/payroll-gas") return (await import("../src/app/api/relay/payroll-gas/route")).POST(local());
  if (at.pathname === "/api/relay") {
    const { readRelayBody } = await import("../src/lib/relay/body");
    const body = (await readRelayBody(local())) as { action?: string; gasPass?: unknown };
    const res = await (await import("../src/app/api/relay/route")).POST(local());
    say(`  the relay: ${body.action}${body.gasPass ? " with the pass" : ""}, ${res.status}`);
    if (!res.ok) say(`the relay refused a ${body.action}: ${(await res.clone().text()).slice(0, 200)}`);
    if (body.action === "transfer") seen.transfers++;
    if (body.gasPass) seen.passes++;
    if (body.action === "unshield") {
      seen.cashOuts++;
      if (res.ok && capAfterCashOut) env.GLOAM_RELAY_HOURLY_SPEND_8453 = capAfterCashOut;
      if (loseCashOut) {
        loseCashOut = false;
        throw new TypeError("fetch failed");
      }
    }
    return res;
  }
  if (at.pathname === "/api/vault-leaves") return Response.json(pin.live);
  if (at.pathname === "/api/vault-history") return Response.json(pin.history);
  if (at.pathname.startsWith("/circuits/")) return new Response(readFileSync(new URL(`../public${at.pathname}`, import.meta.url)));
  if (to.includes("symbol=ETHUSDT")) return Response.json({ price: String(ETH_USD) });
  const body = typeof init?.body === "string" ? init.body : "";
  if (body.includes('"jsonrpc"')) return chain(body);
  throw new TypeError("fetch failed");
}) as typeof fetch;

/** The app proves in a worker: the same files and prover, here on this thread. */
class InlineWorker {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: unknown = null;
  terminate() {}
  postMessage(m: { id: number; circuit?: "shield" | "transfer" | "unshield"; input?: Record<string, string | string[]> }) {
    void (async () => {
      if (!m.circuit) return this.onmessage?.({ data: { id: m.id, warmed: true } });
      try {
        const { proofBytes, publicSignals } = await (await proverFor(m.circuit))(m.input!);
        this.onmessage?.({ data: { id: m.id, proof: proofBytes, publicInputs: publicSignals } });
      } catch (e) {
        this.onmessage?.({ data: { id: m.id, error: (e as Error).message } });
      }
    })();
  }
}
Object.assign(globalThis, { Worker: InlineWorker, self: globalThis, location: { origin: "http://gloam.local" } });

const sdk = await import("@gloamtrade/sdk");
const { fetchPinned, pqFilesFor } = await import("../src/lib/pq/artifacts");
const { loadPqBackend } = await import("../src/lib/pq/backend");
const provers = new Map<string, Promise<import("@gloamtrade/sdk").Prover>>();
function proverFor(circuit: "shield" | "transfer" | "unshield") {
  const have = provers.get(circuit);
  if (have) return have;
  const made = (async () => {
    const f = pqFilesFor(circuit, "http://gloam.local/circuits");
    const [blob, wasm, prover] = await Promise.all([f.blob, f.wasm, f.prover].map((x) => fetchPinned(x.url, x.sha256)));
    return sdk.pqProver({ backend: await loadPqBackend(prover!), circuit, load: async () => ({ blob: blob!, wasm: wasm! }) });
  })();
  provers.set(circuit, made);
  return made;
}

const pub = createPublicClient({ transport: http(ANVIL, { timeout: 120_000 }) });
const raw = (method: string, params: unknown[] = []) => pub.request({ method: method as never, params: params as never }) as Promise<unknown>;
for (let i = 0; ; i++) {
  try {
    await pub.getChainId();
    break;
  } catch (e) {
    if (i > 60) throw e;
    await new Promise((r) => setTimeout(r, 500));
  }
}
const { getActiveNetwork, getNetwork } = await import("../src/lib/networks");
const net = getNetwork("base-mainnet");
assert.equal(getActiveNetwork().key, "base-mainnet");
assert.equal(net.proofSystem, "pq");
const VAULT = net.pool as Address;
say(`a copy of Base at block ${pin.block}, vault ${VAULT}`);

// ---------------------------------------------------------------- the employer's private balance

const erc20 = parseAbi(["function approve(address,uint256)", "function transfer(address,uint256)", "function balanceOf(address) view returns (uint256)"]);
const vault = parseAbi([
  "function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes proof) payable",
  "function commitmentSeen(bytes32) view returns (bool)",
  "event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)",
]);
async function as(what: string, from: Address, to: Address, data: Hex) {
  const hash = (await raw("eth_sendTransaction", [{ from, to, data, gas: toHex(12_000_000n), maxFeePerGas: toHex(1_000_000_000n), maxPriorityFeePerGas: toHex(TIP) }])) as Hex;
  for (;;) {
    const r = (await raw("eth_getTransactionReceipt", [hash])) as { status: Hex } | null;
    if (r) {
      assert.equal(r.status, "0x1", what);
      return say(what);
    }
    await new Promise((go) => setTimeout(go, 500));
  }
}
for (const who of [RICH, EMPLOYER]) await raw("anvil_impersonateAccount", [who]);
for (const who of [RICH, EMPLOYER, RELAY]) await raw("anvil_setBalance", [who, toHex(10n ** 18n)]);

const { saveLocalNote, loadLocalNotes, activeSpendableNotes } = await import("../src/lib/shield");
const { newBatch, runPayroll, loadBatches } = await import("../src/lib/payroll");
const { payrollGasDeps, fetchPayrollGas } = await import("../src/lib/payrollGasRun");
const { PAYROLL_GAS_TO } = await import("../src/lib/payrollGas");
const { relayTransfer, waitForTx } = await import("../src/lib/relay/client");
const { publicClientFor } = await import("../src/lib/rhClient");

const DEPOSIT = 100_000_000n;
const made = await sdk.makeBoundNotePoseidon(DEPOSIT, USDC);
const { proofBytes } = await (await proverFor("shield"))({
  commitment: made.commitmentField.toString(),
  amount: DEPOSIT.toString(),
  asset: BigInt(USDC).toString(),
  secret: made.secretField.toString(),
});
await as("the employer has 100 USDC", RICH, USDC, encodeFunctionData({ abi: erc20, functionName: "transfer", args: [EMPLOYER, DEPOSIT] }));
await as("the vault may take it", EMPLOYER, USDC, encodeFunctionData({ abi: erc20, functionName: "approve", args: [VAULT, DEPOSIT] }));
await as("100 USDC added privately, with a real proof", EMPLOYER, VAULT, encodeFunctionData({ abi: vault, functionName: "shieldBound", args: [USDC, DEPOSIT, made.commitment as Hex, proofBytes] }));
await saveLocalNote({
  id: "deposit",
  chainId: net.chainId,
  pool: VAULT,
  asset: USDC,
  amountWei: DEPOSIT.toString(),
  commitment: made.commitment as Hex,
  secret: made.secret as Hex,
  nullifier: sdk.fieldToHex(await sdk.noteNullifierPoseidon(made.secretField, made.commitmentField)),
  bound: true,
  scheme: "poseidon",
  from: EMPLOYER,
  createdAt: Date.now(),
  status: "open",
  source: "local",
});

// ---------------------------------------------------------------- the runs

const held = (who: Address) => pub.readContract({ address: USDC, abi: erc20, functionName: "balanceOf", args: [who] });
const balance = () => activeSpendableNotes(loadLocalNotes(EMPLOYER)).reduce((s, n) => s + BigInt(n.amountWei), 0n);
const usd = (v: bigint) => `$${formatUnits(v, 6)}`;
const client = publicClientFor(net);

function run(amounts: bigint[], gas: bigint) {
  const b = newBatch({
    title: "January",
    chainId: net.chainId,
    pool: VAULT,
    asset: USDC,
    employer: EMPLOYER,
    relay: true,
    rows: amounts.map((amount, i) => ({ line: i + 1, name: `Person ${i + 1}`, recipient: "", kind: "link" as const, amountInput: String(amount), amount, note: "", error: null })),
  });
  return { ...b, gas: { amount: gas.toString(), status: "due" as const } };
}
type Deps = Parameters<typeof runPayroll>[1];
const deps = (): Deps => ({
  client,
  submitMemo: null,
  onUpdate: () => {},
  shouldStop: () => false,
  submitTransfer: (a) => relayTransfer({ chainId: net.chainId, ...a }),
  waitForTx: (h: Hex) => waitForTx(h, undefined, client),
  gas: payrollGasDeps(net, USDC, EMPLOYER),
});

const first = await fetchPayrollGas({ chainId: net.chainId, asset: USDC, people: 2 });
say(`the price for 2 people: ${usd(BigInt(first.amount!))}, and the relay can pay ${first.most}`);
const price = BigInt(first.amount!);
// once its gas is paid, the shared hourly limit is next to nothing: only the pass gets the two payments through
capAfterCashOut = "0.000000001";

const before = { treasury: await held(PAYROLL_GAS_TO), relay: await pub.getBalance({ address: RELAY }), block: await pub.getBlockNumber() };
const done = await runPayroll(run([5_000_000n, 7_000_000n], price), deps());
say(`run one: ${done.status}, gas ${done.gas?.status}, ${done.rows.map((r) => r.status + (r.error ? ` (${r.error})` : "")).join(" and ")}`);
assert.equal(done.status, "done");
assert.equal(done.gas?.status, "paid");
assert.ok(done.gas?.pass?.token, "the run has its pass");
assert.deepEqual(done.rows.map((r) => r.status), ["paid", "paid"]);
for (const r of done.rows) assert.equal(await pub.readContract({ address: VAULT, abi: vault, functionName: "commitmentSeen", args: [r.paymentCommitment!] }), true);
const paidOut = (await held(PAYROLL_GAS_TO)) - before.treasury;
const took = BigInt(done.gas!.amount);
say(`the treasury got ${usd(paidOut)}; the private balance is ${usd(balance())}`);
/** What lands at once: the vault keeps its 0.5% and hands it to the same treasury when fees are collected. */
const lands = (raw: bigint) => raw - (raw * 50n) / 10_000n;
assert.equal(paidOut, lands(took));
assert.equal(balance(), DEPOSIT - 12_000_000n - took);
assert.deepEqual(seen, { transfers: 3, passes: 2, cashOuts: 1 });
const spentWei = before.relay - (await pub.getBalance({ address: RELAY }));
const cost = (Number(spentWei) / 1e18) * ETH_USD;
say(`the relay spent ${formatUnits(spentWei, 18)} ETH, $${cost.toFixed(4)}; the company paid ${usd(took)}`);
assert.ok(Number(took) / 1e6 >= cost, "what was paid covers what it cost");

capAfterCashOut = null;
env.GLOAM_RELAY_HOURLY_SPEND_8453 = "1";
loseCashOut = true;
const again = await runPayroll(run([3_000_000n], price), deps());
say(`run two, its cash out's answer lost: ${again.status}, gas ${again.gas?.status}, pass ${again.gas?.pass ? "in" : "missing"}`);
assert.equal(again.status, "done");
assert.ok(again.gas?.pass?.token);
assert.equal(seen.cashOuts, 2, "sent once");
assert.equal((await held(PAYROLL_GAS_TO)) - before.treasury, lands(took) + lands(BigInt(again.gas!.amount)));
assert.equal((await loadBatches(net.chainId, VAULT)).filter((b) => b.gas?.secret).length, 0, "no key is left in the stored runs");

// what the public sees: two cash outs to the treasury, and the employer nowhere
const logs = await pub.getLogs({ address: VAULT, fromBlock: before.block + 1n, toBlock: "latest" });
const outs = parseEventLogs({ abi: vault, logs, eventName: "Unshielded" });
assert.equal(outs.length, 2);
for (const o of outs) assert.equal(o.args.to.toLowerCase(), PAYROLL_GAS_TO.toLowerCase());
const text = JSON.stringify(logs, (_k, v) => (typeof v === "bigint" ? v.toString() : v)).toLowerCase();
assert.ok(!text.includes(EMPLOYER.slice(2).toLowerCase()), "the employer's wallet is in none of it");
say(`the vault's log: ${logs.length} entries, 2 cash outs to the treasury, the employer's wallet in none`);
console.log("\nall checks passed");
process.exit(0);
