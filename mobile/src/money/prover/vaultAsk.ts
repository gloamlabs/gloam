/**
 * The money engine's questions about one note of a vault (is it spent, does the
 * vault hold it), passed from the proving page to the app, which answers them
 * from its own copy of the vault (../vaultState) instead of the page asking a node.
 */
export type VaultQuestion = { chainId: number; pool: string; view: string; word: string; rpc: string[]; at?: string };

type Answer = (q: VaultQuestion) => Promise<boolean>;
let answer: Answer | null = null;

export function answerVaultAsks(fn: Answer) {
  answer = fn;
}

export async function askVault(q: VaultQuestion): Promise<boolean> {
  if (!answer) throw new Error('Could not read the vault. Try again.');
  return answer(q);
}
