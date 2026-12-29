import { permanentRedirect } from "next/navigation";

/** Payment receipts moved into Agent kits and x402. */
export default function DocsCommitmentsPage() {
  permanentRedirect("/docs/integrate#commitments");
}
