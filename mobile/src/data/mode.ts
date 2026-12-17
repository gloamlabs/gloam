import { TURNKEY_LIVE } from '@/auth/config';

import { MONEY_LIVE } from './flags';

export { MONEY_LIVE, MONEY_SEND_LIVE } from './flags';

/** Keep demo addresses, phrases and wallet imports out of signed-in builds. */
export const PREVIEW_MONEY = TURNKEY_LIVE && !MONEY_LIVE;
