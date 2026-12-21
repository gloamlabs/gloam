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
 * the accounts of the Solana wallet this browser reconnects (lib/solanaRings/keep
 * keptWallet) and of the signed-in Gloam account's Solana address (kept even
 * when another Solana wallet was connected since). One not kept here (never
 * opened in this browser, signed out, or past KEEP_DAYS) is left out; the phone
 * still opens it from its backup code, and chainsToBring says so first.
 */
import { MAX_CHAIN_SEEDS, type ChainSeed } from "./addPhoneProtocol";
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

/** Who is signed in here: the EVM wallet, and the Gloam account's Solana address (lib/turnkeySolana), each null when none. */
export type SignedIn = { evm: string | null; solana?: string | null };

/** The Solana wallets whose kept account could ride along: the one this browser reconnects, then the Gloam account's. */
function solanaOwners(who: SignedIn, storage: OpenedStorage | null): string[] {
  const out: string[] = [];
  for (const a of [keptWallet(storage)?.address, who.solana]) if (a && !out.includes(a)) out.push(a);
  return out;
}

/** What rides to the phone for who is signed in here. Never throws; nothing kept is nothing sent. */
export async function chainSeedsToSend(who: SignedIn, from: ChainSources = browser()): Promise<ChainSeed[]> {
  const evm = who.evm;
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
  if (sol.db && sol.network === "mainnet") {
    for (const owner of solanaOwners(who, sol.storage)) {
      if (out.length >= MAX_CHAIN_SEEDS) break;
      const { index } = openedBefore(sol.storage, sol.network, owner);
      add("solana", await keptAccount(sol.db, { network: sol.network, owner, index }).catch(() => null));
    }
  }
  return out;
}

/**
 * Shown before the code is typed: which accounts go with the wallet, and whether
 * a Solana account this browser opened before stays behind because it isn't
 * open here now (open it first to bring it). The seeds are read and dropped.
 */
export async function chainsToBring(who: SignedIn, from: ChainSources = browser()): Promise<{ going: ChainSeed["chain"][]; solanaClosed: boolean }> {
  const going = [...new Set((await chainSeedsToSend(who, from)).map((c) => c.chain))];
  const sol = from.solana;
  const openedHere = sol.network === "mainnet" && solanaOwners(who, sol.storage).some((o) => openedBefore(sol.storage, sol.network, o).seen);
  return { going, solanaClosed: openedHere && !going.includes("solana") };
}
