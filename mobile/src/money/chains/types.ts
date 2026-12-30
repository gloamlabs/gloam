/**
 * What the chains engine (scripts/chains/entry.mjs, in its own hidden WebView)
 * does: Gloam's private accounts on Solana, Starknet and Stellar. `id` is the app's name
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
  | { op: 'solana.at'; address: string; asset: string }
  | { op: 'solana.waiting'; id: string }
  | { op: 'solana.putBack'; id: string; asset: string }
  | { op: 'solana.status'; signature: string; blockhash: string }
  | { op: 'solana.canPay'; id: string; owners: string[] }
  | { op: 'solana.teamBuild'; id: string; asset: string; people: { to: string; amount: string; link?: string }[] }
  | { op: 'solana.teamSend'; id: string; batch: string }
  | { op: 'solana.teamDrop'; id: string; batch: string }
  | { op: 'solana.teamLook'; id: string; nullifiers: string[]; blockhash: string; message: string; signature?: string }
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
  | { op: 'starknet.add'; id: string; asset: string; amount: string; approved?: true; maxFee?: string }
  | { op: 'starknet.receive'; id: string; message: string; attestation: string; maxFee: string }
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
  | { op: 'starknet.canPay'; id: string; asset: string; owners: string[] }
  | { op: 'starknet.teamBuild'; id: string; asset: string; people: { to: string; amount: string; link?: string; openedAt?: number }[]; maxFee: string }
  | { op: 'starknet.teamSend'; id: string; batch: string }
  | { op: 'starknet.teamDrop'; id: string; batch: string }
  | { op: 'starknet.teamLook'; id: string; asset: string; spends: string[]; change: string[]; provedAt: number; pays: [string, string][]; signature?: string }
  | { op: 'starknet.teamLink'; id: string; asset: string; amount: string }
  | { op: 'starknet.teamLinkOpen'; id: string; link: string }
  | { op: 'starknet.close'; id: string }
  | { op: 'stellar.open'; id: string; seed: string; network: StellarNetwork }
  | { op: 'stellar.balances'; id: string }
  | { op: 'stellar.relay'; id: string }
  | { op: 'stellar.destination'; id: string; to: string; kind: 'pay' | 'cashout' }
  | { op: 'stellar.request'; id: string; amount?: string; note?: string; name?: string }
  | { op: 'stellar.readRequest'; id: string; text: string }
  | { op: 'stellar.pay'; id: string; to: string; asset: string; amount: string }
  | { op: 'stellar.payTeam'; id: string; people: { to: string; amount: string }[] }
  | { op: 'stellar.cashOut'; id: string; to: string; asset: string; amount: string; feeBps: number }
  | { op: 'stellar.accept'; id: string; payment: string }
  | { op: 'stellar.history'; id: string }
  | { op: 'stellar.readLink'; link: string; id?: string }
  | { op: 'stellar.unlockLink'; link: string; phrase: string; id?: string }
  | { op: 'stellar.claimLink'; id: string; link: string }
  | { op: 'stellar.linkStart'; id: string; amount: string }
  | { op: 'stellar.linkGo'; id: string; link: string }
  | { op: 'stellar.close'; id: string };

/** Which Stellar an account is on. Testnet is asked for by name and never stands in for mainnet. */
export type StellarNetwork = 'mainnet' | 'testnet';
/** `waiting`: payments received and not accepted yet (their sender can still take them back), so not balance. */
export type StellarBalances = { balances: Record<string, string>; waiting: { id: string; amount: string }[] };
/** A private address on Stellar as a link that opens Pay filled in, and the same link for a QR code. */
export type StellarRequestLinks = { url: string; qr: string };
/** What such a link asks for: who to pay, how much in base units (null: any), and what they wrote. */
export type StellarAsked = { to: string; amount: string | null; note: string; name: string };
/** Gloam's relay for this account's vault, and what the vault keeps of a cash out (null when it can't be read). */
export type StellarRelay = { on: boolean; funded: boolean; cashOutFeeBps: number | null };
/** A move that landed. No transaction when it landed and which one isn't known. */
export type StellarSent = { txHash: string | null; explorer: string | null };
export type StellarAccepted = StellarSent & { amount: string };
/** A cash out: what the address got and the vault's fee. */
export type StellarCashedOut = StellarSent & { out: string; fee: string };
/**
 * A Stellar claim link, read: a locked one shows only what it was made for; an
 * unlocked one also what it holds now, and whether it was paid once and holds
 * nothing any more (`used`).
 */
