/**
 * From a connected wallet to a first deposit (Duke, 23 Dec 2026).
 *
 * Since launch about one connected wallet in six had added money. Two dead ends
 * stood in the way: a wallet with nothing in it was told "nothing to add yet"
 * and left there, and a wallet whose money sat on another network saw $0,
 * because the app opens on one network and reads only that one.
 *
 * The rules, apart from the pages so they can be checked: when Add funds shows
 * the wallet's own address instead of an empty form, which other network's
 * money is offered, and what Home says while the private balance is $0. A read
 * still running, or one that failed, is never taken for nothing.
 *
 * lib/walletOn reads the networks, hooks/useWalletElsewhere asks for it,
 * components/app/FirstDeposit draws. Checked by scripts/selftest-first-deposit.mts.
 */
import { addAssetHref } from "./vaultHub";
import type { NetworkKey } from "./networks";

/** Receive, with the payment request under it: a way in for someone with no money to add. */
export const ASK_HREF = "/app/vault?tab=move&mode=receive";

/** Another network's money worth less than this is not worth a network switch. */
export const OFFER_FLOOR_USD = 1;

/** How often an empty wallet is looked at again while Add funds is open and on screen, ms. */
export const WATCH_MS = 10_000;

/**
 * This wallet holds nothing Add could take on this network: every balance is
 * read and zero, and the gas coin, where Add takes it, is no more than a
 * deposit keeps back for its own fee. False while anything is unread or failed.
 */
export function nothingToAdd(w: {
  /** What Add takes here is known (its live limits are read). */
  listRead: boolean;
  /** Each token's balance, undefined while unread or when the read failed. */
  tokens: readonly (bigint | undefined)[];
  /** The gas coin, where Add takes it; null where it doesn't. */
  native: { value: bigint | undefined; reserve: bigint } | null;
}): boolean {
  if (!w.listRead || w.tokens.some((b) => b === undefined || b > 0n)) return false;
  return w.native === null || (w.native.value !== undefined && w.native.value <= w.native.reserve);
}

/** What Add funds shows: the form, the testnet's "get test funds" line, or the wallet's own address to send money to. */
export function addScreen(s: {
  /** Connected, on the network picked, not blocked and not mid-deposit. */
  ready: boolean;
  nothing: boolean;
  testnet: boolean;
  paused: boolean;
  demo: boolean;
}): "form" | "test-funds" | "address" {
  if (!s.ready || !s.nothing) return "form";
  // the pretend wallet's address is no one's: nobody is ever asked to send to it
  if (s.testnet || s.demo) return "test-funds";
  return s.paused ? "form" : "address";
}

/** One asset a wallet holds that Add takes on its network, priced where a feed prices it (`pricing`: its price is on the way). */
export type HeldOn = { id: string; symbol: string; decimals: number; raw: bigint; usd: number | null; pricing?: boolean };

/** What is known of the wallet on one network. */
export type NetworkRead = {
  key: NetworkKey;
  name: string;
  chainId: number;
  testnet: boolean;
  state: "reading" | "failed" | "read";
  held: readonly HeldOn[];
  /** The coin a token deposit's fee is paid in there; null where the fee comes out of the token or Gloam pays it. */
  feeCoin: string | null;
  /** How much of that coin the wallet holds; null while unread. */
  fee: bigint | null;
};

/** Money on another network, one tap from being added there. */
export type Offer = Pick<NetworkRead, "key" | "name" | "chainId"> &
  Pick<HeldOn, "id" | "symbol" | "decimals" | "raw"> & {
    usd: number;
    /** The coin the wallet has none of there and will need for the fee, or null. */
    needsFee: string | null;
  };

/**
 * The money to offer: the largest holding, in dollars, on another mainnet.
 * Only what a network answered counts, so one that failed never turns into
 * "nothing"; it just isn't offered. An asset with no dollar price, or worth less
 * than OFFER_FLOOR_USD, is left out. Null until every network has answered or
 * failed and every price is in: an offer that named USDC and turned into HYPE a
 * second later would change under a thumb already on its way down.
 */
export function pickOffer(selected: NetworkKey, reads: readonly NetworkRead[]): Offer | null {
  const others = reads.filter((n) => n.key !== selected && !n.testnet);
  if (others.some((n) => n.state === "reading" || n.held.some((h) => h.raw > 0n && h.pricing))) return null;
  let best: Offer | null = null;
  for (const n of others) {
    if (n.state !== "read") continue;
    for (const h of n.held) {
      if (h.raw <= 0n || h.usd === null || h.usd < OFFER_FLOOR_USD || (best && h.usd <= best.usd)) continue;
      best = {
        key: n.key,
        name: n.name,
        chainId: n.chainId,
        id: h.id,
        symbol: h.symbol,
        decimals: h.decimals,
        raw: h.raw,
        usd: h.usd,
        // the gas coin pays its own way
        needsFee: h.id !== "eth" && n.feeCoin !== null && n.fee === 0n ? n.feeCoin : null,
      };
    }
  }
  return best;
}

/**
 * Whether the network picked has nothing worth adding, when the wallet is on
 * another one and the page's own reads wait for it to switch: its own read has
 * to have answered first.
 */
export function nothingOnSelected(selected: NetworkKey, reads: readonly NetworkRead[]): boolean {
  const here = reads.find((n) => n.key === selected);
  return here?.state === "read" && !here.held.some((h) => h.raw > 0n && (h.usd === null || h.usd >= OFFER_FLOOR_USD));
}

/** Where "Add it privately" goes. */
export const offerHref = (o: Pick<Offer, "id">): string => addAssetHref(o.id);

/** "You have 50.75 USDC on Base", or without the amount while amounts are hidden. */
export function offerLine(o: Pick<Offer, "symbol" | "name">, amount: string, hidden: boolean): string {
  return `You have ${hidden ? "" : `${amount} `}${o.symbol} on ${o.name}`;
}

/**
 * What Home adds under a private balance of $0:
 *  - "wallet": there is money in the public wallet on this network, so say so
 *  - "offer": nothing here to add, and money on another network
 *  - "ask": nothing here to add and none found elsewhere (never said as "nothing")
 *  - "none": there is a private balance, or it or the wallet isn't read yet
 */
export function homeNudge(s: {
  /** Signed in, with a live vault on this network. */
  live: boolean;
  hasPrivate: boolean;
  /** The private balance is known: no restore or first sync on its way. */
  privateKnown: boolean;
  /** The wallet holds something Add takes on this network. */
  walletHas: boolean;
  /** It holds nothing Add takes, every read in (nothingToAdd). */
  walletNothing: boolean;
  offer: boolean;
}): "none" | "wallet" | "offer" | "ask" {
  if (!s.live || s.hasPrivate || !s.privateKnown) return "none";
  if (s.walletHas) return "wallet";
  if (s.offer) return "offer";
  return s.walletNothing ? "ask" : "none";
}

/**
 * The line under a private balance of zero while the public wallet holds some
 * (`main` and `rest` as the wallet's total reads). Null when there is nothing
 * there worth a cent. The same words on every network's Home.
 */
export function publicMoneyLine({ main, rest }: { main: string; rest: string | null }, hidden: boolean): string | null {
  if (main === "$0.00" && !rest) return null;
  return `Your ${hidden ? "money" : [main, rest].filter(Boolean).join(" ")} is in your public wallet below. Add it to make it private.`;
}
