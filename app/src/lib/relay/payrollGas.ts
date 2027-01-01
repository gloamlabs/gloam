/**
 * The relay's side of payroll gas (lib/payrollGas). Server only.
 *
 *  - payrollGasQuote: what a run of `people` costs now, in the run's own asset.
 *  - claimGasPass: a cash out to Gloam's treasury landed, and whoever asks shows the key
 *    of the balance entry it spent. Only its payer has that key, so a stranger reading the
 *    transaction can't take the pass. The relay keeps what the payment was worth in gas.
 *  - gasPassOf: the pass a payment carries, if it is real. Its sends are held against
 *    what was paid (lib/relay/server holdSpend), and never more than that. Used up, a
 *    send falls back to the hourly limit everyone shares.
 *
 * Kept, under gloam:partners:v1:gaspass:<chainId>:<tx>: the pass's token, what it is
 * worth and when it was made, for 8 days. Never the key, the wallet or the IP.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { fieldToHex, hexToField, noteCommitmentPoseidon, noteNullifierPoseidon } from "@gloamtrade/sdk";
import { isAddress, parseAbi, parseEventLogs, type Address, type Hex, type PublicClient } from "viem";
import { loadBnbUsd, loadEthUsd, loadEurUsd, loadHypeUsd } from "../live-quotes";
import type { GloamNetwork } from "../networks";
import { assetInfo } from "../partners";
import { k, kv1 } from "../partnersKv";
import { PAYROLL_GAS_TO, assetInGas, gasInAsset, payrollGasMost, payrollGasWei, type GasPass, type PayrollGasQuote } from "../payrollGas";
import { vaultsOf } from "../pqVaults";
import { GAS_PASS_SEC, type PassBudget } from "./gasPass";
import { inflightKey, readSent } from "./inflight";

const cashOutEvent = parseAbi(["event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)"]);

/** How long after it landed a payment can be claimed. Shorter than the record is kept, so one is never counted twice. */
const CLAIM_WITHIN_SEC = 24 * 3600;
const KEEP_SEC = 8 * 86_400;

export class GasPassError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string
  ) {
    super(message);
  }
}

const micros = (usd: number | null): bigint | null => (usd !== null && Number.isFinite(usd) && usd > 0 ? BigInt(Math.round(usd * 1e6)) : null);

/** Prices change little in a minute, and a page asks again as its list grows. */
const PRICE_MS = 60_000;
const prices = new Map<string, { at: number; micros: bigint }>();
async function priced(symbol: string, load: () => Promise<number | null>): Promise<bigint | null> {
  const hit = prices.get(symbol);
  if (hit && Date.now() - hit.at < PRICE_MS) return hit.micros;
  const m = micros(await load().catch(() => null));
  if (m !== null) prices.set(symbol, { at: Date.now(), micros: m });
  return m;
}

/** The network's gas coin in micro-dollars, or null. Tempo pays its fees in dollar stablecoins. */
export async function gasCoinMicros(net: Pick<GloamNetwork, "family" | "primaryAsset">): Promise<bigint | null> {
  if (net.family === "tempo") return 1_000_000n;
  const symbol = net.primaryAsset.symbol;
  const load = { ETH: loadEthUsd, HYPE: loadHypeUsd, BNB: loadBnbUsd }[symbol];
  return load ? priced(symbol, load) : null;
}

type PricedAsset = { micros: bigint; decimals: number; stable: boolean };

/** What the run pays in, priced: a dollar stablecoin at $1, a euro one at the euro, the gas coin itself. Null for anything else. */
async function runAsset(net: GloamNetwork, asset: Address): Promise<PricedAsset | null> {
  if (BigInt(asset) === 0n) {
    const m = await gasCoinMicros(net);
    return m === null ? null : { micros: m, decimals: net.primaryAsset.decimals, stable: false };
  }
  const info = assetInfo(net, asset);
  if (!info) return null;
  if (info.stable) return { micros: 1_000_000n, decimals: info.decimals, stable: true };
  if (info.symbol === "EURC") {
    const m = await priced("EUR", loadEurUsd);
    return m === null ? null : { micros: m, decimals: info.decimals, stable: true };
  }
  return null;
}

/** An asset the relay has no price for runs as it did before: no charge, and the hourly limit everyone shares. */
function hasPrice(net: GloamNetwork, asset: Address): boolean {
  if (BigInt(asset) === 0n) return true;
  const info = assetInfo(net, asset);
  return Boolean(info && (info.stable || info.symbol === "EURC"));
}

export async function payrollGasQuote(
  net: GloamNetwork,
  asset: Address,
  people: number,
  read: { gasPrice: () => Promise<bigint>; balanceWei: () => Promise<bigint | null> }
): Promise<PayrollGasQuote> {
  if (net.testnet) return { amount: null, most: null };
  const pq = net.proofSystem === "pq";
  const [gasPriceWei, balanceWei, coinMicros, paidIn] = await Promise.all([
    read.gasPrice(),
    read.balanceWei().catch(() => null),
    gasCoinMicros(net),
    hasPrice(net, asset) ? runAsset(net, asset) : null,
  ]);
  const most = balanceWei === null ? null : payrollGasMost({ chainId: net.chainId, pq, balanceWei, gasPriceWei });
  if (!hasPrice(net, asset)) return { amount: null, most };
  if (coinMicros === null || paidIn === null) throw new GasPassError("Couldn't read the network cost right now. Try again in a minute.", 503, "no_price");
  const wei = payrollGasWei({ chainId: net.chainId, pq, people, gasPriceWei });
  return { amount: gasInAsset({ wei, coinMicros, assetMicros: paidIn.micros, decimals: paidIn.decimals, stable: paidIn.stable }).toString(), most };
}

