/**
 * Stellar in the site's own words: the docs, the landing page, llms.txt, Glim and the hosted MCP
 * server. Only once its mainnet is on (stellarPrivate/deployment: a pinned vault and
 * NEXT_PUBLIC_STELLAR_ENABLED), never for a build that lists its testnet.
 */
import { joinNames, liveEvmMainnets, liveMainnetNames } from "./mainnet";
import { SOLANA_RINGS_ENABLED } from "./solanaRings/config";
import { STARKNET_ENABLED } from "./starknetPrivacy/config";
import { MAIN_VAULT, STELLAR_APP } from "./stellarPrivate/deployment";
import { stellarCctp } from "./stellarPrivate/cctp";

export const STELLAR_LIVE = STELLAR_APP === "mainnet";
/** The vault those words name, or null while Stellar is off. */
export const STELLAR_VAULT = STELLAR_LIVE ? MAIN_VAULT : null;
export const STELLAR_EXIT_FACTORY = STELLAR_LIVE ? stellarCctp("mainnet").exitFactory : null;
/** Every mainnet with a Gloam vault on it, as words: the EVM ones, then Stellar once it is on. */
export const vaultNetworkNames = (): string =>
  STELLAR_LIVE ? joinNames([...liveEvmMainnets(), "Stellar"]) : liveMainnetNames();
/** Every network Gloam is live on, as words: the vaults' ones, then Solana and Starknet once each is on. */
export const everyNetworkName = (): string =>
  joinNames([
    ...(liveEvmMainnets().length ? liveEvmMainnets() : ["Robinhood Chain", "Tempo"]),
    ...(SOLANA_RINGS_ENABLED ? ["Solana"] : []),
    ...(STARKNET_ENABLED ? ["Starknet"] : []),
    ...(STELLAR_LIVE ? ["Stellar"] : []),
  ]);
/** The first releases that open a mainnet account: the ones published with the vault in them. */
export const STELLAR_SDK_FROM = "0.19.0";
export const STELLAR_MCP_FROM = "0.20.0";
