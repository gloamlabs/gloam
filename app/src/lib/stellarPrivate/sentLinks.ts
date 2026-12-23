/**
 * The claim links this private account sent on Stellar, sealed in this browser
 * (localList.ts), so the sender can copy one again or take back one nobody
 * used. A link is written down before anything is paid into it, and each
 * payment before it is sent, so a closed tab never loses money: the vault says
 * later whether a payment landed, and whoever holds the link can move it.
 *
 * A link's secret opens what it holds, so it is sealed at rest, sent nowhere
 * and shown only when the sender copies it. A locked link keeps its secret (so
 * Take back never needs the phrase) and the link as it was shared, never the
 * phrase.
 */
import type { RunStorage } from "../starknetPrivacy/payrollStore";
import { claimBody, claimUrl, readClaimBody } from "./claimLink";
import type { StellarVault } from "./deployment";
import { localList, type ListAccount } from "./localList";

/** Links kept besides the ones that may still hold money. */
const KEEP_USED = 50;
export const NAME_MAX = 60;

/** One payment into a link, proven and about to go out: what names it in the vault's history. */
export type LinkPayment = { payment: string; nullifiers: string[]; at: number };

export type SentLink = {
  v: 1;
  id: string;
  createdAt: number;
  /** Hex, 16 bytes. */
  secret: string;
  /** What the person gets, base units. */
  amount: string;
  /** Who it is for, as the sender named them, or "". */
  name: string;
  /** new: not known to be paid yet. paid: on chain. used: claimed or taken back. */
  state: "new" | "paid" | "used";
  /** Every payment proven for it: more than one only when an earlier one never landed. */
  tries: LinkPayment[];
  takenBack?: boolean;
  /** Its last take back, by the vault record it makes: written before it goes out, so a lost answer still reads as one. */
  back?: string;
  /** The body as shared, when it was locked with a phrase. */
  locked?: string;
};

const WORD = /^\d{1,78}$/;
const isPayment = (p: unknown): p is LinkPayment => {
  const t = p as Partial<LinkPayment> | null;
  return typeof t?.payment === "string" && WORD.test(t.payment) && Array.isArray(t.nullifiers) && t.nullifiers.every((n) => typeof n === "string" && WORD.test(n)) && typeof t.at === "number";
};

export function isSentLink(v: unknown): v is SentLink {
  const l = v as Partial<SentLink> | null;
  return (
    l?.v === 1 &&
    typeof l.id === "string" &&
    typeof l.createdAt === "number" &&
    typeof l.secret === "string" &&
    /^[0-9a-f]{32}$/.test(l.secret) &&
    typeof l.amount === "string" &&
    WORD.test(l.amount) &&
    typeof l.name === "string" &&
    (l.state === "new" || l.state === "paid" || l.state === "used") &&
    Array.isArray(l.tries) &&
    l.tries.every(isPayment) &&
    (l.back === undefined || (typeof l.back === "string" && WORD.test(l.back)))
  );
}

/** This account's sent links. One that may still hold money is never dropped to make room. */
export const sentLinksStore = (keys: ListAccount, storage?: RunStorage) =>
  localList<SentLink>(keys, { name: "links", isItem: isSentLink, keep: (l) => l.state !== "used", keepOthers: KEEP_USED, ...(storage ? { storage } : {}) });
export type SentLinksStore = Awaited<ReturnType<typeof sentLinksStore>>;

export const secretOf = (l: Pick<SentLink, "secret">): Uint8Array => Uint8Array.from(l.secret.match(/../g)!, (x) => parseInt(x, 16));

/** Whether it was shared locked with a phrase. */
export const isLocked = (l: Pick<SentLink, "locked" | "amount">): boolean => {
  const read = l.locked ? readClaimBody(l.locked) : null;
  return Boolean(read?.locked && read.locked.amount === BigInt(l.amount));
};

/** The link the sender shares: the locked one when it was locked. */
export function sentLinkUrl(l: Pick<SentLink, "secret" | "amount" | "locked">, vault: StellarVault, origin?: string): string {
  return claimUrl(isLocked(l) ? l.locked! : claimBody(vault, BigInt(l.amount), secretOf(l)), origin);
}
