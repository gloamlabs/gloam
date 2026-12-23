/**
 * ENS name normalization (ENSIP-15, viem's `normalize`), loaded only when a name
 * is typed or looked up. Its tables are about 25 kB gzipped, and every app page
 * reached them through the Pay box's recipient check (lib/payRecipient), so they
 * stay out of the pages' own scripts until someone types something shaped like a name.
 */
type Normalize = (name: string) => string;

let normalize: Normalize | null = null;
let loading: Promise<Normalize> | null = null;
const listeners = new Set<() => void>();

/** Loads the normalizer once; a failed download can be tried again. */
export function loadEnsNormalize(): Promise<Normalize> {
  if (!loading) {
    const p = import("viem/ens").then((m) => {
      normalize = m.normalize;
      listeners.forEach((fn) => fn());
      return m.normalize;
    });
    loading = p;
    p.catch(() => {
      if (loading === p) loading = null;
    });
  }
  return loading;
}

/** The normalizer once it has loaded, else null (and nothing starts loading). */
export function ensNormalizeLoaded(): Normalize | null {
  return normalize;
}

/** Called once, when the normalizer has loaded. */
export function onEnsNormalizeLoaded(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
