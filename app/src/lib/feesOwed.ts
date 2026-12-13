/**
 * Cash-out fees waiting in the mainnet vaults for collectFees(asset), for
 * /admin's Overview (api/admin/fees-owed). Server only. Reads, never sends.
 *
 * A vault (ShieldPoolPayments; the post-quantum vaults are the same source,
 * script/PQVaultDeploy) keeps each cash-out's fee as feesOwed[asset] until
 * someone calls collectFees(asset), which sends all of it to the fee recipient,
 * the treasury. This reads feesOwed for every asset a vault can hold (a swap can
 * leave a vault holding a token that is later cashed out, so not only the listed
 * ones, as lib/onchainMetrics readFeeSettings) on every mainnet vault: each
 * network's post-quantum vault (the SDK's PQ_VAULTS) and its old one, whether or
 * not this build has moved to the new vaults, and Arc's one vault.
 *
 * Solana and Starknet are not here, because nothing waits there: a Solana
 * cash-out sends its fee to the treasury right after it, and Starknet's relay is
 * paid at once (lib/solanaRings/metrics, lib/starknetPrivacy/metrics).
 *
 * One Multicall3 call per vault where the chain has it, else one call per asset
 * (chainOwedRead), through lib/onchainMetrics's client. Priced at today's
 * prices (lib/onchainMetrics loadPrices, the admin's). A vault whose read fails
 * is unavailable, never 0; one asset whose read fails is unavailable on its own.
 * Cached a minute in memory and Redis.
 */
import { formatUnits, parseAbi, type Address } from "viem";
import { pqVaultFor, proofSystemOf, type PqVaultInput } from "@gloamtrade/sdk";
import { getNetwork, NETWORK_KEYS, type GloamNetwork, type NetworkKey } from "./networks";
import { pqTable, vaultsOf } from "./pqVaults";
import { supportsNativeShield } from "./tokens";
import { holdableTokens } from "./vaultAssets";
import { assetInfo, clientFor, loadPrices, usdOf, type Prices } from "./onchainMetrics";
import { cacheGetJson, cacheSetJson } from "./tractionStore";
import { logSafe } from "./logSafe";

const NATIVE = "native";
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const OWED_ABI = parseAbi(["function feesOwed(address) view returns (uint256)"]);

const FRESH_MS = 60_000;
const FORCE_MIN_GAP_MS = 15_000;
/** The most one vault's read may take before it shows as unavailable (the client retries a slow or busy RPC inside it). */
const VAULT_TIMEOUT_MS = 30_000;
const CACHE_KEY = "gloam:admin:fees-owed:v1";

/** "pq": a network's post-quantum vault (Arc's only vault too). "old": the one it moved from. */
export type OwedVaultKind = "pq" | "old";

export type FeeVault = { network: NetworkKey; chainId: number; pool: Address; kind: OwedVaultKind };

export type OwedAsset = {
  /** Token address, lowercase, or "native" for the chain's own coin. */
  asset: string;
  symbol: string;
  decimals: number;
  /** Raw units waiting; null when this asset's read failed. */
  raw: string | null;
  /** Whole units, every decimal kept; null when the read failed. */
  amount: string | null;
  /** At today's price; null with no dollar price or no read. */
  usd: number | null;
};

export type OwedVault = FeeVault & {
  /** Set when the vault could not be read: unavailable, never 0, and not in the total. */
  error: string | null;
  /** Assets with fees waiting, and any asset whose read failed; never the ones at 0. */
  assets: OwedAsset[];
  /** Priced dollars waiting here; null when the vault could not be read. */
  usd: number | null;
};

export type FeesOwed = {
  asOf: string;
  source: "fresh" | "memory" | "redis";
  ageSec: number;
  vaults: OwedVault[];
  /** Every priced dollar read; vaults and assets that could not be read are not in it. */
  totalUsd: number;
  /** Vaults that could not be read, and assets whose read failed on a vault that was. */
  unavailableVaults: number;
  unavailableAssets: number;
  /** Symbols waiting with no dollar price, left out of the dollars. */
  unpriced: string[];
};

/**
 * Every mainnet vault that can hold fees, new first then old per network, each
 * once: the post-quantum vault from the SDK's table (with or without this
 * build's switch), and the vaults the network serves (its own, and the old one
 * once it moved). Only networks this build runs (NETWORK_KEYS), live with a vault.
 */
