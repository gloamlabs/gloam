/**
 * Self-test: the relay's side of a payroll run's gas (lib/relay/payrollGas), 1 January 2027.
 *
 *  - the quote: the people and the two moves, at the network's price now, in the run's own
 *    money, and how many people the relay's own gas covers. An asset with no price and a
 *    testnet are quoted nothing, and a coin price that can't be read is an error, never 0
 *  - the pass: only for one cash out of exactly what is said, from Gloam's vault to Gloam's
 *    treasury, that landed in the last day, and only to whoever holds the key of the entry
 *    it spent. Asked twice, it is the same pass, counted once. Without the transaction it is
 *    found in what the relay kept of its own send. The key is never kept
 *  - a payment with a pass is held against what the run paid: it goes on past the sender's
 *    share and the hourly limit, takes nothing from them, and stops counting there once the
 *    money is used up. A made-up pass, another run's token and a testnet's change nothing
 *
 * fetch is stubbed: an in-process fake chain, made-up prices, a throwaway relay key.
 * Nothing reaches any host.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-payroll-gas.mts
 */
import assert from "node:assert/strict";
import { encodeAbiParameters, pad, toEventSelector, toFunctionSelector, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";

// counted by the clock hour: this run's clock starts at 12:30 UTC, so no count starts over half way
const DAY_MS = 86_400_000;
const realNow = Date.now;
const toMidday = 12.5 * 3_600_000 - (realNow() % DAY_MS);
let skew = 0;
Date.now = () => realNow() + toMidday + skew;

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.CHAINALYSIS_API_KEY;
process.env.SCREENING_CHAINALYSIS_ORACLE = "0";
process.env.GLOAM_PARTNERS_STORE = "memory";
process.env.NEXT_PUBLIC_MAINNET_ENABLED = "1";
process.env.GLOAM_RELAYER_PRIVATE_KEY = generatePrivateKey();

const { fieldToHex, noteCommitmentPoseidon, noteNullifierPoseidon, randomSecretField } = await import("@gloamtrade/sdk");
const { getNetwork } = await import("../src/lib/networks");
const { PAYROLL_GAS_TO, payrollGasWei } = await import("../src/lib/payrollGas");
const { shieldTokensFor } = await import("../src/lib/tokens");
const { kv1, k } = await import("../src/lib/partnersKv");
const { inflightKey, recordSent } = await import("../src/lib/relay/inflight");
const { SENDER_SHARE_MESSAGE, SPEND_CAP_MESSAGE } = await import("../src/lib/relay/server");
const { POST: gasPost } = await import("../src/app/api/relay/payroll-gas/route");
const { POST: relayPost } = await import("../src/app/api/relay/route");

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const net = getNetwork("robinhood-mainnet");
const POOL = net.pool as Address;
const USDG = shieldTokensFor(net.chainId).find((t) => t.symbol === "USDG")!;
const GWEI = 1_000_000_000n;
const GAS = 1_800_000n;
const ETH_USD = 2_000;

// ---------------------------------------------------------------- fake chain

type Receipt = { status: "0x1" | "0x0"; logs: unknown[] };
const chain = { gasPrice: GWEI, balance: 10n ** 18n, prices: true, blockAt: 0, receipts: new Map<string, Receipt>() };
let sent = 0;
const word = (b: boolean) => "0x" + (b ? "1" : "0").padStart(64, "0");
const SPENT = toFunctionSelector("spent(bytes32)");
const Z32 = "0x" + "00".repeat(32);
const BLOOM = "0x" + "00".repeat(256);
const block = () => ({
  number: "0x10", hash: "0x" + "12".repeat(32), parentHash: Z32, nonce: "0x0000000000000000", sha3Uncles: Z32, logsBloom: BLOOM,
  transactionsRoot: Z32, stateRoot: Z32, receiptsRoot: Z32, miner: "0x" + "00".repeat(20), difficulty: "0x0", totalDifficulty: "0x0",
  extraData: "0x", size: "0x1", gasLimit: "0x1c9c380", gasUsed: "0x0", timestamp: toHex(Math.floor((chain.blockAt || Date.now()) / 1000)),
  baseFeePerGas: toHex(chain.gasPrice), transactions: [], uncles: [],
});
function answer(r: { method: string; params?: unknown[] }): unknown {
  switch (r.method) {
    case "eth_chainId":
      return toHex(net.chainId);
    case "eth_blockNumber":
      return "0x10";
    case "eth_getBlockByNumber":
      return block();
    case "eth_getTransactionCount":
      return toHex(sent);
    case "eth_maxPriorityFeePerGas":
      return "0x0";
    case "eth_gasPrice":
      return toHex(chain.gasPrice);
    case "eth_getBalance":
      return toHex(chain.balance);
    case "eth_estimateGas":
      return toHex(GAS);
    case "eth_call":
      return word(!String((r.params?.[0] as { data?: string }).data).startsWith(SPENT));
    case "eth_getTransactionByHash":
      return null;
    case "eth_sendRawTransaction": {
      const hash = `0x${(++sent).toString(16).padStart(64, "e")}`;
      chain.receipts.set(hash, { status: "0x1", logs: [] });
      return hash;
    }
    case "eth_getTransactionReceipt": {
      const hash = String(r.params?.[0]);
      const at = chain.receipts.get(hash);
      if (!at) return null;
      return {
        transactionHash: hash, transactionIndex: "0x0", blockHash: block().hash, blockNumber: "0x10", from: "0x" + "00".repeat(20), to: POOL,
        cumulativeGasUsed: toHex(GAS), gasUsed: toHex(GAS), effectiveGasPrice: toHex(chain.gasPrice), contractAddress: null,
        logsBloom: BLOOM, type: "0x2", ...at,
      };
    }
    default:
      throw new Error(`fake chain: ${r.method} not handled`);
  }
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const RPC = net.chain.rpcUrls.default.http[0]!.replace(/\/$/, "");
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = (typeof input === "string" ? input : input instanceof URL ? input.href : input.url).replace(/\/$/, "");
  if (url === RPC) {
    const body = JSON.parse(String(init?.body));
    const one = (r: { id: number; method: string; params?: unknown[] }) => ({ jsonrpc: "2.0", id: r.id, result: answer(r) });
    return json(Array.isArray(body) ? body.map(one) : one(body));
  }
  if (url.includes("symbol=ETHUSDT") && chain.prices) return json({ price: String(ETH_USD) });
  throw new TypeError("fetch failed");
}) as typeof fetch;

