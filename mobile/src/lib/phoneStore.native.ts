import { createNativeKeyStore } from '@/money/vault/keyStore.native';
export const phoneStore = (owner: string) => createNativeKeyStore('gloam.paired.v1:' + owner.toLowerCase());
export const pendingStore = (owner: string) => createNativeKeyStore('gloam.pairing.pending.v1:' + owner.toLowerCase());
