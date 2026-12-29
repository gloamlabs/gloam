import { permanentRedirect } from "next/navigation";

/** Prices moved into Networks. */
export default function DocsDataPage() {
  permanentRedirect("/docs/chain#prices");
}
