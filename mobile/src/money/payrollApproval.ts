/**
 * A second person approves a payday before this phone makes any payment of it: the
 * same rule, message and links as gloam.trade's (app/src/lib/payrollApproval.ts), so
 * a payday from the phone can be approved in a browser and the other way round.
 * scripts/selftest-payroll-approval.mts holds the two to each other.
 *
 * What it is: a rule the paying phone keeps. The approver signs the exact payday with
 * their own wallet (it moves no money): who pays, the vault and coin, the total, how
 * many people, and a salted hash of every line. The payday engine (./payroll) asks for
 * that before each new payment and stops without it. Anything in it changed, and it
 * needs a fresh one.
 *
 * What it is not: a lock on the money. The vault takes any valid proof from its owner,
 * so the payer's keys can still pay from somewhere else, gloam.trade included, where
 * the approvers are a list of their own. A change to the list here waits a day.
 *
 * Nothing goes through a server: the request and the signed answer are links whose
 * data is after the #, which browsers never send.
 */
import { Buffer } from 'buffer';
import { encodeAbiParameters, getAddress, isAddress, keccak256, recoverMessageAddress, recoverTypedDataAddress, type Address, type Hex } from 'viem';

import { randomBytes } from './vault/seal';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const APPROVAL_DOMAIN = { name: 'Gloam payroll approval', version: '1' } as const;
export const APPROVAL_PURPOSE = 'Gloam payroll approval. Signing this moves no money.';
export const APPROVAL_TYPES = {
  PayrollRun: [
    { name: 'id', type: 'string' },
    { name: 'title', type: 'string' },
    { name: 'payer', type: 'address' },
    { name: 'chainId', type: 'uint256' },
    { name: 'vault', type: 'address' },
    { name: 'asset', type: 'address' },
    { name: 'total', type: 'uint256' },
    { name: 'people', type: 'uint256' },
    { name: 'schedule', type: 'string' },
    { name: 'payday', type: 'string' },
    { name: 'lines', type: 'bytes32' },
  ],
  PayrollApproval: [
    { name: 'purpose', type: 'string' },
    { name: 'decision', type: 'string' },
    { name: 'run', type: 'PayrollRun' },
    { name: 'reason', type: 'string' },
    { name: 'approver', type: 'address' },
    { name: 'signedAt', type: 'uint64' },
    { name: 'expiresAt', type: 'uint64' },
  ],
} as const;

/** How long an approval lasts once signed, the longest one may say it does, and how far ahead a wrong clock may be. */
export const APPROVAL_TTL_MS = 3 * DAY;
export const APPROVAL_MAX_TTL_MS = 7 * DAY;
export const APPROVAL_MAX_AHEAD_MS = 5 * MINUTE;
/** A change to the approvers waits this long once there are any. */
export const POLICY_DELAY_MS = DAY;
export const MAX_APPROVERS = 5;
export const REASON_MAX = 140;
/** Smart wallets sign long (ERC-1271 and ERC-6492). */
const MAX_SIGNATURE_HEX = 6_000;
const MAX_PEOPLE = 2_000;
/** Chains some wallets write into a domain that names none (web lib/vote/core WALLET_DOMAIN_CHAINS). */
export const WALLET_DOMAIN_CHAINS = [4663, 1, 8453, 4217, 56, 196, 42161, 10, 137, 43114, 59144, 324, 534352, 81457, 5000] as const;

// ---------------------------------------------------------------- the payday, as signed

export type ApprovalLine = { name: string; kind: 'gloam' | 'link'; recipient: string; amount: string; /** The @name they are paid at, without the @. */ payName?: string; note?: string };

/** What the approver signs about a payday. Amounts in the coin's smallest unit, as strings. */
export type RunSummary = { id: string; title: string; payer: Address; chainId: number; vault: Address; asset: Address; total: string; people: number; schedule: string; payday: string; lines: Hex };

export type RunShape = { id: string; title: string; employer: string; chainId: number; pool: string; asset: string; scheduleId?: string; payday?: string; rows: readonly ApprovalLine[] };

const LINE_TUPLE = {
  type: 'tuple[]',
  components: [
    { name: 'name', type: 'string' },
    { name: 'kind', type: 'string' },
    { name: 'payName', type: 'string' },
    { name: 'recipient', type: 'string' },
    { name: 'amount', type: 'uint256' },
    { name: 'note', type: 'string' },
  ],
} as const;

