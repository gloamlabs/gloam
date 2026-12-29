import { docsCard } from "@/lib/docsCard";
import { SendArt } from "@/lib/docsCardArt";

const title = "How to send USDC privately";
const subtitle = "No sender, no receiver, no amount on the public record.";

export const alt = `Gloam: ${title}. ${subtitle}`;
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return docsCard({ title, subtitle, art: <SendArt />, section: "Guide" });
}
