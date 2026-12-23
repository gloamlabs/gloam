import { Keypair } from "@stellar/stellar-sdk/base";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { getAddress, getNetworkDetails, isConnected, requestAccess, signMessage, signTransaction } from "@stellar/freighter-api";
import { stellarNet, type StellarNetwork } from "@/lib/stellarNet";
import { validateAddress, WalletError } from "@/lib/stellarWallet";

export async function connectFreighter(signal: AbortSignal, network: StellarNetwork = "testnet") {
  const { passphrase } = stellarNet(network);
  async function checkNetwork() {
    const now = await getNetworkDetails();
    if (now.error || now.networkPassphrase !== passphrase) {
      throw new WalletError("Switch Freighter to " + (network === "testnet" ? "Testnet" : "Mainnet") + " and reconnect.");
    }
  }
  if (!(await isConnected()).isConnected) throw new WalletError("Open this page in a browser with Freighter installed.");
  if (signal.aborted) throw new WalletError("Connection cancelled.");
  const result = await requestAccess();
  if (result.error || !result.address) throw new WalletError("Freighter didn’t connect. Approve access to continue.");
  const address = validateAddress(result.address);
  async function checkAccount() {
    await checkNetwork();
    const current = await getAddress();
    if (current.error || current.address !== address) throw new WalletError("Freighter account changed. Reconnect.");
  }
  await checkAccount();
  return {
    kind: "Freighter" as const, address,
    async sign(unsigned: string, _hash: string, pending: AbortSignal) {
      await checkAccount();
      if (pending.aborted) throw new WalletError("Connection cancelled.");
      const signed = await signTransaction(unsigned, { address, networkPassphrase: passphrase });
      if (signed.error || !signed.signedTxXdr || (signed.signerAddress && signed.signerAddress !== address)) {
        throw new WalletError("Freighter didn’t sign with this account. Check your wallet and reconnect.");
      }
      await checkAccount();
      return signed.signedTxXdr;
    },
    /**
     * Its signature of a text, the 64 bytes (SEP-53). Checked against that standard, since what
     * opens an account must be the same every time: an older Freighter signs another way.
     */
    async signText(message: string) {
      await checkAccount();
      const { signedMessage, signerAddress, error } = await signMessage(message, { address, networkPassphrase: passphrase });
      if (error || !signedMessage || signerAddress !== address) throw new WalletError("Freighter didn’t sign. Try again when you’re ready.");
      const bytes = typeof signedMessage === "string" ? Uint8Array.from(atob(signedMessage), (c) => c.charCodeAt(0)) : new Uint8Array(signedMessage);
      const digest = sha256(concatBytes(utf8ToBytes("Stellar Signed Message:\n"), utf8ToBytes(message)));
      if (bytes.length !== 64 || !Keypair.fromPublicKey(address).verify(digest, bytes)) throw new WalletError("Update Freighter to its latest version, then try again.");
      return bytes;
    },
  };
}
