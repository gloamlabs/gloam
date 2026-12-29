import { permanentRedirect } from "next/navigation";

/** What ships when moved into the docs overview. */
export default function DocsProductPage() {
  permanentRedirect("/docs#status");
}
