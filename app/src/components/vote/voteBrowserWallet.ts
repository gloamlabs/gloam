"use client";

import { injected } from "wagmi/connectors";
import { browserWallets, type BrowserWallet } from "@/lib/browserWallets";

// Keep votes independent of the wallet funding /app, even across tabs. Only
// the provider id is remembered. A missing selection never picks a substitute.
const key = "gloam.vote.wallet.v1";
const legacy = "injected";
let choice: string | null | undefined;

export function voteWalletId(): string | null {
  if (choice !== undefined) return choice;
  if (typeof window === "undefined") return null;
  try {
    return (choice = window.sessionStorage.getItem(key));
  } catch {
    return null;
  }
}

function remember(id: string | null) {
  choice = id;
  try {
    if (id) window.sessionStorage.setItem(key, id);
    else window.sessionStorage.removeItem(key);
  } catch { /* the in-memory choice lasts for this page */ }
}

type Provider = BrowserWallet["provider"];

function resolve(id: string | null) {
  if (!id || typeof window === "undefined") return undefined;
  if (id === legacy) return (window as { ethereum?: Provider }).ethereum;
  return browserWallets().find(w => w.id === id)?.provider;
}

// Pin a fresh connector to the exact wallet chosen. During hydration only the
// saved voting wallet may reconnect, never every extension on the origin.
export function voteInjected(id: string | null = voteWalletId()): ReturnType<typeof injected> {
  return config => {
    const base = injected({ shimDisconnect: true })(config);
    const cleanups = new Set<() => void>();
    let bound: Awaited<ReturnType<typeof base.getProvider>>;
    function release() {
      for (const off of cleanups) off();
      cleanups.clear();
      if (voteWalletId() === id) remember(null);
    }
    return {
      ...base,
      async getProvider() {
        if (bound) return bound;
        const provider = resolve(id);
        if (!provider) return undefined;
        // Keep only this connector's subscriptions, so disconnect can detach
        // them without revoking the main app's origin-wide wallet permissions.
        bound = {
          request: provider.request.bind(provider),
          on(event: string, fn: Parameters<NonNullable<Provider["on"]>>[1]) {
            provider.on?.(event, fn);
            cleanups.add(() => provider.removeListener?.(event, fn));
          },
          removeListener: provider.removeListener?.bind(provider) ?? (() => {}),
        } as unknown as Awaited<ReturnType<typeof base.getProvider>>;
        return bound;
      },
      async connect(params) {
        const result = await base.connect.call(this, params);
        remember(id);
        return result;
      },
      async disconnect() {
        release();
        await config.storage?.removeItem("injected.connected");
      },
      async onDisconnect() {
        release();
        config.emitter.emit("disconnect");
      },
    };
  };
}

export function voteWalletChoice() {
  const wallets = browserWallets();
  if (wallets.length > 1) return "picker";
  return wallets[0]?.id ?? (resolve(legacy) ? legacy : null);
}
