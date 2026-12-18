"use client";

import type { CreateConnectorFn } from "wagmi";
import { useSyncExternalStore } from "react";

/**
 * EVM wallets in this browser, found through EIP-6963: each extension
 * (MetaMask, OKX Wallet, Rabby, Coinbase Wallet, Phantom and the rest)
 * announces itself with a window event, so a browser with several of them can
 * offer a choice instead of whichever one took window.ethereum last.
 *
 * Nothing here signs or connects. The one wagmi connector for browser wallets
 * (lib/wagmi.ts) asks browserProvider() which wallet to talk to; the picker
 * (components/app/BrowserWalletSheet) stores the person's choice. A wallet that
 * never announces itself still works through window.ethereum, as before.
 */

type Eip1193 = {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  on?: (event: string, fn: (...args: never[]) => void) => void;
  removeListener?: (event: string, fn: (...args: never[]) => void) => void;
};

export type BrowserWallet = {
  /** The wallet's reverse-DNS id (io.metamask, com.okex.wallet), stable across visits. */
  id: string;
  name: string;
  /** A data: URI image from the wallet itself, or "" when it sent none we can show. */
  icon: string;
  provider: Eip1193;
};

/** Which wallet the person picked, by its id. A name, never an address. */
const CHOICE_KEY = "gloam.evm.wallet.v1";

const wallets = new Map<string, BrowserWallet>();
const listeners = new Set<() => void>();
const EMPTY: BrowserWallet[] = [];
let snapshot: BrowserWallet[] = EMPTY;
let started = false;

function publish() {
  snapshot = [...wallets.values()];
  for (const l of listeners) l();
}

/**
 * Keeps an announcement only if it is shaped like EIP-6963 says: a provider
 * that answers requests, a reverse-DNS id and a name. An icon must be an
 * inline image (the spec requires a data URI), so showing it never fetches
 * anything; anything else is dropped and the row shows a plain mark.
 */
export function readAnnouncement(detail: unknown): BrowserWallet | null {
  try {
    const d = detail as { info?: Record<string, unknown>; provider?: Eip1193 };
    const info = d?.info;
    const provider = d?.provider;
    if (!info || !provider || typeof provider.request !== "function") return null;
    const id = typeof info.rdns === "string" ? info.rdns.trim().toLowerCase() : "";
    const name = typeof info.name === "string" ? info.name.trim() : "";
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(id) || id.length > 100 || !name) return null;
    const icon =
      typeof info.icon === "string" && /^data:image\/(png|jpeg|webp|gif|svg\+xml)[;,]/i.test(info.icon) && info.icon.length < 200_000
        ? info.icon
        : "";
    return { id, name: name.slice(0, 40), icon, provider };
  } catch {
    return null;
  }
}

/** Adds one announcement. The first provider to claim an id keeps it. */
export function addAnnouncement(detail: unknown): boolean {
  const w = readAnnouncement(detail);
  if (!w || wallets.has(w.id)) return false;
  wallets.set(w.id, w);
  publish();
  return true;
}

/** Starts listening and asks every wallet to announce. Wallets answer at once. */
export function startBrowserWallets(host: Window | undefined = typeof window === "undefined" ? undefined : window) {
  if (started || !host) return;
  started = true;
  host.addEventListener("eip6963:announceProvider", (e) => {
    addAnnouncement((e as CustomEvent).detail);
  });
  host.dispatchEvent(new Event("eip6963:requestProvider"));
}

function subscribe(fn: () => void) {
  startBrowserWallets();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The wallets announced so far, in the order they arrived. */
export function useBrowserWallets(): BrowserWallet[] {
  return useSyncExternalStore(subscribe, () => snapshot, () => EMPTY);
}

export function browserWallets(): BrowserWallet[] {
  startBrowserWallets();
  return snapshot;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function chosenWalletId(): string | null {
  try {
    const v = storage()?.getItem(CHOICE_KEY) ?? null;
    return v && /^[a-z0-9.-]{3,100}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function chooseBrowserWallet(id: string | null) {
  try {
    const s = storage();
    if (!s) return;
    if (id) s.setItem(CHOICE_KEY, id);
    else s.removeItem(CHOICE_KEY);
  } catch {
    /* private mode: the choice lasts for this page only through the store */
  }
}

/**
 * Before connecting straight to the browser wallet (no picker shown): with one
 * wallet announced, that one; a pick whose wallet has since gone is dropped so
 * the connect reaches window.ethereum instead of nothing. A pick still here
 * stays. Call only from a person's own Connect, never on reconnect.
 */
export function settleBrowserPick() {
  const list = browserWallets();
  if (list.length === 1) chooseBrowserWallet(list[0]!.id);
  else if (!list.some((w) => w.id === chosenWalletId())) chooseBrowserWallet(null);
}

/** The picked wallet, if it is still in this browser. */
export function chosenBrowserWallet(): BrowserWallet | null {
  const id = chosenWalletId();
  return id ? (browserWallets().find((w) => w.id === id) ?? null) : null;
}

/**
 * The provider the browser-wallet connector talks to:
 * - a wallet the person picked, while it is still installed and announcing.
 *   If it is gone, nothing: the app shows Connect again rather than quietly
 *   reaching a different wallet (and maybe a different account);
 * - with no pick, window.ethereum as before, so a wallet that predates
 *   EIP-6963 and anyone connected before the picker existed are unchanged;
 * - with no window.ethereum, the one wallet that announced itself.
 */
export function browserProvider(): Eip1193 | undefined {
  if (typeof window === "undefined") return undefined;
  const list = browserWallets();
  const id = chosenWalletId();
  if (id) return list.find((w) => w.id === id)?.provider;
  const injected = (window as { ethereum?: Eip1193 }).ethereum;
  if (injected && typeof injected.request === "function") return injected;
  return list.length === 1 ? list[0]!.provider : undefined;
}

/**
 * Wraps wagmi's injected connector so it talks to browserProvider(). Its id
 * stays "injected", and so do its reconnect rules (it comes back after a reload
 * only if it was connected here, and never after Disconnect). Wrap this inside
 * tempoFeeAware so Tempo's fee token handling still applies.
 */
export function pickedBrowserWallet<C extends CreateConnectorFn>(connectorFn: C): C {
  const fn: CreateConnectorFn = (config) => {
    const connector = connectorFn(config);
    return {
      ...connector,
      async getProvider() {
        return browserProvider() as Awaited<ReturnType<typeof connector.getProvider>>;
      },
    };
  };
  return fn as C;
}
