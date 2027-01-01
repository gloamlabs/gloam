/** What a run that paid its own gas may spend at the relay (lib/relay/payrollGas). */

/** How long a pass is good for, and the window its spend is counted in. */
export const GAS_PASS_SEC = 7 * 86_400;

/** What a real pass lets its run spend: counted under `owner`, in the one window `at` falls in. */
export type PassBudget = { owner: string; at: number; gwei: number };
