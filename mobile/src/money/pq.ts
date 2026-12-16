/**
 * The post-quantum vaults on the phone.
 *
 * Since 9 December 2026 each network's vault checks post-quantum proofs (hash
 * based, about 60 KB for a deposit and 150 KB for a send or cash out). The
 * phone makes them itself, in the money engine (src/money/prover: the SDK's
 * post-quantum prover, run as wasm in the engine's page, files pinned by hash),
 * the same proofs gloam.trade makes in the browser. Nothing secret leaves the
 * phone: the relay gets the proofs and public inputs, and sends the large ones
 * in parts on its own side.
 *
 * Money left in a network's old vault is moved once into the new one, in the
 * app (./move, the web's move to the new vault), or cashed out from where it is.
 * It isn't sent privately from the old vault: a payee's gloam.trade only picks up
 * payments made in the new vault.
 */

/** A refusal whose words are fit to show as they are. */
export class SpendRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpendRefused';
  }
}

/** A refusal for a step the phone leaves to gloam.trade: the flow offers the way there. */
export class OnTheWeb extends SpendRefused {
  constructor(message: string) {
    super(message);
    this.name = 'OnTheWeb';
  }
}

/** Whether an error is a step that has to happen on gloam.trade. */
export const onTheWeb = (e: unknown): e is OnTheWeb => e instanceof OnTheWeb || (e instanceof Error && e.name === 'OnTheWeb');

/** Where the flows send people for what the phone doesn't do. */
export const WEB_APP_URL = 'https://gloam.trade/app';

/** What the flows say about the move to the new vaults. */
export const PQ_COPY = {
  sendOld: 'This money is in the old vault. Move it to the new vault first, then send it privately.',
  // The web's words (lib/nameClaimRun): the registrar spends old-vault notes only, and waits for its own move.
  name: 'Private name claims are paused while balances move to the new vault.',
  // The web's words while NEXT_PUBLIC_PQ_SWAPS is off (lib/mcpRemote tools).
  swap: 'Private swaps are paused while balances move to the new vault.',
  proveOld: "This payment is in the old vault. Proofs are checked against the new vault now, so it can't be proven.",
  oldVault: 'Move it to the new vault once to keep using it. You can also cash it out from the old vault.',
} as const;
