/**
 * The Solana and Starknet private accounts this browser has open, for the phone
 * being added (lib/addPhoneProtocol, Handoff.chains). They come from the seeds
 * this browser keeps so it reopens them with no prompt (lib/solanaRings/keep,
 * lib/starknetPrivacy/keep): the seed of one account, never the passkey output,
 * backup code or wallet signature behind it. A Gloam account opened with a
 * passkey, or a browser wallet's account, has nothing else the phone could open
 * it from: the phone can't ask the passkey or the wallet.
 *
 * Only mainnet accounts (the app's only network on the phone) and only the
 * signed-in person's: the Starknet account of the EVM wallet signed in here, and
 * the account of the Solana wallet this browser reconnects (lib/solanaRings/keep
 * keptWallet, the Gloam account for a Gloam wallet). One not kept here (never
 * opened in this browser, signed out, or past KEEP_DAYS) is left out; the phone
 * still opens it from its backup code.
 */
import type { ChainSeed } from "./addPhoneProtocol";
import { SOLANA_RINGS_NETWORK, type RingsNetwork } from "./solanaRings/config";
import { browserKeepDb, keptAccount, keptWallet, type KeepDb as SolanaDb } from "./solanaRings/keep";
import { browserStorage, openedBefore, type OpenedStorage } from "./solanaRings/opened";
import { STARKNET_NETWORK, type StarknetNetwork } from "./starknetPrivacy/config";
import { keptStarknetAccount, starknetKeepDb, type KeepDb as StarknetDb } from "./starknetPrivacy/keep";

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export type ChainSources = {
  solana: { db: SolanaDb | null; storage: OpenedStorage | null; network: RingsNetwork };
  starknet: { db: StarknetDb | null; network: StarknetNetwork };
};

const browser = (): ChainSources => ({
  solana: { db: browserKeepDb(), storage: browserStorage(), network: SOLANA_RINGS_NETWORK },
  starknet: { db: starknetKeepDb(), network: STARKNET_NETWORK },
});

/** What rides to the phone for the EVM wallet `evm` (null: none signed in here). Never throws; nothing kept is nothing sent. */
export async function chainSeedsToSend(evm: string | null, from: ChainSources = browser()): Promise<ChainSeed[]> {
  const out: ChainSeed[] = [];
  const add = (chain: ChainSeed["chain"], seed: Uint8Array | null) => {
    if (!seed) return;
    try {
      if (seed.length !== 32) return;
      const h = hex(seed);
      if (!out.some((c) => c.seed === h)) out.push({ chain, seed: h });
    } finally {
      seed.fill(0);
    }
  };

  const sn = from.starknet;
  if (sn.db && sn.network === "mainnet" && evm && /^0x[0-9a-fA-F]{40}$/.test(evm)) {
    add("starknet", await keptStarknetAccount(sn.db, { network: sn.network, owner: evm.toLowerCase(), index: 0 }).catch(() => null));
  }

  const sol = from.solana;
  const main = sol.db && sol.network === "mainnet" ? keptWallet(sol.storage) : null;
  if (sol.db && main) {
    const { index } = openedBefore(sol.storage, sol.network, main.address);
    add("solana", await keptAccount(sol.db, { network: sol.network, owner: main.address, index }).catch(() => null));
  }
  return out;
}
