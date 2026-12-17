/**
 * The notes key in the phone's secure storage: the iOS Keychain or the Android
 * Keystore. iOS uses WHEN_UNLOCKED_THIS_DEVICE_ONLY, without iCloud sync.
 * That accessibility option is iOS-only; Android lock/biometric policy is
 * separate and must not be inferred from it.
 */
import { fromB64, toB64 } from './seal';
import type { KeyStore } from './keyStore';

const SERVICE = 'gloam.phone-notes.key.v1';

type Keychain = typeof import('react-native-keychain');

function chain(): Keychain {
  // Loaded on first use: Expo Go has no keychain module, and real money needs a real build anyway.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('react-native-keychain') as Keychain;
}

/** Separate services let development checks exercise this adapter without
 * reading, replacing or clearing the production notes key. */
export function createNativeKeyStore(service: string): KeyStore {
  if (!service) throw new Error('A secure storage service is required');
  return {
    get: async () => {
      const got = await chain().getGenericPassword({ service });
      return got ? fromB64(got.password) : null;
    },
    set: async (k) => {
      const kc = chain();
      const ok = await kc.setGenericPassword('gloam', toB64(k), { service, accessible: kc.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
      if (!ok) throw new Error("Couldn't save the notes key on this phone");
    },
    clear: async () => {
      await chain().resetGenericPassword({ service });
    },
  };
}

export const keyStore = createNativeKeyStore(SERVICE);
