/**
 * Self-test: the small WebP copies of the logos (scripts/brand/make-logo-webp.mjs,
 * lib/logoImage).
 *
 * Every PNG logo the app draws has both its copies, each as wide as it should be
 * (never wider than its PNG), no copy is left over from a logo that went, every
 * copy the source names by path is there, and the app's logo images ask for the
 * copies first. The PNGs themselves stay, for link previews and emails. No network.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-logo-webp.mts
 * After adding or changing a logo:  node scripts/brand/make-logo-webp.mjs
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { logoImg } from "../src/lib/logoImage";

const PUBLIC = new URL("../public", import.meta.url).pathname;
const SRC = new URL("../src", import.meta.url).pathname;
const MARKS = ["brand/logos", "brand/logos/wallets", "brand/tokens", "brand/networks"];
const CHAINS = ["brand/chains"];
const FILES = ["brand/kit/gloam-avatar-ink.png"];

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok  ${name}`);
}

/** A PNG's width, from its IHDR. */
function pngWidth(path: string): number {
  const b = readFileSync(path);
  assert.equal(b.toString("latin1", 12, 16), "IHDR", path);
  return b.readUInt32BE(16);
}

/** A WebP's width, from its first chunk (lossy VP8, lossless VP8L or extended VP8X). */
function webpWidth(path: string): number {
  const b = readFileSync(path);
  assert.equal(b.toString("latin1", 0, 4), "RIFF", path);
  assert.equal(b.toString("latin1", 8, 12), "WEBP", path);
  const chunk = b.toString("latin1", 12, 16);
  if (chunk === "VP8X") return 1 + b.readUIntLE(24, 3);
  if (chunk === "VP8L") return 1 + (b.readUInt16LE(21) & 0x3fff);
  if (chunk === "VP8 ") return b.readUInt16LE(26) & 0x3fff;
  throw new Error(`${path}: unknown WebP chunk ${chunk}`);
}

const pngsIn = (dirs: string[]) =>
  dirs.flatMap((d) =>
    readdirSync(join(PUBLIC, d), { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".png"))
      .map((e) => `${d}/${e.name}`)
  );
const sets: Array<[string, number[]]> = [
  ...[...pngsIn(MARKS), ...FILES].map((p): [string, number[]] => [p, [64, 128]]),
  ...pngsIn(CHAINS).map((p): [string, number[]] => [p, [48, 96]]),
];

test("every PNG logo has both copies, each as wide as named, or as its PNG when that is narrower", () => {
  assert.ok(sets.length > 100, `${sets.length} logos`);
  const missing: string[] = [];
  for (const [png, widths] of sets) {
    const width = pngWidth(join(PUBLIC, png));
    for (const w of widths) {
      const file = join(PUBLIC, `${png.slice(0, -4)}-${w}.webp`);
      if (!existsSync(file)) {
        missing.push(file);
        continue;
      }
      assert.equal(webpWidth(file), Math.min(w, width), file);
    }
  }
  assert.deepEqual(missing, [], "run node scripts/brand/make-logo-webp.mjs");
});

test("no copy is left whose PNG is gone", () => {
  const named = new Set(sets.flatMap(([png, widths]) => widths.map((w) => `${png.slice(0, -4)}-${w}.webp`)));
  const stray: string[] = [];
  for (const d of [...MARKS, ...CHAINS, "brand/kit"]) {
    for (const f of readdirSync(join(PUBLIC, d))) if (/-\d+\.webp$/.test(f) && !named.has(`${d}/${f}`)) stray.push(`${d}/${f}`);
  }
  assert.deepEqual(stray, []);
});

test("every copy the source names by path is there", () => {
  const named = new Set<string>();
  for (const f of readdirSync(SRC, { recursive: true, encoding: "utf8" })) {
    if (!/\.(tsx?|css)$/.test(f)) continue;
    for (const m of readFileSync(join(SRC, f), "utf8").matchAll(/\/brand\/[\w./-]+-\d+\.webp/g)) named.add(m[0]);
  }
  assert.ok(named.has("/brand/logos/usdg-128.webp"), "the landing's coins");
  for (const p of named) assert.ok(existsSync(join(PUBLIC, p)), p);
});

