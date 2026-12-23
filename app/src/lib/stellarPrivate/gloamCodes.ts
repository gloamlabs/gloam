"use client";

/**
 * A Gloam wallet's backup-code secret for Stellar (lib/ownerCodes): the private
 * account there comes from it (./account seedFromGloamRoot, with Stellar's own
 * salt). Someone who already saved a code for Starknet opens Stellar with that
 * one, so there is no second code to keep.
 */
import { ownerCodes } from "../ownerCodes";
import { STARKNET_ENABLED } from "../starknetPrivacy/config";
import { keptStarknetCode } from "../starknetPrivacy/gloamCodes";

export const STELLAR_CODES = ownerCodes("gloam.stellar-codes.v1", "gloam.stellar-codes.unreadable.v1", STARKNET_ENABLED ? keptStarknetCode : undefined);
