import { useSyncExternalStore } from "react";
import type { StellarAccess } from "./stellarAccess";

let session: StellarAccess | null = null;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function setStellarSession(next: StellarAccess | null) {
  session = next;
  listeners.forEach(listener => listener());
}
export function useStellarSession() {
  return useSyncExternalStore(subscribe, () => session, () => null);
}
