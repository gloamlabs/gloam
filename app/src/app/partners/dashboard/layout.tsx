import { StrictPolicyEntry } from "@/components/StrictPolicyEntry";

// A CSP nonce is valid for one HTML response only (src/proxy.ts).
export const dynamic = "force-dynamic";

/** The partner portal: like /app, entered under its own enforced policy (StrictPolicyEntry). */
export default function PartnerDashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <StrictPolicyEntry />
      {children}
    </>
  );
}
