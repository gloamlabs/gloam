import { parseEventLogs, type Address, type Hex, type Log } from "viem";
import { accountScopeOn, accountShown, boundAccount, scopedKey } from "./accountSlot";
import { recipientStore } from "./cashOutRecipients";
import { openJsonStrict, sealJson } from "./noteVault";
import { shieldPoolAbi } from "./shield";

export type CashOutDestination = {
  owner: Address; chainId: number; pool: Address; to: Address; nullifier: Hex;
};

export function evmRecipients(owner: Address, chainId: number) {
  if (!accountShown() || (accountScopeOn() && boundAccount() !== owner.toLowerCase())) return null;
  const key = scopedKey(`gloam:cashout-recipients:v1:evm:${chainId}:${owner.toLowerCase()}`);
  return key ? recipientStore(key, { seal: sealJson, open: openJsonStrict<string> }) : null;
}

// Only the pool's matching event counts, never an approval, a submitted
// transaction, or the intermediate split. This read is independent of settlement.
export function landedDestination(dest: CashOutDestination, receipt?: { status?: string; logs: Log[] }) {
  if (receipt?.status !== "success") return false;
  return parseEventLogs({ abi: shieldPoolAbi, logs: receipt.logs, eventName: "Unshielded" }).some(
    log => log.address.toLowerCase() === dest.pool.toLowerCase() &&
      log.args.nullifier.toLowerCase() === dest.nullifier.toLowerCase() &&
      log.args.to.toLowerCase() === dest.to.toLowerCase()
  );
}
