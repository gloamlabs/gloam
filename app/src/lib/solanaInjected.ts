import type { SolanaWallet } from "./solanaWallet";
import type { VersionedTransaction, Transaction } from "@solana/web3.js";

type Provider = {
  publicKey?: { toBase58(): string } | null;
  connect(options?: { onlyIfTrusted: boolean }): Promise<unknown>;
  disconnect?(): Promise<void>;
  signMessage(bytes: Uint8Array): Promise<{ signature: Uint8Array } | Uint8Array>;
  signTransaction(tx: Transaction | VersionedTransaction): Promise<Transaction | VersionedTransaction>;
  on(event: string, fn: () => void): void;
  off?(event: string, fn: () => void): void;
  removeListener?(event: string, fn: () => void): void;
};
const chain = "solana:devnet";
const chains = [chain];

// Older wallet browsers do not always announce Wallet Standard. Adapt only
// explicit provider namespaces and request a signature, never a wallet broadcast.
export function injectedSolana(host: object): SolanaWallet["wallet"][] {
  const paths = [
    ["Phantom", "phantom", "solana"], ["Solflare", "solflare"],
    ["Backpack", "backpack", "solana"], ["Backpack", "backpack"],
    ["OKX Wallet", "okxwallet", "solana"], ["Trust Wallet", "trustwallet", "solana"],
    ["Bitget Wallet", "bitkeep", "solana"], ["Coinbase Wallet", "coinbaseSolana"],
  ] as const;
  const out: SolanaWallet["wallet"][] = [];
  const seen = new Set<Provider>();
  for (const [name, ...path] of paths) {
    try {
      let current: unknown = host;
      for (const key of path) current = current && Reflect.get(current as object, key);
      const p = current as Provider;
      if (!p || seen.has(p) || ![p.connect, p.signMessage, p.signTransaction, p.on, p.off ?? p.removeListener].every(f => typeof f === "function")) continue;
      seen.add(p);
      const accounts = () => {
        const address = p.publicKey?.toBase58();
        return address ? [{ address, chains }] : [];
      };
      const ensure = (address: string) => {
        if (!address || accounts()[0]?.address !== address) throw Error("Solana wallet changed. Reconnect.");
      };
      out.push({ name, icon: "", chains, get accounts() { return accounts(); }, features: {
        "standard:connect": { async connect(input) {
          // No legacy adapter may turn automatic reconnect into a prompt.
          if (!input?.silent) await p.connect();
          return { accounts: accounts() };
        } },
        "standard:disconnect": { async disconnect() { await p.disconnect?.(); } },
        "standard:events": { on(_type, listener) {
          const change = () => listener({ accounts: accounts() });
          const leave = () => listener({ accounts: [] });
          p.on("accountChanged", change);
          p.on("disconnect", leave);
          return () => {
            const off = p.off ?? p.removeListener;
            off?.call(p, "accountChanged", change);
            off?.call(p, "disconnect", leave);
          };
        } },
        "solana:signMessage": { async signMessage({ account, message }) {
          ensure(account.address);
          const result = await p.signMessage(message.slice());
          ensure(account.address);
          const signature = result instanceof Uint8Array ? result : result?.signature;
          if (!(signature instanceof Uint8Array) || signature.length !== 64) throw Error("Invalid Solana signature.");
          return [{ signedMessage: message, signature }];
        } },
        "solana:signTransaction": { async signTransaction(input) {
          if (input.chain !== chain) throw Error("This adapter only supports Solana devnet.");
          const { VersionedTransaction, Transaction } = await import("@solana/web3.js");
          const wire = VersionedTransaction.deserialize(input.transaction);
          const tx = wire.version === "legacy" ? Transaction.from(input.transaction) : wire;
          const bytes = wire.message.serialize().slice();
          ensure(input.account.address);
          const signed = await p.signTransaction(tx);
          ensure(input.account.address);
          const signedTransaction = new Uint8Array(signed.serialize());
          const check = VersionedTransaction.deserialize(signedTransaction).message.serialize();
          if (bytes.length !== check.length || !bytes.every((v,i) => v === check[i])) throw Error("Wallet changed the transaction.");
          return [{ signedTransaction }];
        } },
      } });
    } catch { /* unavailable or locked provider */ }
  }
  return out;
}
