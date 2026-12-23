// Copied from app/src/lib/stellarPrivate/recordBatch.ts by scripts/vendor-stellar.mjs. Edit it there.
// A public, untrusted directory supplies storage keys only. Stellar supplies
// the contents. Start at the live cursor and verify every link to genesis.
import { Address, hash, scValToNative, xdr } from "@stellar/stellar-sdk/base";
import type { Server } from "@stellar/stellar-sdk/rpc";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { stellarSite } from "./stellarNet.js";
import { TEST_VAULT, type StellarVault } from "./deployment.js";
import { rpcRead } from "./rpcRead.js";
import { ensureActive, scanBudget } from "./scanBudget.js";

export const MAX_RECORDS = 50_000;
export const BATCH = 200;
const LANES = 3;
export type Directory = { vault: string; ids: string[] }; // oldest first
export type ReadBatch = (cursor: Uint8Array, remaining: number, signal?: AbortSignal) => Promise<unknown[] | null>;
const persistent = xdr.ContractDataDurability.persistent;
const zero = "0".repeat(64);

export function recordId(tag: number, word: Uint8Array) {
  if (!(word instanceof Uint8Array) || word.length !== 32) throw Error("Invalid record ID");
  return bytesToHex(hash(xdr.ScVal.scvVec([xdr.ScVal.scvU32(tag), xdr.ScVal.scvBytes(word)]).toXDR()));
}

export function rowId(row: unknown) {
  if (!Array.isArray(row)) throw Error("Invalid row");
  if (row[0] === "Withdrawal") return recordId(2, row[2]);
  if (row[0] === "Deposit" || row[0] === "Payment") return recordId(row[0] === "Deposit" ? 0 : 1, row[4]);
  if (row[0] === "Payroll" && Array.isArray(row[4])) return recordId(3, row[4][0]);
  throw Error("Unknown record");
}

export function recordKey(id: string, vault: StellarVault = TEST_VAULT) {
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: Address.fromString(vault.contract).toScAddress(), durability: persistent,
    key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Record"), xdr.ScVal.scvBytes(hexToBytes(id))]),
  }));
}

export function directoryValid(d: Directory, vault: StellarVault = TEST_VAULT) {
  return d?.vault === vault.contract && Array.isArray(d.ids) && d.ids.length <= MAX_RECORDS &&
    d.ids.every(id => typeof id === "string" && /^[0-9a-f]{64}$/.test(id) && id !== zero) &&
    new Set(d.ids).size === d.ids.length;
}

async function directory(vault: StellarVault, signal?: AbortSignal): Promise<Directory> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, 6000);
  try {
    const r = await fetch((stellarSite() ?? "") + "/api/stellar/history-ids" + (vault.network === "mainnet" ? "?network=mainnet" : ""), {
      signal: controller.signal, credentials: "omit", referrerPolicy: "no-referrer",
    });
    const max = MAX_RECORDS * 68 + 256;
    if (!r.ok || Number(r.headers.get("content-length")) > max) throw Error("Index unavailable");
    const text = await r.text();
    if (text.length > max) throw Error("Oversize index");
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

// Create once per cold read. A stale directory can still cover an older
// suffix after the reader walks any newer pages. Never expose a partial batch.
export function recordBatch(server: Pick<Server, "getLedgerEntries">, load?: (signal?: AbortSignal) => Promise<Directory>, vault: StellarVault = TEST_VAULT): ReadBatch {
  const contract = Address.fromString(vault.contract).toScAddress();
  let index: Directory | undefined;
  let disabled = false;
  return async (cursor, remaining, signal) => {
    ensureActive(signal);
    if (disabled || remaining > MAX_RECORDS) return null;
    try {
      if (!index) {
        index = await (load ? load(signal) : directory(vault, signal));
        ensureActive(signal);
        if (!directoryValid(index, vault)) throw Error("Invalid index");
      }
      if (remaining > index.ids.length) return null;
      if (index.ids[remaining - 1] !== bytesToHex(cursor)) throw Error("Wrong history cursor");
      const ids = index.ids.slice(0, remaining);
      const rows: unknown[] = new Array(remaining);
      let next = 0;
      const checkpoint = scanBudget(signal);
      async function worker() {
        while (!disabled && next < remaining) {
          ensureActive(signal);
          const start = next;
          next += BATCH;
          const keys = ids.slice(start, next).map(id => recordKey(id, vault));
          const response = await rpcRead(() => server.getLedgerEntries(...keys), signal);
          if (response.entries.length !== keys.length) throw Error("Incomplete batch");
          const expected = new Map(keys.map((key, i) => [key.toXDR("base64"), start + i]));
          for (const { key, val } of response.entries) {
            if (disabled) return;
            const pause = checkpoint();
            if (pause) await pause;
            const encoded = key.toXDR("base64");
            const i = expected.get(encoded);
            if (i === undefined || val.type !== "contractData" || key.type !== "contractData")
              throw Error("Unexpected storage key");
            expected.delete(encoded);
            const data = val.value;
            if (data.durability.name !== persistent.name || data.contract.toXDR("hex") !== contract.toXDR("hex") ||
                data.key.toXDR("hex") !== key.value.key.toXDR("hex")) throw Error("Wrong vault record");
            const pair = scValToNative(data.val);
            if (!Array.isArray(pair) || pair.length !== 2 || !(pair[0] instanceof Uint8Array) ||
                bytesToHex(pair[0]) !== (ids[i - 1] ?? zero) || rowId(pair[1]) !== ids[i])
              throw Error("Broken vault history link");
            rows[remaining - 1 - i] = pair[1];
          }
        }
      }
      await Promise.all(Array.from({ length: LANES }, worker));
      ensureActive(signal);
      return rows;
    } catch {
      disabled = true;
      ensureActive(signal);
      return null; // Missing, archived or stale entries use normal contract reads.
    }
  };
}
