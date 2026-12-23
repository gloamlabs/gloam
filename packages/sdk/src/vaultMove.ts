/**
 * Moving a balance from a chain's old (Groth16) vault into its new
 * (post-quantum) vault, one note per transaction, through the move router
 * (contracts/src/pq/GloamVaultMigrate.sol):
 *
 *   router.migrate((unshield proof, root, nullifier, asset, amount),
 *                  (shield proof, newCommitment, newAmount))
 *
 * The old note's unshield pays an escrow address the router derives from the
 * whole move (router.escrowFor: the chain, the note spent and the note made),
 * never the router itself: the recipient is a public input of the proof, so a
 * copied proof can't be sent with another new note, and a proof sent alone
 * leaves the money at that escrow, which only this move can open. In the same
 * transaction the router opens the escrow and deposits what arrived into the
 * new vault with shieldBound under a commitment to a FRESH secret. Either both
 * happen or neither does. The old vault keeps its cash-out fee on the way out
 * (router.arrivalFor, the same formula as moveAmount, read live).
 *
 * Every note moves whole, so nothing is left behind in the old vault: a note of
 * 0 holds nothing and is skipped, and a note whose asset the new vault does not
 * take is listed as such (it can still be cashed out of the old vault).
 *
 * The next router (GloamVaultMigrate2, PQ_VAULTS `router2`, not deployed yet)
 * adds a way out. Each move through it names a one-time exit key, part of the
 * escrow's address:
 *
 *   router2.migrate(spend, deposit, exitKey)
 *   router2.exit((nullifier, asset, amountIn, commitment, amountOut, exitKey), recipient, signature)
 *
 * The exit key is an address made for this one move from the NEW note's secret
 * (moveExitAccount), so whoever holds the new note (a backup restores it) can
 * sign for it, and nothing about it says who that is. When the old note is
 * spent and its money waits at the escrow but can't land in the new vault (its
 * limit is full or closed, someone put the new note's commitment in first, the
 * token's issuer blocks the router), the exit key signs for an address and the
 * escrow pays everything it holds there, in the clear (buildVaultMoveExit).
 * While no chain has a `router2`, every move is exactly the first router's.
 */
