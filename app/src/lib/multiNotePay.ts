"use client";

/**
 * Pay from more than one balance.
 *
 * A private payment spends exactly one note (the vault's transfer: one
 * nullifier in, the payment and the change out), so notes never merge on
 * chain. When no single balance of an asset covers a payment but several do
 * together, the payment goes as several private payments to the same Gloam
 * address, one per note (planMultiNotePayment in @gloamtrade/sdk: the fewest
 * notes, largest first, the last one leaving the change). Same asset only:
 * nothing is converted. Each part goes through the Gloam relay, one after
 * another, and its heads-up is sealed to the payee with "part i of n" and the
 * payment's id (notePackage `part`), so their app shows one payment.
 *
 * Nothing is shown as sent until it is on chain. Each part is bound to its
 * note for good: a retry spends the same note again or nothing, never another
 * one in its place. The vault takes a note's nullifier once, so a part can
 * land at most once however often it is tried, and the relay refuses a copy of
 * a spend that may still be on its way (lib/relay/inflight). A part whose
 * outcome is unknown (a lost reply, a slow network) is looked up on chain
 * before anything else is sent: its payment commitment in the vault means it
 * landed; its note spent with no commitment of ours means something else spent
 * it; neither means nothing moved, and it can go again.
 *
 * Every part keeps what it makes before it is sent, like a single payment: the
 * change (out of the balance until the chain shows it, settled with the note it
 * came from, lib/claimSweep) and the payment's code under Sent links, removed
 * once their heads-up is posted. A part that surely never went out drops both.
 *
 * Payments sent together can be linked by their timing on chain. The amounts
 * and who is paid stay hidden, as for one payment.
 *
 * From a partner's link, the payment counts to the partner once: its code goes
 * to the relay with the first part only (partnerCodeFor), so the partner's
 * count and its flat fee per private payment (lib/partners) are one payment's,
 * not one per part. Part 1 always goes first and the run never sends a later
 * part before it lands, so a payment that lands at all is counted.
 */
import type { Address, Hex } from "viem";
import { MULTI_NOTE_MAX_PARTS, newPaymentPartId, planMultiNotePayment, randomNoteSeed, type MultiNotePlan, type ProofSystem } from "@gloamtrade/sdk";
import { buildTransferWitness } from "./proverTransfer";
import { fieldToBytes32, proveTransferInBrowser } from "./proveClient";
import type { PoseidonMerklePath } from "./merklePoseidon";
import { relayMemo, relayTransfer, waitForTx } from "./relay/client";
import { publicClientFor } from "./rhClient";
import type { GloamNetwork } from "./networks";
import { assetLabel, dropUnsentNote, saveLocalNote, shieldPoolAbi, updateLocalNote, type LocalNote } from "./shield";
import { buildNotePackage, encodeNotePackage } from "./notePackage";
import { encryptTicketForTag, isValidReceiveTag } from "./receiveTag";
import { walletChangeIv } from "./walletNotes";
import { ticketToMemoBytes } from "./payMemo";
import { splitMaybeSent } from "./cashOutSplit";
import { makeSentLink, paymentNullifier, type SentLink } from "./sentLinks";
import { removeSentLink, saveSentLink } from "./sentLinksStore";
import { settlePartnerTx } from "./partnerLinkClient";
import { isUnsecuredClaim } from "./claimSweep";
import { provingLine } from "./progressCopy";
import { readDemo } from "./demoFlag";
import { demoLeafIndex } from "./demo/store";

export { MULTI_NOTE_MAX_PARTS };

// ---------------------------------------------------------------- planning

/**
 * The balances a payment from several may use: this network's vault, spendable
 * here, and not busy. A claimed payment not secured yet is left out (its payer
 * can still move it back mid-run), and so is a note a reverted swap is moving.
 */
export function multiNoteCandidates(notes: readonly LocalNote[], net: Pick<GloamNetwork, "chainId" | "pool">): LocalNote[] {
  const pool = net.pool?.toLowerCase();
  if (!pool) return [];
  return notes.filter(
    (n) =>
      n.chainId === net.chainId &&
      n.pool.toLowerCase() === pool &&
      n.status !== "recovered" &&
      !n.sweepPending &&
      !n.unfunded &&
      !n.swapProofAt &&
      Boolean(n.secret) &&
      n.secret !== "0x" &&
      !isUnsecuredClaim(n)
  );
}

