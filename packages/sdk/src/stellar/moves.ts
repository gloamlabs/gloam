// Copied from app/src/lib/stellarPrivate/moves.ts by scripts/vendor-stellar.mjs. Edit it there.
/**
 * Paying or cashing out any amount on Stellar, whatever notes the balance is in.
 *
 * One proof spends one or two notes, and a cash out takes a whole note. So a balance in more
 * pieces than that is joined first, and a cash out of part of a note has that part split off
 * first. A payroll spends exactly one note, so a balance in pieces is joined into one that covers
 * it. Each of those is a private move of the account to itself (flow.ts "arrange"): nobody is
 * paid, nothing leaves the balance, and if the last move then fails the money is where it was.
 * A cash out also never spends a note a proof of funds has shown: the record of a cash out has the
 * note's marker beside the address and the amount, so such a note is moved on first.
 *
 * Pure but for the engine passed in. Checked by scripts/selftest-stellar-moves.mts.
 */
import { WalletError } from "./stellarWallet.js";
import type { StellarSymbol } from "./deployment.js";
import type { Intent } from "./flow.js";
import type { Note } from "./note.js";
import { selectNotes } from "./selection.js";

export type Move = { kind: "pay"; amount: bigint; tag: string } | { kind: "payroll"; amount: bigint; people: readonly { tag: string; amount: bigint }[] } | { kind: "cash"; amount: bigint; to: string | ExitFor; feeBps: number };
/** The contract a cash out to another network pays (cctpOut.ts), which depends on the note it spends. */
export type ExitFor = (note: Note) => Promise<string>;

export type MoveEngine = {
  symbol: StellarSymbol;
  asset: string;
  /** One proven move, landed. Null when it landed and its transaction isn't known. */
  run(intent: Intent): Promise<string | null>;
  /** The spendable notes as the vault has them now. */
  read(): Promise<readonly Note[]>;
  wait?(): Promise<void>;
  /** Spend markers this browser put in proofs of funds (holderProof.ts). */
  shown?: ReadonlySet<bigint>;
};

/** Reads after a move, 2 seconds apart, before giving up on seeing it. */
const LOOKS = 8;

const largest = (notes: readonly Note[]) => [...notes].sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0));

const NONE: ReadonlySet<bigint> = new Set();

/** How many moves come before the one that pays, or null when the balance doesn't cover `amount`. */
export function movesBefore(notes: readonly Note[], asset: string, amount: bigint, kind: Move["kind"], shown = NONE): number | null {
  if (amount < 1n) return null;
  const own = largest(notes.filter((n) => n.asset === asset));
  if (kind === "cash" && own.some((n) => n.amount === amount && !shown.has(n.nullifier))) return 0;
  let sum = 0n, count = 0;
  for (const n of own) {
    if (sum >= amount) break;
    sum += n.amount;
    count++;
  }
  if (sum < amount) return null;
  if (kind === "payroll") return count - 1;
  return Math.max(0, count - 2) + (kind === "cash" ? 1 : 0);
}

/** Make `move`, with what it needs first. `on` says how many of those are done. */
export async function makeMove(e: MoveEngine, move: Move, on: (done: number) => void = () => {}): Promise<string | null> {
  const { asset, symbol, shown = NONE } = e;
  const { amount, kind } = move;
  let own = (await e.read()).filter((n) => n.asset === asset);
  const most = movesBefore(own, asset, amount, kind, shown);
  if (most === null) throw new WalletError("That’s more than your private balance.");

  // The notes after an arranging move: read until as many as it spent are gone. Which ones isn't
  // asked, since the move picks its own and any of several equal notes will do.
  const after = async (spent: number) => {
    for (let i = 0; i < LOOKS; i++) {
      if (i) await (e.wait?.() ?? new Promise((r) => setTimeout(r, 2000)));
      const next = (await e.read()).filter((n) => n.asset === asset);
      const still = new Set(next.map((n) => n.nullifier));
      if (own.filter((n) => !still.has(n.nullifier)).length >= spent) return next;
    }
    throw new WalletError("Stellar is slow to show the last step. Your money is safe and nobody was paid. Try again in a minute.");
  };

  for (let done = 0; ; done++) {
    on(done);
    const left = movesBefore(own, asset, amount, kind, shown);
    if (left === null) throw new WalletError("Your balance changed. Nothing was sent. Refresh and try again.");
    if (left === 0) break;
    // Every arranging move brings the last one nearer; anything else is another device spending too.
    if (done >= most) throw new WalletError("Your balance is moving on another device. Nothing was sent. Try again in a minute.");
    // For a payroll the two largest are joined whole: what is left over stays in one note for the next one.
    const inputs = kind === "payroll" ? [] : selectNotes(own, asset, amount);
    const use = inputs.length ? inputs : largest(own).slice(0, 2);
    const to = inputs.length ? amount : use.reduce((sum, n) => sum + n.amount, 0n);
    await e.run({ kind: "arrange", symbol, amount: to, inputs: use.length as 1 | 2 });
    own = await after(use.length);
  }
  if (move.kind === "pay") return e.run({ kind: "send", symbol, amount, tag: move.tag, inputs: selectNotes(own, asset, amount).length as 1 | 2 });
  if (move.kind === "payroll") return e.run({ kind: "payroll", symbol, amount, people: move.people });
  const note = own.find((n) => n.amount === amount && !shown.has(n.nullifier))!;
  const out = typeof move.to === "string" ? { to: move.to } : { to: await move.to(note), exit: true as const };
  return e.run({ kind: "cash", symbol, amount, commitment: note.commitment, ...out, feeBps: move.feeBps });
}
