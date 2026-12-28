import type { PaymentPart } from './multiNote.generated';
export type ProveFile = { url: string; sha256: string };

/** A post-quantum proof's files, per circuit (prover/artifacts PQ_CIRCUITS). */
export type PqFileSet = Record<'shield' | 'transfer' | 'unshield', { prover: ProveFile; blob: ProveFile; wasm: ProveFile }>;

/** What a proof cost: fetching its files, proving, and for post-quantum proofs their size and the WebAssembly memory they took. */
export type ProofCost = { loadMs: number; proveMs: number; pq?: { proofs: number; proofBytes: number; wasmBytes: number } };

export type ProveRequest = { wasm: ProveFile; zkey: ProveFile; input: Record<string, string | string[]> };

export type Groth16Proof = { pi_a: string[]; pi_b: string[][]; pi_c: string[]; protocol: string; curve: string };

/** A proof, its public signals, and how long fetching the files and proving took. */
export type ProveOutput = { proof: Groth16Proof; publicSignals: string[]; loadMs: number; proveMs: number };

type Hex = `0x${string}`;

/**
 * What the money engine (scripts/engine/entry.mjs, in the same WebView) does.
 * High level only: the app asks for a note or a proof and gets back hex and
 * decimal strings. Secrets made here go back to the app over postMessage, in the
 * same process, and nowhere else.
 */
export type EngineRequest =
  | { op: 'ping' }
  | { op: 'makeNote'; amountWei: string; asset: string }
  | { op: 'openNote'; secret: string; amountWei: string; asset: string }
  | { op: 'proveShield'; secret: string; commitment: string; amountWei: string; asset: string; files: { wasm: ProveFile; zkey: ProveFile }; proofSystem?: 'groth16' | 'pq'; pq?: PqFileSet }
  | ({ op: 'proveSend'; kind: SendKind; note: SpendNote; amountPayWei?: string; tag?: string; payNote?: string; asLink?: boolean; part?: PaymentPart; files: Files; pq?: PqFileSet } & PoolRef)
  | ({ op: 'proveCashOut'; note: SpendNote; to: string; tokens?: string[]; payMemo?: string | null; files: Files; pq?: PqFileSet } & PoolRef)
  /** One whole note moved from the old vault (the pool named) into the new one, through the move router. Nothing is sent. */
  | ({ op: 'proveMove'; note: SpendNote; router: string; files: { unshield: Files }; pq: PqFileSet } & PoolRef)
  /** A move whose old-vault unshield landed alone, finished into the same new note: a fresh shield proof only. */
  | { op: 'proveMoveFinish'; chainId: number; router: string; nullifier: string; asset: string; amountIn: string; fresh: { secret: string; commitment: string; amountWei: string }; pq: PqFileSet }
  | ({ op: 'cashOutCheck'; to: string; tokens?: string[]; payMemo?: string | null } & PoolRef)
  | ({ op: 'leafOf'; commitment: string } & PoolRef)
  | ({ op: 'readTree' } & PoolRef)
  /** The root of the tree these notes make, in order (./vaultState holds it against the vault's own). */
  | { op: 'rootOf'; commitments: string[] }
  /** A pasted claim link, read back: the payment it holds, with its commitment and nullifier. */
  | { op: 'readClaim'; text: string }
  /** A proof of funds (gloamfunds1:): at least `thresholdWei` of one asset, from 1 to 4 unspent notes. */
  | ({ op: 'proveFunds'; notes: SpendNote[]; asset: string; thresholdWei: string; verifier: string; expiresAt: number; files: Files } & PoolRef)
  /** A proof of payment (gloampay1:) for a payment note this account holds. */
  | ({ op: 'provePayment'; note: SpendNote; verifier: string; expiresAt: number; reveal: boolean; minAmountWei?: string; files: Files } & PoolRef)
  /** A payment request's short link body, for this account's Gloam address. */
  | { op: 'requestLink'; to: string; chainId: number; asset: string; decimals: number; amount?: string; note?: string }
  /** A pasted request link, read back; `tokens` gives the decimals of the coins the app knows. */
  | { op: 'readRequest'; text: string; tokens: { chainId: number; asset: string; decimals: number }[] }
  /** Fetches and checks circuit files ahead of time, so the first proof doesn't wait for them. */
  | { op: 'warm'; files: ProveFile[]; transfer?: PqFileSet['transfer'] }
  /** The coins the current swap router takes on a network. */
  | { op: 'swapAssets'; chainId: number }
  /** What a swap of a whole note gives now, or why it would stop. */
  | ({ op: 'swapQuote'; assetIn: string; assetOut: string; amountIn: string } & PoolRef)
  /** A private swap of one whole note: both new notes and the three proofs. Nothing is sent. */
  | ({ op: 'proveSwap'; note: SpendNote; assetOut: string; quoteId?: string; files: { shield: Files; unshield: Files }; pq?: PqFileSet } & PoolRef)
  /** Where a swap stands, from its recovery record. */
  | { op: 'swapOutcome'; recovery: unknown; rpc: string[] }
  /** Puts a swap's money waiting at its escrow back as its refund note: the relay call. Nothing is sent. */
  | ({ op: 'proveSwapRefund'; recovery: unknown; files: Files; pq?: PqFileSet } & PoolRef)
  /** Takes a swap's money waiting at its escrow out to a wallet, in the clear: the relay call. Nothing is sent. */
  | ({ op: 'proveSwapExit'; recovery: unknown; to: string } & PoolRef)
  /** A private name claim from one whole note: the relay call and its refund note. Nothing is sent. */
  | ({ op: 'proveNameClaim'; note: SpendNote; files: { shield: Files; unshield: Files } } & NameClaimFields & PoolRef)
  /** A name claim's waiting money put back as its refund note: the relay call. Nothing is sent. */
  | ({ op: 'proveNameRefund'; nullifier: string; amountWei: string; refund: SpendNote; files: Files } & NameClaimFields & PoolRef);

