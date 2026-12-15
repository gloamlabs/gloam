import type { Metadata } from "next";
import { PartnerDashboard } from "./PartnerDashboard";

export const metadata: Metadata = {
  title: "Partner portal",
  description: "Your Gloam API keys, fee setting, fee addresses, volume and fees charged.",
  robots: { index: false, follow: false },
};

export default function PartnerDashboardPage() {
  // Gloam wallets (email sign-in) load beside the portal only when they are on and needed (PartnerKitGate).
  return <PartnerDashboard />;
}
