import { createNativeKeyStore } from './vault/keyStore.native';

/** The joined wallet's backup keys (./walletKeys), per account, on this device only. */
export const walletKeyStore = (owner: string) => createNativeKeyStore('gloam.wallet.keys.v1:' + owner.toLowerCase());
/** An "Add this phone" request waiting for the browser (./addPhone). Outlives a switch to the browser. */
export const pendingAddStore = (owner: string) => createNativeKeyStore('gloam.add-phone.pending.v1:' + owner.toLowerCase());
/** Backup codes typed on this phone for Solana and Starknet private accounts (money/chains/codes), per account. */
export const chainCodeStore = (owner: string) => createNativeKeyStore('gloam.chain-codes.v1:' + owner.toLowerCase());
/** Solana and Starknet private account seeds gloam.trade sent with Add this phone (money/chains/codes keptSeeds), per account. */
export const chainSeedStore = (owner: string) => createNativeKeyStore('gloam.chain-seeds.v1:' + owner.toLowerCase());
/** Wallet addresses saved with a name (money/payees), per account. */
export const savedPayeeStore = (owner: string) => createNativeKeyStore('gloam.saved-addresses.v1:' + owner.toLowerCase());
/** People saved to pay again, and marks of the Gloam addresses paid (money/peopleStore), per account. */
export const peopleStore = (owner: string) => createNativeKeyStore('gloam.people.v2:' + owner.toLowerCase());
/** What the balance came to when it was last read whole (money/lastBalance), per account. */
export const lastBalanceStore = (owner: string) => createNativeKeyStore('gloam.last-balance.v1:' + owner.toLowerCase());
/** The key that seals the team list and paydays kept on this phone (money/payrollBook), per account. */
export const payrollKeyStore = (owner: string) => createNativeKeyStore('gloam.payroll-key.v1:' + owner.toLowerCase());
