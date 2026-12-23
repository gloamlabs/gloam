/**
 * Gloam x402: private agent payments over the HTTP 402 flow.
 *
 * x402 lets a server answer a request with 402 Payment Required, describe what
 * it costs, and accept a payment header on the retry. The winning Colosseum
 * pattern (MCPay) paired x402 with stablecoins to monetize agent tool calls,
 * but that settlement is fully public: amount, sender, and recipient all leak.
 * Gloam's scheme keeps the settlement private.
 *
 * Scheme "gloam-private" is settle-then-prove and self-custodial:
 *   1. Server answers 402 with GloamPaymentRequirements (amount, asset, payTo).
 *      payTo is the payee's receive tag (gloamr2.… or gloamr1.…).
 *   2. The agent builds a private send (transfer) of the required amount to the
 *      payee from a note it already holds, and broadcasts it ITSELF. No operator
 *      or facilitator ever holds the agent's key or funds.
 *   3. The agent retries with an X-PAYMENT header carrying the payment note,
 *      sealed to payTo so only the payee can open it, plus the settlement tx
 *      hash. The public sees only that a shielded transfer happened, never the
 *      amount or the parties.
 *   4. The payee opens the note and sweeps it into a fresh note only it knows
 *      (settleGloamPayment), and grants access only after that sweep confirms.
 *      The payer created the payment note, so until the sweep it could spend it
 *      back; a verify without the sweep is never final.
 *
 * This is deliberately NOT a Tempo Zone. A Zone is operator-visible: the zone
 * operator sees every transaction inside it. Gloam is private from the public
 * AND from any operator; only the payer and the payee learn the amount, and
 * compliance visibility is opt-in per payment via a scoped disclosure (see
 * GloamComplianceDisclosure), not granted wholesale to an operator.
 */

import type { Address, Hex } from "viem";
import { buildPrivateSendIntent, type PrivateSendIntent } from "./builders.js";
import type { PoseidonMerklePath } from "./merkle.js";
import type { Prover } from "./prove.js";
import type { NoteExport } from "./witness.js";
import { noteCommitmentPoseidon } from "./note.js";
import { fromB64, toB64 } from "./b64.js";
import { fieldToHex } from "./poseidon.js";
import { NATIVE_ASSET, RH_TESTNET_CHAIN_ID, poolForChainId } from "./constants.js";
import {
  assertPayableReceiveTag,
  assertReceiveTag,
  decodeNotePackage,
  encodeNotePackage,
  isPayableReceiveTag,
  isSealedTicket,
  notePackageToExport,
  NOTE_PACKAGE_PREFIX,
  noteFieldProblem,
  openSealedTicket,
  resolveReceiveTag,
  sealToReceiveTag,
  type ReceiveKey,
  type ReceiveKeyJwk,
  type ResolveReceiveTagOptions,
} from "./receiveTag.js";

export const GLOAM_X402_SCHEME = "gloam-private" as const;
export const GLOAM_X402_VERSION = 1 as const;

const REQ_PREFIX = "gloamx402req1:";
const PAY_PREFIX = "gloamx402pay1:";
const NOTE_PREFIX = "gloamnote1:";

/**
 * Where Gloam sits versus a Tempo Zone. Surfaced on every requirements object so
 * the distinction is explicit at the protocol layer, not just in marketing.
 */
export const GLOAM_VS_ZONE = {
  model: "self-custodial shielded pool, private from the public and from any operator",
  gloam: [
    "Only the payer and the payee learn the amount",
    "The agent settles its own payment; no operator holds funds or keys",
    "Anonymity set: the payment is unlinkable to the payer's other activity",
    "Compliance visibility is opt-in per payment via a scoped disclosure",
  ],
  zone: [
    "The zone operator sees every transaction inside the zone",
    "Privacy is from the public, not from the operator",
    "Permissioned execution environment, not a permissionless pool",
    "No anonymity set; the operator knows all participants",
  ],
  oneLine:
    "Gloam is private from the public and self-custodial, with optional compliance disclosure. It is not an operator-visible Zone.",
} as const;

/** The 402 challenge a server returns to price a resource in private stablecoins. */
export interface GloamPaymentRequirements {
  x402Version: typeof GLOAM_X402_VERSION;
  scheme: typeof GLOAM_X402_SCHEME;
  /** Chain the shielded settlement happens on. */
  network: number;
  /** Required amount in base units (wei), as a decimal string. */
  maxAmountRequired: string;
  /** Settlement asset; zero address for the chain's native unit. */
  asset: Address;
  /** Human label for the asset, e.g. "USD" or "ETH". */
  assetSymbol: string;
  /** The payee's receive tag (gloamr2.…, its short form gloamr3.…, or gloamr1.…). The payment note is sealed to it. */
  payTo: string;
  /** The resource being paid for (URL or MCP tool id). */
  resource: string;
  description: string;
  /** Shielded pool the transfer settles through. */
  poolAddress: Address;
  maxTimeoutSeconds: number;
  /** Explicit Gloam-vs-Zone posture. */
  privacy: typeof GLOAM_VS_ZONE;
}

