/**
 * USDC between Stellar and other networks, over Circle's CCTP V2: Circle's
 * contracts on Stellar, the networks each way, and what it costs. The rules
 * every chain shares are in lib/cctp. Loads no chain's library, so a page can
 * show a price before the Stellar SDK is there.
 *
 * Out (cctpOut). The vault's proof fixes only the address a cash out pays, so
 * a cash out to another network pays an "exit": a contract address that can do
 * one thing, burn its USDC to one recipient on one network, with one most fee.
 * Those terms are what the address is made of (gloam-stellar
 * contracts/gloam-exit-factory), so whoever sends it on, the money can go
 * nowhere else. Circle mints it on the other network and delivers it there,
 * for a fee out of the amount.
 *
 * In (cctpIn). The person's wallet burns USDC on its network to Circle's
 * forwarder on Stellar, naming their public Stellar wallet. Gloam's relay
 * hands Circle's signed message to the forwarder, the USDC lands in that
 * wallet, and the normal Add takes it from there.
 *
 * What is public: the amount and the address on the other network, both ways.
 * Out, not which private account it came from.
 */
import { CCTP_SOURCES, CCTP_TESTNETS, burnMaxFee, type CctpSource, type ForwardFee } from "../cctp";
import type { StellarNetwork } from "../stellarNet";

export const CCTP_STELLAR_DOMAIN = 27;

/** Stellar's USDC has 7 decimals, Circle's messages 6: 10 of Stellar's units are 1 of Circle's. */
export const UNIT = 10n;

export type StellarCctp = {
  network: StellarNetwork;
  /** Circle's attestation service. */
  iris: string;
  /** Circle's TokenMessengerMinter: what an exit burns through, and the recipient of a message to Stellar. */
  messenger: string;
  messengerBytes: string;
  /** Circle's CctpForwarder: it mints to itself and passes the USDC on to the address in the message. */
  forwarder: string;
  forwarderBytes: string;
  usdc: string;
  /** The networks USDC goes to and comes from. */
  chains: readonly CctpSource[];
  /**
   * Gloam's exit factory (gloam-stellar experiments/exit; on mainnet put here
   * with the vault by scripts/pin-stellar-vault.mts). Null: cashing out to
   * another network is off and nothing shows it.
   */
  exitFactory: string | null;
};

/** Circle's Stellar contracts page, read 2026-12-23, and checked against the contracts themselves. */
const NETS: Record<StellarNetwork, StellarCctp> = {
  testnet: {
    network: "testnet",
    iris: "https://iris-api-sandbox.circle.com",
    messenger: "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
    messengerBytes: "0xda6f9ee0786c812344d82817ef19b648b4af120f8bd10bf658e6b99eacff24b8",
    forwarder: "CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ",
    forwarderBytes: "0x3de86ac50b47eaf2840fe23e48179551660fd1072fba6f445d4a6bd7af4ab93e",
    usdc: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    chains: CCTP_TESTNETS,
    exitFactory: "CCGRLPU6JECATQFINSIZZVKLXA672HYCGDQUWD2ET5H46EAZSYVLCZXN",
  },
  mainnet: {
    network: "mainnet",
    iris: "https://iris-api.circle.com",
    messenger: "CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL",
    messengerBytes: "0x09a3773ffd1ff361f8315d629adf17d3e4730fd00a6900715431ed4b142aded2",
    forwarder: "CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T",
    forwarderBytes: "0x72bd20ff2f8281801bb05b7c29179026933256fabafeb13e94efd8ddbcfcf291",
    usdc: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
    chains: CCTP_SOURCES,
    exitFactory: null,
  },
};

export const stellarCctp = (network: StellarNetwork): StellarCctp => NETS[network];

export const chainByDomain = (cctp: Pick<StellarCctp, "chains">, domain: number): CctpSource | null => cctp.chains.find((c) => c.domain === domain) ?? null;
export const chainById = (cctp: Pick<StellarCctp, "chains">, chainId: number): CctpSource | null => cctp.chains.find((c) => c.chainId === chainId) ?? null;

// ------------------------------------------------------------------ out: what it costs

/**
 * The most Circle may take is a term of the exit, so it is rounded up to 0.001
 * USDC: few enough steps that an account restored with nothing but its keys can
 * try them all (cctpOut findExit).
 */
export const FEE_STEP = 10_000n;
/** The most any exit lets Circle take: 10 USDC. Ethereum was quoted under 1 on 2026-12-23. */
export const MAX_EXIT_FEE = 100_000_000n;

