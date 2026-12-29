import { permanentRedirect } from "next/navigation";

/** The production gate moved into Security and trust. */
export default function DocsProductionPage() {
  permanentRedirect("/docs/threat-model#reviews");
}
