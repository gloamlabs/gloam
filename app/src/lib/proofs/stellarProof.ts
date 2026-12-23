/**
 * Proof of funds and proof of payment for Gloam's vault on Stellar.
 *
 * A note on Stellar is the note every Gloam vault keeps, Poseidon(secret, amount, asset) in a tree
 * of the same depth, so the two circuits the other networks use (contracts/circuits/solvency and
 * contracts/circuits/receipt) prove a Stellar note as they are. Only the asset differs: it is the
 * field element the vault itself uses for the asset's contract (stellarPrivate/field addressInput).
 *
 *  - funds: "I hold at least this much". Up to four unspent notes, each with its spend marker, so
 *    the reader can see that none has moved. The balance stays hidden.
 *  - payment: "a private payment of this much (or at least this much) was made into a note I hold
 *    the key to". The payer knows that key too, so the payer can make the same proof, and a payment
 *    to oneself looks the same. It never says who paid whom.
 *
 * Neither carries a note's secret, so neither can spend anything. Each is made for one reader: the
 * name, the expiry, the network and the vault are sealed in (`stellarProofContext`), under a domain
 * of its own, so a proof made here never passes for another network's, nor theirs for this one.
 *
 * The chain side is the vault's whole history, read as every account reads it, so checking a proof
 * tells no node which note was asked about. Nothing here loads the Stellar SDK: the host passes in
 * what the checks need (stellarProofClient.ts).
 */
import { FIELD_PRIME, readFundsSignals, readReceiptSignals } from "@gloamtrade/sdk";
import { encodeAbiParameters, keccak256 } from "viem";
import type { StellarVault } from "../stellarPrivate/deployment";
import type { History, TreeEvent } from "../stellarPrivate/history";
import { displayLabel, isPlainLabel, MAX_LABEL, plainLabel } from "./label";
import type { ChainCheck, ChainCheckState } from "./solanaPayment";

export const STELLAR_PROOF_PREFIX = "gloamxlmproof1:";
/** Notes behind one proof of funds (the circuit's fixed width). */
export const STELLAR_FUNDS_NOTES = 4;

export type StellarProofKind = "stellar-funds" | "stellar-payment";
export type StellarProof = {
  v: 1;
  kind: StellarProofKind;
  network: "testnet" | "mainnet";
  /** The vault's contract, and the asset's. */
  vault: string;
  asset: string;
  /** Base units: what is held at least, or what the payment was at least. */
  least: string;
  /** A payment's exact amount when it is shown, else null. Always null for funds. */
  amount: string | null;
  verifier: string;
  /** Unix seconds. */
  expiresAt: number;
  /** The Groth16 proof and its public signals. */
  proof: unknown;
  publicSignals: string[];
};

export type StellarProofResult = {
  ok: boolean;
  checks: ChainCheck[];
  expired: boolean;
  /** When the payment landed, where it is known. */
  paidAt?: number;
};

export type StellarProofDeps = {
  /** Gloam's current vault on a network, or null where there is none. */
  vault(network: StellarProof["network"]): StellarVault | null;
  /** The field element of an asset's contract. */
  assetInput(contract: string): bigint;
  verifySnark(circuit: "funds" | "receipt", signals: string[], proof: unknown, network: StellarProof["network"]): Promise<boolean>;
  /** The vault's whole history. Throws when the network can't be reached. */
  history(vault: StellarVault): Promise<History>;
  /** When a record landed (unix seconds), and whether that is the minute or only the day. Null when not known. */
  landed(vault: StellarVault, event: TreeEvent): Promise<{ at: number; exact: boolean } | null>;
  now?: () => number;
};

const DOMAIN = "gloam.stellar.proof.v1";

/** The field element a proof is bound to. abi.encode keeps the strings apart, as in the SDK's proofContext. */
export function stellarProofContext(p: Pick<StellarProof, "kind" | "network" | "vault" | "verifier" | "expiresAt">): bigint {
  if (!Number.isSafeInteger(p.expiresAt) || p.expiresAt < 0) throw new Error("Bad expiry.");
  const encoded = encodeAbiParameters(
    [{ type: "string" }, { type: "string" }, { type: "string" }, { type: "string" }, { type: "uint64" }, { type: "string" }],
    [DOMAIN, p.kind, p.network, p.vault, BigInt(p.expiresAt), p.verifier]
  );
  return BigInt(keccak256(encoded)) % FIELD_PRIME;
}