export interface BuildRequirementsParams {
  amountWei: bigint;
  asset?: Address;
  assetSymbol?: string;
  /**
   * Your receive tag (gloamr2.… or gloamr1.…), from generateReceiveKey() or the
   * Gloam app, or the short form of a gloamr2 tag (gloamr3.…) once its keys are
   * written (shortReceiveTagStageCall). Required.
   */
  payTo: string;
  resource: string;
  description?: string;
  network?: number;
  poolAddress?: Address;
  maxTimeoutSeconds?: number;
}

/** Server side: construct the 402 payment requirements for a resource. */
export function buildGloamPaymentRequirements(
  params: BuildRequirementsParams
): GloamPaymentRequirements {
  if (params.amountWei <= 0n) throw new Error("amountWei must be positive");
  assertPayableReceiveTag(params.payTo, "payTo");
  const asset = params.asset ?? NATIVE_ASSET;
  const network = params.network ?? RH_TESTNET_CHAIN_ID;
  return {
    x402Version: GLOAM_X402_VERSION,
    scheme: GLOAM_X402_SCHEME,
    network,
    maxAmountRequired: params.amountWei.toString(),
    asset,
    assetSymbol: params.assetSymbol ?? (asset === NATIVE_ASSET ? "ETH" : "TOKEN"),
    payTo: params.payTo,
    resource: params.resource,
    description: params.description ?? `Private payment for ${params.resource}`,
    poolAddress: params.poolAddress ?? poolForChainId(network),
    maxTimeoutSeconds: params.maxTimeoutSeconds ?? 120,
    privacy: GLOAM_VS_ZONE,
  };
}

/**
 * Plain (unsealed) payment note encoding: base64 JSON, prefixed. Anyone who
 * reads it can spend the note. New payments seal the note to payTo instead
 * (gloam2t.…); this stays for older payers and the legacy path.
 */
export function encodePaymentNote(note: NoteExport): string {
  return NOTE_PREFIX + toB64(jsonStringify(note));
}
export function decodePaymentNote(token: string): NoteExport {
  const body = token.startsWith(NOTE_PREFIX)
    ? token.slice(NOTE_PREFIX.length)
    : token;
  const n = JSON.parse(fromB64(body)) as NoteExport;
  if (!n || !n.commitment || !n.amountWei || n.asset === undefined) {
    throw new Error("Not a valid Gloam payment note.");
  }
  return n;
}

/**
 * Payee side: open the payment note carried in an X-PAYMENT payload. A sealed
 * note (gloam2t.…) needs the receive key it was sealed to; a plain note from an
 * older payer opens without one. Returns the spendable note, so keep the result
 * server-side and sweep it (settleGloamPayment) before relying on it.
 */
export async function openGloamPaymentNote(
  paymentNote: string,
  receiveKey?: ReceiveKey | ReceiveKeyJwk
): Promise<NoteExport & { pool?: Address; chainId?: number }> {
  let inner = paymentNote.trim();
  if (isSealedTicket(inner)) {
    if (!receiveKey) {
      throw new Error("This payment note is sealed to the payee's receive tag. Pass the payee's receive key to open it.");
    }
    inner = (await openSealedTicket(inner, receiveKey)).trim();
  }
  if (inner.startsWith(NOTE_PACKAGE_PREFIX)) {
    return notePackageToExport(decodeNotePackage(inner));
  }
  return decodePaymentNote(inner);
}

/**
 * Optional compliance disclosure scoped to an issuer viewing key. DESIGN STUB.
 *
 * On a compliance-enforcing stablecoin, an issuer needs a way to satisfy
 * oversight without the public seeing anything. Gloam's answer is a per-payment,
 * issuer-scoped disclosure that reuses the shield-circuit disclosure proof
 * (prove knowledge of a secret binding commitment to (amount, asset)) but is
 * directed at a named issuer viewing key rather than published.
 *
 * What is real here: the shape, the binding to the payment note, and the reuse
 * of the existing disclosure proof. What is a deployment prerequisite (and is
 * marked `stub: true` until then): encrypting the disclosure to the issuer's
 * published viewing key, and the on-chain freeze/blocklist reconciliation. See
 * TEMPO_EXPANSION.md sections 3 and 7.
 */
export interface GloamComplianceDisclosure {
  v: 1;
  scope: "issuer";
  /** Identifier of the issuer viewing key this disclosure is directed to. */
  issuerTag: string;
  commitment: Hex;
  amountWei: string;
  asset: Address;
  /** Shield-circuit disclosure proof, or null while stubbed. */
  proof: unknown | null;
  /** True until the proof is generated + encrypted to the issuer viewing key. */
  stub: boolean;
}

export interface BuildComplianceDisclosureParams {
  issuerTag: string;
  note: NoteExport;
  /** Inject a pre-made disclosure proof to leave stub mode. */
  proof?: unknown;
  /**
   * A shield prover (artifactProver over the shield artifacts). When given, this
   * generates the real disclosure proof over the note, proving it is worth
   * (amount, asset) without revealing the secret, exactly the shield-circuit
   * disclosure. This is the same statement selective disclosure uses, reused
   * for an issuer scope.
   */
  prove?: Prover;
}

