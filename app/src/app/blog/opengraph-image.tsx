import { docsCard } from "@/lib/docsCard";
import { PaperArt } from "@/lib/docsCardArt";

const title = "The Gloam blog";
const subtitle = "Private Finance on Public Chains, and what we ship.";

export const alt = `${title}: ${subtitle}`;
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return docsCard({ title, subtitle, art: <PaperArt />, section: "Blog" });
}