/** One hash over every line, in order. The salt, kept by the payer, stops it confirming a guess at who is paid what. */
export function linesHash(rows: readonly ApprovalLine[], salt: Hex): Hex {
  return keccak256(
    encodeAbiParameters([{ type: 'bytes32' }, LINE_TUPLE], [salt, rows.map((r) => ({ name: r.name, kind: r.kind, payName: r.payName ?? '', recipient: r.recipient, amount: BigInt(r.amount), note: r.note ?? '' }))]),
  );
}
export const runTotal = (rows: readonly Pick<ApprovalLine, 'amount'>[]) => rows.reduce((s, r) => s + BigInt(r.amount), 0n);

export function runSummary(run: RunShape, salt: Hex): RunSummary {
  return {
    id: run.id,
    title: run.title,
    payer: getAddress(run.employer),
    chainId: run.chainId,
    vault: getAddress(run.pool),
    asset: getAddress(run.asset),
    total: runTotal(run.rows).toString(),
    people: run.rows.length,
    schedule: run.scheduleId ?? '',
    payday: run.payday ?? '',
    lines: linesHash(run.rows, salt),
  };
}

const SUMMARY_KEYS = ['id', 'title', 'payer', 'chainId', 'vault', 'asset', 'total', 'people', 'schedule', 'payday', 'lines'] as const;
export const sameRun = (a: RunSummary, b: RunSummary) =>
  SUMMARY_KEYS.every((k) => {
    const x = a[k];
    const y = b[k];
    return typeof x === 'string' && typeof y === 'string' ? x.toLowerCase() === y.toLowerCase() : x === y;
  });

export const newSalt = (): Hex => `0x${Array.from(randomBytes(32), (b) => b.toString(16).padStart(2, '0')).join('')}`;

// ---------------------------------------------------------------- the signature

export type ApprovalDecision = 'approve' | 'reject';
/** The signed answer: the payday as the approver saw it, what they decided, and their signature. Times in unix seconds. */
export type RunApproval = { v: 1; run: RunSummary; decision: ApprovalDecision; reason: string; approver: Address; signedAt: number; expiresAt: number; signature: Hex };
export type ApprovalMessage = Omit<RunApproval, 'v' | 'signature'>;

/** Why it was sent back: one line, nothing invisible in it, at most REASON_MAX. */
export function cleanReason(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, REASON_MAX);
}

export function approvalMessage(a: { run: RunSummary; decision: ApprovalDecision; reason?: string; approver: string; now?: number }): ApprovalMessage {
  const signedAt = Math.floor((a.now ?? Date.now()) / 1000);
  return { run: a.run, decision: a.decision, reason: a.decision === 'reject' ? cleanReason(a.reason ?? '') : '', approver: getAddress(a.approver), signedAt, expiresAt: signedAt + APPROVAL_TTL_MS / 1000 };
}

export function approvalTypedData(m: ApprovalMessage) {
  return {
    domain: APPROVAL_DOMAIN,
    types: APPROVAL_TYPES,
    primaryType: 'PayrollApproval' as const,
    message: {
      purpose: APPROVAL_PURPOSE,
      decision: m.decision,
      run: { ...m.run, chainId: BigInt(m.run.chainId), total: BigInt(m.run.total), people: BigInt(m.run.people) },
      reason: m.reason,
      approver: m.approver,
      signedAt: BigInt(m.signedAt),
      expiresAt: BigInt(m.expiresAt),
    },
  };
}

/** The same message in plain words, which is what the phone signs. It names everything the typed data does. */
export function approvalText(m: ApprovalMessage): string {
  return [
    APPROVAL_PURPOSE,
    `Decision: ${m.decision}`,
    `Run: ${m.run.id}`,
    `Title: ${m.run.title}`,
    `Payer: ${m.run.payer}`,
    `Chain: ${m.run.chainId}`,
    `Vault: ${m.run.vault}`,
    `Asset: ${m.run.asset}`,
    `Total: ${m.run.total}`,
    `People: ${m.run.people}`,
    `Schedule: ${m.run.schedule}`,
    `Payday: ${m.run.payday}`,
    `Lines: ${m.run.lines}`,
    `Reason: ${m.reason}`,
    `Approver: ${m.approver}`,
    `Signed at: ${m.signedAt}`,
    `Expires at: ${m.expiresAt}`,
  ].join('\n');
}

/** Signs a decision with the Gloam wallet, whose signer gives back r and s only. */
export async function signDecision(m: ApprovalMessage, sign: (message: string) => Promise<{ r: string; s: string }>): Promise<RunApproval> {
  const message = approvalText(m);
  const got = await sign(message);
  const part = (x: string) => x.replace(/^0x/i, '').padStart(64, '0');
  for (const v of ['1b', '1c']) {
    const signature: Hex = `0x${part(got.r)}${part(got.s)}${v}`;
    const by = await recoverMessageAddress({ message, signature }).catch(() => null);
    if (by?.toLowerCase() === m.approver.toLowerCase()) return { v: 1, ...m, signature };
  }
  throw new Error("Your wallet's signature didn't check out. Try again.");
}

