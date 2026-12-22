/**
 * What a claim link's screen says about it, the same words as gloam.trade
 * (web lib/claimStatusCopy) and the same on every network: a line above the
 * amount, and under it, only when there is nothing to claim, why.
 */

/** checking: still finding out. locked: it needs its phrase first. unknown: it couldn't be told, so nothing is promised either way. */
export type ClaimShown = 'checking' | 'ready' | 'claimed' | 'empty' | 'locked' | 'unknown';

export const CLAIM_TITLE: Record<ClaimShown, string> = {
  checking: 'Checking the link',
  ready: 'Ready to claim',
  claimed: 'Already claimed',
  empty: 'Nothing in this link yet',
  locked: 'Locked with a phrase',
  unknown: 'A private payment for you',
};

export const CLAIM_HELP: Partial<Record<ClaimShown, string>> = {
  claimed: "Someone claimed it, or the sender took it back. If it was you, it's in your private balance.",
  empty: 'A payment can take a minute to arrive. Check again, or ask the person who sent it.',
};