/**
 * Build an issuer-scoped compliance disclosure for a payment note.
 *
 * With `prove` it generates the real shield-circuit disclosure proof binding the
 * note's commitment to (amount, asset); with an injected `proof` it wraps that;
 * with neither it returns a structurally valid stub (stub: true) documenting the
 * path. In every case the disclosure is directed at a named issuer viewing key.
 * Encrypting the proof to that key and the on-chain freeze reconciliation remain
 * deployment prerequisites (TEMPO_EXPANSION.md sections 3 and 7).
 */
export async function buildComplianceDisclosure(
  params: BuildComplianceDisclosureParams
): Promise<GloamComplianceDisclosure> {
  let proof = params.proof ?? null;
  let stub = params.proof === undefined && params.prove === undefined;

  if (proof === null && params.prove) {
    // Shield-circuit disclosure: prove knowledge of the secret binding the
    // commitment to (amount, asset). Public signals order: [commitment, amount, asset].
    const r = await params.prove({
      commitment: BigInt(params.note.commitment).toString(),
      amount: params.note.amountWei,
      asset: BigInt(params.note.asset).toString(),
      secret: BigInt(params.note.secret).toString(),
    });
    proof = r.proofBytes;
    stub = false;
  }

  return {
    v: 1,
    scope: "issuer",
    issuerTag: params.issuerTag,
    commitment: params.note.commitment,
    amountWei: params.note.amountWei,
    asset: params.note.asset,
    proof,
    stub,
  };
}

export function isComplianceDisclosureShape(
  d: unknown
): d is GloamComplianceDisclosure {
  const x = d as GloamComplianceDisclosure;
  return (
    !!x &&
    x.v === 1 &&
    x.scope === "issuer" &&
    typeof x.issuerTag === "string" &&
    typeof x.commitment === "string" &&
    typeof x.amountWei === "string" &&
    typeof x.asset === "string"
  );
}

/** The X-PAYMENT payload an agent sends on the 402 retry. */
export interface GloamPaymentPayload {
  x402Version: typeof GLOAM_X402_VERSION;
  scheme: typeof GLOAM_X402_SCHEME;
  network: number;
  payload: {
    /**
     * The payment note, sealed to payTo (gloam2t.…) so only the payee can open
     * it. Older payers sent it plain (gloamnote1:…), readable by anyone.
     */
    paymentNote: string;
    /** Settlement tx hash, present once the agent has broadcast the transfer. */
    txHash: Hex | null;
    /** The unsigned transfer call, so a self-custodial agent can broadcast it. */
    exec: PrivateSendIntent["exec"];
    /** Optional issuer-scoped compliance disclosure. */
    disclosure?: GloamComplianceDisclosure;
    /**
     * HMAC-SHA256 keyed by the payment note's secret (gloamPaymentBinding), base64url.
     * Only the payer and the payee know the secret, so it shows the payment was made as
     * this x402 payment, not copied from a sealed ticket posted elsewhere (the payment
     * board). With `issuedAt` it is the v2 binding: over the chain, pool, payee, note,
     * the resource, the asset, the price and issuedAt, so it is good for this resource
     * at this price only, and only for maxTimeoutSeconds after issuedAt. Without
     * `issuedAt` it is the v1 binding of payers before 17 December 2026 (chain, pool,
     * payee and note only), which sellers refuse unless they allow it. Payers before
     * 10 November 2026 sent none.
     */
    binding?: string;
    /**
     * When the payer presented it, in Unix seconds, covered by the v2 binding. The
     * payer sets it again (stampGloamPayment) each time it presents the payment.
     */
    issuedAt?: number;
    /**
     * What the payer bound the payment to, as it read the requirements, so it can
     * stamp the payment again later from the header alone. A seller never trusts it:
     * the binding is checked against the seller's own requirements.
     */
    terms?: GloamPaymentTerms;
  };
}

/**
 * The terms of the requirements a v2 binding covers, besides the chain and the pool.
 * The resource travels as its hash (gloamResourceHash), so a token in a URL's query
 * is not copied into every header and log that carries the payment.
 */
export interface GloamPaymentTerms {
  resourceHash: string;
  asset: string;
  maxAmountRequired: string;
  payTo: string;
}

export interface BuildPaymentParams {
  requirements: GloamPaymentRequirements;
  /** Secret of a note the agent already holds in the pool. */
  senderSecretHex: Hex;
  /** Total value of that note (wei). Must cover the required amount. */
  senderNoteAmountWei: bigint;
  /** Merkle path for the sender note (from syncTree.pathForCommitment). */
  path: PoseidonMerklePath;
  prove: Prover;
  /** Optional issuer tag to attach a compliance disclosure for the payment note. */
  issuerTag?: string;
  /** Optional pre-made disclosure proof; without it the disclosure is a stub. */
  disclosureProof?: unknown;
  /**
   * Optional shield prover to generate the real compliance-disclosure proof over
   * the payment note. The payer knows the payment note secret at build time, so
   * it can produce the issuer-scoped proof here.
   */
  disclosureProver?: Prover;
  /**
   * UNSAFE, legacy only. Pay a payTo that is not a receive tag by putting the
   * payment note in the header in plain text, where anyone who sees the header
   * (proxies, logs, the agent itself) can spend it. Without this, a payTo that
   * is not a receive tag is refused.
   */
  legacyUnsealed?: boolean;
  /** How a short payTo (gloamr3.…) is read: a client on its chain, or RPCs. Default: Base's public RPCs. */
  resolve?: ResolveReceiveTagOptions;
  /** issuedAt for the binding, in Unix seconds. Default now. Stamp again (stampGloamPayment) when presenting later. */
  issuedAt?: number;
}

