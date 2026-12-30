import { docsCard } from "@/lib/docsCard";
import { PhoneArt } from "@/lib/docsCardArt";

const title = "Test Gloam on your phone";
const subtitle = "Try the app before it reaches the app stores, and tell us what breaks.";

export const alt = `${title}. ${subtitle}`;
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return docsCard({ title, subtitle, art: <PhoneArt />, section: "Testers" });
}
