"use client";

/**
 * A Gloam wallet's backup-code secret for Starknet (lib/ownerCodes): the
 * private account there comes from it (lib/starknetPrivacy/account
 * seedFromGloamRoot). The plain logic is checked by scripts/selftest-starknet-core.mts.
 */
import { ownerCodes, parseOwnerCodes } from "../ownerCodes";

export const STARKNET_CODES_KEY = "gloam.starknet-codes.v1";

/** The kept secrets in `value`, with anything malformed left out. */
export const parseStarknetCodes = parseOwnerCodes;

const codes = ownerCodes(STARKNET_CODES_KEY, "gloam.starknet-codes.unreadable.v1");

/** The backup-code secret kept here for `owner` (a Gloam wallet's address, lower case), or null. */
export const keptStarknetCode = codes.kept;
/** The backup-code secret that opens `owner`'s private account on Starknet now. */
export const starknetCodeRootFor = codes.rootFor;
/** What a passkey's recovery backup carries, and taking it in on another device (lib/recovery). */
export const starknetCodesForBackup = codes.forBackup;
export const restoreStarknetCodes = codes.restore;
