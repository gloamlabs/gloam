/**
 * The real-money switches, on their own with no app imports, so the money
 * layer's selftests can read them in Node.
 */

/**
 * Real balances, history, receiving and (checked, not sent) moves, instead of
 * the sample. A configured native wallet reads real data by default. This
 * never authorizes a write, even when the build has authentication IDs.
 */
const walletConfigured = Boolean(process.env.EXPO_PUBLIC_TURNKEY_ORGANIZATION_ID?.trim() && process.env.EXPO_PUBLIC_TURNKEY_AUTH_PROXY_CONFIG_ID?.trim());
export const MONEY_LIVE = process.env.EXPO_PUBLIC_MONEY_LIVE === '1' || (walletConfigured && process.env.EXPO_PUBLIC_MONEY_LIVE !== '0');

/**
 * With real money on, whether the app may send anything that moves money or
 * writes the backup: a deposit, a payment, a cash out. Off, every step is
 * built and checked against the network (proofs made, calls simulated) and
 * stops before it would send. On in the store build (eas.json, production
 * profile) and in updates to its channel (scripts/publish-update.sh):
 * EXPO_PUBLIC_MONEY_SEND_LIVE=1, and only together with MONEY_LIVE.
 */
export const MONEY_SEND_LIVE = process.env.EXPO_PUBLIC_MONEY_LIVE === '1' && process.env.EXPO_PUBLIC_MONEY_SEND_LIVE === '1';

/**
 * The tools Duke keeps on the web for now (12-01: the phone does the basic
 * privacy functions only): proofs of funds. Swaps came to the phone on 12-28. Built and tested
 * here, shown only in a build made with EXPO_PUBLIC_WEB_TOOLS=1.
 */
export const WEB_TOOLS = process.env.EXPO_PUBLIC_WEB_TOOLS === '1';

/**
 * Add > From another chain takes stablecoins only (12-03, Duke). Bringing in
 * BTC, SOL or ETH turns one asset into another inside the app, which Apple
 * reads as an exchange (guideline 3.1.5(iii)); dollars in, dollars out is a
 * transfer. A chain with no stablecoin (Bitcoin) drops out of the list.
 * EXPO_PUBLIC_ANY_COIN_IN=1 brings every coin back, for a test build.
 */
export const STABLES_ONLY = process.env.EXPO_PUBLIC_ANY_COIN_IN !== '1';

/**
 * New private swaps, through the post-quantum swap routers: the web's switch
 * (NEXT_PUBLIC_PQ_SWAPS, app lib/vaultSwap pqSwapsOn), the same rule here.
 * EXPO_PUBLIC_PQ_SWAPS set to 1, true, on or yes turns it on; off by default.
 * Refunds of earlier swaps finish either way.
 */
export const PQ_SWAPS = ['1', 'true', 'on', 'yes'].includes((process.env.EXPO_PUBLIC_PQ_SWAPS ?? '').trim().toLowerCase());

/**
 * A private send can draw on several balances of the same coin (up to five),
 * as on the web: 10 + 10 + 10 pays 25. Each part is its own private payment,
 * kept in a journal on the phone so an interrupted one can be finished
 * (money/paymentRuns). EXPO_PUBLIC_MULTI_SEND=0 turns it off for a build.
 */
export const MULTI_SEND = process.env.EXPO_PUBLIC_MULTI_SEND !== '0';