/** A smart wallet's signature, asked of its own chain. */
export type ContractCheck = (a: { typed: ReturnType<typeof approvalTypedData>; text: string; signature: Hex; signer: Address; chainId: number }) => Promise<boolean>;

export async function signedBy(m: ApprovalMessage, signature: Hex, contractCheck?: ContractCheck): Promise<boolean> {
  const want = m.approver.toLowerCase();
  const typed = approvalTypedData(m);
  const forms = [
    () => recoverTypedDataAddress({ ...typed, signature }),
    () => recoverMessageAddress({ message: approvalText(m), signature }),
    // Some wallets write a chain into a domain that has none: still this approval.
    ...WALLET_DOMAIN_CHAINS.map((chainId) => () => recoverTypedDataAddress({ ...typed, domain: { ...APPROVAL_DOMAIN, chainId }, signature })),
  ];
  for (const form of forms) {
    const by = await form().catch(() => null);
    if (by?.toLowerCase() === want) return true;
  }
  return contractCheck ? contractCheck({ typed, text: approvalText(m), signature, signer: m.approver, chainId: m.run.chainId }).catch(() => false) : false;
}

// ---------------------------------------------------------------- who may approve

/** A wallet, or an @name pinned to the wallet that held it when it was added. */
export type Approver = { kind: 'wallet'; address: Address } | { kind: 'name'; name: string; holder: Address };
/** With approvers set, a change waits in `pending` until `at`. */
export type ApprovalPolicy = { v: 1; approvers: Approver[]; pending?: { approvers: Approver[]; at: number } };

export const approverWallet = (a: Approver) => (a.kind === 'wallet' ? a.address : a.holder);
export const approverKey = (a: Approver) => (a.kind === 'wallet' ? `wallet:${a.address.toLowerCase()}` : `name:${a.name}:${a.holder.toLowerCase()}`);
export function sameApprovers(a: readonly Approver[], b: readonly Approver[]): boolean {
  const x = a.map(approverKey).sort();
  const y = b.map(approverKey).sort();
  return x.length === y.length && x.every((k, i) => k === y[i]);
}
/** In force at `now`: a change counts once its time has come. */
export function approversNow(policy: ApprovalPolicy | null | undefined, now: number): Approver[] {
  if (!policy) return [];
  return policy.pending && now >= policy.pending.at ? policy.pending.approvers : policy.approvers;
}
/** What the payer is working towards: a change that waits, else what is in force. */
export function approversNext(policy: ApprovalPolicy | null | undefined, now: number): Approver[] {
  if (!policy) return [];
  return policy.pending && now < policy.pending.at ? policy.pending.approvers : approversNow(policy, now);
}
/** After the payer asks for `next`: at once from nobody, else a day from now. Asking for what is in force drops a change that waits. */
export function changePolicy(policy: ApprovalPolicy | null | undefined, next: readonly Approver[], now: number): ApprovalPolicy {
  const current = approversNow(policy, now);
  const list = [...next];
  if (current.length === 0 || sameApprovers(current, list)) return { v: 1, approvers: list };
  return { v: 1, approvers: current, pending: { approvers: list, at: now + POLICY_DELAY_MS } };
}

export const shortAddr = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
export const approverLabel = (a: Approver) => (a.kind === 'name' ? `@${a.name}` : shortAddr(a.address));

const NAME_RE = /^[a-z0-9_]{3,20}$/;
export function parseApproverInput(raw: string): { kind: 'wallet'; address: Address } | { kind: 'name'; name: string } | { error: string } {
  const text = raw.trim();
  if (!text) return { error: 'Enter their @name or wallet address.' };
  if (/^0x/i.test(text)) return isAddress(text, { strict: false }) ? { kind: 'wallet', address: getAddress(text) } : { error: "That wallet address isn't complete." };
  const name = text.replace(/^@/, '').toLowerCase();
  return NAME_RE.test(name) ? { kind: 'name', name } : { error: 'Enter their @name or a wallet address (0x…).' };
}

// ---------------------------------------------------------------- the check