export interface BuiltPayment {
  payload: GloamPaymentPayload;
  intent: PrivateSendIntent;
  /**
   * The payee's note, in the clear. Keep it inside the payer's process: the
   * header carries it sealed to payTo, and nobody else needs it.
   */
  paymentNote: NoteExport;
  /** The payer's change note; persist its secret, it is the remaining balance. */
  changeNote: NoteExport;
  /** True when the payment note in the header is sealed to payTo. */
  sealed: boolean;
  /**
   * Encoded X-PAYMENT header value, stamped at build time with no txHash. Present
   * gloamPaymentHeader(payment, txHash) instead once the transfer confirms: a seller
   * refuses a payment maxTimeoutSeconds after its issuedAt.
   */
  header: string;
}

/**
 * Agent side: build a private payment that satisfies the 402 requirements.
 * Constructs a private-send of exactly the required amount+asset to the payee,
 * seals the payment note to the payee's receive tag (requirements.payTo), and
 * returns the payload plus the unsigned transfer exec. It does NOT broadcast
 * (the agent signs and broadcasts, staying self-custodial). After the transfer
 * confirms, present it with a fresh issuedAt: stampGloamPayment({ payload,
 * secret: paymentNote.secret, txHash }). A seller refuses a payment presented more
 * than requirements.maxTimeoutSeconds after its issuedAt. Refuses a payTo that is
 * not a receive tag.
 */
export async function buildGloamPayment(
  params: BuildPaymentParams
): Promise<BuiltPayment> {
  const req = params.requirements;
  if (req.scheme !== GLOAM_X402_SCHEME) {
    throw new Error(`Unsupported scheme "${req.scheme}"`);
  }
  const sealed = isPayableReceiveTag(req.payTo);
  if (!sealed && !params.legacyUnsealed) assertReceiveTag(req.payTo, "requirements.payTo");
  const amountPayWei = BigInt(req.maxAmountRequired);
  if (params.senderNoteAmountWei < amountPayWei) {
    throw new Error("Sender note does not cover the required amount");
  }
  // A short payTo (gloamr3.…) is read and checked now, before anything is proved;
  // the binding below still names payTo as the requirements give it.
  const sealTo = sealed ? await resolveReceiveTag(req.payTo, { ...params.resolve, what: "requirements.payTo" }) : null;

  const intent = await buildPrivateSendIntent({
    secretHex: params.senderSecretHex,
    amountInWei: params.senderNoteAmountWei,
    amountPayWei,
    asset: req.asset,
    path: params.path,
    prove: params.prove,
    poolAddress: req.poolAddress,
    chainId: req.network,
  });

  const disclosure = params.issuerTag
    ? await buildComplianceDisclosure({
        issuerTag: params.issuerTag,
        note: intent.paymentNote,
        proof: params.disclosureProof,
        prove: params.disclosureProver,
      })
    : undefined;

  // Sealed to payTo: only the payee's receive key opens it. The ticket inside is
  // the same gloam1. package the app shares, so the app can open it too.
  const paymentNoteWire = sealed
    ? await sealToReceiveTag(
        encodeNotePackage({
          pool: req.poolAddress,
          asset: intent.paymentNote.asset,
          amountWei: intent.paymentNote.amountWei,
          secret: intent.paymentNote.secret,
          commitment: intent.paymentNote.commitment,
          chainId: req.network,
        }),
        sealTo!
      )
    : encodePaymentNote(intent.paymentNote);

  const unstamped: GloamPaymentPayload = {
    x402Version: GLOAM_X402_VERSION,
    scheme: GLOAM_X402_SCHEME,
    network: req.network,
    payload: {
      paymentNote: paymentNoteWire,
      txHash: null,
      exec: intent.exec,
      ...(disclosure ? { disclosure } : {}),
    },
  };
  const payload = await stampGloamPayment({
    payload: unstamped,
    requirements: req,
    secret: intent.paymentNote.secret,
    commitment: intent.paymentNote.commitment,
    issuedAt: params.issuedAt,
  });

  return {
    payload,
    intent,
    paymentNote: intent.paymentNote,
    changeNote: intent.changeNote,
    sealed,
    header: encodePaymentHeader(payload),
  };
}

/** What every verify that has not swept the note says about finality. */
export const GLOAM_NOT_FINAL =
  "Not final. The payer created this payment note, so it also knows the secret and can spend the money back until you move it. Sweep it with settleGloamPayment (or sweepReceivedNote) and grant access only after the sweep confirms on chain.";

export interface VerifyResult {
  ok: boolean;
  reason: string | null;
  /** Amount the payment note carries (wei string), when decodable. */
  amountWei: string | null;
  asset: Address | null;
  /** Commitment whose membership the server must confirm on-chain. */
  commitment: Hex | null;
  /** Whether the payment note arrived sealed to payTo (null when it was not read). */
  sealed: boolean | null;
  /**
   * Always false here: a structural verify never makes a payment final. Only a
   * confirmed sweep does (settleGloamPayment returns final: true).
   */
  final: false;
  /** Plain statement of why this is not final and what to do. */
  finality: string;
  /**
   * Checks that can only be done against the chain, listed for the caller to
   * run after this structural verify passes. Kept explicit so nothing is
   * silently assumed settled.
   */
  onchainChecksRequired: string[];
}