/** A name claim as the registrar takes it (web NameClaimClaim), and the registrar. */
export type NameClaimFields = { registrar: string; name: string; keyX: string; keyY: string; holder: string; years: number };

/** A name claim's relay body (web relayNameClaim), amounts as strings. */
export type NameClaimRelayBody = {
  action: 'nameClaim';
  chainId: number;
  registrar: Hex;
  spend: { proof: Hex; root: Hex; nullifier: Hex; amount: string };
  claim: { name: string; keyX: Hex; keyY: Hex; holder: Hex; years: string };
  refund: { proof: Hex; commitment: Hex; amount: string };
};

type Files = { wasm: ProveFile; zkey: ProveFile };

/**
 * Which pool a spend reads: the chain, the vault, and the public RPCs its tree is
 * read over. `fromBlock` is the vault's deploy block (a tree read from the chain
 * starts there), `leaves` which of gloam.trade's public leaf lists seeds the tree
 * (the network's, its new vault's or its old one's), and `proofSystem` how the
 * vault checks spends: Groth16 (the old vaults) or post-quantum (the new ones,
 * proved with the files in the request's `pq`).
 */
export type PoolRef = {
  chainId: number;
  pool: string;
  rpc: string[];
  fromBlock?: string;
  leaves?: { key: string; vault: 'new' | 'old' };
  proofSystem?: 'groth16' | 'pq';
};

/** The note a spend starts from. Its secret never leaves the phone. */
export type SpendNote = { secret: string; commitment: string; amountWei: string; asset: string };

/** pay: to someone. self: a cash out's split. sweep: securing a received payment. */
export type SendKind = 'pay' | 'self' | 'sweep';

/** A note the spend made, as the SDK exports it. */
export type MadeNote = { secret: Hex; commitment: Hex; nullifier: Hex; amountWei: string; asset: Hex; seed?: Hex };

/** The body the Gloam relay takes (@gloamtrade/sdk relayBodyFor), exactly as the web posts it. */
/** `pool` names the vault the spend is for, so the relay sends an old-vault spend to the old vault (web relay vaultNetwork). */
export type RelayBody =
  | { action: 'transfer'; chainId: number; pool?: Hex; proof: Hex; root: Hex; nullifier: Hex; commitments: [Hex, Hex] }
  | { action: 'unshield'; chainId: number; pool?: Hex; proof: Hex; root: Hex; nullifier: Hex; asset: Hex; to: Hex; amount: string };

/** A move's relay body (web relayMove): the old note's unshield (Groth16) and the new note's shield (post-quantum). */
export type MoveRelayBody = {
  action: 'move';
  chainId: number;
  unshieldProof: Hex;
  root: Hex;
  nullifier: Hex;
  asset: Hex;
  amount: string;
  newCommitment: Hex;
  newAmount: string;
  shieldProof: Hex;
};

/** A private swap's relay body (SDK buildSwapIntent relay, bigints as strings). */
export type SwapRelayBody = { action: 'swap' | 'swapExit'; chainId: number; router: Hex } & Record<string, unknown>;

