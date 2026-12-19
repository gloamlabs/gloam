import { createNativeKeyStore } from './vault/keyStore.native';

/** The joined wallet's backup keys (./walletKeys), per account, on this device only. */
export const walletKeyStore = (owner: string) => createNativeKeyStore('gloam.wallet.keys.v1:' + owner.toLowerCase());
/** An "Add this phone" request waiting for the browser (./addPhone). Outlives a switch to the browser. */
export const pendingAddStore = (owner: string) => createNativeKeyStore('gloam.add-phone.pending.v1:' + owner.toLowerCase());
