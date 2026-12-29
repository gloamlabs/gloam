import { permanentRedirect } from "next/navigation";

/** How shield works moved into What stays private. */
export default function DocsEncryptionPage() {
  permanentRedirect("/docs/privacy-model#how-it-works");
}
