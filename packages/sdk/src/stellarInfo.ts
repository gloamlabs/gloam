/**
 * Gloam on Stellar, the facts: the networks, the assets, what a private payment hides there and
 * how an address reads. Pure, no dependencies, so it ships in the SDK's root export. The client
 * that moves money is `@gloamtrade/sdk/stellar` (src/stellar.ts).
 *
 * Gloam runs on Stellar through its own vault, a Soroban contract that checks hash-based proofs
 * (github.com/gloamlabs/gloam-stellar). Kann Audits reviewed the EVM vault contracts; the Stellar
 * vault and its verifiers have had no outside review.
 */

export type StellarNetworkKey = "mainnet" | "testnet";

/** Where Gloam's Stellar routes live: `${base}/api/stellar/{relay,rpc,history-ids}`. */
export const GLOAM_STELLAR_BASE_URL = "https://www.gloam.trade";

/**
 * Ids for Stellar where Gloam lists networks by a number (the spending limits of @gloamtrade/mcp,
 * networkName). Stellar names its networks by a passphrase, not a number, so these are Gloam's
 * own: "XLM" in ASCII (0x584c4d), and "XLMT" (0x584c4d54) for testnet. Never sent to any chain.
 */
export const STELLAR_LIST_IDS = { mainnet: 0x584c4d, testnet: 0x584c4d54 } as const;

export interface StellarAsset {
  readonly symbol: "USDC" | "XLM";
  /** The asset's contract on Stellar (C...). */
  readonly address: string;
  /** The account that issues it, or null for XLM itself. */
  readonly issuer: string | null;
  readonly decimals: 7;
  readonly stable: boolean;
}

/** What Gloam's vault lists on each network. Mainnet lists Circle's USDC only. */
export const STELLAR_ASSETS: Readonly<Record<StellarNetworkKey, readonly StellarAsset[]>> = {
  mainnet: [{ symbol: "USDC", address: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75", issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN", decimals: 7, stable: true }],
  testnet: [
    { symbol: "USDC", address: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5", decimals: 7, stable: true },
    { symbol: "XLM", address: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC", issuer: null, decimals: 7, stable: false },
  ],
};

/** The most people one Stellar payroll transaction pays. */
export const STELLAR_TEAM_MAX = 25;

export const STELLAR_PRIVACY = {
  hidden: [
    "a private payment: who paid, who was paid and the amount",
    "a payroll: who paid, who was paid and every amount",
    "the private balance",
    "a cash out: which private account it came from",
  ],
  visible: [
    "adding money: the public Stellar wallet it came from and the amount",
    "a cash out: the destination and the amount",
    "a payroll: about how many people it paid (rounded up to the next 5, at most 25)",
    "that a payment happened and when, with Gloam's relay as its sender and fee payer",
  ],
  accept:
    "A payment someone sent you can be taken back by its payer until you accept it. Accepting moves it into a note only your account can spend. Only accepted money can be paid on or cashed out.",
  issuer: "USDC on Stellar is issued by Circle, which can freeze any account's USDC, the vault's included.",
  review: "The Stellar vault and its proof verifiers have had no outside review.",
  mainWallet:
    "Your private account comes from a Gloam key (a wallet's signature over a fixed text, or a Gloam wallet's passkey or backup code). Gloam's relay sends its transactions, so no public account of yours appears in them.",
} as const;

/** One plain line for people and agents. */
export const STELLAR_PRIVACY_NOTE =
  "On Stellar a private payment hides who paid, who was paid and the amount. Adding money shows the public wallet and the amount; a cash out shows the destination and the amount. A payment can be taken back by its payer until the payee accepts it. The Stellar vault has had no outside review.";

export const STELLAR_FEES = {
  pay: "Free. Gloam's relay pays the network fee.",
  cashOut: "The vault keeps up to 1% of a cash out: read it live (stellarCashOutFee). Planned at 0.5% on mainnet, 0 on testnet.",
} as const;

export interface StellarNetworkInfo {
  readonly key: "stellar-mainnet" | "stellar-testnet";
  readonly name: string;
  readonly network: StellarNetworkKey;
  /** See STELLAR_LIST_IDS. */
  readonly listId: number;
  readonly assets: readonly StellarAsset[];
  readonly privacy: string;
  readonly explorer: string;
  readonly status: string;
}

export function stellarNetworkInfo(network: StellarNetworkKey = "mainnet"): StellarNetworkInfo {
  return {
    key: `stellar-${network}`,
    name: network === "mainnet" ? "Stellar" : "Stellar testnet",
    network,
    listId: STELLAR_LIST_IDS[network],
    assets: STELLAR_ASSETS[network],
    privacy: STELLAR_PRIVACY_NOTE,
    explorer: network === "mainnet" ? "https://stellar.expert/explorer/public" : "https://stellar.expert/explorer/testnet",
    status: network === "mainnet" ? "Not open yet: there is no mainnet vault (the client throws StellarOffError)." : "Testnet: test money only, where Gloam's testnet relay is on.",
  };
}

/** A Stellar transaction on an explorer. */
export const stellarExplorerTx = (hash: string, network: StellarNetworkKey = "mainnet"): string => `${stellarNetworkInfo(network).explorer}/tx/${encodeURIComponent(hash)}`;

/** The listed asset named by symbol or contract address, or null. */
export function stellarAsset(symbolOrAddress: string, network: StellarNetworkKey = "mainnet"): StellarAsset | null {
  const k = symbolOrAddress.trim().toUpperCase();
  return STELLAR_ASSETS[network].find((a) => a.symbol === k || a.address === k) ?? null;
}

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** A public Stellar account (G...) or contract (C...): 32 bytes, a version byte and a CRC16 check. */
function strkey(v: string, version: number): boolean {
  if (!/^[A-Z2-7]{56}$/.test(v)) return false;
  const bytes: number[] = [];
  for (let i = 0, bits = 0, acc = 0; i < v.length; i++) {
    acc = (acc << 5) | B32.indexOf(v[i]!);
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 255); acc &= (1 << bits) - 1; }
  }
  let crc = 0;
  for (const b of bytes.slice(0, 33)) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return bytes[0] === version && bytes[33] === (crc & 255) && bytes[34] === crc >> 8;
}
/** Whether `v` is a public Stellar account address (G...). */
export const isStellarAddress = (v: unknown): v is string => typeof v === "string" && strkey(v, 6 << 3);
/** Whether `v` is a Stellar contract address (C...). */
export const isStellarContract = (v: unknown): v is string => typeof v === "string" && strkey(v, 2 << 3);
/** Whether `v` reads as a Gloam private address on Stellar (gs1. on mainnet, gst1. on testnet). The client checks it whole. */
export const looksLikeStellarPrivateAddress = (v: unknown): v is string => typeof v === "string" && /^gst?1\.[A-Za-z0-9_-]{1000,2400}\.[0-9a-f]{12}$/.test(v.trim());