/** planMultiNotePayment over the balances a payment may use (multiNoteCandidates). */
export function planPayment(
  notes: readonly LocalNote[],
  net: Pick<GloamNetwork, "chainId" | "pool">,
  asset: string,
  amount: bigint
): MultiNotePlan<LocalNote> {
  return planMultiNotePayment(multiNoteCandidates(notes, net), { asset, amount });
}

// ---------------------------------------------------------------- the run

/**
 * waiting: not tried yet. proving, sending, landing: under way. landed: on chain.
 * failed: surely did not go out (nothing moved from its balance). unknown: may
 * have gone out; looked up on chain before anything else is sent.
 */
export type MultiPartState = "waiting" | "proving" | "sending" | "landing" | "landed" | "failed" | "unknown";

/** One try of a part: what it would make, kept so a late landing can still be told apart. */
export type MultiPartAttempt = {
  paymentCommitment: Hex;
  /** The payment's code, sealed to the payee: their heads-up. */
  ticket: string;
  changeId: string | null;
  changeCommitment: Hex | null;
  linkId: string | null;
  hash?: Hex;
};

export type MultiPayPart = {
  /** 1 to n, the order it goes in. */
  index: number;
  noteId: string;
  /** What the note holds, and what this part pays from it (smallest units). */
  noteAmount: string;
  amount: string;
  state: MultiPartState;
  hash?: Hex;
  /** Why it stopped, in plain words. */
  error?: string;
  /** Its balance is gone (spent elsewhere, or no longer here): it can't be tried again. */
  gone?: boolean;
  /** Their heads-up for this part: posted, or not (its code stays under Sent links). */
  memo?: "posted" | "failed";
  attempts: MultiPartAttempt[];
};

export type MultiPayRun = {
  /** The payment's id, in every part's sealed code. */
  id: string;
  chainId: number;
  pool: Address;
  asset: Address;
  /** The whole payment (smallest units). */
  amount: string;
  /** The Gloam address every part is sealed to. */
  tag: string;
  /** Who it pays, as shown ("@duke", a short address). */
  toLabel: string;
  /** The payer's private note, carried by every part. */
  note?: string;
  /** A partner's link code: the payment is counted to it once, with its first part (partnerCodeFor). */
  partnerCode?: string;
  parts: MultiPayPart[];
};

/** The part that carries a partner's link code: the first, which always goes (and lands) before the others. */
export const PARTNER_COUNTED_PART = 1;

/**
 * The partner code `part` goes to the relay with: the run's code for the first
 * part, none for the others. One payment from several balances counts to the
 * partner as one payment, whatever the number of parts.
 */
export function partnerCodeFor(run: Pick<MultiPayRun, "partnerCode">, part: Pick<MultiPayPart, "index">): string | undefined {
  return part.index === PARTNER_COUNTED_PART ? run.partnerCode : undefined;
}

/** A run for a plan of two or more parts, nothing tried yet. */
export function startMultiPayRun(
  plan: Extract<MultiNotePlan<LocalNote>, { kind: "multi" }>,
  a: { net: Pick<GloamNetwork, "chainId" | "pool">; asset: Address; tag: string; toLabel: string; note?: string; partnerCode?: string; id?: string }
): MultiPayRun {
  if (!a.net.pool) throw new Error("This network has no private vault.");
  if (!isValidReceiveTag(a.tag)) throw new Error("Paste their Gloam address (it starts with gloamr) to pay them privately.");
  return {
    id: a.id ?? newPaymentPartId(),
    chainId: a.net.chainId,
    pool: a.net.pool,
    asset: a.asset,
    amount: plan.amount.toString(),
    tag: a.tag.trim(),
    toLabel: a.toLabel,
    ...(a.note ? { note: a.note } : {}),
    ...(a.partnerCode ? { partnerCode: a.partnerCode } : {}),
    parts: plan.parts.map((p, i) => ({
      index: i + 1,
      noteId: p.noteId,
      noteAmount: p.noteAmount.toString(),
      amount: p.amount.toString(),
      state: "waiting" as const,
      attempts: [],
    })),
  };
}

/** What has landed, in smallest units. */
export function multiPaySent(run: MultiPayRun): bigint {
  return run.parts.reduce((t, p) => (p.state === "landed" ? t + BigInt(p.amount) : t), 0n);
}

