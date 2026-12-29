// Copied from app/src/lib/stellarNet.ts by scripts/vendor-stellar.mjs. Edit it there.
// The two Stellar networks the vault code runs on. Every vault names its network
// (stellarPrivate/deployment.ts), and everything that signs, reads or shows a link
// takes the network from the vault it is working on, never from a request or a code.
import { Networks } from "@stellar/stellar-sdk/base";

export type StellarNetwork = "testnet" | "mainnet";

export type StellarNet = {
  network: StellarNetwork;
  /** How a message names it. */
  label: string;
  passphrase: string;
  rpc: string;
  horizon: string;
  /** Testnet's faucet. Mainnet has none: an account there is opened by whoever funds it. */
  friendbot: string | null;
  usdcIssuer: string;
  explorer: string;
  /** Receive codes and backups start with these, so one network's never reads as the other's. */
  receivePrefix: string;
  backupPrefix: string;
  /** The most one deposit and one payment may be, in the asset's units. On mainnet that is the
   *  largest amount the app can be typed (12 digits), so no limit at all. A vault may set its own,
   *  read before a deposit (flow.ts depositLimit). */
  maxDeposit: bigint;
  maxSend: bigint;
  /** The most a transaction may cost, in stroops, before it is refused unsigned. */
  maxFee: { payroll: bigint; settle: bigint; move: bigint; stage: bigint };
};

export const STELLAR_NETS: Record<StellarNetwork, StellarNet> = {
  testnet: {
    network: "testnet",
    label: "Stellar testnet",
    passphrase: Networks.TESTNET,
    rpc: "https://soroban-testnet.stellar.org",
    horizon: "https://horizon-testnet.stellar.org",
    friendbot: "https://friendbot.stellar.org",
    usdcIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    explorer: "https://stellar.expert/explorer/testnet",
    receivePrefix: "gst1.",
    backupPrefix: "gst-key1.",
    maxDeposit: 100_000_000n,
    maxSend: 1_000_000_000n,
    // The vault keeps every new entry 120 days (the mainnet minimum), so a send pays about
    // 3.3 test XLM of rent at testnet's rate on 20 December 2026, a shield or cash out about 0.6. A payroll of 25 paid 11.2 on
    // 23 December.
    maxFee: { payroll: 250_000_000n, settle: 60_000_000n, move: 15_000_000n, stage: 2_500_000n },
  },
  mainnet: {
    network: "mainnet",
    label: "Stellar",
    passphrase: Networks.PUBLIC,
    rpc: "https://mainnet.sorobanrpc.com",
    horizon: "https://horizon.stellar.org",
    friendbot: null,
    usdcIssuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    explorer: "https://stellar.expert/explorer/public",
    receivePrefix: "gs1.",
    backupPrefix: "gs-key1.",
    maxDeposit: 9_999_999_999_999_999_999n,
    maxSend: 9_999_999_999_999_999_999n,
    // On 20 December 2026 a private send cost about 0.5 XLM on mainnet and a deposit or a cash
    // out about 0.1. Rent rises steeply once the network's state passes its target, so there is
    // room for about four times that, and past it nothing is signed. A payroll of 25 is about
    // 7.3 at the same rent; past twice that the app pays one by one.
    maxFee: { payroll: 150_000_000n, settle: 20_000_000n, move: 5_000_000n, stage: 1_500_000n },
  },
};

export const stellarNet = (network: StellarNetwork): StellarNet => STELLAR_NETS[network];

/** A transaction's page on the explorer. */
export const stellarTx = (network: StellarNetwork, hash: string) => STELLAR_NETS[network].explorer + "/tx/" + hash;

let site: string | undefined;
/** Say where Gloam's own routes are. Only the SDK does, which runs outside a page. */
export function setStellarSite(origin: string): void { site = origin; }
/** Gloam's own site: the page's, or the one the SDK was given. Undefined where there is neither. */
export function stellarSite(): string | undefined {
  const origin = site ?? (globalThis as { location?: { origin?: string } }).location?.origin;
  return origin && /^https?:/.test(origin) ? origin : undefined;
}

/**
 * The node this code reads: on mainnet Gloam's own route (api/stellar/rpc), so the provider sees
 * Gloam and not the person, and its address stays on the server; else the network's.
 */
export function stellarRpc(network: StellarNetwork): { url: string; allowHttp: boolean } {
  const origin = network === "mainnet" ? stellarSite() : undefined;
  return origin
    ? { url: origin + "/api/stellar/rpc", allowHttp: origin.startsWith("http:") }
    : { url: STELLAR_NETS[network].rpc, allowHttp: false };
}