/** What a swap needs to finish a refund (web VaultSwapRefundInfo, kept on the refund note as the web keeps it). */
export type SwapRefundInfo = {
  router: Hex;
  assetIn: Hex;
  amountIn: string;
  out: { commitment: Hex; asset: Hex; amount: string };
  route: unknown[];
  exitKey?: Hex;
  deadline?: string;
};

/** A swap that stopped before anything was proved: why, and what would pass. */
export type SwapStop = { code: string; message: string; maxIn?: string; fitsIn?: string; floorUsd?: number };

export type SwapOutcomeState = 'swapped' | 'refunded' | 'refund_ready' | 'exit_ready' | 'pending' | 'reverted' | 'expired' | 'closed';

export type EngineAnswer = {
  rootOf: { root: Hex };
  ping: { pong: true; sdk: string };
  makeNote: { secret: Hex; commitment: Hex; nullifier: Hex };
  openNote: { commitment: Hex; nullifier: Hex };
  proveShield: { proofBytes: Hex; publicSignals: string[] } & ProofCost;
  proveSend: {
    relay: RelayBody;
    root: Hex;
    nullifier: Hex;
    paymentCommitment: Hex;
    payment: MadeNote;
    change: MadeNote;
    /** With a Gloam address: the sealed payment, and its memo-board bytes to post once it lands. */
    sealed?: string;
    memo?: Hex;
    /** With asLink: the short claim link's body (gloam.trade/c#<body>). */
    claimBody?: string;
  } & ProofCost;
  proveCashOut: { relay: RelayBody; root: Hex; nullifier: Hex; fee: { bps: number; fee: string; receives: string } } & ProofCost;
  proveMove: {
    relay: MoveRelayBody;
    wallet: { to: Hex; data: Hex };
    /** The new note in the new vault: saved before the relay gets anything. */
    fresh: MadeNote;
    nullifier: Hex;
    root: Hex;
    /** What the old vault keeps on the way out, and its rate. */
    fee: string;
    feeBps: number;
    escrow: Hex;
  } & ProofCost;
  proveMoveFinish: { relay: MoveRelayBody } & ProofCost;
  cashOutCheck: { problem: string | null };
  leafOf: { found: boolean };
  readTree: { leaves: number };
  warm: { loaded: number };
  requestLink: { body: string };
  swapAssets: { assets: string[]; router?: Hex; routerVersion?: 1 | 2 | 3 };
  swapQuote:
    | { stop: SwapStop }
    | {
        id: string;
        router: Hex;
        routerVersion: 1 | 2 | 3;
        amountOut: string;
        feeBps: number;
        impactBps: number | null;
        pegBps: number | null;
        warnings: string[];
        stop: SwapStop | null;
        maxIn: string | null;
        quotedAt: number;
      };
  proveSwap: {
    relay: SwapRelayBody;
    wallet: { to: Hex; data: Hex };
    out: MadeNote;
    refund: MadeNote;
    nullifier: Hex;
    escrow: Hex;
    info: SwapRefundInfo;
    recovery: unknown;
    amountOut: string;
    routerVersion: 1 | 2 | 3;
    deadline: string | null;
  } & ProofCost;
  swapOutcome: { state: SwapOutcomeState; held?: string };
  proveSwapRefund: { stop: SwapStop } | ({ relay: SwapRelayBody; wallet: { to: Hex; data: Hex } } & ProofCost);
  proveSwapExit: { stop: SwapStop } | { relay: SwapRelayBody };
  proveNameClaim: { relay: NameClaimRelayBody; wallet: { to: Hex; data: Hex }; refund: MadeNote; nullifier: Hex; escrow: Hex; loadMs: number; proveMs: number };
  proveNameRefund: { relay: NameClaimRelayBody; wallet: { to: Hex; data: Hex }; escrow: Hex; loadMs: number; proveMs: number };
  provePayment: { text: string; verifier: string; loadMs: number; proveMs: number };
  proveFunds: { text: string; verifier: string; nullifiers: Hex[]; loadMs: number; proveMs: number };
  readRequest: { to: string; chainId: number; asset: Hex; amount?: string; note?: string; name?: string; partnerCode?: string };
  readClaim: { chainId: number; pool: Hex; asset: Hex; amountWei: string; secret: Hex; commitment: Hex; nullifier: Hex; note?: string; seed?: Hex };
};

/** Anything the WebView page takes: a raw proof, or an engine request. */
export type PageRequest = ProveRequest | EngineRequest;
