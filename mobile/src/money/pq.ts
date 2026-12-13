/**
 * What the phone does on the post-quantum vaults, and what it sends to gloam.trade.
 *
 * Since 9 December 2026 each network's vault checks post-quantum proofs (hash
 * based, about 60 KB each): every new deposit, private send, claim, cash out and
 * swap out of the new vault needs one. The phone's money engine makes Groth16
 * proofs only (src/money/prover: snarkjs and the ceremony's keys), so it never
 * offers one of those: each says plainly that it isn't on the phone yet and
 * points to gloam.trade, where the browser proves them.
 *
 * What still works here, because it needs no post-quantum proof:
 *  - the balance, read from both vaults (old-vault money listed apart);
 *  - payments that arrive, found on the same message board as before;
 *  - cashing out money left in the old vault, and claiming or taking back an
 *    old-vault claim link: that vault still takes Groth16 proofs, and the relay
 *    is told which vault (its `pool`);
 *  - proofs of payment and of funds over the new vault's notes: those are
 *    Groth16 proofs checked off chain (gloam.trade/verify), over the new vault's
 *    tree, as on the web.
 */

/** A refusal whose words are fit to show as they are. */
export class SpendRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpendRefused';
  }
}

/** A refusal because the step needs a post-quantum proof: the flow offers gloam.trade instead. */
export class OnTheWeb extends SpendRefused {
  constructor(message: string) {
    super(message);
    this.name = 'OnTheWeb';
  }
}

/** Whether an error is a step that has to happen on gloam.trade. */
export const onTheWeb = (e: unknown): e is OnTheWeb => e instanceof OnTheWeb || (e instanceof Error && e.name === 'OnTheWeb');

/** Where the flows send people for what the phone can't do yet. */
export const WEB_APP_URL = 'https://gloam.trade/app';

/** What each flow says when it needs a post-quantum proof. */
export const PQ_COPY = {
  add: "Money you add now goes into the new vault, which checks post-quantum proofs. The phone can't make those yet, so add money on gloam.trade.",
  send: "Private sends now use post-quantum proofs. The phone can't make those yet, so send on gloam.trade.",
  sendOld: 'This money is in the old vault. Move it to the new vault on gloam.trade to send it privately.',
  cashOut: "Cash outs from the new vault use post-quantum proofs. The phone can't make those yet, so cash out on gloam.trade.",
  claim: "Claiming this payment takes a post-quantum proof. The phone can't make those yet, so open the link on gloam.trade.",
  takeBack: "Taking this link back takes a post-quantum proof. The phone can't make those yet, so take it back on gloam.trade.",
  swap: "Private swaps now use post-quantum proofs. The phone can't make those yet, so swap on gloam.trade.",
  // The web's words (lib/nameClaimRun): the registrar spends old-vault notes only, and waits for its own move.
  name: 'Private name claims are paused while balances move to the new vault.',
  secure: 'It counts once it is secured. Open gloam.trade to secure it.',
  proveOld: "This payment is in the old vault. Proofs are checked against the new vault now, so it can't be proven.",
  oldVault: 'Move it to the new vault on gloam.trade to keep using it. You can still cash it out from here.',
} as const;