/**
 * Server side: structurally verify a payment against its requirements. Confirms
 * the payment note binds the required amount+asset, is the payment output of
 * the presented transfer, the transfer targets the right pool and network, and
 * (if present) the compliance disclosure is well shaped.
 *
 * NOT FINAL. It does not confirm settlement, and even a settled payment can be
 * spent back by the payer until the payee sweeps it. Servers should call
 * settleGloamPayment, which runs this check and then the sweep. A sealed note
 * must be opened first (openGloamPaymentNote) and passed as `note`.
 */
export function verifyGloamPayment(args: {
  requirements: GloamPaymentRequirements;
  payload: GloamPaymentPayload;
  /** The opened payment note, for a payload whose note is sealed. */
  note?: NoteExport;
}): VerifyResult {
  const { requirements: req, payload: pay } = args;
  const sealed = typeof pay.payload?.paymentNote === "string" ? isSealedTicket(pay.payload.paymentNote) : null;
  const fail = (reason: string): VerifyResult => ({
    ok: false,
    reason,
    amountWei: null,
    asset: null,
    commitment: null,
    sealed,
    final: false,
    finality: GLOAM_NOT_FINAL,
    onchainChecksRequired: [],
  });

  if (pay.scheme !== GLOAM_X402_SCHEME) return fail("scheme mismatch");
  if (pay.network !== req.network) return fail("network mismatch");
  if (pay.payload.exec.fn !== "transfer") return fail("payment is not a private send");
  if (
    pay.payload.exec.poolAddress.toLowerCase() !==
    req.poolAddress.toLowerCase()
  ) {
    return fail("payment settles through a different pool");
  }

  let note: NoteExport;
  if (args.note) {
    note = args.note;
  } else if (sealed) {
    return fail(
      "payment note is sealed to the payee's receive tag: open it with openGloamPaymentNote(paymentNote, receiveKey) and pass it as note, or use settleGloamPayment"
    );
  } else {
    try {
      note = decodePaymentNote(pay.payload.paymentNote);
    } catch {
      return fail("payment note does not decode");
    }
  }
  // Poseidon reads every field mod p, so amount + p would open the same note.
  if (noteFieldProblem(note)) return fail("payment note fields are not canonical");
  // A note that names its chain must name this one: the vault and ETH have one address on every chain.
  const noteChain = (note as NoteExport & { chainId?: number }).chainId;
  if (noteChain !== undefined && noteChain !== req.network) return fail("payment note is on another chain");
  if (note.asset.toLowerCase() !== req.asset.toLowerCase()) {
    return fail("payment note asset does not match required asset");
  }
  // Exactly the price, as every Gloam payer pays it: a note worth more was made for
  // another price, so most likely for another resource.
  if (BigInt(note.amountWei) < BigInt(req.maxAmountRequired)) {
    return fail("payment note amount is below the required amount");
  }
  if (BigInt(note.amountWei) > BigInt(req.maxAmountRequired)) {
    return fail("payment note amount is above the required amount: it was made for another price");
  }
  const outputs = pay.payload.exec.args?.[3];
  if (
    Array.isArray(outputs) &&
    typeof outputs[0] === "string" &&
    outputs[0].toLowerCase() !== note.commitment.toLowerCase()
  ) {
    return fail("payment note is not the payment output of this transfer");
  }
  if (pay.payload.disclosure && !isComplianceDisclosureShape(pay.payload.disclosure)) {
    return fail("compliance disclosure is malformed");
  }
  if (pay.payload.binding !== undefined && !BINDING_SHAPE.test(String(pay.payload.binding))) {
    return fail("payment binding is malformed");
  }
  if (pay.payload.issuedAt !== undefined && !isIssuedAt(pay.payload.issuedAt)) {
    return fail("payment issuedAt is malformed");
  }

  return {
    ok: true,
    reason: null,
    amountWei: note.amountWei,
    asset: note.asset,
    commitment: note.commitment,
    sealed,
    final: false,
    finality: GLOAM_NOT_FINAL,
    onchainChecksRequired: [
      "verifyPaymentNoteBinding(note) === true (the claimed amount binds to the commitment; a structural check alone would trust a lying payer)",
      "checkGloamPaymentBinding({ requirements, payload, note }) === null (the payment was made as this x402 payment, for this resource at this price, not copied from a ticket posted on the payment board, and presented within maxTimeoutSeconds); settleGloamPayment runs it",
      `pool.commitmentSeen(${note.commitment}) === true (payment note is a real leaf)`,
      pay.payload.txHash
        ? `transfer tx ${pay.payload.txHash} succeeded on ${req.poolAddress}`
        : "settlement tx hash not yet attached (agent must broadcast the exec, then set payload.txHash)",
      "the transfer nullifier is recorded spent exactly once (no double spend)",
      "sweep the payment note into a fresh note only you know and wait for it to confirm (settleGloamPayment); until then the payer can spend it back",
    ],
  };
}

