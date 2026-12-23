/**
 * Making a proof of funds or a proof of payment on Stellar (lib/proofs/stellarProof says what each
 * shows). Pure but for the prover passed in: scripts/selftest-stellar-prove.mts makes and checks
 * real ones against a hand-built vault.
 *
 * Everything happens on this device, from the vault's whole history. A proof of funds carries the
 * spend markers of the notes behind it, so whoever has it can later see one of them being spent. A
 * cash out names its note's marker next to the address and the amount, so the notes are written
 * down first (proved.ts) and a cash out from this browser moves them on before it pays
 * (moves.ts `shown`).
 */
import { buildFundsWitness, buildReceiptWitness, type PoseidonMerklePath } from "@gloamtrade/sdk";
import type { Address, Hex } from "viem";
import { cleanStellarLabel, noteOrigin, stellarProofContext, STELLAR_FUNDS_NOTES, type StellarProof, type StellarProofKind } from "../proofs/stellarProof";
import type { History } from "./history";
import type { Activity, Keys } from "./keys";
import type { Note } from "./note";
import type { provedStore } from "./proved";
import { WalletError } from "../stellarWallet";

export type HolderProver = (circuit: "funds" | "receipt", input: Record<string, unknown>) => Promise<{ proof: unknown; publicSignals: string[] }>;
export type ProofFor = { verifier: string; expiresAt: number };

/** The fewest notes that cover `least`, largest first, or what one proof can cover at most. */
export function fundsNotes(notes: readonly Note[], asset: string, least: bigint): { notes: Note[] } | { most: bigint; total: bigint } {
  const own = notes.filter((n) => n.asset === asset).sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0));
  const used: Note[] = [];
  let sum = 0n;
  for (const n of own.slice(0, STELLAR_FUNDS_NOTES)) {
    if (sum >= least) break;
    used.push(n);
    sum += n.amount;
  }
  return sum >= least ? { notes: used } : { most: sum, total: own.reduce((s, n) => s + n.amount, 0n) };
}

/** Payments this account received and accepted: the ones it can prove. */
export const provablePayments = (rows: readonly Activity[]) => rows.filter((r) => r.label === "Received" && r.status === "final" && r.note !== undefined);

/* ---------- making one ---------- */

const hex = (n: bigint) => ("0x" + n.toString(16).padStart(64, "0")) as Hex;

function pathOf(history: History, note: Note): PoseidonMerklePath {
  if (note.index === undefined || history.tree.leaf(note.index) !== note.commitment) throw new WalletError("Your balance changed. Refresh and try again.");
  return { leafIndex: note.index, leaf: note.commitment, root: history.tree.root(), ...history.tree.path(note.index) };
}

function base(keys: Keys, kind: StellarProofKind, asset: string, who: ProofFor) {
  if (keys.legacy) throw new WalletError("This is an older vault. Move its money first.");
  let verifier: string;
  try {
    verifier = cleanStellarLabel(who.verifier);
  } catch (e) {
    throw new WalletError((e as Error).message);
  }
  if (!Number.isSafeInteger(who.expiresAt) || who.expiresAt * 1000 <= Date.now()) throw new WalletError("Pick an expiry in the future.");
  const p = { v: 1 as const, kind, network: keys.vault.network, vault: keys.vault.contract, asset, verifier, expiresAt: who.expiresAt };
  return { p, context: stellarProofContext(p) };
}

async function prove(run: HolderProver, circuit: "funds" | "receipt", w: { circomInput: Record<string, unknown>; publicSignals: string[]; blocker: string | null }) {
  if (w.blocker) throw new WalletError(w.blocker);
  const { proof, publicSignals } = await run(circuit, w.circomInput);
  if (publicSignals.length !== w.publicSignals.length || publicSignals.some((s, i) => s !== w.publicSignals[i]))
    throw new WalletError("The proof did not come out as expected. Refresh and try again.");
  return { proof, publicSignals };
}

/** "I hold at least `least`", from notes only this account can spend. */
export async function proveFunds(
  o: { keys: Keys; history: History; notes: readonly Note[]; asset: string; least: bigint } & ProofFor,
  store: Pick<Awaited<ReturnType<typeof provedStore>>, "save">,
  run: HolderProver
): Promise<StellarProof> {
  const { p, context } = base(o.keys, "stellar-funds", o.asset, o);
  if (o.least < 1n) throw new WalletError("Enter an amount above 0.");
  const picked = fundsNotes(o.notes, o.asset, o.least);
  if (!("notes" in picked)) throw new WalletError(picked.total < o.least ? "That’s more than your private balance." : "One proof can’t cover that much of your balance. Try a smaller amount.");
  if (picked.notes.some((n) => o.history.spent.has(n.nullifier))) throw new WalletError("Your balance changed. Refresh and try again.");
  const w = await buildFundsWitness({
    // The circuit's asset is a field element; the SDK takes it as hex.
    asset: hex(picked.notes[0]!.assetInput) as Address,
    threshold: o.least,
    context,
    notes: picked.notes.map((n) => ({ secretHex: hex(n.secret), amount: n.amount, path: pathOf(o.history, n) })),
  });
  // Before there is a proof to share, so none ever leaves without its notes written down.
  for (const n of picked.notes)
    await store.save({ v: 1, id: String(n.nullifier), createdAt: Date.now() }).catch(() => {
      throw new WalletError("This browser couldn’t save what a proof needs, so none was made. Free some space, or allow storage for this site, and try again.");
    });
  return { ...p, least: String(o.least), amount: null, ...(await prove(run, "funds", w)) };
}

/** "A private payment of `amount`, or at least `least`, was made into a note I hold the key to." */
export async function provePayment(
  o: { keys: Keys; history: History; all: readonly Note[]; note: bigint; least: bigint | null } & ProofFor,
  run: HolderProver
): Promise<StellarProof> {
  const note = o.all.find((n) => n.commitment === o.note);
  if (!note || noteOrigin(o.history, o.note)?.as !== "payment") throw new WalletError("This payment isn’t in the vault’s history. Refresh and try again.");
  const { p, context } = base(o.keys, "stellar-payment", note.asset, o);
  const reveal = o.least === null;
  const least = o.least ?? note.amount;
  if (least < 1n || least > note.amount) throw new WalletError("The minimum can’t be more than the payment.");
  const w = await buildReceiptWitness({ secretHex: hex(note.secret), amount: note.amount, asset: hex(note.assetInput) as Address, path: pathOf(o.history, note), reveal, minAmount: least, context });
  return { ...p, least: String(least), amount: reveal ? String(note.amount) : null, ...(await prove(run, "receipt", w)) };
}