// ---------------------------------------------------------------- helpers

let ip = 0;
const post = async (handler: (r: Request) => Promise<Response>, path: string, body: unknown, from = `198.51.100.${++ip}`) => {
  const res = await handler(
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": from, "x-real-ip": from },
      body: JSON.stringify(body),
    })
  );
  return { status: res.status, ...((await res.json()) as Record<string, unknown>) } as Record<string, unknown> & { status: number };
};
const gas = (body: Record<string, unknown>, from?: string) => post(gasPost, "/api/relay/payroll-gas", { chainId: net.chainId, ...body }, from);
const quote = (people: unknown, asset: string = USDG.address, more = {}) => gas({ action: "quote", asset, people, ...more });
let n = 0;
const h32 = () => `0x${(++n).toString(16).padStart(64, "0")}` as Hex;
const pay = (from: string, gasPass?: unknown) =>
  post(relayPost, "/api/relay", {
    action: "transfer", chainId: net.chainId, proof: "0x" + "22".repeat(256), root: "0x" + "11".repeat(32), nullifier: h32(), commitments: [h32(), h32()],
    ...(gasPass ? { gasPass } : {}),
  }, from);

const UNSHIELDED = toEventSelector("Unshielded(bytes32,address,address,uint256)");
type Cash = { secret: Hex; asset: Address; amount: bigint; nullifier: Hex; tx: Hex };
/** A cash out that landed: what the vault logs for it, in a receipt of its own. */
async function cashOut(amount: bigint, over: { to?: Address; from?: Address; asset?: Address; status?: "0x1" | "0x0"; twice?: boolean } = {}): Promise<Cash> {
  const secret = await randomSecretField();
  const asset = over.asset ?? (USDG.address as Address);
  const nullifier = fieldToHex(await noteNullifierPoseidon(secret, await noteCommitmentPoseidon(secret, amount, asset)));
  const tx = `0x${(++n).toString(16).padStart(64, "c")}` as Hex;
  const log = {
    address: over.from ?? POOL, topics: [UNSHIELDED, nullifier, pad(asset), pad(over.to ?? PAYROLL_GAS_TO)], data: encodeAbiParameters([{ type: "uint256" }], [amount]),
    blockNumber: "0x10", transactionHash: tx, transactionIndex: "0x0", blockHash: "0x" + "12".repeat(32), logIndex: "0x0", removed: false,
  };
  chain.receipts.set(tx, { status: over.status ?? "0x1", logs: over.twice ? [log, { ...log, logIndex: "0x1" }] : [log] });
  return { secret: fieldToHex(secret), asset, amount, nullifier, tx };
}
const claim = (c: Cash, over: Record<string, unknown> = {}) => gas({ action: "claim", tx: c.tx, secret: c.secret, asset: c.asset, amount: c.amount.toString(), ...over });
const usd = (v: number) => BigInt(Math.round(v * 10 ** USDG.decimals));

