import { permanentRedirect } from "next/navigation";

/** The blog's old address. */
export default function ResearchPage() {
  permanentRedirect("/blog");
}
