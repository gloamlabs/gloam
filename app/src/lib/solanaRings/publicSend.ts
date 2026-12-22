/**
 * A public send on Solana: a plain transfer of a listed asset from the wallet
 * Gloam opened (the Gloam account) or a browser wallet, to any other wallet.
 * Not private: the explorer shows both addresses, the token and the amount.
 *
 * The wallet pays the network fee in SOL itself. These are the pure rules the
 * page, the client and Gloam's RPC proxy share:
 *
 *  - where it may go (solanaSendTargetProblem): a Solana address that is not a
 *    program or a listed token's mint (config isSolanaProgramOrMint), not the
 *    wallet itself, not the private account (that is Add privately);
 *  - what it costs (publicSendCost): one signature, a small priority fee, and,
 *    for a token, the rent of the recipient's token account when this send has
 *    to open it (2,039,280 lamports, which goes to that account);
 *  - what the wallet must hold (solToAdd, solSendProblem): Solana wants a
 *    wallet left empty or rent-exempt after it pays, and a new address paid
 *    in SOL needs at least the rent-exempt minimum;
 *  - the one shape the proxy forwards for it (isPublicSendWire): one signer,
 *    who pays the fee and owns what is sent; compute budget; at most one
 *    token account opened (for the recipient, paid by the sender); and exactly
 *    one transfer of SOL or of a listed token. Nothing else.
 *
 * Checked by scripts/selftest-solana-public-send.mts.
 */
import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { isSolanaProgramOrMint, RENT_EXEMPT_WALLET_LAMPORTS, RINGS_ASSETS, SOLANA_NOT_A_WALLET_MESSAGE, walletPaysFee, type RingsAsset } from "./config";

// Public Solana program ids, not secrets.
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"; // ggignore
export const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"; // ggignore
export const SPL_TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"; // ggignore

/** What Solana charges a signature. */
export const SIGNATURE_LAMPORTS = 5_000n;
/** Rent for an SPL token account (165 bytes): paid once, by whoever opens the recipient's account. */
export const TOKEN_ACCOUNT_RENT_LAMPORTS = 2_039_280n;
/** The priority fee a send pays: never below the floor, never over the cap (lamports). */
export const SEND_PRIORITY_FLOOR = 10_000n;
export const SEND_PRIORITY_CAP = 50_000n;

/** Compute units a send asks for: SOL, a token to an account that exists, a token that opens it. */
export const SEND_UNITS = { sol: 5_000, token: 30_000, tokenOpening: 80_000 } as const;

export function sendUnits(asset: Pick<RingsAsset, "mint">, opensAccount: boolean): number {
  if (!asset.mint) return SEND_UNITS.sol;
  return opensAccount ? SEND_UNITS.tokenOpening : SEND_UNITS.token;
}

/**
 * The priority fee in lamports for `units` at the network's price (micro-lamports
 * a unit, null when unknown), with 20% headroom, within the floor and the cap.
 */
export function sendPriorityFee(microLamportsPerCu: number | null | undefined, units: number): bigint {
  let fee = SEND_PRIORITY_FLOOR;
  if (typeof microLamportsPerCu === "number" && Number.isFinite(microLamportsPerCu) && microLamportsPerCu > 0 && units > 0) {
    const micro = (BigInt(Math.ceil(microLamportsPerCu)) * BigInt(Math.floor(units)) * 120n) / 100n;
    const lamports = (micro + 999_999n) / 1_000_000n;
    if (lamports > fee) fee = lamports;
  }
  return fee > SEND_PRIORITY_CAP ? SEND_PRIORITY_CAP : fee;
}

/** The unit price (micro-lamports) that keeps `priority` for `units`: rounded down, so Solana never charges more. */
export function sendUnitPrice(priority: bigint, units: number): bigint {
  return (priority * 1_000_000n) / BigInt(Math.max(1, Math.floor(units)));
}

/** What a send costs the wallet in SOL, in lamports: the network fee, and the rent of a token account it opens. */
export function publicSendCost(input: { priority: bigint; opensAccount: boolean; asset: Pick<RingsAsset, "mint"> }): {
  network: bigint;
  rent: bigint;
  total: bigint;
} {
  const network = SIGNATURE_LAMPORTS + input.priority;
  const rent = input.asset.mint && input.opensAccount ? TOKEN_ACCOUNT_RENT_LAMPORTS : 0n;
  return { network, rent, total: network + rent };
}

