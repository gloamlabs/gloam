import { permanentRedirect } from "next/navigation";

/** Selective disclosure moved into Proofs. */
export default function DocsDisclosurePage() {
  permanentRedirect("/docs/proofs#retired-format");
}
