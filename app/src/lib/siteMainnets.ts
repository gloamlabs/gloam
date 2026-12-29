import { joinNames, liveEvmMainnets, mainnetsInWords } from "./mainnet";
import { SOLANA_RINGS_ENABLED, SOLANA_RINGS_NETWORK } from "./solanaRings/config";
import { STARKNET_ENABLED, STARKNET_NETWORK } from "./starknetPrivacy/config";
import { STELLAR_LIVE } from "./stellarLive";

// Product coverage is broader than the EVM vaults read by /stats.
// Enabling a test deployment must never increase a public mainnet count.
export const PRIVACY_POOL_MAINNETS = [
  ...(SOLANA_RINGS_ENABLED && SOLANA_RINGS_NETWORK === "mainnet" ? ["Solana"] : []),
  ...(STARKNET_ENABLED && STARKNET_NETWORK === "mainnet" ? ["Starknet"] : []),
];

const networks = [...liveEvmMainnets(), ...PRIVACY_POOL_MAINNETS, ...(STELLAR_LIVE ? ["Stellar"] : [])];
export const SITE_MAINNET_NAMES = joinNames(networks);
export const SITE_MAINNET_COUNT = mainnetsInWords(networks.length);
