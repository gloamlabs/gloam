/**
 * Prints the pitch deck page to its PDF, so the two always say the same thing.
 *
 *   npx next dev -p 3127          (or any running copy of the site)
 *   node scripts/print-pitch.mjs http://localhost:3127
 *
 * With a folder as the second argument it also saves each slide as a picture there, for a look before it ships.
 */
import { chromium } from "@playwright/test";
import { fileURLToPath } from "node:url";

const site = process.argv[2] ?? "http://localhost:3000";
const shots = process.argv[3];
const app = fileURLToPath(new URL("..", import.meta.url));

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ colorScheme: "light", viewport: { width: 1600, height: 1020 } });
await page.goto(`${site}/pitch#deck`, { waitUntil: "networkidle" });
await page.evaluate(() => document.fonts.ready);

// Words that run past a slide or into its footer are cut off in the PDF with no other sign.
const spills = await page.evaluate(() =>
  [...document.querySelectorAll(".s")].flatMap((s, i) => {
    const box = s.getBoundingClientRect();
    const foot = s.querySelector(".foot")?.getBoundingClientRect();
    const floor = foot ? foot.top : box.bottom;
    return [...s.querySelectorAll("h1,h2,h3,p,td,span,.card,.phone")]
      .filter((e) => !e.closest(".foot"))
      .filter((e) => e.getBoundingClientRect().bottom > floor + 1 || e.getBoundingClientRect().right > box.right + 1)
      .map((e) => `slide ${i + 1}: ${e.textContent.trim().slice(0, 60) || e.className}`);
  }),
);
if (spills.length) console.error(`Past the edge:\n${spills.join("\n")}`);

if (shots) {
  const frames = await page.locator(".frame").all();
  for (const [i, frame] of frames.entries()) await frame.screenshot({ path: `${shots}/${String(i + 1).padStart(2, "0")}.png` });
}
await page.emulateMedia({ media: "print", colorScheme: "light" });
await page.pdf({ path: `${app}public/pitch/Gloam-Pitch-Deck.pdf`, preferCSSPageSize: true, printBackground: true, tagged: true });
await browser.close();
console.log("public/pitch/Gloam-Pitch-Deck.pdf");
if (spills.length) process.exitCode = 1;
