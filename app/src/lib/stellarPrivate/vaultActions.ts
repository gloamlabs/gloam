/**
 * The Vault's actions on Stellar (components/app/StellarVault, the app nav's
 * Vault list and the Vault's action row): Add privately, Pay privately,
 * Receive and Cash out, in the EVM order and at the same links. Swap, Agent
 * top-ups, Trade and Public send are not on Stellar yet.
 */
import { VAULT_ACTIONS, type VaultActionId, type VaultActionInfo } from "@/lib/vaultHub";

const LINES: Partial<Record<VaultActionId, string>> = {
  shield: "Move USDC from a Stellar wallet into your private balance.",
  pay: "Pay another private address on Stellar. Who and how much stay hidden.",
  receive: "Share your private address, and accept what people send you.",
  cashout: "Back to any Stellar address. The cash out shows on the explorer.",
};

export const STELLAR_VAULT_ACTIONS: readonly VaultActionInfo[] = VAULT_ACTIONS.filter((a) => a.id in LINES).map((a) => ({
  ...a,
  line: LINES[a.id]!,
}));

/** A Vault tab Stellar doesn't have, by name, for "… is not on Stellar yet"; null for any other. */
export function missingOnStellar(tab: string | null): string | null {
  if (tab === "swap") return "Swap";
  if (tab === "topups") return "Agent top-ups";
  if (tab === "trade") return "Trade";
  if (tab === "send") return "Public send";
  return null;
}

/** The one plain line of what Stellar shows, said once on its screens. */
export const STELLAR_PRIVACY_NOTE =
  "On Stellar, a payment hides who paid, who was paid and how much. Adding shows your public wallet and the amount; a cash out shows where it went and how much.";