test("a mark asks for its 64 and 128 px copies, with the PNG for a dense screen drawing it big", () => {
  assert.deepEqual(logoImg("/brand/logos/sbux.png", 34), {
    src: "/brand/logos/sbux.png",
    srcSet: "/brand/logos/sbux-64.webp 64w, /brand/logos/sbux-128.webp 128w, /brand/logos/sbux.png 256w",
    sizes: "34px",
  });
  for (const src of ["/brand/tokens/kntq.png", "/brand/networks/elysium.png", "/brand/logos/wallets/okx.png", "/brand/kit/gloam-avatar-ink.png"]) {
    assert.match(logoImg(src, 56).srcSet ?? "", /-64\.webp 64w, .*-128\.webp 128w, .*\.png 256w$/, src);
  }
});

test("a chain logo asks for its 48 and 96 px copies, as wide as its PNG", () => {
  assert.deepEqual(logoImg("/brand/chains/8453-dark.png", 22), {
    src: "/brand/chains/8453-dark.png",
    srcSet: "/brand/chains/8453-dark-48.webp 48w, /brand/chains/8453-dark-96.webp 96w",
    sizes: "22px",
  });
});

test("an SVG, a picture from elsewhere or none is left as it is", () => {
  assert.deepEqual(logoImg("/brand/networks/base.svg", 34), { src: "/brand/networks/base.svg" });
  assert.deepEqual(logoImg("/brand/partners/oak-mark.png", 34), { src: "/brand/partners/oak-mark.png" });
  assert.deepEqual(logoImg("/brand/logos/a/b.png", 34), { src: "/brand/logos/a/b.png" });
  assert.deepEqual(logoImg("https://assets.relay.link/icons/1/light.png", 18), { src: "https://assets.relay.link/icons/1/light.png" });
  assert.deepEqual(logoImg(undefined, 18), { src: undefined });
});

test("every srcset the app can ask for points at files that are there", () => {
  for (const [png] of sets) {
    const { srcSet } = logoImg(`/${png}`, 34);
    assert.ok(srcSet, png);
    for (const part of srcSet.split(", ")) assert.ok(existsSync(join(PUBLIC, part.split(" ")[0])), `${png}: ${part}`);
  }
});

test("the app's logo images use them (TokenLogo, the bridge and cash-out marks, chain logos)", () => {
  const read = (f: string) => readFileSync(join(SRC, f), "utf8");
  const tokenLogo = read("components/app/TokenLogo.tsx");
  assert.equal(tokenLogo.match(/\{\.\.\.img\}/g)?.length, 3, "TokenLogo's three images");
  assert.match(tokenLogo, /const img = src \? \(plain \? \{ src \} : logoImg\(src, size\)\) : null;/);
  // a copy that fails falls back to the PNG, and only then to the monogram
  assert.match(tokenLogo, /const failed = \(\) => \(img\?\.srcSet \? setPlain\(true\) : setBroken\(true\)\);/);
  for (const f of [
    "components/app/BridgeIn.tsx",
    "components/app/CrossChainCashOut.tsx",
    "components/app/NetPickerParts.tsx",
    "components/app/RouteStream.tsx",
    "components/app/WalletConnectSheet.tsx",
    "components/xray/XrayReceipt.tsx",
    "components/admin/AdminCharts.tsx",
    "components/AnnouncementBanner.tsx",
    "components/landing/LiveProduct.tsx",
    "components/transparency/NetworkPicker.tsx",
    "components/verify/ContractsSection.tsx",
    "app/token/page.tsx",
    "app/stats/page.tsx",
    "app/claim/page.tsx",
  ]) {
    const s = read(f);
    assert.match(s, /import \{ logoImg \} from "@\/lib\/logoImage";/, f);
    assert.doesNotMatch(s, /<img src=\{(chainLogo|chainLogoSrc)\(/, `${f}: a chain logo without its copies`);
    // token and network logos are plain static files, never the image service
    assert.doesNotMatch(s, /from "next\/image"/, f);
  }
  // the pickers of another network, Starknet's and Stellar's, take their marks from there and draw none of their own
  for (const f of ["StarknetBringIn", "StarknetCashOutTo", "StellarBridgeParts"]) {
    const s = read(`components/app/${f}.tsx`);
    assert.match(s, /import \{[^}]*\bChainMark\b[^}]*\} from "\.\/NetPickerParts";/, f);
    assert.doesNotMatch(s, /<img\b/, f);
  }
  assert.match(read("components/app/BridgeIn.tsx"), /<img \{\.\.\.logoImg\(src, size\)\}/, "TokenMark");
});

console.log(`\nlogo webp: ${passed} passed`);