/** What is left to send: every part not landed. */
export function multiPayRest(run: MultiPayRun): bigint {
  return BigInt(run.amount) - multiPaySent(run);
}

export function multiPayDone(run: MultiPayRun): boolean {
  return run.parts.every((p) => p.state === "landed");
}

/** Some part may still be on its way: nothing new goes out until it is looked up. */
export function multiPayUnsure(run: MultiPayRun): boolean {
  return run.parts.some((p) => p.state === "unknown");
}

/** "Send the rest" can try again: nothing landed is sent again, and each part keeps its own balance. */
export function multiPayRetryable(run: MultiPayRun): boolean {
  return !multiPayDone(run) && !run.parts.some((p) => p.gone);
}

// ---------------------------------------------------------------- making a part

/** A part, proved and sealed, ready to send. Nothing kept or sent yet. */
export type PreparedPart = {
  transfer: { proof: Hex; root: Hex; nullifier: Hex; commitments: readonly [Hex, Hex] };
  paymentCommitment: Hex;
  ticket: string;
  change: LocalNote | null;
  link: SentLink;
};

/**
 * Proves one part and seals its code to the payee with "part i of n". The
 * change stays with the payer (a new note, named after the note it came from,
 * so the sync settles both together).
 */
export async function prepareMultiPart(a: {
  run: MultiPayRun;
  part: MultiPayPart;
  note: LocalNote;
  path: PoseidonMerklePath;
  owner: Address;
  now: number;
}): Promise<PreparedPart> {
  const { run, part, note } = a;
  const w = await buildTransferWitness({
    secretHex: note.secret,
    amountIn: BigInt(note.amountWei),
    amountPay: BigInt(part.amount),
    asset: note.asset,
    path: a.path,
    // the payee's secret from a short seed, as for any payment (lib/claimLink)
    paySeed: randomNoteSeed().seed,
    chainId: note.chainId,
    pool: note.pool,
  });
  if (w.blocker) throw new Error(w.blocker);
  const { proofBytes } = await proveTransferInBrowser(w.circomInput);
  const pack = buildNotePackage({
    pool: note.pool,
    asset: w.paymentNote.asset,
    amountWei: w.paymentNote.amountWei,
    secret: w.paymentNote.secret,
    commitment: w.paymentNote.commitment,
    note: run.note,
    chainId: note.chainId,
    seed: w.paymentNote.seed,
    part: { id: run.id, index: part.index, count: run.parts.length },
  });
  // wallet notes: the ticket's IV carries the change to this wallet (random IV otherwise)
  const ticket = await encryptTicketForTag(encodeNotePackage(pack), run.tag, {
    iv: await walletChangeIv(w, { chainId: note.chainId, pool: note.pool }),
  });
  const nullifier = fieldToBytes32(w.publicInputs.nullifier);
  const paymentCommitment = fieldToBytes32(w.publicInputs.newCommitment0);
  const change: LocalNote | null =
    BigInt(w.changeNote.amountWei) > 0n
      ? {
          id: `chg-${a.now}-${part.index}-${run.id}`,
          chainId: note.chainId,
          pool: note.pool,
          asset: note.asset,
          amountWei: w.changeNote.amountWei,
          commitment: w.changeNote.commitment,
          secret: w.changeNote.secret,
          nullifier: w.changeNote.nullifier,
          bound: true,
          scheme: "poseidon",
          from: a.owner,
          createdAt: a.now,
          status: "open",
          source: "local",
          // settled with the note this part spends (lib/claimSweep settlePending)
          sweptFrom: { id: note.id, nullifier },
        }
      : null;
  const link = makeSentLink({
    code: ticket,
    chainId: note.chainId,
    pool: note.pool,
    asset: pack.asset,
    symbol: assetLabel(pack.asset),
    amountWei: pack.amountWei,
    nullifier: await paymentNullifier(pack.secret, pack.commitment).catch(() => undefined),
    note: pack.note,
    now: a.now,
  });
  return {
    transfer: {
      proof: proofBytes,
      root: fieldToBytes32(w.publicInputs.root),
      nullifier,
      commitments: [paymentCommitment, fieldToBytes32(w.publicInputs.newCommitment1)],
    },
    paymentCommitment,
    ticket,
    change,
    link,
  };
}

// ---------------------------------------------------------------- running it

