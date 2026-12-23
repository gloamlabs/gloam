// What Gloam's Stellar node route (api/stellar/rpc) passes on: the reads the app makes, and a
// signed transaction only when it is a deposit into the vault. Payments and cash outs go through
// the relay, and anything else a wallet sends is not this route's business.
// Pure rules, checked by scripts/selftest-stellar-relay.mts.
import { Address, Transaction } from "@stellar/stellar-sdk/base";
import { stellarNet } from "../stellarNet";
import type { StellarVault } from "./deployment";

/** A signed deposit carries its proof (about 90 KB) in base64. */
export const RPC_MAX_BODY = 200_000;

const READS = new Set(["getNetwork", "getHealth", "getLatestLedger", "getLedgerEntries", "getAccount", "getTransaction", "simulateTransaction", "getFeeStats"]);
/** getLedgerEntries takes at most this many keys (the node's own limit). */
const MAX_KEYS = 200;

export type RpcCall = { method?: unknown; params?: unknown };

export function rpcAllowed(call: RpcCall, vault: StellarVault): boolean {
  if (!call || typeof call !== "object" || typeof call.method !== "string") return false;
  if (call.method === "sendTransaction") return isDeposit((call.params as { transaction?: unknown } | undefined)?.transaction, vault);
  if (!READS.has(call.method)) return false;
  if (call.method === "getLedgerEntries") {
    const keys = (call.params as { keys?: unknown } | undefined)?.keys;
    return Array.isArray(keys) && keys.length > 0 && keys.length <= MAX_KEYS;
  }
  return true;
}

/** Whether `envelope` is one signed call of the vault's `shield`, on the vault's network. */
export const isDeposit = (envelope: unknown, vault: StellarVault): boolean => depositFrom(envelope, vault) !== null;

/** The account a signed deposit is from, or null when `envelope` is anything else. */
export function depositFrom(envelope: unknown, vault: StellarVault): string | null {
  if (typeof envelope !== "string" || envelope.length > RPC_MAX_BODY) return null;
  try {
    const tx = new Transaction(envelope, stellarNet(vault.network).passphrase);
    const op = tx.operations[0];
    if (tx.operations.length !== 1 || tx.signatures.length !== 1 || op?.type !== "invokeHostFunction") return null;
    if (op.func.type !== "hostFunctionTypeInvokeContract") return null;
    const { contractAddress, functionName } = op.func.value;
    return Address.fromScAddress(contractAddress).toString() === vault.contract && functionName.toString() === "shield" ? tx.source : null;
  } catch {
    return null;
  }
}
