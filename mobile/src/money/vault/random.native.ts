import { TurboModuleRegistry, type TurboModule } from 'react-native';

/** Installed react-native-get-random-values 2.1 native interface: SecRandomCopyBytes
 * on iOS, SecureRandom on Android. Call it directly so neither auth initialization
 * nor the package's remote-debugger Math.random fallback can affect money keys/IVs. */
interface NativeRandom extends TurboModule {
  getRandomBase64(byteLength: number): string;
}
export function randomBytes(n: number): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0 || n > 65_536) throw new Error('Invalid secure random byte count');
  const native = TurboModuleRegistry.getEnforcing<NativeRandom>('RNGetRandomValues');
  const raw = atob(native.getRandomBase64(n));
  if (raw.length !== n) throw new Error('The native secure random source returned the wrong length');
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
