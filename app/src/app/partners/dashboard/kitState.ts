/**
 * The Turnkey kit's state for the partner portal's email sign-in, read outside
 * the kit. The kit is a large download, so the portal starts it only when it is
 * needed (PartnerKitGate): for a browser holding a Gloam wallet sign-in, or once
 * someone taps Sign in with email. It sits beside the page, never around it, and
 * publishes what the sign-in card reads here (PartnerKitSync in PartnerKit).
 * Only types come from the kit, so importing this loads nothing of it.
 */
import type { useTurnkey } from "@turnkey/react-wallet-kit";
import {
  embeddedAuth,
  embeddedAvailability,
  embeddedSignerState,
  getActiveTurnkeyAccount,
  onEmbeddedAuth,
  onEmbeddedAvailability,
  onEmbeddedSignerState,
  onTurnkeyAccountChange,
} from "@/lib/turnkeyBridge";

type Kit = ReturnType<typeof useTurnkey>;

export type PartnerKitState = {
  /** The kit's code is loaded and its provider is on the page. */
  mounted: boolean;
  /** The kit's client: starting, ready, or refused (Turnkey refused this site). */
  client: "starting" | "ready" | "error";
  signedIn: boolean;
  /** The signed-in session's organization: a new sign-in reads the wallet list again. */
  organizationId: string | null;
  wallets: Kit["wallets"];
  refreshWallets: Kit["refreshWallets"] | null;
  createWallet: Kit["createWallet"] | null;
};

export const PARTNER_KIT_UNLOADED: PartnerKitState = {
  mounted: false,
  client: "starting",
  signedIn: false,
  organizationId: null,
  wallets: [],
  refreshWallets: null,
  createWallet: null,
};

let state: PartnerKitState = PARTNER_KIT_UNLOADED;
const listeners = new Set<() => void>();

/** Published by the kit (PartnerKitSync) on every change, and reset when it goes. */
export function setPartnerKit(next: PartnerKitState) {
  if (next === state) return;
  state = next;
  listeners.forEach((fn) => fn());
}

export function partnerKit(): PartnerKitState {
  return state;
}

export function onPartnerKit(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Whether the kit has said who is signed in with email: no stored sign-in, or the
 * kit has looked at it and, when it holds one, has read the wallet list and opened
 * the Gloam wallet's signer (or found no wallet, or the signer failed).
 */
export function turnkeySignInSettled(): boolean {
  const auth = embeddedAuth();
  if (auth === "restoring") return false;
  if (auth !== "signed-in" || getActiveTurnkeyAccount()) return true;
  const signer = embeddedSignerState();
  if (signer === "failed") return true;
  // the kit is ready once it has read the wallet list; with a wallet there its signer is starting by then
  return embeddedAvailability() !== "starting" && signer !== "starting";
}

/** Resolves on the next change to what turnkeySignInSettled reads, or after `ms`. */
function nextChange(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const offs: Array<() => void> = [];
    const done = () => {
      clearTimeout(timer);
      offs.forEach((off) => off());
      resolve();
    };
    const timer = setTimeout(done, ms);
    for (const sub of [onEmbeddedAuth, onEmbeddedSignerState, onEmbeddedAvailability, onTurnkeyAccountChange]) offs.push(sub(done));
  });
}

/**
 * The Gloam wallet's account for a sign-out, once the kit has said whether it holds
 * a sign-in (turnkeySignInSettled). A browser holding one starts the kit as the page
 * loads; a Sign out pressed before the kit has opened the wallet waits for it, up to
 * `ms`, so the next person never inherits the email sign-in. Null when no one is
 * signed in with email. Read again after each change has settled (the kit sets
 * several of these in one go), never from the middle of one.
 */
export async function settledTurnkeyAccount(ms = 8_000) {
  const until = Date.now() + ms;
  while (!turnkeySignInSettled() && Date.now() < until) await nextChange(until - Date.now());
  return embeddedAuth() === "signed-in" ? getActiveTurnkeyAccount() : null;
}
