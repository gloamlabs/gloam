/**
 * Prints the whitepaper page to its PDF, so the two always say the same thing.
 *
 *   npx next dev -p 3127          (or any running copy of the site)
 *   node scripts/print-whitepaper.mjs http://localhost:3127
 *
 * Uses the Chrome installed on this machine; it needs 131 or later for page numbers.
 */
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const site = process.argv[2] ?? "http://localhost:3000";
const app = fileURLToPath(new URL("..", import.meta.url));
const pdf = /pdf: "([^"]+)"/.exec(readFileSync(`${app}src/lib/whitepaper.ts`, "utf8"))?.[1];
if (!pdf) throw new Error("src/lib/whitepaper.ts names no PDF.");

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ colorScheme: "light", viewport: { width: 1280, height: 900 } });
await page.goto(`${site}/whitepaper`, { waitUntil: "networkidle" });
await page.evaluate(() => {
  document.documentElement.dataset.theme = "light";
  // Next's own marker, on a development server.
  document.querySelector("nextjs-portal")?.remove();
  // A PDF is read away from the site, so its links name the site.
  for (const a of document.querySelectorAll('a[href^="/"]')) a.setAttribute("href", `https://www.gloam.trade${a.getAttribute("href")}`);
  return document.fonts.ready;
});
await page.emulateMedia({ media: "print", colorScheme: "light" });
await page.pdf({ path: `${app}public${pdf}`, preferCSSPageSize: true, printBackground: true, tagged: true, outline: true });
await browser.close();
console.log(`public${pdf}`);