// ---------------------------------------------------------------- the quote

await test("a quote is the people and the two moves at today's price, a fifth over, in the run's money", async () => {
  const q = await quote(10);
  const wei = payrollGasWei({ chainId: net.chainId, pq: net.proofSystem === "pq", people: 10, gasPriceWei: GWEI });
  assert.equal(q.status, 200);
  const dollars = (Number(wei) / 1e18) * ETH_USD;
  const asked = Number(q.amount) / 10 ** USDG.decimals;
  assert.ok(asked >= dollars && asked < dollars + 0.011, `${asked} for ${dollars}`);
  const eth = await quote(10, "0x0000000000000000000000000000000000000000");
  assert.ok(BigInt(eth.amount as string) >= wei && BigInt(eth.amount as string) < wei + 10n ** 12n + 1n, "in ETH, the gas itself");
});

await test("it says how many people the relay's own gas covers", async () => {
  chain.balance = payrollGasWei({ chainId: net.chainId, pq: net.proofSystem === "pq", people: 7, gasPriceWei: GWEI });
  assert.equal((await quote(200)).most, 7);
  chain.balance = 0n;
  assert.equal((await quote(1)).most, 0);
  chain.balance = 10n ** 18n;
});

await test("a testnet pays nothing, a token with no price pays nothing, a bad list is refused", async () => {
  const t = await quote(5, USDG.address, { chainId: getNetwork("robinhood").chainId });
  assert.deepEqual([t.status, t.amount], [200, null]);
  assert.equal((await quote(5, "0x00000000000000000000000000000000000000ee")).amount, null);
  for (const people of [0, 201, 1.5, "5", null]) assert.equal((await quote(people)).status, 400, String(people));
  assert.equal((await quote(5, "0x12")).status, 400);
  assert.equal((await gas({ action: "other" })).status, 400);
});

// ---------------------------------------------------------------- the pass

await test("a pass: only whoever holds the spent entry's key, the same one each time, and the key is never kept", async () => {
  const c = await cashOut(usd(20));
  const stranger = fieldToHex(await randomSecretField());
  assert.deepEqual([(await claim(c, { secret: stranger })).code], ["not_yours"]);
  const first = await claim(c);
  assert.equal(first.status, 200);
  assert.equal(first.tx, c.tx);
  const again = await claim(c);
  assert.equal(again.token, first.token);
  const [a, b] = await Promise.all([cashOut(usd(1)).then((x) => Promise.all([claim(x), claim(x)])), claim(c)]);
  assert.equal(a[0]!.token, a[1]!.token, "two at once get one pass");
  assert.equal(b.token, first.token);
  const kept = JSON.parse(String(await kv1(["GET", k("gaspass", net.chainId, c.tx)]))) as Record<string, unknown>;
  assert.deepEqual(Object.keys(kept).sort(), ["at", "gwei", "token"]);
  assert.equal(kept.gwei, 10_000_000, "$20 of gas at $2,000 is 0.01 ETH");
});

await test("not a payment of a run's gas: another address, another contract, one that reverted, two in one, a wrong amount", async () => {
  const code = async (c: Promise<Cash>, over = {}) => (await claim(await c, over)).code;
  assert.equal(await code(cashOut(usd(5), { to: "0x1111111111111111111111111111111111111111" })), "not_gas");
  assert.equal(await code(cashOut(usd(5), { from: "0x2222222222222222222222222222222222222222" })), "not_gas");
  assert.equal(await code(cashOut(usd(5), { status: "0x0" })), "not_gas");
  assert.equal(await code(cashOut(usd(5), { twice: true })), "not_gas");
  assert.equal(await code(cashOut(usd(5)), { amount: usd(500).toString() }), "not_yours");
  assert.equal(await code(cashOut(usd(5)), { tx: "0x" + "ab".repeat(32) }), "not_seen");
  assert.equal(await code(cashOut(usd(5)), { secret: "0x12" }), "bad_request");
});

