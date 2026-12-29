import { docsCard } from "@/lib/docsCard";
import { GuardArt } from "@/lib/docsCardArt";

const title = "Agent kits and x402";
const subtitle = "Private payments for agent kits, marketplaces and Virtuals agents.";

export const alt = `Gloam docs: ${title}. ${subtitle}`;
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return docsCard({ title, subtitle, art: <GuardArt /> });
}
