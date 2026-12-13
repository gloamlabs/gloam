/**
 * Paying from more than one note.
 *
 * A private payment spends exactly one note: the vault's transfer takes one
 * nullifier and makes two new notes, the payment and the change. Notes never
 * merge on chain. So a payment larger than any one note goes as several
 * private payments to the same payee, one per note, each spending a different
 * note (they are independent: none waits on another's change).
 *
 * planMultiNotePayment picks the notes: the fewest that cover the amount,
 * largest first. Each is paid whole except the last, which pays the rest and
 * leaves the change. Same asset only: nothing is converted. When one note
 * covers the amount it says so (`single`, the smallest that covers it), and
 * when the notes together fall short it says by how much before anything is
 * proved.
 *
 * Several payments sent together can be linked by their timing on chain; the
 * amounts and who is paid stay hidden, as for one payment.
 */

/** The most notes one payment is planned from: each is its own proof and transaction. */
export const MULTI_NOTE_MAX_PARTS = 5;

/** What the planner reads of a note: its id, amount (smallest units) and asset. */
export interface PlannableNote {
  id: string;
  amountWei: string | bigint;
  asset: string;
}

/** One private payment of the plan: `amount` from `note`, leaving `change` with the payer. */
export interface MultiNotePart<N extends PlannableNote = PlannableNote> {
  note: N;
  noteId: string;
  /** What the note holds. */
  noteAmount: bigint;
  /** What this part pays. */
  amount: bigint;
  /** What stays with the payer: zero for every part but the last. */
  change: bigint;
}

interface PlanBase {
  /** The amount asked. */
  amount: bigint;
  /** What every note of this asset holds together. */
  available: bigint;
}

export type MultiNotePlan<N extends PlannableNote = PlannableNote> =
  /** One note covers it: the smallest that does. */
  | (PlanBase & { kind: "single"; parts: [MultiNotePart<N>] })
  /** No one note covers it, two or more together do. */
  | (PlanBase & { kind: "multi"; parts: MultiNotePart<N>[] })
  /** The notes together hold less than the amount, by `short`. */
  | (PlanBase & { kind: "short"; parts: []; short: bigint })
  /** It takes more than `maxParts` notes (`needed`); `most` is what `maxParts` of them can pay. */
  | (PlanBase & { kind: "too_many"; parts: []; needed: number; maxParts: number; most: bigint });

function amountOf(n: PlannableNote): bigint | null {
  try {
    const v = typeof n.amountWei === "bigint" ? n.amountWei : BigInt(n.amountWei);
    return v > 0n ? v : null;
  } catch {
    return null;
  }
}

/**
 * The notes to pay `amount` of `asset` from. `notes` may hold other assets: only
 * notes of `asset` (case aside) are used, and a note that holds nothing or no
 * readable amount is left out. Ties keep a fixed order (by id), so the same
 * notes always make the same plan. Throws for an amount that is not above zero.
 */
export function planMultiNotePayment<N extends PlannableNote>(
  notes: readonly N[],
  want: { asset: string; amount: bigint; maxParts?: number }
): MultiNotePlan<N> {
  const amount = want.amount;
  if (typeof amount !== "bigint" || amount <= 0n) throw new RangeError("The amount to pay must be above zero.");
  const maxParts = Math.max(1, Math.floor(want.maxParts ?? MULTI_NOTE_MAX_PARTS));
  const asset = want.asset.toLowerCase();
  const seen = new Set<string>();
  const usable: { note: N; value: bigint }[] = [];
  for (const note of notes) {
    if (note.asset.toLowerCase() !== asset || seen.has(note.id)) continue;
    const value = amountOf(note);
    if (value === null) continue;
    seen.add(note.id);
    usable.push({ note, value });
  }
  // largest first; the same notes always in the same order
  usable.sort((a, b) => (a.value === b.value ? (a.note.id < b.note.id ? -1 : a.note.id > b.note.id ? 1 : 0) : a.value > b.value ? -1 : 1));
  const available = usable.reduce((t, u) => t + u.value, 0n);
  if (available < amount) return { kind: "short", parts: [], amount, available, short: amount - available };

  // One note covers it: the smallest that does, so a larger one stays whole.
  const covering = [...usable].reverse().find((u) => u.value >= amount);
  if (covering) {
    return {
      kind: "single",
      parts: [{ note: covering.note, noteId: covering.note.id, noteAmount: covering.value, amount, change: covering.value - amount }],
      amount,
      available,
    };
  }

  // The fewest notes are the largest ones: take them in turn until the amount is met.
  const parts: MultiNotePart<N>[] = [];
  let left = amount;
  for (const u of usable) {
    if (left <= 0n) break;
    const pay = u.value < left ? u.value : left;
    parts.push({ note: u.note, noteId: u.note.id, noteAmount: u.value, amount: pay, change: u.value - pay });
    left -= pay;
  }
  if (parts.length > maxParts) {
    const most = usable.slice(0, maxParts).reduce((t, u) => t + u.value, 0n);
    return { kind: "too_many", parts: [], amount, available, needed: parts.length, maxParts, most };
  }
  return { kind: "multi", parts, amount, available };
}

// ---------------------------------------------------------------- the part a code carries

/**
 * Which part of a payment from several notes a sealed code is: the payment's
 * id (8 hex characters, random, the same in every part) and "part `index` of
 * `count`". It rides in the code as `pt` ("1a2b3c4d.1.2"), inside the sealed
 * ticket, so only the payee reads it; readers that don't know the key skip it,
 * so a code with it opens everywhere a code without it does. The payee's app
 * shows the parts as one payment.
 */
export interface PaymentPart {
  id: string;
  index: number;
  count: number;
}

/** The most parts a code may name: readers accept more than the planner makes, for later. */
export const PAYMENT_PART_MAX = 16;

const PART_TEXT = /^([0-9a-f]{8})\.(\d{1,2})\.(\d{1,2})$/;

/** `part` as the code writes it, or null when it is not a part a reader would take. */
export function paymentPartText(part: PaymentPart | null | undefined): string | null {
  if (!part) return null;
  const text = `${part.id}.${part.index}.${part.count}`;
  return readPaymentPart(text) ? text : null;
}

/** The part a code names (`pt`), or null for none or anything malformed. */
export function readPaymentPart(v: unknown): PaymentPart | null {
  if (typeof v !== "string") return null;
  const m = PART_TEXT.exec(v);
  if (!m) return null;
  const index = Number(m[2]);
  const count = Number(m[3]);
  if (count < 2 || count > PAYMENT_PART_MAX || index < 1 || index > count) return null;
  return { id: m[1]!, index, count };
}

/** A fresh id for one payment's parts. */
export function newPaymentPartId(): string {
  const b = new Uint8Array(4);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
