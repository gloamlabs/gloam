/**
 * What each action shows on the public chain, and what it hides. The words follow
 * gloam.trade/docs/privacy-model and the SDK's notes for Solana, Starknet and Stellar; the
 * line under Review says the same for the one payment on screen. Never claim more
 * here than those do (scripts/selftest-what-shows).
 */
export type Shows = { action: string; public?: string; hidden?: string };
export type Where = 'vaults' | 'solana' | 'starknet' | 'stellar';

export const WHAT_SHOWS: Record<Where, { label: string; rows: Shows[]; note: string }> = {
  vaults: {
    label: 'Gloam vaults',
    rows: [
      { action: 'Add money', public: 'Your wallet and the amount', hidden: 'Where it goes next' },
      { action: 'Send', hidden: 'Who paid, who was paid, how much' },
      { action: 'Claim link', hidden: 'Who made it, who claims it, how much' },
      { action: 'Swap', public: 'Both coins and both amounts', hidden: 'Who swapped' },
      { action: 'Cash out', public: 'The address and the amount', hidden: 'Which deposit it came from' },
    ],
    note: 'Cashing out the same amount you added, or soon after, makes the two easy to match. The vaults are new, so the crowd to hide in is still small.',
  },
  solana: {
    label: 'Solana',
    rows: [
      { action: 'Add money', public: 'Your private account, the amount and the wallet it came from' },
      { action: 'Send', public: 'Your private account and theirs', hidden: 'The coin and the amount' },
      { action: 'Claim link', public: 'Every private account it passes through', hidden: 'The coin and the amount' },
      { action: 'Cash out', public: 'Your private account, the address and the amount' },
    ],
    note: 'On Solana people can see which accounts pay each other, but not how much.',
  },
  starknet: {
    label: 'Starknet',
    rows: [
      { action: 'Add money', public: 'Your private account, the amount and the wallet it came from' },
      { action: 'Send', public: 'Their private account, the first time you pay them', hidden: 'Who paid and how much' },
      { action: 'Claim link', public: 'The link’s one-time account, and theirs when they claim', hidden: 'Who made it and how much' },
      { action: 'Cash out', public: 'The address and the amount', hidden: 'Which private account it came from' },
    ],
    note: 'Starknet’s pool has an auditor key that can read what an account does, and so can the service that makes the proofs. Neither can spend.',
  },
  stellar: {
    label: 'Stellar',
    rows: [
      { action: 'Add money', public: 'Your wallet and the amount', hidden: 'Where it goes next' },
      { action: 'Send', public: 'That a payment was made', hidden: 'Who paid, who was paid, how much' },
      { action: 'Cash out', public: 'The address and the amount', hidden: 'Which private account it came from' },
    ],
    note: 'Whoever pays you can take it back until you accept it. The vault is new, so the crowd to hide in is still small.',
  },
};
