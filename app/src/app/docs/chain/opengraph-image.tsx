import { docsCard } from "@/lib/docsCard";
import { ChainsArt } from "@/lib/docsCardArt";
import { SITE_MAINNET_COUNT } from "@/lib/siteMainnets";

const title = "Networks";
const subtitle = `Private payments on ${SITE_MAINNET_COUNT}.`;

export const alt = `Gloam docs: ${title}. ${subtitle}`;
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return docsCard({ title, subtitle, art: <ChainsArt /> });
}
