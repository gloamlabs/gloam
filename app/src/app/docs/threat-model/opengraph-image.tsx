import { docsCard } from "@/lib/docsCard";
import { ShieldArt } from "@/lib/docsCardArt";

const title = "Security and trust";
const subtitle = "What is reviewed, who can do what, and the gaps we know about.";

export const alt = `Gloam docs: ${title}. ${subtitle}`;
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return docsCard({ title, subtitle, art: <ShieldArt /> });
}