export type StoredApproval = { salt: Hex; reply: RunApproval };
export type ApprovalProblem = 'missing' | 'rejected' | 'expired' | 'changed' | 'not_listed' | 'self' | 'name_failed' | 'bad';
export type ApprovalCheck = { ok: true; approver: Approver; reply: RunApproval } | { ok: false; code: ApprovalProblem; message: string; approver?: Approver };
/** The wallet that holds an @name now: null for nobody, "failed" when it couldn't be read. */
export type HolderReader = (name: string) => Promise<string | null | 'failed'>;

export const APPROVAL_MISSING = 'This payday needs an approval before anything is paid.';
export const APPROVAL_CHANGED = 'This payday changed after it was approved. Ask for a fresh approval.';
export const APPROVAL_SELF = "The wallet that pays a payday can't approve it.";
export const APPROVAL_BAD = "This approval's signature doesn't check out. Ask for a fresh one.";
export const APPROVAL_EXPIRED = 'The approval ran out. Ask for a fresh one.';

/** Whether `approval` lets `run` pay now: against the payday as it is, then who signed, then the signature, then what they decided, then the time. */
export async function checkRunApproval(a: { run: RunShape; approval: StoredApproval | undefined; approvers: readonly Approver[]; now: number; readHolder?: HolderReader; contractCheck?: ContractCheck }): Promise<ApprovalCheck> {
  const { run, approval, approvers, now } = a;
  if (!approval) return { ok: false, code: 'missing', message: APPROVAL_MISSING };
  const { salt, reply } = approval;
  if (!isReply(reply) || !/^0x[0-9a-fA-F]{64}$/.test(salt)) return { ok: false, code: 'bad', message: APPROVAL_BAD };
  let expected: RunSummary;
  try {
    expected = runSummary(run, salt);
  } catch {
    return { ok: false, code: 'changed', message: APPROVAL_CHANGED };
  }
  if (!sameRun(expected, reply.run)) return { ok: false, code: 'changed', message: APPROVAL_CHANGED };

  const signer = reply.approver.toLowerCase();
  if (signer === run.employer.toLowerCase()) return { ok: false, code: 'self', message: APPROVAL_SELF };
  const listed = approvers.find((x) => approverWallet(x).toLowerCase() === signer);
  if (!listed) return { ok: false, code: 'not_listed', message: `Signed by ${shortAddr(reply.approver)}, who is not one of your approvers.` };
  if (listed.kind === 'name') {
    const holder = a.readHolder ? await a.readHolder(listed.name).catch(() => 'failed' as const) : 'failed';
    if (holder === 'failed') return { ok: false, code: 'name_failed', message: `Couldn't read @${listed.name} to check the approval. Try again in a moment.`, approver: listed };
    if (!holder || holder.toLowerCase() !== signer) return { ok: false, code: 'not_listed', message: `@${listed.name} is held by another wallet now. Check your approvers.`, approver: listed };
  }

  // Over the payday as it is now, never the copy the answer carries.
  const message: ApprovalMessage = { run: expected, decision: reply.decision, reason: reply.reason, approver: getAddress(reply.approver), signedAt: reply.signedAt, expiresAt: reply.expiresAt };
  if (!(await signedBy(message, reply.signature, a.contractCheck))) return { ok: false, code: 'bad', message: APPROVAL_BAD, approver: listed };
  if (reply.decision === 'reject') return { ok: false, code: 'rejected', message: `Sent back by ${approverLabel(listed)}${reply.reason ? `: ${reply.reason}` : '.'}`, approver: listed };
  const signedMs = reply.signedAt * 1000;
  const expiresMs = reply.expiresAt * 1000;
  if (signedMs > now + APPROVAL_MAX_AHEAD_MS || expiresMs <= signedMs || expiresMs - signedMs > APPROVAL_MAX_TTL_MS) return { ok: false, code: 'bad', message: APPROVAL_BAD, approver: listed };
  if (now >= expiresMs) return { ok: false, code: 'expired', message: APPROVAL_EXPIRED, approver: listed };
  return { ok: true, approver: listed, reply };
}

// ---------------------------------------------------------------- links

/** What the payer sends. `lines` and `salt` only when the payer chose to show each payment. */
export type ApprovalRequest = { v: 1; run: RunSummary; lines?: ApprovalLine[]; salt?: Hex };
const SITE = 'https://www.gloam.trade';
export const REQUEST_PATH = '/app/payroll/approve';
export const REPLY_PATH = '/app/payroll';
const MAX_PAYLOAD = 600_000;

const pack = (v: unknown) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const requestLink = (req: ApprovalRequest, origin = SITE) => `${origin}${REQUEST_PATH}#r=${pack(req)}`;
export const replyLink = (reply: RunApproval, origin = SITE) => `${origin}${REPLY_PATH}#approval=${pack(reply)}`;