/** 0.0001 SOL: what an amount to add is rounded up to, so it reads plainly. */
const ADD_STEP = 100_000n;

/**
 * The SOL to add to a wallet holding `lamports` so it can pay `cost` (lamports)
 * and stay rent-exempt: 0 when it already can (empty or rent-exempt after).
 * Rounded up to 0.0001 SOL, so it is never too little.
 */
export function solToAdd(lamports: bigint, cost: bigint): bigint {
  if (walletPaysFee(lamports, cost)) return 0n;
  const need = cost + RENT_EXEMPT_WALLET_LAMPORTS - lamports;
  return ((need + ADD_STEP - 1n) / ADD_STEP) * ADD_STEP;
}

/** The most SOL a wallet can send: all of it less the network fee (an empty wallet is fine). */
export function maxSolSend(lamports: bigint, network: bigint): bigint {
  return lamports > network ? lamports - network : 0n;
}

/** "0.0009": lamports as SOL in full, trailing zeros dropped (a fee is never shown as "less than"). */
export function solExact(lamports: bigint): string {
  const whole = lamports / 1_000_000_000n;
  const frac = (lamports % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** Said when a wallet has too little SOL for a send's fee: exactly what to add, and where. */
export function addSolMessage(add: bigint, walletName: string): string {
  return `Add at least ${solExact(add)} SOL to ${walletName} for the network fee, then try again.`;
}

/** The rent-exempt minimum, as the page says it. */
export const NEW_ADDRESS_MIN_SOL = solExact(RENT_EXEMPT_WALLET_LAMPORTS);

/**
 * What stops a SOL send of `amount` (lamports) from a wallet holding `lamports`,
 * or null: more than it holds with the fee, an amount that would leave the
 * wallet below rent-exempt but not empty, or less than a new address needs.
 */
export function solSendProblem(input: { lamports: bigint; amount: bigint; network: bigint; recipientExists: boolean }): string | null {
  const { lamports, amount, network } = input;
  if (amount <= 0n) return null;
  if (amount + network > lamports) return `At most ${solExact(maxSolSend(lamports, network))} SOL with the network fee`;
  const left = lamports - amount - network;
  if (left > 0n && left < RENT_EXEMPT_WALLET_LAMPORTS) return `That leaves too little for Solana to keep. Send all of it, or leave at least ${NEW_ADDRESS_MIN_SOL} SOL.`;
  if (!input.recipientExists && amount < RENT_EXEMPT_WALLET_LAMPORTS) return `A new address needs at least ${NEW_ADDRESS_MIN_SOL} SOL`;
  return null;
}

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * What's wrong with `to` as where a public send goes, or null. `from` is the
 * sending wallet; `privateAccount` the person's own private account, which
 * money reaches through Add privately, never a public send.
 */
export function solanaSendTargetProblem(to: string, from?: string | null, privateAccount?: string | null): string | null {
  const t = to.trim();
  if (!t) return null;
  if (!SOLANA_ADDRESS.test(t)) return "Not a Solana address";
  if (isSolanaProgramOrMint(t)) return SOLANA_NOT_A_WALLET_MESSAGE;
  if (from && t === from) return "That's this wallet. Enter where it should go.";
  if (privateAccount && t === privateAccount) return "That's your private account. Use Add privately to move money into it.";
  return null;
}

// ------------------------------------------------------------------ the shape the proxy forwards

type Compiled = {
  version: unknown;
  header: { numSignerAccounts: number };
  staticAccounts: readonly string[];
  addressTableLookups?: readonly unknown[];
  instructions: readonly { programAddressIndex: number; accountIndices?: readonly number[]; data?: Uint8Array }[];
};

const LISTED_MINTS: ReadonlyMap<string, number> = new Map(
  Object.values(RINGS_ASSETS).flatMap((list) => list.filter((a) => a.mint).map((a) => [a.mint!, a.decimals] as const))
);

const readLe = (d: Uint8Array, at: number, n: number) => d.subarray(at, at + n).reduceRight((v, b) => (v << 8n) | BigInt(b), 0n);

/**
 * Whether serialized bytes are a public send in the one shape Gloam's RPC
 * proxy forwards: legacy or version 0, no lookup tables, one signer (the fee
 * payer, who is also the sender), at most one compute unit limit and one unit
 * price, at most one associated token account opened (CreateIdempotent, paid
 * by the sender, for the transfer's destination and mint), and exactly one
 * transfer: a System transfer of SOL to another account, or a TransferChecked
 * of a listed mint at its decimals with the sender as authority. Any other
 * program or instruction, a second transfer or a second signer: false.
 */
export function isPublicSendWire(wire: Uint8Array): boolean {
  let m: Compiled;
  try {
    m = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(wire).messageBytes) as unknown as Compiled;
  } catch {
    return false;
  }
  if (m.version !== "legacy" && m.version !== 0) return false;
  if (m.addressTableLookups && m.addressTableLookups.length > 0) return false;
  if (m.header.numSignerAccounts !== 1) return false;
  const at = (i: number | undefined) => (i === undefined ? undefined : m.staticAccounts[i]);
  const sender = m.staticAccounts[0];
  if (!sender || m.instructions.length < 1 || m.instructions.length > 4) return false;

  let limits = 0;
  let prices = 0;
  let opens: { ata: string; mint: string; program: string } | null = null;
  let transfer: { to: string; mint: string | null; program: string } | null = null;
  for (const ix of m.instructions) {
    const program = at(ix.programAddressIndex);
    const d = ix.data ?? new Uint8Array();
    const accts = (ix.accountIndices ?? []).map((i) => at(i));
    if (accts.some((a) => a === undefined)) return false;
    if (program === COMPUTE_BUDGET_PROGRAM) {
      if (accts.length) return false;
      if (d[0] === 2 && d.length === 5 && limits++ === 0) continue;
      if (d[0] === 3 && d.length === 9 && prices++ === 0) continue;
      return false;
    }
    if (program === ATA_PROGRAM) {
      // CreateIdempotent: funder, account, owner, mint, system program, token program
      if (opens || d.length !== 1 || d[0] !== 1 || accts.length !== 6) return false;
      const [funder, ata, , mint, system, tokenProgram] = accts as string[];
      if (funder !== sender || system !== SYSTEM_PROGRAM || !LISTED_MINTS.has(mint!)) return false;
      if (tokenProgram !== SPL_TOKEN_PROGRAM && tokenProgram !== SPL_TOKEN_2022_PROGRAM) return false;
      opens = { ata: ata!, mint: mint!, program: tokenProgram };
      continue;
    }
    if (program === SYSTEM_PROGRAM) {
      // Transfer: u32 2, u64 lamports; from, to
      if (transfer || d.length !== 12 || readLe(d, 0, 4) !== 2n || accts.length !== 2) return false;
      const [from, to] = accts as string[];
      if (from !== sender || to === sender || readLe(d, 4, 8) === 0n) return false;
      transfer = { to: to!, mint: null, program };
      continue;
    }
    if (program === SPL_TOKEN_PROGRAM || program === SPL_TOKEN_2022_PROGRAM) {
      // TransferChecked: u8 12, u64 amount, u8 decimals; source, mint, destination, authority
      if (transfer || d.length !== 10 || d[0] !== 12 || accts.length !== 4) return false;
      const [source, mint, destination, authority] = accts as string[];
      if (authority !== sender || source === destination || LISTED_MINTS.get(mint!) !== d[9] || readLe(d, 1, 8) === 0n) return false;
      transfer = { to: destination!, mint: mint!, program };
      continue;
    }
    return false;
  }
  if (!transfer) return false;
  if (opens && (transfer.mint !== opens.mint || transfer.to !== opens.ata || transfer.program !== opens.program)) return false;
  return true;
}

/** The same, for a base64 transaction as the proxy receives it. */
export function isPublicSendBase64(base64: string): boolean {
  try {
    return isPublicSendWire(new Uint8Array(getBase64Encoder().encode(base64)));
  } catch {
    return false;
  }
}
