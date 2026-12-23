// Copied from app/src/lib/stellarPrivate/tokenBalance.ts by scripts/vendor-stellar.mjs. Edit it there.
/**
 * What a contract holds of a Stellar asset, as the asset's own ledger entry says it. Apart from
 * cctpOut.ts, whose cash outs it is read for, so the engine (flow.ts) loads nothing of CCTP.
 * Checked by scripts/selftest-stellar-cctp.mts.
 */
import { Address, scValToNative, xdr } from "@stellar/stellar-sdk/base";

/** Where USDC's contract keeps a contract's balance. */
export function balanceKey(usdc: string, holder: string): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(usdc).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), Address.fromString(holder).toScVal()]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
}

/** The holder and amount a ledger entry under balanceKey says, or null for anything else. */
export function readBalance(data: xdr.LedgerEntryData): { holder: string; amount: bigint } | null {
  try {
    if (data.type !== "contractData") return null;
    const key = scValToNative(data.value.key) as unknown[];
    const { amount } = scValToNative(data.value.val) as { amount?: unknown };
    return key[0] === "Balance" && typeof key[1] === "string" && typeof amount === "bigint" ? { holder: key[1], amount } : null;
  } catch {
    return null;
  }
}