export type MultiPayDeps = {
  /** The note by id, as this browser holds it now, spent ones too (null when it is not here at all). */
  noteById: (id: string) => LocalNote | null;
  pathFor: (n: LocalNote) => Promise<PoseidonMerklePath | null>;
  owner: Address;
  prepare: typeof prepareMultiPart;
  isSpent: (nullifier: Hex) => Promise<boolean>;
  commitmentSeen: (commitment: Hex) => Promise<boolean>;
  relayTransfer: typeof relayTransfer;
  relayMemo: typeof relayMemo;
  waitForTx: (hash: Hex) => Promise<"success" | "reverted">;
  saveNote: (n: LocalNote) => Promise<void>;
  updateNote: (id: string, patch: Partial<LocalNote>) => unknown;
  dropNote: (id: string) => void;
  saveLink: (l: SentLink) => Promise<void>;
  removeLink: (id: string) => Promise<void>;
  /** The part that carries the link's code landed: the payment is counted to the partner (lib/partnerLinkClient). */
  settlePartner: (r: { chainId: number; txHash: Hex }) => void;
  /** The run changed: a copy, safe to keep in state. */
  onUpdate: (run: MultiPayRun) => void;
  /** The line the button shows while a part is under way. */
  onStatus?: (line: string) => void;
  /** How the vault proves (lib/progressCopy provingLine). */
  proofSystem?: ProofSystem;
  now?: () => number;
};

/** The app's own reads and writes for `net`; the caller adds the balance, the tree path and onUpdate. */
export function appMultiPayDeps(
  net: GloamNetwork,
  a: Pick<MultiPayDeps, "noteById" | "pathFor" | "owner" | "onUpdate" | "onStatus">
): MultiPayDeps {
  const client = publicClientFor(net);
  const pool = net.pool;
  // the recording demo (lib/demoFlag) reads its pretend chain: a spent note there is marked so here
  const demo = readDemo();
  return {
    ...a,
    proofSystem: net.proofSystem,
    prepare: prepareMultiPart,
    isSpent: async (nullifier) =>
      demo ? false : Boolean(await client.readContract({ address: pool!, abi: shieldPoolAbi, functionName: "isSpent", args: [nullifier] })),
    commitmentSeen: async (commitment) =>
      demo
        ? demoLeafIndex(net.chainId, commitment) !== null
        : Boolean(await client.readContract({ address: pool!, abi: shieldPoolAbi, functionName: "commitmentSeen", args: [commitment] })),
    relayTransfer,
    relayMemo,
    waitForTx: (hash) => waitForTx(hash, undefined, client),
    saveNote: saveLocalNote,
    updateNote: updateLocalNote,
    dropNote: dropUnsentNote,
    saveLink: saveSentLink,
    removeLink: removeSentLink,
    settlePartner: settlePartnerTx,
  };
}

export const PART_MAYBE_SENT =
  "This payment may have gone out. Its code and your change are saved in this browser, and nothing else is sent until it shows on chain.";
export const PART_SLOW = "This payment was sent, but the network is slow to confirm it. Nothing else is sent until it shows on chain.";
export const PART_GONE = "That balance was spent elsewhere, so nothing was sent from it.";
export const PART_MISSING = "That balance is no longer in your private balance, so nothing was sent from it.";
export const PART_NO_PATH = "Could not read your private balance. Nothing was sent from it. Try again.";
export const PART_STILL_UNSURE = "An earlier payment may still be on its way. Nothing more was sent. Try again in a minute.";

/** Our own words, or `fallback` for an RPC's (viem's carry a shortMessage naming the endpoint). */
function plainError(e: unknown, fallback: string): string {
  return e instanceof Error && e.message && !("shortMessage" in e) ? e.message : fallback;
}

const clone = (run: MultiPayRun): MultiPayRun => ({ ...run, parts: run.parts.map((p) => ({ ...p, attempts: [...p.attempts] })) });

/**
 * Sends every part not landed yet, in order, and returns the run as it ended.
 * Parts that may have gone out are looked up on chain first; while one stays
 * unsure nothing else is sent. It stops at the first part that does not land.
 * Never throws: each part says why it stopped.
 */
