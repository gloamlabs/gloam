import type { KeyStore } from '@/money/vault/keyStore';
// Never offer native pairing to Expo's web preview.
export function phoneStore(_owner: string): KeyStore {
  return {
    get: async () => null,
    set: async () => {
      throw Error('Native app required');
    },
    clear: async () => {},
  };
}
export const pendingStore = phoneStore;
