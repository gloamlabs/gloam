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
  | { op: 'solana.pay'; id: string; to: string; asset: string; amount: string }
  | { op: 'solana.cashOut'; id: string; to: string; asset: string; amount: string }
  | { op: 'solana.status'; signature: string; blockhash: string }
  | { op: 'solana.close'; id: string }
  | { op: 'starknet.open'; id: string; seed: string }
  | { op: 'starknet.balances'; id: string }
  | { op: 'starknet.relay'; id: string }
  | { op: 'starknet.payee'; id: string; to: string; asset: string }
  | { op: 'starknet.history'; id: string; fresh?: boolean }
  | { op: 'starknet.pay'; id: string; to: string; asset: string; amount: string; maxFee?: string }
  | { op: 'starknet.cashOut'; id: string; to: string; asset: string; amount: string; maxFee?: string }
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
/** One action of a Starknet history transaction, as the SDK's classifier named it. */
export type StarknetHistoryAction = {
  /** deposit, withdrawal, fee, transferSent, transferReceived, transferSelf, swap or register. */
  type: string;
  /** The listed asset's id (usdc), or null for a token Gloam doesn't list or an action with none. */
  asset: string | null;
  /** Base units, or null for an action with none. */
  amount: string | null;
  /** The other side, 0x hex: who paid, who was paid, where a cash out or fee went. */
  other: string | null;
};
/** One transaction of a Starknet account's history: its hash (0x hex, no padding), block and actions. */
export type StarknetHistoryTx = { tx: string; block: number; actions: StarknetHistoryAction[] };
export type StarknetBalances = { balances: Record<string, { private: string; public: string }> };

/** A Solana send: its signature, whether it landed yet, and the sealed snapshot if it changed. */
export type SolanaSent = { signature: string; blockhash: string; state: 'landed' | 'pending'; explorer: string; snapshot: string | null };
/** Where a sent Solana transaction stands: failed and dropped moved nothing, and a dropped one never can. */
export type SolanaTxState = { state: 'landed' | 'failed' | 'dropped' | 'pending' };
/** A Solana cash out: what went to the address and Gloam's fee (0 when none went out). */
export type SolanaCashedOut = SolanaSent & { out: string; fee: string };
/** Gloam's relay on Starknet: whether it sends moves now, and its fee per move per listed token (null when unpriced). */
export type StarknetRelay = { on: boolean; funded: boolean; fees: Record<string, string | null> };
export type StarknetPayee = { state: 'closed' | 'first' | 'ready' };
export type StarknetSent = { txHash: string; explorer: string | null; fee: string; firstPayment?: boolean };