import { concatHex, encodeAbiParameters, encodeFunctionData, isAddress, keccak256, toHex, zeroAddress, zeroHash, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { cashOutFee, cashOutTargetProblem } from "./constants.js";
import type { PoseidonMerklePath } from "./merkle.js";
import { makeBoundNotePoseidon, noteCommitmentPoseidon, noteNullifierPoseidon, type BoundNote } from "./note.js";
import { fieldToHex, hexToField, toField } from "./poseidon.js";
import { PQ_VAULTS, pqVaultFor, type PqVaultInput } from "./pq.js";
import { PROOF_STAGE_ADDRESS } from "./proofStage.js";
import type { Prover } from "./prove.js";
import { fieldToBytes32 } from "./proof.js";
import { UNSHIELDED_EVENT } from "./swap.js";
import { buildPoseidonUnshieldWitness } from "./witness.js";

const SPEND = {
  type: "tuple",
  components: [
    { name: "proof", type: "bytes" },
    { name: "root", type: "bytes32" },
    { name: "nullifier", type: "bytes32" },
    { name: "asset", type: "address" },
    { name: "amount", type: "uint256" },
  ],
} as const;

const DEPOSIT = {
  type: "tuple",
  components: [
    { name: "proof", type: "bytes" },
    { name: "commitment", type: "bytes32" },
    { name: "amount", type: "uint256" },
  ],
} as const;

/** GloamVaultMigrate: the calls the app and the relay make, and its errors. */
export const VAULT_MOVE_ROUTER_ABI = [
  {
    type: "function",
    name: "migrate",
    stateMutability: "nonpayable",
    inputs: [
      { name: "s", ...SPEND },
      { name: "d", ...DEPOSIT },
    ],
    outputs: [{ name: "surplus", type: "uint256" }],
  },
  {
    type: "function",
    name: "escrowFor",
    stateMutability: "view",
    inputs: [
      { name: "nullifier", type: "bytes32" },
      { name: "asset", type: "address" },
      { name: "amountIn", type: "uint256" },
      { name: "commitment", type: "bytes32" },
      { name: "amountOut", type: "uint256" },
    ],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "arrivalFor",
    stateMutability: "view",
    inputs: [{ name: "amountIn", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  { type: "function", name: "from", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "to", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "treasury", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  {
    type: "event",
    name: "Migrated",
    inputs: [
      { name: "nullifier", type: "bytes32", indexed: true },
      { name: "commitment", type: "bytes32", indexed: true },
      { name: "asset", type: "address", indexed: true },
      { name: "amountIn", type: "uint256", indexed: false },
      { name: "amountOut", type: "uint256", indexed: false },
      { name: "surplus", type: "uint256", indexed: false },
    ],
  },
  { type: "error", name: "InvalidAmount", inputs: [] },
  { type: "error", name: "EscrowUsed", inputs: [] },
  { type: "error", name: "EscrowNotOpened", inputs: [] },
  {
    type: "error",
    name: "ShortArrival",
    inputs: [
      { name: "arrived", type: "uint256" },
      { name: "wanted", type: "uint256" },
    ],
  },
  { type: "error", name: "Reentrancy", inputs: [] },
  { type: "error", name: "TokenCallFailed", inputs: [] },
  { type: "error", name: "NativeRefused", inputs: [] },
] as const;

const MOVE_ESCROW_KEY = {
  type: "tuple",
  components: [
    { name: "nullifier", type: "bytes32" },
    { name: "asset", type: "address" },
    { name: "amountIn", type: "uint256" },
    { name: "commitment", type: "bytes32" },
    { name: "amountOut", type: "uint256" },
    { name: "exitKey", type: "address" },
  ],
} as const;

/**
 * GloamVaultMigrate2 (contracts/src/pq/GloamVaultMigrate2.sol), the move router with an
 * exit: migrate and escrowFor name the move's exit key, and exit() is new.
 */
export const VAULT_MOVE_ROUTER2_ABI = [
  {
    type: "function",
    name: "migrate",
    stateMutability: "nonpayable",
    inputs: [
      { name: "s", ...SPEND },
      { name: "d", ...DEPOSIT },
      { name: "exitKey", type: "address" },
    ],
    outputs: [{ name: "surplus", type: "uint256" }],
  },
  {
    type: "function",
    name: "escrowFor",
    stateMutability: "view",
    inputs: [
      { name: "nullifier", type: "bytes32" },
      { name: "asset", type: "address" },
      { name: "amountIn", type: "uint256" },
      { name: "commitment", type: "bytes32" },
      { name: "amountOut", type: "uint256" },
      { name: "exitKey", type: "address" },
    ],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "exit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "k", ...MOVE_ESCROW_KEY },
      { name: "recipient", type: "address" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [{ name: "amount", type: "uint256" }],
  },
  {
    type: "function",
    name: "exitDigest",
    stateMutability: "view",
    inputs: [
      { name: "escrow", type: "address" },
      { name: "recipient", type: "address" },
    ],
    outputs: [{ name: "", type: "bytes32" }],
  },
  { type: "function", name: "escrowPayee", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  {
    type: "function",
    name: "arrivalFor",
    stateMutability: "view",
    inputs: [{ name: "amountIn", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  { type: "function", name: "from", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "to", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "treasury", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  {
    type: "event",
    name: "Migrated",
    inputs: [
      { name: "nullifier", type: "bytes32", indexed: true },
      { name: "commitment", type: "bytes32", indexed: true },
      { name: "asset", type: "address", indexed: true },
      { name: "amountIn", type: "uint256", indexed: false },
      { name: "amountOut", type: "uint256", indexed: false },
      { name: "surplus", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "MigrateExit",
    inputs: [
      { name: "nullifier", type: "bytes32", indexed: true },
      { name: "asset", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  { type: "error", name: "InvalidAmount", inputs: [] },
  { type: "error", name: "EscrowUsed", inputs: [] },
  { type: "error", name: "EscrowNotOpened", inputs: [] },
  {
    type: "error",
    name: "ShortArrival",
    inputs: [
      { name: "arrived", type: "uint256" },
      { name: "wanted", type: "uint256" },
    ],
  },
  { type: "error", name: "BadExit", inputs: [] },
  { type: "error", name: "ReceiveBlocked", inputs: [] },
  { type: "error", name: "Reentrancy", inputs: [] },
  { type: "error", name: "TokenCallFailed", inputs: [] },
  { type: "error", name: "NativeRefused", inputs: [] },
] as const;

/** The old note's side of a move: its unshield to the move's escrow. */
export type MoveSpend = { proof: Hex; root: Hex; nullifier: Hex; asset: Address; amount: bigint };
/** The new note's side: its shield proof binds `commitment` to exactly `amount`. */
export type MoveDeposit = { proof: Hex; commitment: Hex; amount: bigint };

/**
 * What fixes a move's escrow address (router.escrowFor). `exitKey` only for a move through
 * the router with an exit (GloamVaultMigrate2): without it, the first router's key.
 */
export type MoveEscrowKey = { nullifier: Hex; asset: Address; amountIn: bigint; commitment: Hex; amountOut: bigint; exitKey?: Address };
/** A move's escrow key through the router with an exit, as exit() takes it. */
export type MoveExitKey = Required<MoveEscrowKey>;
/** Reads router.escrowFor for a move (an eth_call): the first router's, or with `exitKey` the second's. */
export type MoveEscrowReader = (key: MoveEscrowKey) => Promise<Address>;

/** A router migrate call's arguments: the first router's (spend, deposit), or the second's with the exit key. */
export type MoveCallArgs = readonly [MoveSpend, MoveDeposit] | readonly [MoveSpend, MoveDeposit, Address];

/** True for a move through the router with an exit (its call names the exit key): send it with VAULT_MOVE_ROUTER2_ABI. */
export function isMoveWithExit(args: MoveCallArgs): args is readonly [MoveSpend, MoveDeposit, Address] {
  return args.length === 3;
}

/**
 * The router new moves on `chainId` go through: the one with an exit once PQ_VAULTS
 * names it (`router2`, `withExit: true`), else the first router, exactly as before.
 * Null where nothing moves.
 */
export function moveRouterFor(chainId: number, table: Record<number, PqVaultInput> = PQ_VAULTS): { address: Address; withExit: boolean } | null {
  const v = pqVaultFor(chainId, table);
  if (v?.router2) return { address: v.router2, withExit: true };
  return v?.router ? { address: v.router, withExit: false } : null;
}

/** The exit key's domain: a move's is never a swap's (gloam.vault-swap.exit-key.v1), even from the same secret. */
const MOVE_EXIT_KEY_DOMAIN = "gloam.vault-migrate.exit-key.v1";

/**
 * A move's one-time exit key, from the NEW note's secret (the note the move
 * deposits): keccak256("gloam.vault-migrate.exit-key.v1" ++ secret) as a private
 * key, the same construction as a swap's exit key (exitAccount) under a name of
 * its own. Whoever holds the new note can exit, a backup restores it with the
 * note, and the secret never leaves whatever holds the note. A secret can't be a
 * key as it stands: hashing it also keeps a signature from saying anything about
 * the note. The secret is read as its field element, written as 32 bytes, so the
 * same note always gives the same key however its secret was written down.
 */
export function moveExitAccount(newSecret: Hex) {
  return privateKeyToAccount(keccak256(concatHex([toHex(MOVE_EXIT_KEY_DOMAIN), fieldToHex(hexToField(newSecret))])));
}

/** Keeps an exit signature from meaning anything else (GloamVaultMigrate2.EXIT_DOMAIN). */
const MOVE_EXIT_DOMAIN = keccak256(toHex("gloam.vault-migrate.exit.v1"));

/**
 * What a move's exit key signs to send its escrow to `recipient`, worked out here:
 * GloamVaultMigrate2.exitDigest, keccak256(abi.encode(keccak256("gloam.vault-migrate.exit.v1"),
 * chainid, router, escrow, recipient)). The router checks a plain 65-byte ecrecover
 * signature of this digest (r, s, v), with no message prefix.
 */
export function moveExitDigest(chainId: number, router: Address, escrow: Address, recipient: Address): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "address" }, { type: "address" }],
      [MOVE_EXIT_DOMAIN, BigInt(chainId), router, escrow, recipient]
    )
  );
}

export const MOVE_EXIT_NOT_AN_ADDRESS_MESSAGE = "Enter a wallet address: 0x and 40 hex characters.";
export const MOVE_EXIT_RECIPIENT_MESSAGE =
  "An exit can't go to that address: the money would be stuck there, or anyone could take it. Enter a wallet address.";

/**
 * Why a move's exit can't pay `recipient`, or null. The router refuses the same ones
 * (BadExit): the zero address, the move's escrow, the router, either vault, the asset's
 * own contract and GloamProofStage, where the money would stop for good or be anyone's.
 * On Tempo the router reads a virtual address as its master: check that one too.
 */
export function moveExitRecipientProblem(
  recipient: string,
  at: { escrow?: Address | null; router: Address; from: Address; to: Address; asset: Address }
): string | null {
  if (!isAddress(recipient, { strict: false })) return MOVE_EXIT_NOT_AN_ADDRESS_MESSAGE;
  const r = recipient.toLowerCase();
  const stops = [zeroAddress, at.escrow, at.router, at.from, at.to, at.asset, PROOF_STAGE_ADDRESS];
  return stops.some((a) => typeof a === "string" && a.toLowerCase() === r) ? MOVE_EXIT_RECIPIENT_MESSAGE : null;
}

/** What lands in the new vault when `amount` leaves the old one at `feeBps`. */
export function moveAmount(amount: bigint, feeBps: number): bigint {
  return amount - cashOutFee(amount, feeBps);
}

export type MoveNoteInput = { amount: bigint; asset: Address };

/**
 * Sort notes into what moves, what holds nothing, and what the new vault does
 * not take. `takes(asset)` says whether the new vault lists an asset (its live
 * deposit limit is above 0).
 */
export function planVaultMove<T extends MoveNoteInput>(
  notes: readonly T[],
  takes: (asset: Address) => boolean,
  feeBps: number
): { move: T[]; empty: T[]; unlisted: T[]; total: Map<string, { in: bigint; out: bigint }> } {
  const move: T[] = [];
  const empty: T[] = [];
  const unlisted: T[] = [];
  const total = new Map<string, { in: bigint; out: bigint }>();
  for (const n of notes) {
    if (n.amount <= 0n || moveAmount(n.amount, feeBps) <= 0n) {
      empty.push(n);
      continue;
    }
    if (!takes(n.asset)) {
      unlisted.push(n);
      continue;
    }
    move.push(n);
    const key = n.asset.toLowerCase();
    const t = total.get(key) ?? { in: 0n, out: 0n };
    total.set(key, { in: t.in + n.amount, out: t.out + moveAmount(n.amount, feeBps) });
  }
  return { move, empty, unlisted, total };
}

export type VaultMove = {
  /** The new note in the new vault: keep its secret before anything is sent. */
  newNote: BoundNote & { amount: bigint; asset: Address };
  /** The old note's spend. */
  nullifier: Hex;
  root: Hex;
  amountIn: bigint;
  fee: bigint;
  /** Where the old note's unshield pays (router.escrowFor of this move). */
  escrow: Address;
  /**
   * Through the router with an exit: the move's exit key (the public half;
   * moveExitAccount of the new note's secret has the rest). Keep it with the new note.
   */
  exitKey?: Address;
  /** The router call, ready to send (or to hand to the relay). */
  call: {
    to: Address;
    data: Hex;
    args: MoveCallArgs;
  };
};

function moveCall(router: Address, spend: MoveSpend, deposit: MoveDeposit, exitKey?: Address): VaultMove["call"] {
  if (exitKey) {
    const args = [spend, deposit, exitKey] as const;
    return { to: router, data: encodeFunctionData({ abi: VAULT_MOVE_ROUTER2_ABI, functionName: "migrate", args }), args };
  }
  const args = [spend, deposit] as const;
  return { to: router, data: encodeFunctionData({ abi: VAULT_MOVE_ROUTER_ABI, functionName: "migrate", args }), args };
}

/**
 * Build one note's move: the new vault's shield proof (post-quantum) for a
 * fresh note, then the old vault's unshield proof (Groth16) to this move's
 * escrow, read from the router (`escrowFor`). `newSecret` is for tests; leave it
 * out and a fresh random secret is drawn.
 *
 * `withExit` for the router with an exit (moveRouterFor's `withExit`, PQ_VAULTS
 * `router2`): the move names an exit key made from the new note's secret, and
 * `escrowFor` is asked with it. Without it the move is the first router's, byte
 * for byte as before.
 */
export async function buildVaultMove(args: {
  router: Address;
  secretHex: Hex;
  amount: bigint;
  asset: Address;
  /** The note's path in the OLD vault's tree. */
  path: PoseidonMerklePath;
  /** The old vault's cash-out fee right now (the router's arrivalFor uses the same formula). */
  feeBps: number;
  escrowFor: MoveEscrowReader;
  proveUnshield: Prover;
  proveShield: Prover;
  newSecret?: bigint;
  /** The router has an exit (GloamVaultMigrate2): name the move's exit key. */
  withExit?: boolean;
}): Promise<VaultMove> {
  const fee = cashOutFee(args.amount, args.feeBps);
  const out = args.amount - fee;
  if (args.amount <= 0n || out <= 0n) throw new Error("This balance is empty, so there is nothing to move.");

  let fresh: BoundNote;
  if (args.newSecret !== undefined) {
    const secretField = toField(args.newSecret);
    const commitmentField = await noteCommitmentPoseidon(secretField, out, args.asset);
    const nullifierField = await noteNullifierPoseidon(secretField, commitmentField);
    fresh = {
      secret: fieldToHex(secretField),
      commitment: fieldToHex(commitmentField),
      nullifier: fieldToHex(nullifierField),
      secretField,
      commitmentField,
      nullifierField,
    };
  } else {
    fresh = await makeBoundNotePoseidon(out, args.asset);
  }

  // The old note's nullifier, before its proof: the escrow depends on it.
  const oldSecret = hexToField(args.secretHex);
  const oldCommitment = await noteCommitmentPoseidon(oldSecret, args.amount, args.asset);
  const nullifier = fieldToBytes32(await noteNullifierPoseidon(oldSecret, oldCommitment));
  // through the router with an exit: the exit key, from the new note's own secret
  const exitKey = args.withExit ? moveExitAccount(fresh.secret).address : undefined;
  const escrow = await args.escrowFor({
    nullifier,
    asset: args.asset,
    amountIn: args.amount,
    commitment: fresh.commitment,
    amountOut: out,
    ...(exitKey ? { exitKey } : {}),
  });
  if (!/^0x[0-9a-fA-F]{40}$/.test(escrow) || /^0x0{40}$/i.test(escrow)) throw new Error("Could not read where this move pays. Try again.");

  const w = await buildPoseidonUnshieldWitness({
    secretHex: args.secretHex,
    amount: args.amount,
    asset: args.asset,
    to: escrow,
    path: args.path,
  });
  if (!w.readyToProve) throw new Error(w.blocker ?? "This balance does not open with its key.");
  if (fieldToBytes32(w.publicInputs.nullifier).toLowerCase() !== nullifier.toLowerCase()) {
    throw new Error("This balance does not open with its key.");
  }

  // Shield first: it is the cheap one, and a fresh note that fails to prove leaves nothing spent.
  const shield = await args.proveShield({
    commitment: fresh.commitmentField.toString(),
    amount: out.toString(),
    asset: toField(BigInt(args.asset)).toString(),
    secret: fresh.secretField.toString(),
  });
  const unshield = await args.proveUnshield(w.circomInput);

  const root = fieldToBytes32(w.publicInputs.root);
  return {
    newNote: { ...fresh, amount: out, asset: args.asset },
    nullifier,
    root,
    amountIn: args.amount,
    fee,
    escrow,
    ...(exitKey ? { exitKey } : {}),
    call: moveCall(
      args.router,
      { proof: unshield.proofBytes, root, nullifier, asset: args.asset, amount: args.amount },
      { proof: shield.proofBytes, commitment: fresh.commitment, amount: out },
      exitKey
    ),
  };
}

/**
 * Finish a move whose old-vault unshield landed on its own (someone sent the
 * public proof alone, or the move's own transaction was lost after it): the
 * money waits at the escrow, and only the same move opens it. The router skips
 * the unshield of a spent note, so this needs no proof of the old note, only a
 * fresh shield proof of the SAME new note (its secret is kept from the first try).
 * A move through the router with an exit names the same `exitKey` again (the
 * first try's, checked against the new note's secret).
 */
export async function buildVaultMoveFinish(args: {
  router: Address;
  /** The old note's nullifier, asset and amount, as the first try named them. */
  nullifier: Hex;
  asset: Address;
  amountIn: bigint;
  /** The new note the first try made (its secret and amount). */
  fresh: { secretHex: Hex; amount: bigint };
  proveShield: Prover;
  /** The first try's exit key, for a move through the router with an exit. */
  exitKey?: Address;
}): Promise<Pick<VaultMove, "call" | "nullifier"> & { commitment: Hex }> {
  if (args.exitKey && moveExitAccount(args.fresh.secretHex).address.toLowerCase() !== args.exitKey.toLowerCase()) {
    throw new Error("This new balance doesn't hold this move's exit key.");
  }
  const secret = hexToField(args.fresh.secretHex);
  const commitmentField = await noteCommitmentPoseidon(secret, args.fresh.amount, args.asset);
  const commitment = fieldToHex(commitmentField);
  const shield = await args.proveShield({
    commitment: commitmentField.toString(),
    amount: args.fresh.amount.toString(),
    asset: toField(BigInt(args.asset)).toString(),
    secret: secret.toString(),
  });
  return {
    nullifier: args.nullifier,
    commitment,
    call: moveCall(
      args.router,
      { proof: "0x", root: zeroHash, nullifier: args.nullifier, asset: args.asset, amount: args.amountIn },
      { proof: shield.proofBytes, commitment, amount: args.fresh.amount },
      args.exitKey
    ),
  };
}

// ---------------------------------------------------------------- exit (router with an exit only)

type MoveChainReads = Pick<PublicClient, "readContract" | "getCode" | "getBalance">;

const OLD_VAULT_SPENT_ABI = [
  { type: "function", name: "isSpent", stateMutability: "view", inputs: [{ type: "bytes32" }], outputs: [{ type: "bool" }] },
] as const;
const BALANCE_OF_ABI = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

/**
 * Where a move's money stands at its escrow, read from the chain: the old note
 * spent or not, the escrow opened (one byte of code once the router opened it, by
 * the move or an exit) or not, and what it holds. `exitable`: spent, unopened and
 * holding something, so exit() can pay it out (router with an exit only).
 * `finishable`: the same, holding at least the new note's amount, so the move can
 * still land (buildVaultMoveFinish), if the new vault takes it.
 */
export type MoveEscrowState = {
  escrow: Address;
  spent: boolean;
  opened: boolean;
  held: bigint;
  exitable: boolean;
  finishable: boolean;
};

/** Reads a move's escrow (MoveEscrowState). `router` is the move's own router; `oldVault` the vault the note left. */
export async function readMoveEscrow(
  client: MoveChainReads,
  args: { router: Address; oldVault: Address; key: MoveEscrowKey; escrowFor?: MoveEscrowReader }
): Promise<MoveEscrowState> {
  const k = args.key;
  const escrow = args.escrowFor
    ? await args.escrowFor(k)
    : ((k.exitKey
        ? await client.readContract({
            address: args.router,
            abi: VAULT_MOVE_ROUTER2_ABI,
            functionName: "escrowFor",
            args: [k.nullifier, k.asset, k.amountIn, k.commitment, k.amountOut, k.exitKey],
          })
        : await client.readContract({
            address: args.router,
            abi: VAULT_MOVE_ROUTER_ABI,
            functionName: "escrowFor",
            args: [k.nullifier, k.asset, k.amountIn, k.commitment, k.amountOut],
          })) as Address);
  if (!isAddress(escrow, { strict: false }) || escrow.toLowerCase() === zeroAddress) throw new Error("Could not read where this move pays. Try again.");
  const [spent, code, held] = await Promise.all([
    client.readContract({ address: args.oldVault, abi: OLD_VAULT_SPENT_ABI, functionName: "isSpent", args: [k.nullifier] }) as Promise<boolean>,
    client.getCode({ address: escrow }),
    k.asset.toLowerCase() === zeroAddress
      ? client.getBalance({ address: escrow })
      : (client.readContract({ address: k.asset, abi: BALANCE_OF_ABI, functionName: "balanceOf", args: [escrow] }) as Promise<bigint>),
  ]);
  const opened = Boolean(code && code !== "0x");
  const waits = spent === true && !opened;
  return { escrow, spent: spent === true, opened, held, exitable: waits && held > 0n, finishable: waits && held >= k.amountOut };
}

/**
 * The transaction that paid a move's escrow (the old vault's Unshielded of this note,
 * to this escrow), or null when none shows. The relay asks for it before it sends an
 * exit. Looks from `fromBlock` (the block the move was built at, or the old vault's
 * deploy block) in `chunk`-block steps.
 */
export async function findMoveUnshieldTx(
  client: Pick<PublicClient, "getBlockNumber" | "getLogs">,
  args: { oldVault: Address; nullifier: Hex; asset: Address; escrow: Address; fromBlock: bigint; toBlock?: bigint; chunk?: bigint }
): Promise<Hex | null> {
  const head = args.toBlock ?? (await client.getBlockNumber({ cacheTime: 0 }));
  const chunk = args.chunk ?? 10_000n;
  let from = args.fromBlock;
  while (from <= head) {
    const to = from + chunk - 1n > head ? head : from + chunk - 1n;
    const logs = await client.getLogs({
      address: args.oldVault,
      event: UNSHIELDED_EVENT,
      args: { nullifier: args.nullifier, asset: args.asset, to: args.escrow },
      fromBlock: from,
      toBlock: to,
    });
    const hit = logs.find((l) => l.transactionHash);
    if (hit?.transactionHash) return hit.transactionHash;
    from = to + 1n;
  }
  return null;
}

export type VaultMoveExit = {
  /** The move's escrow, which pays `recipient` itself. */
  escrow: Address;
  /** The full escrow key, as exit() takes it. */
  key: MoveExitKey;
  recipient: Address;
  /** The exit key's signature of moveExitDigest(chainId, router, escrow, recipient). */
  signature: Hex;
  /** The router call, ready to send from a wallet. */
  call: { to: Address; data: Hex; args: readonly [MoveExitKey, Address, Hex] };
  /** What the relay takes (relayVaultMoveExit): `unshieldTx` is the transaction that paid the escrow (findMoveUnshieldTx). */
  relay: { chainId: number; router: Address; key: MoveExitKey; to: Address; signature: Hex; unshieldTx?: Hex };
};

/**
 * Takes a move's waiting money out of its escrow to `recipient`, in the clear
 * (GloamVaultMigrate2.exit): for a move whose old note is spent and whose money
 * can't land in the new vault. The exit key comes from the new note's secret and
 * signs here; the signature names `recipient`, so whoever sends the call (a wallet
 * or the relay) can only pay that address, and the escrow pays it the whole amount
 * it holds. `recipient` is public, next to this move, for good.
 *
 * Refused here, before anything is signed: a recipient the router refuses
 * (moveExitRecipientProblem) or a cash out would lose (cashOutTargetProblem), a
 * new note that doesn't match the key, a key whose exit key isn't this note's.
 * Whether money waits (readMoveEscrow `exitable`) is the caller's read: the router
 * refuses an exit with nothing to take.
 */
export async function buildVaultMoveExit(args: {
  chainId: number;
  /** The move's router (GloamVaultMigrate2). */
  router: Address;
  /** The old vault the note left and the new vault it was moving into. */
  vaults: { from: Address; to: Address };
  /** The move's escrow key, as the move named it. With `exitKey`, it is checked against the secret. */
  key: MoveEscrowKey;
  /** The new note's secret (the note the move would have made): the exit key comes from it. */
  secretHex: Hex;
  recipient: Address;
  /** router.escrowFor, read (asked with the full key). */
  escrowFor: MoveEscrowReader;
  /** The transaction that paid the escrow, for the relay (findMoveUnshieldTx). */
  unshieldTx?: Hex;
}): Promise<VaultMoveExit> {
  if (!isAddress(args.recipient, { strict: false })) throw new Error(MOVE_EXIT_NOT_AN_ADDRESS_MESSAGE);
  const account = moveExitAccount(args.secretHex);
  if (args.key.exitKey && args.key.exitKey.toLowerCase() !== account.address.toLowerCase()) {
    throw new Error("This new balance doesn't hold this move's exit key.");
  }
  // the new note the move named, from its secret: a key that names another note has another escrow
  const commitment = fieldToHex(await noteCommitmentPoseidon(hexToField(args.secretHex), args.key.amountOut, args.key.asset));
  if (commitment.toLowerCase() !== args.key.commitment.toLowerCase()) throw new Error("This new balance doesn't belong to this move.");
  const key: MoveExitKey = { ...args.key, exitKey: account.address };
  const escrow = await args.escrowFor(key);
  if (!isAddress(escrow, { strict: false }) || escrow.toLowerCase() === zeroAddress) throw new Error("Could not read where this move pays. Try again.");
  const problem =
    moveExitRecipientProblem(args.recipient, { escrow, router: args.router, from: args.vaults.from, to: args.vaults.to, asset: key.asset }) ??
    cashOutTargetProblem(args.recipient, { chainId: args.chainId, pool: args.vaults.to, routers: [args.router] });
  if (problem) throw new Error(problem);
  const signature = await account.sign({ hash: moveExitDigest(args.chainId, args.router, escrow, args.recipient) });
  const callArgs = [key, args.recipient, signature] as const;
  return {
    escrow,
    key,
    recipient: args.recipient,
    signature,
    call: { to: args.router, data: encodeFunctionData({ abi: VAULT_MOVE_ROUTER2_ABI, functionName: "exit", args: callArgs }), args: callArgs },
    relay: {
      chainId: args.chainId,
      router: args.router,
      key,
      to: args.recipient,
      signature,
      ...(args.unshieldTx ? { unshieldTx: args.unshieldTx } : {}),
    },
  };
}
