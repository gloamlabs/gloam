/**
 * What the chains engine (scripts/chains/entry.mjs, in its own hidden WebView)
 * does: Gloam's private accounts on Solana and Starknet. `id` is the app's name
 * for an open account; seeds are 32 bytes as hex and stay in the page only while
 * the account is open. Amounts are base units as decimal strings.
 */
export type ChainsRequest =
  | { op: 'ping' }
  | { op: 'solana.open'; id: string; seed: string; snapshot?: string; network?: 'mainnet' | 'devnet' }
  | { op: 'solana.balances'; id: string }
  | { op: 'solana.history'; id: string }
  | { op: 'solana.close'; id: string }
  | { op: 'starknet.open'; id: string; seed: string }
  | { op: 'starknet.balances'; id: string }
  | { op: 'starknet.close'; id: string };

export type ChainsPing = { ok: true; wasm: boolean; subtle: boolean };
export type Opened = { address: string };
export type SolanaBalances = { balances: Record<string, string>; snapshot: string | null };
export type SolanaHistoryRow = {
  signature: string;
  slot: string;
  index: number;
  kind: string;
  direction: string;
  /** The listed asset's id (usdc, usdt, sol, zec), or null for one Gloam doesn't list. */
  asset: string | null;
  mint: string;
  amount: string;
};
export type StarknetBalances = { balances: Record<string, { private: string; public: string }> };