export function feeVaults(keys: readonly NetworkKey[] = NETWORK_KEYS, table: Record<number, PqVaultInput> = pqTable()): FeeVault[] {
  const out: FeeVault[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    const n = getNetwork(key);
    if (n.testnet || n.status !== "live" || !n.pool) continue;
    const pq = pqVaultFor(n.chainId, table);
    for (const pool of [...(pq ? [pq.pool] : []), ...vaultsOf(n).map((v) => v.pool)]) {
      const id = `${n.chainId}:${pool.toLowerCase()}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ network: n.key, chainId: n.chainId, pool: pool.toLowerCase() as Address, kind: proofSystemOf(n.chainId, pool, table) === "pq" ? "pq" : "old" });
    }
  }
  return out;
}

/** Every asset a vault on `chainId` can owe fees in: the native coin where it is shielded, then each holdable token. */
export function owedAssets(chainId: number): string[] {
  return [...(supportsNativeShield(chainId) ? [NATIVE] : []), ...holdableTokens(chainId).map((t) => t.address.toLowerCase())];
}

/** feesOwed(asset) for each of `assets` on `pool`, in order: null where that read failed. Throws when nothing could be asked. */
export type OwedRead = (n: GloamNetwork, pool: Address, assets: readonly string[]) => Promise<(bigint | null)[]>;

/**
 * The chain's answer, through the admin's client (it retries 429s, 5xx and
 * timeouts with backoff). One Multicall3 call per vault where the chain has it,
 * else one call per asset, one after another (Elysium: four). Not through the
 * per-chain gate: a few small calls that must not queue behind the metrics
 * read's log scans there, which can hold the gate longer than this card waits.
 */
export const chainOwedRead: OwedRead = async (n, pool, assets) => {
  const c = clientFor(n);
  const calls = assets.map((a) => ({ address: pool, abi: OWED_ABI, functionName: "feesOwed", args: [a === NATIVE ? ZERO : (a as Address)] }) as const);
  if (n.chain.contracts?.multicall3) {
    const res = await c.multicall({ contracts: calls, allowFailure: true }).catch(() => null);
    if (res) return res.map((r) => (r.status === "success" ? (r.result as bigint) : null));
  }
  // one after another: a few calls, gentle on an RPC that answers 429 to a burst
  const out: (bigint | null)[] = [];
  for (const call of calls) out.push(await c.readContract(call).catch(() => null));
  return out;
};

function timeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<T>((_, reject) => {
      t = setTimeout(() => reject(Object.assign(new Error("timeout"), { name: "TimeoutError", shortMessage: `no answer in ${Math.round(ms / 1000)}s` })), ms);
    }),
  ]);
}

/** One vault: what waits per asset, priced, or unavailable. */
async function readVault(v: FeeVault, read: OwedRead, prices: Promise<Prices>, timeoutMs: number): Promise<OwedVault> {
  const n = getNetwork(v.network);
  const assets = owedAssets(n.chainId);
  let raws: (bigint | null)[];
  try {
    raws = await timeout(read(n, v.pool, assets), timeoutMs);
    if (raws.length !== assets.length) throw new Error("the answer did not match the assets asked");
    if (assets.length && raws.every((r) => r == null)) throw new Error("every read failed");
  } catch (e) {
    // the error's name and summary only: a viem error's message holds the RPC URL (lib/logSafe)
    console.warn("gloam_fees_owed", v.network, v.pool.slice(0, 10), logSafe(e));
    return { ...v, error: "Could not read this vault", assets: [], usd: null };
  }
  const p = await prices;
  let usd = 0;
  const rows: OwedAsset[] = [];
  assets.forEach((a, i) => {
    const raw = raws[i] ?? null;
    if (raw === 0n) return;
    const info = assetInfo(n, a);
    const amount = raw == null ? null : formatUnits(raw, info.decimals);
    const value = amount == null ? null : usdOf(n, a, Number(amount), info, p);
    if (value != null) usd += value;
    rows.push({ asset: a, symbol: info.symbol, decimals: info.decimals, raw: raw == null ? null : String(raw), amount, usd: value });
  });
  return { ...v, error: null, assets: rows, usd };
}

/**
 * What waits in `vaults` now, read with `read` and priced with `prices`. Exported
 * for scripts/selftest-admin-fees-owed, which answers for the chain.
 */
export async function readFeesOwed(
  vaults: readonly FeeVault[],
  read: OwedRead,
  prices: Promise<Prices> | Prices,
  timeoutMs = VAULT_TIMEOUT_MS
): Promise<Omit<FeesOwed, "asOf" | "source" | "ageSec">> {
  const priced = Promise.resolve(prices);
  const rows = await Promise.all(vaults.map((v) => readVault(v, read, priced, timeoutMs)));
  const ok = rows.filter((v) => !v.error);
  return {
    vaults: rows,
    totalUsd: ok.reduce((a, v) => a + (v.usd ?? 0), 0),
    unavailableVaults: rows.length - ok.length,
    unavailableAssets: ok.reduce((a, v) => a + v.assets.filter((x) => x.raw == null).length, 0),
    unpriced: [...new Set(ok.flatMap((v) => v.assets.filter((x) => x.raw != null && x.usd == null).map((x) => x.symbol)))],
  };
}

/* ------------------------------------------------------------------ cache */

let kept: { at: number; data: Omit<FeesOwed, "source" | "ageSec"> } | null = null;
let inflight: Promise<FeesOwed> | null = null;

const aged = (k: NonNullable<typeof kept>, source: FeesOwed["source"]): FeesOwed => ({
  ...k.data,
  source,
  ageSec: Math.max(0, Math.round((Date.now() - k.at) / 1000)),
});

/**
 * What waits in every mainnet vault: from a read under a minute old (memory,
 * then Redis) unless `force`, which still waits 15 seconds since the last read.
 * Concurrent callers share one read.
 */
export async function fetchFeesOwed(opts: { force?: boolean } = {}): Promise<FeesOwed> {
  const now = Date.now();
  if (kept && now - kept.at < (opts.force ? FORCE_MIN_GAP_MS : FRESH_MS)) return aged(kept, "memory");
  if (!opts.force) {
    const r = await cacheGetJson<NonNullable<typeof kept>>(CACHE_KEY);
    if (r?.data && Array.isArray(r.data.vaults) && now - r.at < FRESH_MS) {
      kept = r;
      return aged(r, "redis");
    }
  }
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const body = await readFeesOwed(feeVaults(), chainOwedRead, loadPrices());
      const at = Date.now();
      kept = { at, data: { asOf: new Date(at).toISOString(), ...body } };
      await cacheSetJson(CACHE_KEY, kept, 3_600);
      return aged(kept, "fresh");
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