/** Who a proof is for, exactly as it is sealed in. */
export function cleanStellarLabel(label: string): string {
  const v = plainLabel(label);
  if (!v) throw new Error("Say who this proof is for.");
  if (Array.from(v).length > MAX_LABEL) throw new Error(`Keep the name under ${MAX_LABEL} characters.`);
  return v;
}

/* ---------- the shareable text ---------- */

const AMOUNT = /^[1-9][0-9]{0,38}$/;
const isStr = (v: unknown): v is string => typeof v === "string";

export function encodeStellarProof(p: StellarProof): string {
  let bin = "";
  for (const b of new TextEncoder().encode(JSON.stringify(p))) bin += String.fromCharCode(b);
  return STELLAR_PROOF_PREFIX + btoa(bin);
}

/** Shape only: checkStellarProof decides whether it holds. */
function wellFormed(p: StellarProof): boolean {
  return (
    p.v === 1 &&
    (p.kind === "stellar-funds" || p.kind === "stellar-payment") &&
    (p.network === "testnet" || p.network === "mainnet") &&
    [p.vault, p.asset].every((a) => isStr(a) && /^C[A-Z2-7]{55}$/.test(a)) &&
    isStr(p.least) && AMOUNT.test(p.least) &&
    (p.amount === null || (p.kind === "stellar-payment" && isStr(p.amount) && AMOUNT.test(p.amount))) &&
    isStr(p.verifier) &&
    Number.isSafeInteger(p.expiresAt) && p.expiresAt > 0 &&
    typeof p.proof === "object" && p.proof !== null &&
    Array.isArray(p.publicSignals) && p.publicSignals.length <= 8 && p.publicSignals.every(isStr)
  );
}

export function decodeStellarProof(text: string): StellarProof {
  const t = text.trim();
  if (!t.startsWith(STELLAR_PROOF_PREFIX)) throw new Error("Not a Gloam proof.");
  let p: StellarProof;
  try {
    const bin = atob(t.slice(STELLAR_PROOF_PREFIX.length).replace(/\s+/g, ""));
    p = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))) as StellarProof;
  } catch {
    throw new Error("This proof is damaged. Ask for it again.");
  }
  if (!p || typeof p !== "object" || !wellFormed(p)) throw new Error("This proof is damaged. Ask for it again.");
  return p;
}

/* ---------- what the vault's history says ---------- */

export type NoteOrigin = { event: TreeEvent; as: "payment" | "change" | "deposit" };

/**
 * How a note came into the vault. Every record but a deposit lists its payments first and the
 * sender's change last. Null when the vault has no such note.
 */
export function noteOrigin(history: History, commitment: bigint): NoteOrigin | null {
  for (const event of history.events) {
    const i = event.leaves.indexOf(commitment);
    if (i < 0) continue;
    return { event, as: event.kind === "shield" ? "deposit" : i === event.leaves.length - 1 ? "change" : "payment" };
  }
  return null;
}

const NOT_A_PAYMENT = {
  change: "This is the change a sender kept from their own payment, not a payment.",
  deposit: "This came from a deposit into the vault, not a payment.",
} as const;

/* ---------- checking one ---------- */

/** Signals as whole numbers below the field's order, or null. */
function fieldSignals(signals: readonly string[]): string[] | null {
  return signals.every((s) => /^(0|[1-9][0-9]{0,77})$/.test(s) && BigInt(s) < FIELD_PRIME) ? [...signals] : null;
}