await test("one older than a day is refused, so a record that ran out can't be counted again", async () => {
  const c = await cashOut(usd(5));
  chain.blockAt = Date.now() - 25 * 3_600_000;
  assert.equal((await claim(c)).code, "too_old");
  chain.blockAt = 0;
});

await test("with no transaction, it is found in what the relay kept of its own send", async () => {
  const c = await cashOut(usd(5));
  assert.equal((await claim(c, { tx: undefined })).code, "not_seen");
  await recordSent(inflightKey(net.chainId, c.nullifier), { from: PAYROLL_GAS_TO, nonce: 1, hash: c.tx });
  const r = await claim(c, { tx: undefined });
  assert.deepEqual([r.status, r.tx], [200, c.tx]);
});

// ---------------------------------------------------------------- payments held against it

const settle = () => new Promise((r) => setTimeout(r, 60));
/** Sends until one is refused, or `most` went. */
async function sendUntilRefused(from: string, most: number, pass?: unknown): Promise<{ went: number; why: unknown }> {
  for (let i = 0; i < most; i++) {
    const r = await pay(from, pass);
    await settle();
    if (r.status !== 200) return { went: i, why: r.error };
  }
  return { went: most, why: null };
}

await test("a paid run goes on past its share and the hourly limit, and takes nothing from everyone else", async () => {
  const c = await claim(await cashOut(usd(200))); // 0.1 ETH of gas: 55 payments at 0.0018
  const pass = { tx: c.tx, token: c.token };
  const paid = await sendUntilRefused("203.0.113.10", 30, pass);
  assert.deepEqual(paid, { went: 30, why: null }, "0.054 ETH, past the 0.02 an hour everyone shares");
  // the shared limit is untouched: a stranger still gets all of their share
  const stranger = await sendUntilRefused("203.0.113.20", 30);
  assert.ok(stranger.went >= 4 && stranger.went < 12, `${stranger.went}`);
  assert.equal(stranger.why, SENDER_SHARE_MESSAGE);
  // and with the stranger's share gone, the run still goes
  assert.equal((await sendUntilRefused("203.0.113.20", 3, pass)).went, 3);
  // in a gas spike one send can cost more than any shared budget, the one for sends that fail included: a paid one still goes
  const name = `GLOAM_RELAY_HOURLY_SPEND_${net.chainId}`;
  const was = process.env[name];
  process.env[name] = "0.000000001";
  try {
    assert.equal((await pay("203.0.113.21")).status, 429);
    assert.equal((await pay("203.0.113.21", pass)).status, 200);
  } finally {
    if (was === undefined) delete process.env[name];
    else process.env[name] = was;
  }
});

await test("used up, a pass is worth nothing more; a made-up one or another run's token never was", async () => {
  skew += 3_600_000;
  const small = await claim(await cashOut(usd(8))); // 0.004 ETH: two payments
  const other = await claim(await cashOut(usd(200)));
  const plain = await sendUntilRefused("203.0.113.30", 30);
  skew += 3_600_000;
  const used = await sendUntilRefused("203.0.113.30", 30, { tx: small.tx, token: small.token });
  assert.equal(used.went, plain.went + 2, "its two, then the same share as anyone");
  assert.ok(used.why === SENDER_SHARE_MESSAGE || used.why === SPEND_CAP_MESSAGE);
  for (const fake of [{ tx: other.tx, token: small.token }, { tx: h32(), token: "x" }, { tx: other.tx }, "pass", { tx: other.tx, token: `${String(other.token)}x` }]) {
    assert.equal((await pay("203.0.113.30", fake)).status, 429, JSON.stringify(fake));
  }
});

await test("a pass is good for 7 days", async () => {
  const c = await claim(await cashOut(usd(200)));
  const from = "203.0.113.40";
  skew += 6.9 * DAY_MS;
  await sendUntilRefused(from, 30);
  assert.equal((await pay(from, { tx: c.tx, token: c.token })).status, 200);
  skew += 0.2 * DAY_MS;
  await sendUntilRefused(from, 30);
  assert.equal((await pay(from, { tx: c.tx, token: c.token })).status, 429);
});

await test("a price that can't be read is an error, never a free run", async () => {
  chain.prices = false;
  skew += 2 * 3_600_000;
  const q = await quote(5);
  assert.deepEqual([q.status, q.code], [503, "no_price"]);
  chain.prices = true;
});

console.log(`\n${passed} payroll gas checks passed`);
process.exit(0);