// ---------------------------------------------------------------- the pass

type Kept = { token: string; gwei: number; at: number };
const keyOf = (chainId: number, tx: string) => k("gaspass", chainId, tx.toLowerCase());

function readKept(raw: unknown): Kept | null {
  if (typeof raw !== "string") return null;
  try {
    const v = JSON.parse(raw) as Partial<Kept>;
    return typeof v.token === "string" && Number.isSafeInteger(v.gwei) && Number.isSafeInteger(v.at) ? (v as Kept) : null;
  } catch {
    return null;
  }
}

const HASH = /^0x[0-9a-fA-F]{64}$/;

/**
 * The pass for a payment that landed. Asked again for the same one, it answers the same
 * pass: an answer that got lost costs nothing, and nothing is counted twice. Without `tx`
 * (the page closed before the relay's answer came back) it is looked up in what the relay
 * kept of its own send (lib/relay/inflight recordSent).
 */
export async function claimGasPass(
  net: GloamNetwork,
  body: { tx?: unknown; secret?: unknown; asset?: unknown; amount?: unknown },
  pub: Pick<PublicClient, "getTransactionReceipt" | "getBlock">
): Promise<GasPass> {
  const { secret, asset: saysAsset, amount: saysAmount } = body;
  if (
    typeof secret !== "string" ||
    !HASH.test(secret) ||
    (body.tx !== undefined && (typeof body.tx !== "string" || !HASH.test(body.tx))) ||
    typeof saysAsset !== "string" ||
    !isAddress(saysAsset, { strict: false }) ||
    typeof saysAmount !== "string" ||
    !/^[0-9]{1,77}$/.test(saysAmount)
  ) {
    throw new GasPassError("Invalid request.", 400, "bad_request");
  }
  if (net.testnet) throw new GasPassError("A testnet run pays no gas.", 400, "network");
  // only its payer knows the key of the entry it spent
  const commitment = await noteCommitmentPoseidon(hexToField(secret as Hex), BigInt(saysAmount), saysAsset as Address);
  const spent = fieldToHex(await noteNullifierPoseidon(hexToField(secret as Hex), commitment)).toLowerCase();
  const tx = (body.tx as Hex | undefined) ?? (await readSent(inflightKey(net.chainId, spent as Hex)).catch(() => null))?.hash;
  if (!tx) throw new GasPassError("That payment hasn't shown on the network yet. Try again shortly.", 409, "not_seen");
  const receipt = await pub.getTransactionReceipt({ hash: tx as Hex }).catch(() => null);
  if (!receipt) throw new GasPassError("That payment hasn't shown on the network yet. Try again shortly.", 409, "not_seen");
  const vaults = new Set(vaultsOf(net).map((v) => v.pool.toLowerCase()));
  const paid =
    receipt.status === "success"
      ? parseEventLogs({ abi: cashOutEvent, logs: receipt.logs, eventName: "Unshielded", strict: true }).filter(
          (l) => vaults.has(l.address.toLowerCase()) && l.args.to.toLowerCase() === PAYROLL_GAS_TO.toLowerCase()
        )
      : [];
  if (paid.length !== 1) throw new GasPassError("That isn't a payment of a run's gas.", 400, "not_gas");
  const { nullifier, asset, amount } = paid[0]!.args;
  if (spent !== nullifier.toLowerCase() || asset.toLowerCase() !== saysAsset.toLowerCase() || amount !== BigInt(saysAmount)) throw new GasPassError("That isn't your payment.", 403, "not_yours");

  const key = keyOf(net.chainId, tx);
  const had = readKept(await kv1(["GET", key]));
  if (had) return { tx: tx as Hex, token: had.token };
  const block = await pub.getBlock({ blockNumber: receipt.blockNumber });
  if (Date.now() / 1000 - Number(block.timestamp) > CLAIM_WITHIN_SEC) throw new GasPassError("That payment is too old to count.", 410, "too_old");
  const [coinMicros, paidIn] = await Promise.all([gasCoinMicros(net), runAsset(net, asset)]);
  if (coinMicros === null || paidIn === null) throw new GasPassError("Couldn't price that payment right now. Try again in a minute.", 503, "no_price");
  const wei = assetInGas({ amount, coinMicros, assetMicros: paidIn.micros, decimals: paidIn.decimals });
  const made: Kept = { token: randomBytes(32).toString("base64url"), gwei: Number(wei / 1_000_000_000n), at: Date.now() };
  const won = await kv1(["SET", key, JSON.stringify(made), "NX", "EX", KEEP_SEC]);
  // two claims at once: the first one's pass is the pass
  const now = won ? made : readKept(await kv1(["GET", key]));
  if (!now) throw new GasPassError("Couldn't keep that payment right now. Try again shortly.", 503, "storage");
  return { tx: tx as Hex, token: now.token };
}

/** The pass a payment carries, or null: a wrong, old or unreadable one only means the payment is sent like any other. */
export async function gasPassOf(net: Pick<GloamNetwork, "chainId" | "testnet">, raw: unknown): Promise<PassBudget | null> {
  if (!raw || typeof raw !== "object" || net.testnet) return null;
  const { tx, token } = raw as { tx?: unknown; token?: unknown };
  if (typeof tx !== "string" || !HASH.test(tx) || typeof token !== "string" || token.length > 64) return null;
  const kept = readKept(await kv1(["GET", keyOf(net.chainId, tx)]).catch(() => null));
  if (!kept || Date.now() - kept.at > GAS_PASS_SEC * 1000) return null;
  const a = Buffer.from(token);
  const b = Buffer.from(kept.token);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { owner: `pass:${net.chainId}:${tx.toLowerCase()}`, at: kept.at, gwei: kept.gwei };
}