/** What follows `#key=` in a link, wherever it stands in what was pasted. */
function unpack(input: string, key: 'r' | 'approval'): unknown {
  const text = input.trim();
  if (!text || text.length > MAX_PAYLOAD) return null;
  const m = new RegExp(`(?:^|[#&])${key}=([A-Za-z0-9_-]+)`).exec(text);
  const payload = m?.[1] ?? (/^[A-Za-z0-9_-]+$/.test(text) ? text : null);
  if (!payload) return null;
  try {
    return JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

/** A payday someone asks this person to approve, or an answer to one: which of the two a link is. */
export function approvalLinkKind(text: string): 'approve' | 'approval' | null {
  if (/gloam\.trade\/app\/payroll\/approve\/?#(?:[^\s]*&)?r=/i.test(text)) return 'approve';
  return /gloam\.trade\/app\/payroll\/?#(?:[^\s]*&)?approval=/i.test(text) ? 'approval' : null;
}

/** A signed answer from a link; null when it isn't one. Its signature is checked later. */
export function readReply(input: string): RunApproval | null {
  const v = unpack(input, 'approval');
  return isReply(v) ? v : null;
}

export type ReadRequest = { ok: true; request: ApprovalRequest; lines: ApprovalLine[] | null } | { ok: false; message: string };
/** A request from its link. Lines must hash to the payday's own and add up to it, or the link was changed after it was made. */
export function readRequest(input: string): ReadRequest {
  const v = unpack(input, 'r') as Partial<ApprovalRequest> | null;
  if (!v || typeof v !== 'object' || v.v !== 1 || !isRunSummary(v.run)) return { ok: false, message: 'This approval link is incomplete. Ask for the link again.' };
  const request = { v: 1 as const, run: v.run };
  if (v.lines === undefined) return { ok: true, request, lines: null };
  const { lines, salt } = v;
  const changed = { ok: false as const, message: 'This link was changed after it was made. Ask for a new one.' };
  if (!Array.isArray(lines) || !lines.every(isLine) || typeof salt !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(salt)) return changed;
  try {
    if (lines.length !== v.run.people || runTotal(lines).toString() !== v.run.total || linesHash(lines, salt).toLowerCase() !== v.run.lines.toLowerCase()) return changed;
  } catch {
    return changed;
  }
  return { ok: true, request: { ...request, lines, salt }, lines };
}

// ---------------------------------------------------------------- shapes

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;
const digits = (v: unknown) => typeof v === 'string' && /^\d{1,78}$/.test(v);
const addr = (v: unknown) => typeof v === 'string' && isAddress(v, { strict: false });
const int = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;

export function isRunSummary(v: unknown): v is RunSummary {
  return (
    isObj(v) &&
    str(v.id, 100) &&
    (v.id as string).length > 0 &&
    str(v.title, 200) &&
    addr(v.payer) &&
    int(v.chainId, 1, Number.MAX_SAFE_INTEGER) &&
    addr(v.vault) &&
    addr(v.asset) &&
    digits(v.total) &&
    int(v.people, 1, MAX_PEOPLE) &&
    str(v.schedule, 100) &&
    typeof v.payday === 'string' &&
    (v.payday === '' || /^\d{4}-\d{2}-\d{2}$/.test(v.payday)) &&
    typeof v.lines === 'string' &&
    /^0x[0-9a-fA-F]{64}$/.test(v.lines)
  );
}
function isLine(v: unknown): v is ApprovalLine {
  return (
    isObj(v) &&
    str(v.name, 200) &&
    (v.kind === 'gloam' || v.kind === 'link') &&
    str(v.recipient, 4_000) &&
    digits(v.amount) &&
    (v.payName === undefined || (typeof v.payName === 'string' && NAME_RE.test(v.payName))) &&
    (v.note === undefined || str(v.note, 400))
  );
}
export function isReply(v: unknown): v is RunApproval {
  return (
    isObj(v) &&
    v.v === 1 &&
    isRunSummary(v.run) &&
    (v.decision === 'approve' || v.decision === 'reject') &&
    typeof v.reason === 'string' &&
    v.reason === cleanReason(v.reason) &&
    (v.decision === 'reject' || v.reason === '') &&
    addr(v.approver) &&
    int(v.signedAt, 0, 1e11) &&
    int(v.expiresAt, 0, 1e11) &&
    typeof v.signature === 'string' &&
    /^0x[0-9a-fA-F]+$/.test(v.signature) &&
    v.signature.length <= MAX_SIGNATURE_HEX
  );
}