/**
 * Confirm a payment note's claimed amount actually binds to its commitment:
 * commitment == Poseidon(secret, amount, asset). verifyGloamPayment is a fast
 * structural check and trusts the encoded amountWei; without this, a payer could
 * present a note claiming the full price whose commitment was minted for a
 * smaller amount (and is a real on-chain leaf), passing structural verify while
 * underpaying. The payee only learns the true value at cash-out. Run this before
 * granting access on any payment where the payee will rely on the amount.
 *
 * Only canonical fields bind (noteFieldProblem): the hash reads its inputs mod
 * the field prime, so a note claiming amount + p would otherwise match the
 * commitment of a note holding just `amount`.
 */
export async function verifyPaymentNoteBinding(note: NoteExport): Promise<boolean> {
  try {
    if (noteFieldProblem(note) || BigInt(note.amountWei) <= 0n) return false;
    const c = await noteCommitmentPoseidon(
      BigInt(note.secret),
      BigInt(note.amountWei),
      note.asset
    );
    return fieldToHex(c).toLowerCase() === note.commitment.toLowerCase();
  } catch {
    return false;
  }
}

/** Domain separator of the v1 binding (gloamPaymentBindingV1): chain, pool, payee and note only. */
export const GLOAM_X402_BINDING_DOMAIN = "gloam-x402-binding-v1" as const;
/** Domain separator of the v2 binding (gloamPaymentBinding): also the resource, asset, price and issuedAt. */
export const GLOAM_X402_BINDING_V2_DOMAIN = "gloam-x402-binding-v2" as const;
/** How far a payer's clock may differ from the seller's, in seconds, either way. */
export const GLOAM_X402_CLOCK_SKEW_SECONDS = 60;
/** The window a payment is good for after its issuedAt when the requirements name none (seconds). */
export const GLOAM_X402_DEFAULT_TIMEOUT_SECONDS = 120;
const BINDING_SHAPE = /^[A-Za-z0-9_-]{43}$/;

const isIssuedAt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

function bindingKeyBytes(secret: string): Uint8Array {
  const h = BigInt(secret).toString(16).padStart(64, "0");
  if (h.length > 64) throw new Error("The note secret is wider than 32 bytes.");
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(secret: string, parts: unknown[]): Promise<string> {
  const key = await crypto.subtle.importKey("raw", bindingKeyBytes(secret) as unknown as ArrayBuffer, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const msg = JSON.stringify(parts);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg) as unknown as ArrayBuffer));
  return base64url(mac);
}

/**
 * The resource as a binding names it. An http(s) URL is parsed and written back the
 * way URL does (scheme and host in lower case, no default port, the path's escapes
 * made uniform) without its #fragment, which is never sent to the server; its query
 * stays, since a query can name a different resource. Anything else (an MCP tool id,
 * a path) is only trimmed. Payer and seller each normalize their own copy.
 */
export function normalizeGloamResource(resource: string): string {
  const r = String(resource ?? "").trim();
  if (/^https?:\/\//i.test(r)) {
    try {
      const u = new URL(r);
      u.hash = "";
      return u.toString();
    } catch {
      return r;
    }
  }
  return r;
}

/** SHA-256 of the normalized resource (normalizeGloamResource), base64url: what a v2 binding names. */
export async function gloamResourceHash(resource: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalizeGloamResource(resource)) as unknown as ArrayBuffer);
  return base64url(new Uint8Array(digest));
}

function priceText(v: string | bigint): string {
  const n = BigInt(v);
  if (n < 0n) throw new Error("maxAmountRequired cannot be negative.");
  return n.toString();
}

/**
 * An x402 payment's binding (v2): HMAC-SHA256, keyed by the payment note's secret,
 * over the chain, the pool, the payee's receive tag, the note's commitment, the
 * resource (its gloamResourceHash), the asset, the price (maxAmountRequired) and
 * issuedAt, base64url (43 characters). The payer makes it (buildGloamPayment,
 * stampGloamPayment); the payee, who opens the note and so knows the secret,
 * checks it against its own requirements (checkGloamPaymentBinding).
 *
 * Why. Only the payer and the payee know the secret, so nobody else can make it: a
 * sealed ticket copied from the payment board has none. Naming the resource and the
 * price means a payment made for one resource cannot be presented for another of
 * the same seller, payee and asset, and issuedAt lets the seller refuse a header
 * presented long after it was made (one copied from a log or a proxy).
 */
export async function gloamPaymentBinding(args: {
  secret: string;
  network: number;
  poolAddress: string;
  payTo: string;
  commitment: string;
  /** The resource as the requirements name it. Or give resourceHash. */
  resource?: string;
  /** gloamResourceHash(resource), when the resource itself is not at hand (stamping from payload.terms). */
  resourceHash?: string;
  asset: string;
  maxAmountRequired: string | bigint;
  /** Unix seconds. */
  issuedAt: number;
}): Promise<string> {
  if ((args.resource === undefined && args.resourceHash === undefined) || args.asset === undefined || args.maxAmountRequired === undefined || args.issuedAt === undefined) {
    throw new Error(
      "gloamPaymentBinding binds the resource, the asset, the price and issuedAt (v2): pass resource, asset, maxAmountRequired and issuedAt. gloamPaymentBindingV1 makes the older form."
    );
  }
  if (!isIssuedAt(args.issuedAt)) throw new Error("issuedAt must be a whole number of seconds since 1970.");
  return hmac(args.secret, [
    GLOAM_X402_BINDING_V2_DOMAIN,
    args.network,
    args.poolAddress.toLowerCase(),
    String(args.payTo).trim(),
    args.commitment.toLowerCase(),
    args.resource !== undefined ? await gloamResourceHash(args.resource) : String(args.resourceHash),
    String(args.asset).toLowerCase(),
    priceText(args.maxAmountRequired),
    args.issuedAt,
  ]);
}