const minute = (unix: number) => new Date(unix * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
const day = (unix: number) => new Date(unix * 1000).toLocaleDateString("en-US", { dateStyle: "medium" });

/**
 * Every check, in order, one plain line each. The network is read only for a proof whose own
 * maths, name and amounts already hold. A check that couldn't run is "unknown", never a pass.
 */
export async function checkStellarProof(p: StellarProof, deps: StellarProofDeps): Promise<StellarProofResult> {
  const checks: ChainCheck[] = [];
  const add = (label: string, state: ChainCheckState, detail?: string) => void checks.push({ label, state, ...(detail ? { detail } : {}) });
  const now = deps.now?.() ?? Math.floor(Date.now() / 1000);
  const expired = !(now <= p.expiresAt);
  const finish = (paidAt?: number): StellarProofResult => {
    add(expired ? "Expired" : "Not expired", expired ? "fail" : "pass", `Valid until ${minute(p.expiresAt)}.`);
    return { ok: !expired && checks.every((c) => c.state === "pass"), checks, expired, ...(paidAt ? { paidAt } : {}) };
  };

  const isFunds = p.kind === "stellar-funds";
  const signals = fieldSignals(p.publicSignals);
  let funds: ReturnType<typeof readFundsSignals> | null = null;
  let receipt: ReturnType<typeof readReceiptSignals> | null = null;
  try {
    if (signals && isFunds) funds = readFundsSignals(signals);
    if (signals && !isFunds) receipt = readReceiptSignals(signals);
  } catch {
    /* the wrong number of them: said below */
  }
  const said = funds ?? receipt;
  if (!signals || !said) {
    add("The proof checks out", "fail", "This proof is damaged or incomplete.");
    return finish();
  }

  const valid = await deps.verifySnark(isFunds ? "funds" : "receipt", signals, p.proof, p.network).catch(() => false);
  add("The proof checks out", valid ? "pass" : "fail", valid ? "Verified with Gloam's zero-knowledge checking key." : "The math does not hold. It was edited or made for something else.");

  let sealed = false;
  try {
    sealed = stellarProofContext(p) === said.context;
  } catch {
    sealed = false;
  }
  add(`Made for "${displayLabel(p.verifier)}"`, sealed ? "pass" : "fail",
    !sealed ? "The name, expiry or network was changed after the proof was made."
      : isPlainLabel(p.verifier) ? "The name, expiry and network are sealed into the proof."
        : "The name, expiry and network are sealed into the proof. Hidden characters in the name are not shown.");

  const net = p.network === "testnet" ? "Stellar testnet" : "Stellar";
  const vault = deps.vault(p.network);
  const official = vault !== null && vault.contract === p.vault;
  add(official ? `Made on Gloam's vault on ${net}` : "Made on Gloam's vault", official ? "pass" : "fail",
    official ? undefined : "The vault address is not Gloam's current vault, so its balances cannot be trusted.");

  let matches = false;
  try {
    matches = vault !== null && Object.values(vault.assets).includes(p.asset) && deps.assetInput(p.asset) === said.asset &&
      (funds
        ? funds.threshold === BigInt(p.least) && p.amount === null
        : receipt!.minAmount === BigInt(p.least) &&
          (p.amount === null ? receipt!.reveal === 0n && receipt!.shownAmount === 0n : receipt!.reveal === 1n && receipt!.shownAmount === BigInt(p.amount) && p.amount === p.least));
  } catch {
    matches = false;
  }
  add("Asset and amount match the proof", matches ? "pass" : "fail", matches ? undefined : "The asset or amount shown was changed after the proof was made.");
  if (!valid || !sealed || !official || !matches) return finish();

  const history = await deps.history(vault!).catch(() => null);
  const offline = `Could not read Gloam's vault on ${net}. Try again.`;
  const known = history && history.events.some((e) => e.root === said.root);
  add("Matches a real vault state", known === null ? "unknown" : known ? "pass" : "fail",
    known === null ? offline : known ? undefined : "The vault never had the state this proof was made against.");

  if (funds) {
    const markers = funds.nullifiers.filter((n) => n !== 0n);
    const distinct = new Set(markers).size === markers.length;
    add("No balance counted twice", distinct ? "pass" : "fail",
      distinct ? `Backed by ${markers.length} separate ${markers.length === 1 ? "balance" : "balances"}.` : "The same balance was counted more than once.");
    const moved = history && markers.some((n) => history.spent.has(n));
    add("Balance is still unspent", moved === null ? "unknown" : moved ? "fail" : "pass",
      moved === null ? offline : moved ? "Some of this balance has moved since the proof was made." : "None of it has moved since.");
    return finish();
  }

  const origin = history && noteOrigin(history, receipt!.commitment);
  add("Payment landed in the vault", history === null ? "unknown" : origin ? "pass" : "fail",
    history === null ? offline
      : origin ? "A record that the payment was made, not a hold on the money: until the person paid accepts it, the payer can still take it back."
        : "The vault has no record of this payment.");
  if (!origin) return finish();
  if (origin.as !== "payment") {
    add("Made by a private payment", "fail", NOT_A_PAYMENT[origin.as]);
    return finish();
  }
  const landed = await deps.landed(vault!, origin.event).catch(() => null);
  add("Made by a private payment", "pass",
    landed ? `${landed.exact ? minute(landed.at) : day(landed.at)}. The payment side of a private payment.` : `In ledger ${origin.event.ledger}. The payment side of a private payment.`);
  return finish(landed?.at);
}