/**
 * Circle's high estimate and a tenth more. The fee is fixed when the cash out is
 * proved and must still pay for delivery when it lands, up to a minute later: at
 * the high estimate alone, a quarter to a half of cash outs to Polygon and OP
 * Mainnet would have been turned back in a sample on 2026-12-23. At a tenth more, none.
 */
const ROOM = 110n;

/**
 * The most Circle may take on the way out, in Stellar's units. From Stellar its
 * own fee is 0 and there is no fast transfer, so this is its delivery fee. With
 * delivery Circle takes all of it, so it is the price.
 */
export function exitMaxFee(forward: ForwardFee): bigint | null {
  const fee = ((forward.high * UNIT * ROOM + 100n * FEE_STEP - 1n) / (100n * FEE_STEP)) * FEE_STEP;
  return fee > 0n && fee <= MAX_EXIT_FEE ? fee : null;
}

/** Whether `maxFee` still pays for delivery at Circle's price now, and isn't far over it: Circle keeps all of it. */
export function maxFeeStands(maxFee: bigint, forward: ForwardFee): boolean {
  const now = exitMaxFee(forward);
  return now !== null && maxFee % FEE_STEP === 0n && maxFee >= forward.med * UNIT && maxFee <= now * 3n;
}

/** What the vault keeps of a cash out (flow.ts cashOutFee; it rounds down). */
const vaultFee = (amount: bigint, bps: number) => (amount * BigInt(bps)) / 10_000n;

export type OutCosts = {
  /** What leaves the private balance: the amount asked for, or up to 0.000002 less so nothing is stranded in the 7th decimal. */
  gross: bigint;
  vaultFee: bigint;
  /** What the exit gets and burns: a whole number of Circle's units. */
  net: bigint;
  maxFee: bigint;
  /** What the recipient gets. */
  arrives: bigint;
};

/** The numbers of a cash out of `value` (Stellar's units), or null when it is no more than Circle's fee. */
export function outCosts(value: bigint, feeBps: number, forward: ForwardFee): OutCosts | null {
  const maxFee = exitMaxFee(forward);
  if (maxFee === null || value <= 0n) return null;
  // One unit less takes 0 or 1 off what is left after the fee, so a whole number is never far.
  for (let gross = value; gross > 0n && value - gross <= 2n * UNIT; gross--) {
    const fee = vaultFee(gross, feeBps);
    const net = gross - fee;
    if (net % UNIT === 0n) return net > maxFee ? { gross, vaultFee: fee, net, maxFee, arrives: net - maxFee } : null;
  }
  return null;
}

// ------------------------------------------------------------------ in: what it costs

/** The least a bring-in may be, in Circle's units: a dollar. */
export const MIN_BRING_IN = 1_000_000n;

/** What lands in the Stellar wallet of `amount` (Circle's units) burned on `source`, at the least, in Stellar's units. */
export function bringInLands(source: Pick<CctpSource, "fast">, amount: bigint, bps: number): bigint {
  return (amount - burnMaxFee(amount, bps, source.fast)) * UNIT;
}

// ------------------------------------------------------------------ what the pages ask first

type Fee = { low: string; med: string; high: string };
/** GET /api/stellar/cctp. */
export type StellarCctpInfo = {
  on: boolean;
  /** Where money can come from. `fastBps`: Circle's fee in basis points (0: none; null: it didn't answer). */
  sources: { domain: number; chainId: number; fastBps: number | null }[];
  /** Where a cash out can go: empty while there is no exit factory. `forwardSetup`: to Solana, when Circle opens the USDC account too. */
  destinations: { domain: number; chainId: number; forward: Fee | null; forwardSetup?: Fee | null }[];
};
export const CCTP_INFO_OFF: StellarCctpInfo = { on: false, sources: [], destinations: [] };

/** Circle's delivery fee to `domain` as `info` has it. `setup`: to a Solana wallet with no USDC account yet. */
export function forwardFeeOf(info: Pick<StellarCctpInfo, "destinations">, domain: number, setup = false): ForwardFee | null {
  const d = info.destinations.find((x) => x.domain === domain);
  const f = setup ? d?.forwardSetup : d?.forward;
  return f ? { low: BigInt(f.low), med: BigInt(f.med), high: BigInt(f.high) } : null;
}

export const CCTP_PATHS = {
  info: "/api/stellar/cctp",
  message: "/api/stellar/cctp/message",
  receive: "/api/stellar/cctp/receive",
  out: "/api/stellar/cctp/cash-out",
  send: "/api/stellar/cctp/send",
  solana: "/api/stellar/cctp/solana",
  solanaRecipient: "/api/stellar/cctp/solana-recipient",
} as const;
