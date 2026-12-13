#!/usr/bin/env node
/**
 * Small WebP copies of the token, network, chain and wallet logos, at the sizes
 * the app draws them, so a 256 px PNG of 40 to 95 kB is never sent to draw a
 * 34 px mark. Static files next to the PNGs: no image service is involved.
 *
 *  - Marks (public/brand/logos, logos/wallets, tokens, networks, and the Gloam
 *    avatar the GLOAM token shows) are drawn at 16 to 56 px: <name>-64.webp and
 *    <name>-128.webp (1x and 2x).
 *  - Chain logos (public/brand/chains) are drawn at 12 to 32 px: <name>-48.webp
 *    and <name>-96.webp.
 *  - A copy is never wider than its PNG: a 64 px PNG's "-128" copy is 64 px, so
 *    every PNG has both names and lib/logoImage needs no list.
 *  - Each copy is the smallest of a lossless, a near-lossless and a lossy
 *    (quality 90 or 95) encoding, and one that is not lossless is kept only when
 *    it matches the resized PNG to 42 dB PSNR or better, on white and on black
 *    (the plates the app draws logos on).
 *  - The PNGs stay: link previews, emails and the API still name them, and a
 *    dense screen drawing a big mark can still pick the PNG (lib/logoImage).
 *
 * Run from app/ after adding or changing a logo:
 *   node scripts/brand/make-logo-webp.mjs
 * scripts/selftest-logo-webp.mts checks every logo has its copies.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

// sharp comes with Next (its image optimizer's encoder); the app has no dependency of its own on it
const requireFromNext = createRequire(createRequire(import.meta.url).resolve("next/package.json"));
const sharp = requireFromNext("sharp");

const PUBLIC = new URL("../../public", import.meta.url).pathname;
const MARK_WIDTHS = [64, 128];
const CHAIN_WIDTHS = [48, 96];
const MIN_PSNR = 42;

/** [folder under public, widths]: keep in step with lib/logoImage. */
const FOLDERS = [
  ["brand/logos", MARK_WIDTHS],
  ["brand/logos/wallets", MARK_WIDTHS],
  ["brand/tokens", MARK_WIDTHS],
  ["brand/networks", MARK_WIDTHS],
  ["brand/chains", CHAIN_WIDTHS],
];
/** Single files elsewhere: the GLOAM token's mark (components/app/TokenLogo). */
const FILES = [["brand/kit/gloam-avatar-ink.png", MARK_WIDTHS]];

function psnr(a, b) {
  // a, b: RGBA raw buffers of the same size; composited over white and over black, the worse of the two
  let worst = Infinity;
  for (const ground of [255, 0]) {
    let se = 0;
    let n = 0;
    for (let i = 0; i < a.length; i += 4) {
      const aa = a[i + 3] / 255;
      const ba = b[i + 3] / 255;
      for (let c = 0; c < 3; c++) {
        const x = a[i + c] * aa + ground * (1 - aa);
        const y = b[i + c] * ba + ground * (1 - ba);
        se += (x - y) ** 2;
        n++;
      }
    }
    const mse = se / n;
    worst = Math.min(worst, mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse));
  }
  return worst;
}

async function raw(buf) {
  const { data } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return data;
}

const TRIES = [
  ["q90", { quality: 90, alphaQuality: 100, effort: 6, smartSubsample: true }],
  ["q95", { quality: 95, alphaQuality: 100, effort: 6, smartSubsample: true }],
  ["nl40", { nearLossless: true, quality: 40, effort: 6 }],
  ["nl60", { nearLossless: true, quality: 60, effort: 6 }],
];

/** The copy of a PNG `width` px wide (or its own width, when narrower). */
async function copy(png, width) {
  const ref = await sharp(png).resize({ width, kernel: "lanczos3", withoutEnlargement: true }).png().toBuffer();
  const refRaw = await raw(ref);
  let best = { buf: await sharp(ref).webp({ lossless: true, effort: 6 }).toBuffer(), kind: "lossless", db: Infinity };
  for (const [kind, options] of TRIES) {
    const buf = await sharp(ref).webp(options).toBuffer();
    if (buf.length >= best.buf.length) continue;
    const db = psnr(refRaw, await raw(buf));
    if (db >= MIN_PSNR) best = { buf, kind, db };
  }
  return best;
}

const sources = [];
for (const [folder, widths] of FOLDERS) {
  for (const f of readdirSync(join(PUBLIC, folder)).sort()) {
    if (!f.endsWith(".png") || !statSync(join(PUBLIC, folder, f)).isFile()) continue;
    sources.push({ path: `${folder}/${f}`, widths });
  }
}
for (const [path, widths] of FILES) sources.push({ path, widths });

// drop copies this script made before, so a removed logo leaves none behind
for (const [folder] of FOLDERS) {
  for (const f of readdirSync(join(PUBLIC, folder))) if (/-\d+\.webp$/.test(f)) unlinkSync(join(PUBLIC, folder, f));
}
for (const [path, widths] of FILES) {
  for (const w of widths) {
    try {
      unlinkSync(join(PUBLIC, `${path.replace(/\.png$/, "")}-${w}.webp`));
    } catch {}
  }
}

/** Identical PNGs (a theme's twin, a ticker's alias) are encoded once. */
const made = new Map();
let pngBytes = 0;
const copyBytes = Object.fromEntries([...MARK_WIDTHS, ...CHAIN_WIDTHS].map((w) => [w, 0]));
for (const s of sources) {
  const png = readFileSync(join(PUBLIC, s.path));
  pngBytes += png.length;
  const base = s.path.replace(/\.png$/, "");
  const parts = [];
  for (const w of s.widths) {
    const key = createHash("sha256").update(png).update(`:${w}`).digest("hex");
    if (!made.has(key)) made.set(key, await copy(png, w));
    const c = made.get(key);
    writeFileSync(join(PUBLIC, `${base}-${w}.webp`), c.buf);
    copyBytes[w] += c.buf.length;
    parts.push(`${w}:${c.buf.length}(${c.kind}${Number.isFinite(c.db) ? ` ${c.db.toFixed(1)}dB` : ""})`);
  }
  console.log(`${s.path.padEnd(40)} ${String(png.length).padStart(7)} -> ${parts.join("  ")}`);
}
console.log(
  `\n${sources.length} logos: ${pngBytes} bytes of PNG; copies ${Object.entries(copyBytes)
    .map(([w, b]) => `${w} px ${b}`)
    .join(", ")} bytes`
);
