import type { KeyStore } from './vault/keyStore';

// Expo's web preview never holds a wallet: nothing is kept, and adding a phone is native only.
const none: KeyStore = {
  get: async () => null,
  set: async () => {
    throw Error('Native app required');
  },
  clear: async () => {},
};
export const walletKeyStore = (_owner: string): KeyStore => none;
export const pendingAddStore = (_owner: string): KeyStore => none;
export const chainCodeStore = (_owner: string): KeyStore => none;
export const chainSeedStore = (_owner: string): KeyStore => none;
export const savedPayeeStore = (_owner: string): KeyStore => none;
export const peopleStore = (_owner: string): KeyStore => none;
export const lastBalanceStore = (_owner: string): KeyStore => none;
export const payrollKeyStore = (_owner: string): KeyStore => none;
