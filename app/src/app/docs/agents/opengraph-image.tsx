import { docsCard } from "@/lib/docsCard";
import { ChatArt } from "@/lib/docsCardArt";

const title = "AI agents";
const subtitle = "Give an agent a private balance, with limits you set.";

export const alt = `Gloam docs: ${title}. ${subtitle}`;
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return docsCard({ title, subtitle, art: <ChatArt /> });
}
