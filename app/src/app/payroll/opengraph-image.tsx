import { docsCard } from "@/lib/docsCard";
import { PayrollArt } from "@/lib/docsCardArt";

const title = "Pay your team without publishing their salaries";
const subtitle = "One list, paid in stablecoins. Nobody can look up who earns what.";

export const alt = `Gloam payroll: ${title}. ${subtitle}`;
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return docsCard({ title, subtitle, art: <PayrollArt />, section: "Payroll" });
}
