import type { Metadata } from "next";
import { preconnect } from "react-dom";
import { Web3Provider } from "@/components/app/Web3Provider";
import { AppThemeScope } from "@/components/app/AppThemeScope";
import { AmountCardFocus } from "@/components/app/AmountCardFocus";
import { StrictPolicyEntry } from "@/components/StrictPolicyEntry";
import { SITE_MAINNET_COUNT } from "@/lib/siteMainnets";
import { SHOW_TESTNETS } from "@/lib/showTestnets";

// A CSP nonce is valid for one HTML response only (src/proxy.ts).
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: {
    default: "App",
    template: "%s · Gloam",
  },
  description: `Send and receive private payments on ${SITE_MAINNET_COUNT} with Gloam.${SHOW_TESTNETS ? " Try the app on testnet first." : ""}`,
};

export default function ProductLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // The app reads these chains on every load: open the connections early. Only
  // here, not in the root layout: the site and the docs never call an RPC, so
  // on those pages the two connections were opened for nothing.
  preconnect("https://rpc.mainnet.chain.robinhood.com", { crossOrigin: "anonymous" });
  preconnect("https://rpc.tempo.xyz", { crossOrigin: "anonymous" });
  // Gloam wallets (the Turnkey kit) are not wrapped around the app: the kit is a
  // large download, so it starts inside Web3Provider only for someone signed in or
  // asking to sign in (TurnkeyKitGate), and the pages never wait for it.
  return (
    <>
      <StrictPolicyEntry />
      <AppThemeScope />
      <AmountCardFocus />
      <Web3Provider>{children}</Web3Provider>
    </>
  );
}