export async function runMultiNotePayment(start: MultiPayRun, deps: MultiPayDeps): Promise<MultiPayRun> {
  const run = clone(start);
  const now = deps.now ?? Date.now;
  const tell = () => deps.onUpdate(clone(run));
  const set = (part: MultiPayPart, patch: Partial<MultiPayPart>) => {
    Object.assign(part, patch);
    tell();
  };
  const n = run.parts.length;
  const status = (part: MultiPayPart, line: string) => deps.onStatus?.(`Payment ${part.index} of ${n}: ${line.charAt(0).toLowerCase()}${line.slice(1)}`);
  /** Heads-ups under way: the run ends once each is posted or has failed. */
  const memos: Promise<void>[] = [];

  /** The landed part's bookkeeping: its note spent, its change counted, its heads-up posted. */
  const landed = (part: MultiPayPart, attempt: MultiPartAttempt, hash: Hex | undefined) => {
    deps.updateNote(part.noteId, { status: "recovered", movedBack: false, ...(hash ? { txHash: hash } : {}) });
    if (attempt.changeId) deps.updateNote(attempt.changeId, { sweepPending: false, ...(hash ? { txHash: hash } : {}) });
    // the other tries spent the same note, so they can never land now
    for (const other of part.attempts) {
      if (other !== attempt && other.linkId) void deps.removeLink(other.linkId).catch(() => undefined);
    }
    set(part, { state: "landed", hash, error: undefined });
    if (partnerCodeFor(run, part) && hash) deps.settlePartner({ chainId: run.chainId, txHash: hash });
    memos.push(
      (async () => {
        try {
          const h = await deps.relayMemo({ chainId: run.chainId, paymentCommitment: attempt.paymentCommitment, memo: ticketToMemoBytes(attempt.ticket) });
          if ((await deps.waitForTx(h)) !== "success") throw new Error("reverted");
          // they got the heads-up, so the payment shows on their side: no Sent links row needed
          if (attempt.linkId) await deps.removeLink(attempt.linkId).catch(() => undefined);
          set(part, { memo: "posted" });
        } catch {
          set(part, { memo: "failed" });
        }
      })()
    );
  };

  /**
   * A part that may have gone out, looked up on chain: one of its tries in the
   * vault means it landed; its note spent otherwise means something else spent
   * it; neither means nothing moved and it can be tried again.
   */
  const resolve = async (part: MultiPayPart): Promise<"landed" | "gone" | "free" | "unsure"> => {
    try {
      for (const attempt of [...part.attempts].reverse()) {
        if (await deps.commitmentSeen(attempt.paymentCommitment)) {
          landed(part, attempt, attempt.hash);
          return "landed";
        }
      }
      const note = deps.noteById(part.noteId);
      const nullifier = note ? (note.nullifier ?? (await paymentNullifier(note.secret, note.commitment))) : null;
      if (nullifier && (await deps.isSpent(nullifier))) {
        // looked again: a try that landed between the two reads is still ours
        for (const attempt of [...part.attempts].reverse()) {
          if (await deps.commitmentSeen(attempt.paymentCommitment)) {
            landed(part, attempt, attempt.hash);
            return "landed";
          }
        }
        set(part, { state: "failed", gone: true, error: PART_GONE });
        return "gone";
      }
      if (!note) {
        set(part, { state: "failed", gone: true, error: PART_MISSING });
        return "gone";
      }
      return "free";
    } catch {
      return "unsure";
    }
  };

  // Anything that may have gone out first: nothing new is sent while one is unsure.
  for (const part of run.parts) {
    if (part.state !== "unknown") continue;
    const r = await resolve(part);
    if (r === "free") set(part, { state: "failed", error: undefined });
    if (r === "unsure") {
      set(part, { error: PART_STILL_UNSURE });
      await Promise.all(memos);
      return clone(run);
    }
  }

  for (const part of run.parts) {
    if (part.state === "landed") continue;
    if (part.gone) break;
    const was = part.state;
    set(part, { state: "proving", error: undefined });

    const note = deps.noteById(part.noteId);
    if (!note || note.amountWei !== part.noteAmount || note.chainId !== run.chainId || note.pool.toLowerCase() !== run.pool.toLowerCase()) {
      set(part, { state: "failed", gone: true, error: PART_MISSING });
      break;
    }

    // Start the read-only tree lookup alongside the spent check. Capture
    // failures immediately, even when we leave early on a spent note.
    const pathRead = note.status === "recovered" ? null : Promise.resolve()
      .then(() => deps.pathFor(note))
      .then(path => ({ path }), error => ({ error }));

    // Spent here or on chain (another tab, or an earlier try of this part that landed):
    // looked up, and never replaced by another balance.
    let spent: boolean;
    try {
      spent = note.status === "recovered" || (await deps.isSpent(note.nullifier ?? (await paymentNullifier(note.secret, note.commitment))));
    } catch {
      set(part, { state: was === "unknown" ? "unknown" : "failed", error: "Could not check that balance just now. Nothing was sent from it. Try again." });
      break;
    }
    if (spent) {
      const r = await resolve(part);
      if (r === "landed") continue;
      if (r === "unsure") {
        set(part, part.attempts.length ? { state: "unknown", error: PART_MAYBE_SENT } : { state: "failed", error: "Could not check that balance just now. Nothing was sent from it. Try again." });
        break;
      }
      if (r === "gone") break;
    }

    let prepared: PreparedPart;
    try {
      const result = await pathRead;
      if (result && "error" in result) throw result.error;
      const path = result ? result.path : await deps.pathFor(note);
      if (!path) {
        set(part, { state: "failed", error: PART_NO_PATH });
        break;
      }
      status(part, provingLine("Proving it privately", deps.proofSystem));
      prepared = await deps.prepare({ run, part, note, path, owner: deps.owner, now: now() });
    } catch (e) {
      set(part, { state: "failed", error: plainError(e, "Could not make this payment. Nothing was sent from that balance.") });
      break;
    }

    // Kept before anything is sent: the change out of the balance until it lands, the code under Sent links.
    // A try made before with the same change (wallet notes make it from the note) keeps that one note.
    const sameChange = prepared.change ? part.attempts.find((t) => t.changeCommitment?.toLowerCase() === prepared.change!.commitment.toLowerCase()) : undefined;
    const attempt: MultiPartAttempt = {
      paymentCommitment: prepared.paymentCommitment,
      ticket: prepared.ticket,
      changeId: sameChange?.changeId ?? prepared.change?.id ?? null,
      changeCommitment: prepared.change?.commitment ?? null,
      linkId: null,
    };
    const savedChange = Boolean(prepared.change && !sameChange);
    try {
      if (prepared.change && savedChange) await deps.saveNote({ ...prepared.change, sweepPending: true });
      await deps.saveLink(prepared.link);
      attempt.linkId = prepared.link.id;
    } catch {
      if (savedChange && prepared.change) deps.dropNote(prepared.change.id);
      set(part, { state: "failed", error: "Could not keep this payment's code in this browser. Nothing was sent." });
      break;
    }
    part.attempts.push(attempt);
    /** Drops what this try kept: only when it surely never went out. */
    const forget = () => {
      if (savedChange && prepared.change) deps.dropNote(prepared.change.id);
      if (attempt.linkId) void deps.removeLink(attempt.linkId).catch(() => undefined);
      part.attempts = part.attempts.filter((t) => t !== attempt);
    };

    set(part, { state: "sending" });
    status(part, "Sending through the Gloam relay…");
    let hash: Hex;
    const partnerCode = partnerCodeFor(run, part);
    try {
      hash = await deps.relayTransfer({
        chainId: run.chainId,
        ...prepared.transfer,
        ...(partnerCode ? { partnerCode } : {}),
      });
    } catch (e) {
      if (splitMaybeSent(e, true)) {
        set(part, { state: "unknown", error: PART_MAYBE_SENT });
      } else {
        forget();
        set(part, { state: "failed", error: plainError(e, "The relay could not send this payment. Nothing moved from that balance.") });
      }
      break;
    }
    attempt.hash = hash;
    set(part, { state: "landing", hash });
    status(part, "Waiting for it to land…");

    let outcome: "success" | "reverted";
    try {
      outcome = await deps.waitForTx(hash);
    } catch {
      set(part, { state: "unknown", error: PART_SLOW });
      break;
    }
    if (outcome === "success") {
      landed(part, attempt, hash);
      continue;
    }
    // Reverted: not proof that nothing moved (an earlier try may have landed first). Look.
    const r = await resolve(part);
    if (r === "landed") continue;
    if (r === "free") {
      // reverted, and its note unspent: this try surely never landed
      forget();
      set(part, { state: "failed", error: "This payment didn't go through on this try. Nothing moved from that balance." });
    }
    if (r === "unsure") set(part, { state: "unknown", error: PART_MAYBE_SENT });
    break;
  }

  await Promise.all(memos);
  return clone(run);
}
