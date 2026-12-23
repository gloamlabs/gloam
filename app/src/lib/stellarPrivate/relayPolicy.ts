// What Gloam's Stellar relay agrees to send, as plain rules (scripts/selftest-stellar-relay.mts).
// The relay pays the network fee for a stranger's transaction, so it sends only the vault's own
// private moves: a payment, a two-note payment, a payroll or a cash out of a listed asset, with a
// proof that is checked before anything is paid for. It never sends a deposit, an owner's call or a transfer
// of its own.
import { StrKey } from "@stellar/stellar-sdk/base";
import type { StellarVault } from "./deployment";
import { PAYMENT_MEMO, type VaultOp } from "./ops";
import { readPayroll } from "./payrollMessage";

export type RelayRefusal = { status: number; code: string; message: string };
const no = (code: string, message: string, status = 422): RelayRefusal => ({ status, code, message });

export type PolicyContext = {
  vault: StellarVault;
  /** The least a cash out may be, in the asset's units: below it the network fee is more than it is worth. */
  minCashOut: bigint;
  /** The relay's own accounts, which a cash out may not pay. */
  relays: readonly string[];
  /** A cash out to another network pays this contract, which the server worked out from its terms (cctpServer.ts). */
  exit?: string;
};

function isPaymentMemo(memo: Uint8Array): boolean {
  const { start, length } = PAYMENT_MEMO;
  return memo.length === length && [...start].every((c, i) => memo[i] === c.charCodeAt(0));
}

/** A cash out under this many units is refused (0.1 on mainnet; testnet takes any). */
export const MIN_CASH_OUT = { mainnet: 1_000_000n, testnet: 1n } as const;

/** Null when the relay may send `op`, before anything is read from the network. */
export function checkOp(op: VaultOp, ctx: PolicyContext): RelayRefusal | null {
  if (op.kind === "payroll") {
    if (!ctx.vault.payroll) return no("not_relayable", "This vault doesn’t take payrolls.");
    // The vault keeps these bytes for months at the relay's cost: one line a payment, and nothing more.
    return readPayroll(op.memo, op.payments.length) ? null : no("not_relayable", "That payroll’s messages don’t match its payments.");
  }
  // Which note, how much and to whom are private, so the proof is all there is to check. The
  // message is kept like a payroll's, and every one Gloam makes is the same length (keys.ts seal).
  if (op.kind !== "unshield") return isPaymentMemo(op.memo) ? null : no("not_relayable", "That isn’t a message Gloam makes.");
  const { vault } = ctx;
  if (!(Object.values(vault.assets) as string[]).includes(op.asset)) return no("not_relayable", "Gloam’s relay doesn’t send that asset.");
  if (ctx.exit !== undefined ? op.to !== ctx.exit : !StrKey.isValidEd25519PublicKey(op.to)) return no("bad_recipient", "Cash out to a Stellar address that starts with G.");
  if (ctx.relays.includes(op.to)) return no("bad_recipient", "That address belongs to Gloam’s relay. Use your own.");
  if (op.amount < ctx.minCashOut) return no("too_small", "That’s too small to cash out.");
  return null;
}

/** What the vault says about an op's notes, read just before the relay pays for anything. */
export type OpState = { knownRoot: boolean; spent: boolean; seen: boolean; canReceive: boolean; needsMemo: boolean };

export const NEEDS_MEMO = "That address needs a memo with every payment, as most exchanges’ do, and a private cash out can’t carry one. Cash out to your own wallet, then send it on from there.";

export function checkState(state: OpState): RelayRefusal | null {
  if (state.spent) return no("already_spent", "That money was already moved. Refresh to see it.", 409);
  if (state.seen) return no("already_spent", "That payment was already made. Refresh to see it.", 409);
  if (!state.knownRoot) return no("stale", "The vault moved on while this was being prepared. Nothing was sent. Try again.", 409);
  if (!state.canReceive) return no("no_trustline", "That address can’t receive USDC yet. Add USDC in its wallet first, then try again.");
  if (state.needsMemo) return no("needs_memo", NEEDS_MEMO);
  return null;
}

/** How often the relay sends, and what it may spend a UTC day. */
export type RelayCaps = {
  attemptsPerIpPerMin: number;
  movesPerIpPerMin: number;
  movesPerIpPerDay: number;
  movesPerDay: number;
  /** Stroops of network fee a UTC day, for everyone. */
  spendPerDay: bigint;
};

const XLM = 10_000_000n;
type Env = Record<string, string | undefined>;
function whole(v: string | undefined): number | null {
  const t = (v ?? "").trim();
  return /^\d{1,7}$/.test(t) ? Number(t) : null;
}

/**
 * The relay's caps. On mainnet a private payment cost about 0.5 XLM and a cash out about 0.1 on
 * 20 December 2026, so 150 XLM a day is about 300 payments. STELLAR_RELAY_MOVES_PER_IP_PER_DAY,
 * STELLAR_RELAY_MOVES_PER_DAY and STELLAR_RELAY_XLM_PER_DAY change them.
 */
export function relayCaps(mainnet: boolean, env: Env): RelayCaps {
  return {
    attemptsPerIpPerMin: 20,
    movesPerIpPerMin: 6,
    movesPerIpPerDay: whole(env.STELLAR_RELAY_MOVES_PER_IP_PER_DAY) ?? (mainnet ? 120 : 200),
    movesPerDay: whole(env.STELLAR_RELAY_MOVES_PER_DAY) ?? (mainnet ? 500 : 2_000),
    spendPerDay: BigInt(whole(env.STELLAR_RELAY_XLM_PER_DAY) ?? (mainnet ? 150 : 5_000)) * XLM,
  };
}

/**
 * How many moves of a day's cap `op` counts as, by what it costs: a payroll's rent is a little over
 * half a payment's for each person.
 */
export const moveWeight = (op: VaultOp): number => (op.kind === "payroll" ? Math.max(1, Math.ceil(op.payments.length * 0.6)) : 1);

/** The part of the day's XLM payments may use, in percent. The rest is kept for cash outs. */
export const PAYMENTS_SHARE = 70n;

/** Below this much XLM the relay says it is paused rather than fail a payment halfway. */
export const LOW_XLM = { mainnet: 25n * XLM, testnet: 25n * XLM } as const;
