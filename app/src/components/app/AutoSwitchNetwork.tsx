"use client";

import { useEffect, useRef } from "react";
import { useSwitchChain } from "wagmi";
import { ensureWalletOnChain } from "@/lib/walletChain";
import { useAppAccount } from "@/lib/demo";
import { EMBEDDED_CONNECTOR_ID } from "@/lib/embeddedWallet";
import type { GloamNetwork } from "@/lib/networks";
import { isTempoWallet } from "@/lib/tempoWallet";
import { walletDeclined } from "@/lib/walletErrors";
import { useNetwork } from "./NetworkProvider";

const ASKED_KEY = "gloam.autoSwitch";

/** Networks already asked for in this tab, also kept in sessionStorage across reloads. */
const asked = new Set<number>();

function askedBefore(chainId: number): boolean {
  if (asked.has(chainId)) return true;
  try {
    return (window.sessionStorage.getItem(ASKED_KEY) ?? "").split(",").includes(String(chainId));
  } catch {
    return false;
  }
}

function markAsked(chainId: number) {
  asked.add(chainId);
  try {
    const list = new Set((window.sessionStorage.getItem(ASKED_KEY) ?? "").split(",").filter(Boolean));
    list.add(String(chainId));
    window.sessionStorage.setItem(ASKED_KEY, [...list].join(","));
  } catch {
    /* private mode: the in-memory set still stops a second ask in this tab */
  }
}

/**
 * Ask the wallet to move to `net`, adding the chain if it doesn't know it yet.
 * A "no" is final and says nothing: the "Switch to …" button stays. For a tap
 * that means it ("Add it privately" on another network's money), so it asks
 * whether this network was asked for before or not, and the quiet ask below
 * doesn't come a second time.
 */
export async function askWalletToSwitch(
  net: Pick<GloamNetwork, "chainId" | "chain">,
  switchChainAsync: ReturnType<typeof useSwitchChain>["switchChainAsync"]
): Promise<void> {
  markAsked(net.chainId);
  try {
    await switchChainAsync({ chainId: net.chainId });
  } catch (e) {
    if (walletDeclined(e)) return;
    // the wallet doesn't know this chain yet: adding it switches to it too
    await ensureWalletOnChain(net.chain).catch(() => false);
  }
}

/** Passkey and embedded accounts can't be asked: the Gloam wallet follows the network by itself (TurnkeyAutoConnect). */
export function walletCanBeAsked(connector: Parameters<typeof isTempoWallet>[0]): boolean {
  return Boolean(connector) && !isTempoWallet(connector) && connector?.id !== EMBEDDED_CONNECTOR_ID;
}

/**
 * When a wallet connects on another chain than the network picked in Gloam,
 * asks it once to switch, adding the chain if the wallet doesn't know it yet.
 * Once per network per session: a "no" is final, and the "Switch to …"
 * button stays as the way back. Passkey and embedded accounts can't switch,
 * so they are left alone. Renders nothing.
 */
export function AutoSwitchNetwork() {
  const { isConnected, status, chainId, connector, demo } = useAppAccount();
  const { network } = useNetwork();
  const { switchChainAsync } = useSwitchChain();
  const latest = useRef({ chainId, target: network.chainId });
  useEffect(() => {
    latest.current = { chainId, target: network.chainId };
  }, [chainId, network.chainId]);

  const wrong = isConnected && status === "connected" && !demo && chainId !== undefined && chainId !== network.chainId;
  const canSwitch = walletCanBeAsked(connector);

  useEffect(() => {
    if (!wrong || !canSwitch || askedBefore(network.chainId)) return;
    const target = network.chainId;
    // a moment for a restored session to report its real chain first
    const t = window.setTimeout(() => {
      if (latest.current.target !== target || latest.current.chainId === target || askedBefore(target)) return;
      void askWalletToSwitch(network, switchChainAsync);
    }, 1_200);
    return () => window.clearTimeout(t);
  }, [wrong, canSwitch, network, switchChainAsync]);

  return null;
}
