"use client";

import dynamic from "next/dynamic";
import { Component, useEffect, useSyncExternalStore, type ReactNode } from "react";
import {
  dropSignInWaiting,
  embeddedKitWanted,
  onEmbeddedKitWanted,
  setEmbeddedAuth,
  setEmbeddedAvailability,
  wantEmbeddedKitIfSignedIn,
} from "@/lib/turnkeyBridge";

/** The portal's kit (PartnerKit). Sign in with email calls this on touch, so the download starts before the click. */
export const loadPartnerKit = () => import("./PartnerKit");

// The same module as loadPartnerKit, written out in full for Next's dynamic transform.
const PartnerKit = dynamic(() => import("./PartnerKit"), { ssr: false });

function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// Read as the portal's scripts run: for someone signed in with email, the kit's
// download starts beside the page's own, so a Sign out finds the wallet open.
if (typeof window !== "undefined" && wantEmbeddedKitIfSignedIn(localStore())) {
  void loadPartnerKit().catch(() => {});
}

/**
 * A kit that failed to load (a dropped connection mid-download) leaves the portal
 * as it was, with email sign-in marked unavailable: the card offers the browser
 * wallet alone, as when the kit could not start.
 */
class KitBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("[Gloam] Email sign-in didn't load:", error);
    setEmbeddedAvailability("unavailable");
    setEmbeddedAuth("signed-out");
    dropSignInWaiting();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Starts the Turnkey kit on the partner portal only when it is needed: on load when
 * this browser holds a Gloam wallet sign-in that may still be good (so a Sign out
 * also ends it), or once someone taps Sign in with email (openSignInSheet in
 * lib/turnkeyBridge). Everyone else, a browser wallet's sign-in included, never
 * downloads it. Mounted beside the portal's pages, not around them, so they never
 * wait for it; the sign-in card reads the kit from kitState. Renders nothing until then.
 */
export function PartnerKitGate() {
  const wanted = useSyncExternalStore(onEmbeddedKitWanted, embeddedKitWanted, () => false);

  // Back on the portal after signing in elsewhere on this site in this tab.
  useEffect(() => {
    wantEmbeddedKitIfSignedIn(localStore());
  }, []);

  return wanted ? (
    <KitBoundary>
      <PartnerKit />
    </KitBoundary>
  ) : null;
}
