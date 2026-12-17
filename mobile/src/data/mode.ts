import { TURNKEY_LIVE } from '@/auth/config';

/** Real sign-in can read a wallet backup. Payment and deposit flows stay disabled. */
export const MONEY_LIVE = false;

/** Keep demo addresses, phrases and wallet imports out of signed-in builds. */
export const PREVIEW_MONEY = TURNKEY_LIVE && !MONEY_LIVE;
