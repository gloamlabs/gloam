import { docsCard } from "@/lib/docsCard";
import { PaperArt } from "@/lib/docsCardArt";

const title = "Private yield";
const subtitle = "A draft paper: a private balance that earns.";

export const alt = `Gloam paper: ${title}. ${subtitle}`;
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return docsCard({ title, subtitle, art: <PaperArt /> });
}