/**
 * The v1 binding of payers before 17 December 2026: the chain, the pool, the payee's
 * receive tag and the note's commitment, nothing about the resource, the price or
 * the time. A seller takes it only with allowV1Binding (or allowUnbound).
 */
export async function gloamPaymentBindingV1(args: {
  secret: string;
  network: number;
  poolAddress: string;
  payTo: string;
  commitment: string;
}): Promise<string> {
  return hmac(args.secret, [GLOAM_X402_BINDING_DOMAIN, args.network, args.poolAddress.toLowerCase(), String(args.payTo).trim(), args.commitment.toLowerCase()]);
}

type BoundRequirements = Pick<GloamPaymentRequirements, "network" | "poolAddress" | "payTo" | "resource" | "asset" | "maxAmountRequired">;

/**
 * Payer side: the payment, ready to present now. Sets issuedAt (default now) and the
 * v2 binding over it, and txHash when given. Call it right before each time the
 * payment is presented, so a seller sees a fresh issuedAt however long the transfer
 * took to prove and confirm. Without `requirements` it binds the terms the payload
 * carries (payload.terms, written by buildGloamPayment); without `commitment`, the
 * transfer's first output, which is the payment note. Returns a new payload.
 */
export async function stampGloamPayment(args: {
  payload: GloamPaymentPayload;
  /** The payment note's secret. Only the payer (and the payee) knows it. */
  secret: string;
  commitment?: string;
  requirements?: BoundRequirements;
  txHash?: Hex | null;
  issuedAt?: number;
}): Promise<GloamPaymentPayload> {
  const p = args.payload;
  const terms: GloamPaymentTerms | undefined = args.requirements
    ? {
        resourceHash: await gloamResourceHash(args.requirements.resource),
        asset: args.requirements.asset,
        maxAmountRequired: priceText(args.requirements.maxAmountRequired),
        payTo: args.requirements.payTo,
      }
    : p.payload.terms;
  if (!terms) throw new Error("This payment carries no terms to bind: pass the requirements it was made for.");
  const network = args.requirements?.network ?? p.network;
  const poolAddress = args.requirements?.poolAddress ?? p.payload.exec?.poolAddress;
  const outputs = p.payload.exec?.args?.[3];
  const commitment = args.commitment ?? (Array.isArray(outputs) && typeof outputs[0] === "string" ? outputs[0] : undefined);
  if (!poolAddress || !commitment) throw new Error("This payment does not name its pool or its payment note: pass requirements and commitment.");
  const issuedAt = args.issuedAt ?? Math.floor(Date.now() / 1000);
  const binding = await gloamPaymentBinding({
    secret: args.secret,
    network,
    poolAddress,
    payTo: terms.payTo,
    commitment,
    resourceHash: terms.resourceHash,
    asset: terms.asset,
    maxAmountRequired: terms.maxAmountRequired,
    issuedAt,
  });
  return {
    ...p,
    payload: {
      ...p.payload,
      ...(args.txHash !== undefined ? { txHash: args.txHash } : {}),
      terms,
      issuedAt,
      binding,
    },
  };
}

/**
 * Payer side: the X-PAYMENT value for a payment from buildGloamPayment, with the
 * settlement's txHash and stamped now. Call it after the transfer confirms, and
 * again for each later presentation.
 */
export async function gloamPaymentHeader(payment: Pick<BuiltPayment, "payload" | "paymentNote">, txHash?: Hex | null): Promise<string> {
  return encodePaymentHeader(
    await stampGloamPayment({ payload: payment.payload, secret: payment.paymentNote.secret, commitment: payment.paymentNote.commitment, ...(txHash !== undefined ? { txHash } : {}) })
  );
}

/** stampGloamPayment on an encoded X-PAYMENT value: the same payment, with a fresh issuedAt. */
export async function stampGloamPaymentHeader(header: string, secret: string, opts: { txHash?: Hex | null; issuedAt?: number } = {}): Promise<string> {
  return encodePaymentHeader(await stampGloamPayment({ payload: decodePaymentHeader(header), secret, ...opts }));
}

/**
 * Payee side: whether an x402 payment carries the binding only its payer could make,
 * for these requirements and this opened note, and was presented in time. Null when
 * it was; otherwise why not.
 *
 * A v2 binding (the payload has issuedAt) must match the seller's own resource,
 * asset, price, payee, pool and chain, and issuedAt must be no more than
 * maxTimeoutSeconds old (plus GLOAM_X402_CLOCK_SKEW_SECONDS) and not ahead of the
 * seller's clock by more than that skew. `ignoreAge` skips only the age, for a
 * payment this seller already took (a retry of its own settle).
 *
 * A v1 binding names no resource, price or time: refused unless `allowV1Binding`
 * (or `allowUnbound`), and then checked as v1. A payment with no binding at all
 * passes only with `allowUnbound`, accepting that a ticket copied from the payment
 * board passes then too. A binding that is there and wrong is always refused.
 */
