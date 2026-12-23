// Offline Stellar wire fixture. Serialize actual record keys and contract
// values before timing. Decode every response as a client would.
import { nativeToScVal, xdr } from "@stellar/stellar-sdk/base";
import { hexToBytes } from "@noble/hashes/utils.js";
import { TEST_VAULT as vault } from "../src/lib/stellarPrivate/deployment";
import { recordBatch, recordKey, rowId } from "../src/lib/stellarPrivate/recordBatch";
import { fromWord } from "../src/lib/stellarPrivate/field";

export function wireJournal(rows: unknown[][]) {
  const ids = rows.map(rowId);
  const data = new Map<string, string>();
  const pos = new Map<bigint, number>();
  rows.forEach((row, i) => {
    const id = ids[i]!;
    const key = recordKey(id);
    const values = row.map((v, j) => {
      if (typeof v === "string") return nativeToScVal(v, {type: j === 0 ? "symbol" : "address"});
      if (typeof v === "bigint") return nativeToScVal(v, {type: "i128"});
      if (typeof v === "number") return nativeToScVal(v, {type: "u32"});
      return nativeToScVal(v);
    });
    const val = xdr.ScVal.scvVec([xdr.ScVal.scvBytes(i ? hexToBytes(ids[i-1]!) : new Uint8Array(32)), xdr.ScVal.scvVec(values)]);
    const entry = xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.v0(), contract: key.value.contract, key: key.value.key,
      durability: key.value.durability, val,
    }));
    data.set(key.toXDR("base64"), entry.toXDR("base64"));
    pos.set(BigInt("0x" + id), i + 1);
  });
  const stats = { batches: 0, active: 0, peak: 0, indexes: 0 };
  const server = {
    async getLedgerEntries(...keys: xdr.LedgerKey[]) {
      stats.batches++;
      stats.peak = Math.max(stats.peak, ++stats.active);
      await Promise.resolve();
      stats.active--;
      return { latestLedger: vault.ledger + rows.length, entries: keys.reverse().map(k => {
        const encoded = k.toXDR("base64");
        return { key: xdr.LedgerKey.fromXDR(encoded, "base64"), val: xdr.LedgerEntryData.fromXDR(data.get(encoded)!, "base64") };
      }) };
    },
  };
  const page = (cursor: Uint8Array, root: Uint8Array) => {
    const id = fromWord(cursor);
    const end = id === 0n ? rows.length : pos.get(id);
    if (!end) throw Error("Unknown cursor");
    const start = Math.max(0, end - 8);
    return [rows.length, root, rows.slice(start, end).reverse(), start ? hexToBytes(ids[start-1]!) : new Uint8Array(32)];
  };
  const load = async () => { stats.indexes++; return {vault: vault.contract, ids}; };
  return { stats, server, data, page, ids, load, bulk: recordBatch(server, load) };
}
