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
  | { op: 'solana.readLink'; link: string }
  | { op: 'solana.unlockLink'; link: string; phrase: string }
  | { op: 'solana.claimLink'; id: string; link: string }
  | { op: 'solana.linkStart'; id: string; asset: string; amount: string }
  | { op: 'solana.linkGo'; id: string; link: string }
  | { op: 'starknet.add'; id: string; asset: string; amount: string; maxFee?: string }
  | { op: 'starknet.linkStart'; id: string; amount: string; maxFee?: string }
  | { op: 'starknet.linkGo'; id: string; pending: string }
  | { op: 'starknet.linkStop'; pending: string }
  | { op: 'starknet.readLink'; link: string }
  | { op: 'starknet.unlockLink'; link: string; phrase: string }
  | { op: 'starknet.claimLink'; id: string; link: string }
  | { op: 'starknet.pay'; id: string; to: string; asset: string; amount: string; maxFee?: string }
  | { op: 'starknet.cashOut'; id: string; to: string; asset: string; amount: string; maxFee?: string }
  | { op: 'starknet.outFees' }
  | { op: 'starknet.cashOutTo'; id: string; chainId: number; to: string; amount: string; maxFee?: string; maxSpent: string; arrives: string }
  | { op: 'starknet.delivery'; tx: string }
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
/**
 * A Solana claim link, read: a locked one shows only what it was made for; an
 * unlocked one also how many notes its one-time account ever held and what it
 * holds unspent now, by token id (base units).
 */
export type SolanaLinkRead =
  | { locked: true; network: string; asset: string; amount: string }
  | { locked: false; network: string; asset: string; amount: string; notes: number; unspent: Record<string, string> };
/**
 * A Solana claim: what moved (one payment per token) and the link's one-time
 * account it came from, or nothing because it
 * was used, nothing has arrived yet (empty), or the money left while claiming
 * (gone: this claim landing after all, or someone else's first).
 */
export type SolanaClaimed =
  | { state: 'claimed'; from: string; moved: { asset: string; amount: string; signature: string; explorer: string }[] }
  | { state: 'used' | 'empty' | 'gone' };
/**
 * A Starknet claim link, read: a locked one shows only what it was made for;
 * an unlocked one also its one-time account, whether that account is open,
 * and what it holds now (base units).
 */
export type StarknetLinkRead =
  | { locked: false; network: string; asset: string | null; amount: string; address: string; open: boolean; balance: string }
  | { locked: true; network: string; asset: string | null; amount: string };
/** A claim: moved (what arrived and Gloam's fee), less in it than the fee, or nothing in it (not paid yet when `open` is false). */
export type StarknetClaimed =
  | { state: 'claimed'; amount: string; fee: string; txHash: string; explorer: string }
  | { state: 'too_small'; balance: string; fee: string }
  | { state: 'empty'; open: boolean };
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
/** A Solana claim link made, with nothing sent for it yet: keep it, then pay it. */
export type SolanaLinkStarted = { url: string; address: string; amount: string };
/** A Solana claim link's payment: sent, or (`not_sent`) surely gone nowhere, and why. */
export type SolanaLinkPaid = SolanaSent | { state: 'not_sent'; message: string; snapshot: string | null };
/** Where a sent Solana transaction stands: failed and dropped moved nothing, and a dropped one never can. */
export type SolanaTxState = { state: 'landed' | 'failed' | 'dropped' | 'pending' };
/** A Solana cash out: what went to the address and Gloam's fee (0 when none went out). */
export type SolanaCashedOut = SolanaSent & { out: string; fee: string };
/** Gloam's relay on Starknet: whether it sends moves now, and its fee per move per listed token (null when unpriced). */
export type StarknetRelay = { on: boolean; funded: boolean; fees: Record<string, string | null>; maxAdd?: Record<string, string | null> };
/** Other networks a Starknet cash out can go to now (./cashOutTo OutInfo), base units as text. */
export type StarknetOutFees = { on: boolean; burnFee: string; prices: Record<string, { fastBps: number; deliver: string }> };
/** A cash out to another network, landed on Starknet: what arrives there and every fee together. */
export type StarknetOutSent = { txHash: string; explorer: string | null; fee: string; arrives: string };
export type StarknetPayee = { state: 'closed' | 'first' | 'ready' };
export type StarknetSent = { txHash: string; explorer: string | null; fee: string; firstPayment?: boolean };

/** A Starknet claim link handed over before anything is sent for it: keep it, then let it go (or stop it). */
export type StarknetLinkStarted = { pending: string; url: string; address: string; amount: string };
/** A Starknet claim link made: paid, with Gloam's fee per proof and what it all cost (the amount and three fees). */
export type StarknetLinkMade = { url: string; address: string; amount: string; txHash: string; explorer: string; fee: string; cost: string };