export type StellarLinkRead = { locked: true; asset: string; amount: string } | { locked: false; asset: string; amount: string; holds: string; used: boolean };
/**
 * A Stellar claim: what moved, one entry per payment in the link; or nothing,
 * because it was used, nothing has arrived yet (empty), or it emptied after a
 * claim from this phone that got no answer (gone: that claim, or someone else's).
 */
export type StellarClaimed = { state: 'claimed'; moved: (StellarSent & { amount: string })[] } | { state: 'used' | 'empty' | 'gone' };
/** A Stellar claim link made, with nothing sent for it yet. `address`: a short name for its one-time account. */
export type StellarLinkStarted = { url: string; address: string; amount: string };
/** Its payment: landed, or (`not_sent`) surely gone nowhere, and why. */
export type StellarLinkPaid = ({ state: 'landed' } & StellarSent) | { state: 'not_sent'; message: string };
export type StellarHistoryRow = {
  key: string;
  label: 'Shielded' | 'Received' | 'Sent' | 'Cashed out';
  ledger: number;
  amount: string;
  /** Payments received only. `open`: its sender can still take it back. */
  status: 'open' | 'final' | 'taken back' | null;
  /** An open one's id, for accepting it. */
  payment: string | null;
  /** The public side: who a deposit came from, or where a cash out went. */
  party: string | null;
  /** A payroll: the most people it can have paid. */
  people: number | null;
  /** Ms: from one list of the whole vault (`exact`), or worked out from its ledger for a record older than it. */
  at: number | null;
  exact: boolean;
  /** Its transaction, while that list has it. */
  tx: string | null;
};

export type ChainsPing = { ok: true; wasm: boolean; subtle: boolean };
export type Opened = { address: string };
export type SolanaBalances = { balances: Record<string, string>; snapshot: string | null };
/** Part of a payday, signed and not sent: what tells later whether it landed. `too_big`: fewer people at a time. */
export type SolanaTeamBuilt = ({ state: 'built'; batch: string; nullifiers: string[]; blockhash: string; message: string } | { state: 'too_big' }) & { snapshot: string | null };
/** Handed to Gloam's relay. `refused`: it took nothing. `pending`: not settled yet. */
export type SolanaTeamSent = ({ state: 'landed' | 'failed' | 'dropped' | 'pending'; signature: string } | { state: 'refused'; status: number; message: string }) & { snapshot: string | null };
/** What became of one. `dropped`: it never landed and never can. What can't be told is an error, never one of these. */
export type SolanaTeamLooked = ({ state: 'landed'; signature: string } | { state: 'failed' | 'dropped' | 'pending' }) & { snapshot: string | null };
/**
 * Part of a payday, proven and not sent. `count`: how many of the people, from the first,
 * are in it. The rest is what tells later whether it landed. `first`: it pays someone for
 * the first time, which shows their private account. Otherwise nothing was made: fewer at a
 * time, a higher fee, too little money, or someone with no private account there.
 */
export type StarknetTeamBuilt =
  | { state: 'built'; batch: string; count: number; spends: string[]; change: string[]; provedAt: number; pays: [string, string][]; fee: string; first: boolean }
  | { state: 'too_big' }
  | { state: 'fee'; fee: string }
  | { state: 'short'; have: string; need: string }
  | { state: 'closed'; to: string[] };
/** Handed to Gloam's relay. `refused`: it took nothing. */
export type StarknetTeamSent = { state: 'pending'; signature: string } | { state: 'refused'; status: number; message: string };
/** What became of one. `unknown`: its money was spent and nothing says by what, for good. */
export type StarknetTeamLooked = { state: 'landed'; signature: string } | { state: 'failed' | 'dropped' | 'pending' | 'unknown' };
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
/** Money at a Solana account's own address made private: sent, or `none` when nothing is there (any more). */
export type SolanaPutBack = (SolanaSent & { amount: string }) | { state: 'none'; snapshot: string | null };
/** Gloam's relay on Starknet: whether it sends moves now, and its fee per move per listed token (null when unpriced). */
export type StarknetRelay = { on: boolean; funded: boolean; fees: Record<string, string | null>; maxAdd?: Record<string, string | null> };
/** Money sent to the account from another network, handed to Starknet: arrived (what the pool may take now), there already, its signature too old, or a fee past what was agreed. */
export type StarknetReceived = { state: 'landed'; txHash: string; amount: string } | { state: 'already'; minted: string } | { state: 'expired' } | { state: 'fee'; fee: string };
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