export async function checkGloamPaymentBinding(args: {
  requirements: BoundRequirements & { maxTimeoutSeconds?: number };
  payload: GloamPaymentPayload;
  note: NoteExport;
  allowUnbound?: boolean;
  allowV1Binding?: boolean;
  /** The seller's clock, in milliseconds. Default Date.now(). */
  now?: number;
  ignoreAge?: boolean;
  clockSkewSeconds?: number;
}): Promise<string | null> {
  const req = args.requirements;
  const given = args.payload.payload?.binding;
  if (given === undefined || given === null || given === "") {
    return args.allowUnbound
      ? null
      : "This payment carries no binding to its payee, so it may be a sealed ticket copied from the payment board. Pay with a current Gloam SDK or MCP server (it adds the binding), or have the seller allow unbound payments.";
  }
  if (typeof given !== "string" || !BINDING_SHAPE.test(given)) return "The payment binding is malformed.";
  const issuedAt = args.payload.payload?.issuedAt;
  const same = (expected: string) => {
    let diff = 0;
    for (let i = 0; i < 43; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
    return diff === 0;
  };

  if (issuedAt === undefined || issuedAt === null) {
    if (!args.allowV1Binding && !args.allowUnbound) {
      return "This payment's binding is the older kind (v1), which names neither the resource nor the price nor when it was made, so a payment for another resource of this seller would pass. Pay with a current Gloam SDK or MCP server (it makes the v2 binding), or have the seller allow v1 bindings.";
    }
    let expected: string;
    try {
      expected = await gloamPaymentBindingV1({ secret: args.note.secret, network: req.network, poolAddress: req.poolAddress, payTo: req.payTo, commitment: args.note.commitment });
    } catch {
      return "The payment binding could not be checked.";
    }
    return same(expected) ? null : "The payment binding does not match: this payment was not made for this payee.";
  }

  if (!isIssuedAt(issuedAt)) return "The payment's issuedAt is malformed.";
  let expected: string;
  try {
    expected = await gloamPaymentBinding({
      secret: args.note.secret,
      network: req.network,
      poolAddress: req.poolAddress,
      payTo: req.payTo,
      commitment: args.note.commitment,
      resource: req.resource,
      asset: req.asset,
      maxAmountRequired: req.maxAmountRequired,
      issuedAt,
    });
  } catch {
    return "The payment binding could not be checked.";
  }
  if (!same(expected)) {
    // Which term differs, from what the payer says it bound (never trusted: only the binding decides).
    const t = args.payload.payload.terms;
    const why =
      t && String(t.resourceHash) !== (await gloamResourceHash(req.resource).catch(() => ""))
        ? " It was made for another resource."
        : t && String(t.maxAmountRequired) !== String(req.maxAmountRequired)
          ? " It was made for another price."
          : t && String(t.asset).toLowerCase() !== String(req.asset).toLowerCase()
            ? " It was made for another asset."
            : "";
    return `The payment binding does not match: this payment was not made for this resource, price and payee.${why}`;
  }
  if (!args.ignoreAge) {
    const now = Math.floor((args.now ?? Date.now()) / 1000);
    const skew = args.clockSkewSeconds ?? GLOAM_X402_CLOCK_SKEW_SECONDS;
    const window = typeof req.maxTimeoutSeconds === "number" && req.maxTimeoutSeconds > 0 ? req.maxTimeoutSeconds : GLOAM_X402_DEFAULT_TIMEOUT_SECONDS;
    if (issuedAt > now + skew) return "This payment's issuedAt is ahead of the seller's clock. Check the payer's clock and present it again.";
    if (now - issuedAt > window + skew) {
      return `This payment was presented ${now - issuedAt} seconds after its issuedAt, past this resource's ${window}-second window. The payer can present it again with a fresh issuedAt (stampGloamPayment); the money is not lost.`;
    }
  }
  return null;
}

export function encodePaymentHeader(p: GloamPaymentPayload): string {
  return PAY_PREFIX + toB64(jsonStringify(p));
}
export function decodePaymentHeader(h: string): GloamPaymentPayload {
  const body = h.startsWith(PAY_PREFIX) ? h.slice(PAY_PREFIX.length) : h;
  return JSON.parse(fromB64(body)) as GloamPaymentPayload;
}
export function encodeRequirements(r: GloamPaymentRequirements): string {
  return REQ_PREFIX + toB64(jsonStringify(r));
}
export function decodeRequirements(s: string): GloamPaymentRequirements {
  const body = s.startsWith(REQ_PREFIX) ? s.slice(REQ_PREFIX.length) : s;
  return JSON.parse(fromB64(body)) as GloamPaymentRequirements;
}

// Serialize with bigints coerced to decimal strings, so an exec's valueWei and
// any other bigint fields survive JSON transport. Wire values are strings; the
// self-custodial agent broadcasts from the in-memory intent, not the decoded
// header, so nothing depends on reviving these back to bigint.
function jsonStringify(obj: unknown): string {
  return JSON.stringify(obj, (_k, v) =>
    typeof v === "bigint" ? v.toString() : v
  );
}
