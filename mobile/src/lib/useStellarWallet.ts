import { useCallback, useEffect, useRef, useState } from "react";
import {
  activate, balances, enableUsdc, validateAddress, WalletError,
  type Balances, type SignTrust,
} from "./stellarWallet";

import type { StellarAccess } from "./stellarAccess";

type Connection = {
  address: string;
  kind: "Gloam" | "Freighter" | "View only";
  sign?: SignTrust;
};
type View = Connection & { funds?: Balances | null };

// Mount with key=session.id so changing identity drops the old view and aborts pending work.
export function useStellarWallet(session: StellarAccess | null) {
  const [view, setView] = useState<View | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
    };
  }, []);

  const disconnect = useCallback((message = "") => {
    active.current?.abort();
    active.current = null;
    setView(null);
    setError(message);
    setBusy("");
  }, []);

  async function run(label: string, work: (signal: AbortSignal) => Promise<View>) {
    if (!mounted.current || active.current) return;
    const request = new AbortController();
    active.current = request;
    setBusy(label);
    setError("");
    try {
      const next = await work(request.signal);
      if (!request.signal.aborted) setView(next);
    } catch (e) {
      if (request.signal.aborted) return;
      setView(old => old && { ...old, funds: undefined });
      setError(e instanceof WalletError ? e.message : "Couldn’t complete the request. Check your wallet and try again.");
    } finally {
      if (active.current === request) {
        active.current = null;
        setBusy("");
      }
    }
  }

  function connect(open: (signal: AbortSignal) => Promise<Connection>) {
    return run("Connecting…", async signal => {
      const connection = await open(signal);
      validateAddress(connection.address);
      if (!signal.aborted) setView(connection);
      return { ...connection, funds: await balances(connection.address, signal) };
    });
  }

  return {
    view, error, busy, disconnect, connect,
    embedded: () => session && connect(async signal => ({
      kind: "Gloam", address: await session.connect(signal),
    })),
    watch: (address: string) => connect(async () => ({ kind: "View only", address: address.trim() })),
    refresh: () => view && run("Refreshing…", async signal => ({
      ...view, funds: await balances(view.address, signal),
    })),
    fund: () => view && view.kind !== "View only" && view.funds === null && run("Requesting test XLM…", async signal => ({
      ...view, funds: await activate(view.address, signal),
    })),
    trust: () => view && view.funds?.usdc === null && run("Checking the trustline…", async signal => {
      if (view.kind === "Gloam" && session) return { ...view, funds: await session.enable(view.address, signal) };
      if (view.kind === "Freighter" && view.sign) return { ...view, funds: await enableUsdc(view.address, signal, view.sign) };
      throw new WalletError("Connect a signing wallet first.");
    }),
  };
}
