import { Networks } from "@stellar/stellar-sdk/base";
import { getAddress, getNetworkDetails, isConnected, requestAccess, signTransaction } from "@stellar/freighter-api";
import { validateAddress, WalletError } from "@/lib/stellarWallet";

async function checkTestnet() {
  const network = await getNetworkDetails();
  if (network.error || network.networkPassphrase !== Networks.TESTNET) {
    throw new WalletError("Switch Freighter to Testnet and reconnect.");
  }
}

export async function connectFreighter(signal: AbortSignal) {
  if (!(await isConnected()).isConnected) throw new WalletError("Open this page in a browser with Freighter installed.");
  if (signal.aborted) throw new WalletError("Connection cancelled.");
  const result = await requestAccess();
  if (result.error || !result.address) throw new WalletError("Freighter didn’t connect. Approve access to continue.");
  const address = validateAddress(result.address);
  async function checkAccount() {
    await checkTestnet();
    const current = await getAddress();
    if (current.error || current.address !== address) throw new WalletError("Freighter account changed. Reconnect.");
  }
  await checkAccount();
  return {
    kind: "Freighter" as const, address,
    async sign(unsigned: string, _hash: string, pending: AbortSignal) {
      await checkAccount();
      if (pending.aborted) throw new WalletError("Connection cancelled.");
      const signed = await signTransaction(unsigned, { address, networkPassphrase: Networks.TESTNET });
      if (signed.error || !signed.signedTxXdr || (signed.signerAddress && signed.signerAddress !== address)) {
        throw new WalletError("Freighter didn’t sign with this account. Check your wallet and reconnect.");
      }
      await checkAccount();
      return signed.signedTxXdr;
    },
  };
}
