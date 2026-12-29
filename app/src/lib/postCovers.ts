import type { CoverId } from "@/lib/posts";

/*
 * Blog covers: one picture per post, 16:9, drawn in characters that run to the
 * edges. In the grid the characters read as a texture; at the top of a post
 * they read as type. Monochrome, on one of three grounds (globals.css
 * .post-cover), and where a picture has a private thing, that thing is green.
 *
 * Each picture is a function of position, worked out once into lines of text
 * and drawn by components/blog/PostCover. Nothing random: the same cover on
 * every render. The link preview cards have figures of their own, small enough
 * to set one character at a time (lib/asciiCovers).
 */

export const COVER_COLS = 128;
export const COVER_ROWS = 36;

/** The colour behind a cover: ink, paper, or the breath of green. */
export type CoverGround = "ink" | "paper" | "mint";

/** One character cell: a density from 0 to 1 (or a set character), and whether it is the private thing. */
type Px = { v?: number; c?: string; s?: boolean } | null;
/**
 * x: columns from the centre, -64 to 63. y: rows from the centre, doubled since
 * a character is twice as tall as it is wide, -36 to 34, so circles come out round.
 */
type Shape = (x: number, y: number) => Px;
export type CoverSeg = { t: string; s: boolean };

const RAMP = " .:-=+*#%@";

function draw(shape: Shape): CoverSeg[][] {
  const lines: CoverSeg[][] = [];
  for (let r = 0; r < COVER_ROWS; r++) {
    const line: CoverSeg[] = [];
    for (let c = 0; c < COVER_COLS; c++) {
      const p = shape(c - COVER_COLS / 2, r * 2 - COVER_ROWS);
      let ch = " ";
      if (p) ch = p.c ?? RAMP[Math.round(clamp(p.v ?? 1) * (RAMP.length - 1))];
      const s = !!p?.s && ch !== " ";
      const last = line[line.length - 1];
      if (last && last.s === s) last.t += ch;
      else line.push({ t: ch, s });
    }
    lines.push(line);
  }
  return lines;
}

const clamp = (v: number) => Math.max(0, Math.min(1, v));
const len = (x: number, y: number) => Math.hypot(x, y);
const mod = (a: number, n: number) => ((a % n) + n) % n;

/** A fixed pseudo-random number in [0, 1) for a cell, so edges can thin out the same way every time. */
function grain(x: number, y: number): number {
  let h = (Math.imul(Math.round(x * 7) | 0, 374761393) + Math.imul(Math.round(y * 13) | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/* ---------- Private finance: thin lines that start as a balance and rise; one of them is yours ---------- */

const finance: Shape = (x, y) => {
  if (mod(x, 3) !== 0) return null;
  const t = (x + 64) / 127;
  const top = 26 - 52 * t ** 2.1 - 5 * Math.sin(t * 9) * (1 - t) - 2.5 * Math.sin(t * 31);
  if (y < top) return null;
  if (x === 27) return { c: y - top < 2 ? "@" : "#", s: true };
  // Solid at the head, thinning toward the foot, so the lines hang in the air.
  const deep = (y - top) / (38 - top);
  if (y - top < 2) return { c: "|" };
  return deep < 0.3 ? { c: "|" } : deep < 0.62 ? { c: ":" } : { c: "." };
};

/* ---------- Private yield: the same number of shares, each worth a little more ---------- */

const yieldShares: Shape = (x, y) => {
  const cx = Math.round(x / 16) * 16;
  const cy = Math.round(y / 16) * 16;
  if (Math.abs(cx) > 50 || Math.abs(cy) > 20) return null;
  const t = (cx + 48) / 96;
  const r = 1.2 + 5.6 * t;
  const d = len(x - cx, y - cy);
  if (d > r) return null;
  return { v: 0.42 + 0.58 * (1 - d / (r + 0.8)), s: cy === 0 };
};

/* ---------- The whitepaper: a page of text, with some of it sealed ---------- */

const paper: Shape = (x, y) => {
  const row = (y + 36) / 2;
  if (row < 5 || row > 31 || row % 3 !== 2) return null;
  const line = Math.floor(row / 3);
  const from = -50;
  const to = line === 5 ? 6 : line % 4 === 3 ? 38 : 50 - ((line * 7) % 5) * 2;
  if (x < from || x > to) return null;
  // Words: a run of cells between gaps, the same every time.
  let at = from;
  for (let w = 0; at <= to; w++) {
    const size = 3 + Math.floor(grain(line * 3.1 + w, line + w * 5) * 9);
    if (x < at + size) {
      const s = grain(w + line * 11, line * 2.7) > 0.8;
      return s ? { c: "#", s } : { c: grain(x, line) > 0.5 ? "-" : "=" };
    }
    at += size + 2;
    if (x < at) return null;
  }
  return null;
};

/* ---------- Post-quantum: a lit sphere, and the sealed note on its orbit, untouched ---------- */

const LIGHT = (() => {
  const v = [-0.6, -0.62, 0.5];
  const n = Math.hypot(...v);
  return v.map((a) => a / n);
})();
const TILT = { c: Math.cos(-0.24), s: Math.sin(-0.24) };
const GLOBE = { x: -4, y: 4, r: 30 };
const ORBIT = { a: 58, b: 14 };

const quantum: Shape = (px, py) => {
  const x = px - GLOBE.x;
  const y = py - GLOBE.y;
  const xr = x * TILT.c + y * TILT.s;
  const yr = -x * TILT.s + y * TILT.c;
  const on = Math.abs(Math.hypot(xr / ORBIT.a, yr / ORBIT.b) - 1) < 0.045;
  const nx = ORBIT.a * Math.cos(0.32) * TILT.c - ORBIT.b * Math.sin(0.32) * TILT.s;
  const ny = ORBIT.a * Math.cos(0.32) * TILT.s + ORBIT.b * Math.sin(0.32) * TILT.c;
  const n = len(x - nx, y - ny);
  if (n < 3.4) return { c: n < 2 ? "@" : "#", s: true };
  if (x * x + y * y < GLOBE.r ** 2) {
    if (on && yr > 0) return { c: ":" };
    const z = Math.sqrt(GLOBE.r ** 2 - x * x - y * y);
    const lum = (x * LIGHT[0] + y * LIGHT[1] + z * LIGHT[2]) / GLOBE.r;
    return lum > 0.02 ? { v: 0.06 + lum * 0.86 } : null;
  }
  return on ? { c: "." } : null;
};

/* ---------- Solana: privacy rings, the private balance in the middle ---------- */

const solana: Shape = (px, y) => {
  const x = px - 14;
  const d = len(x, y);
  if (d < 5.4) return { v: 1.05 - d / 14, s: true };
  const i = Math.round(d / 9);
  if (i < 2 || Math.abs(d - i * 9) > 1.35) return null;
  const keep = 1.12 - i * 0.075;
  if (grain(x, y) > keep) return null;
  return { c: i < 3 ? "O" : i < 5 ? "o" : i < 7 ? ":" : "." };
};

/* ---------- Starknet: a four-point star, sealed at the centre, in an empty sky ---------- */

const starknet: Shape = (px, y) => {
  const x = px + 10;
  const R = 46;
  const v = 1 - (Math.cbrt(x * x) + Math.cbrt(y * y)) / Math.cbrt(R * R);
  const d = len(x, y);
  if (d < 4.2) return { c: "@", s: true };
  if (v > 0) return { v: 0.12 + v * 1.25 };
  // A second, smaller star, and dust.
  const sx = px - 40;
  const sy = y + 18;
  const w = 1 - (Math.cbrt(sx * sx) + Math.cbrt(sy * sy)) / Math.cbrt(13 * 13);
  if (w > 0) return { v: 0.15 + w };
  return grain(px, y) > 0.99 ? { c: "." } : null;
};

/* ---------- Build: your app on the SDK on private money ---------- */

const build: Shape = (x, y) => {
  // Three slabs seen from above, front to back; the lowest is the private one.
  for (const [i, cy] of [-18, 0, 18].entries()) {
    const at = (dy: number) => Math.abs(x) / 46 + Math.abs(y - cy - dy) / 11;
    const s = i === 2;
    if (at(0) < 1) return { c: i === 0 ? ":" : i === 1 ? "+" : "#", s };
    if (y > cy && at(4) < 1) return { c: i === 0 ? "." : i === 1 ? "-" : "=", s };
  }
  return null;
};

/* ---------- ACP: two agents, the job between them in the open, the money sealed ---------- */

const acp: Shape = (x, y) => {
  for (const cx of [-44, 44]) {
    const d = len(x - cx, y);
    if (d < 13) {
      const z = Math.sqrt(169 - d * d) / 13;
      const lum = clamp((-(x - cx) * 0.045 - y * 0.05 + z) * 0.72);
      return { v: 0.14 + lum * 0.8 };
    }
    if (Math.abs(d - 19) < 0.9) return { c: "." };
  }
  if (Math.abs(x) + Math.abs(y) * 0.9 < 11) return { c: Math.abs(x) + Math.abs(y) * 0.9 < 6 ? "@" : "#", s: true };
  if (y === 0 && Math.abs(x) < 24 && mod(x, 3) === 0) return { c: "-" };
  return null;
};

/* ---------- Agent payments: payments come to a check, and go on private ---------- */

const agents: Shape = (x, y) => {
  if (Math.abs(x) < 2) return { c: "|" };
  if (mod(y + 36, 8) !== 4) return null;
  const lane = (y + 36) / 8;
  const step = mod(x + Math.floor(lane) * 5, 9);
  if (step > 2) return null;
  if (x > 0) return { c: step === 1 ? "@" : "o", s: true };
  return grain(x, y) < 1.05 - Math.abs(x) / 90 ? { c: step === 1 ? "o" : "." } : null;
};

/* ---------- Mainnet: first light over the horizon ---------- */

const mainnet: Shape = (x, y) => {
  const H = 14;
  if (y === H) return { c: "_" };
  const d = len(x, y - H);
  if (y < H) {
    if (d < 32) {
      const row = (H - y) / 2;
      if (row <= 9 && row % 3 === 0) return null;
      return { v: 0.42 + (1 - d / 32) * 0.58 };
    }
    // Light thinning out into the sky.
    return grain(x, y) > 0.55 + (d - 32) / 48 ? { c: "." } : null;
  }
  const row = (y - H) / 2;
  const w = 40 - row * 3 + 5 * Math.sin(row * 2.1);
  return Math.abs(x) < w && mod(x + row * 3, 4) < 3 ? { c: row < 3 ? "=" : row < 6 ? "-" : "." } : null;
};

/* ---------- No operator: an eye that is closed ---------- */

const operator: Shape = (x, y) => {
  const lid = (u: number) => 14 * (1 - (u / 52) ** 2) - 8;
  if (Math.abs(x) > 52) return null;
  const at = y - lid(x);
  if (at >= -1 && at < 2.2) return { c: Math.abs(x) > 44 ? "=" : "#" };
  if (at >= 2.2 && at < 4) return { c: ":" };
  // Lashes, leaning out from the middle.
  if (at > 4 && at < 18) {
    for (let k = -5; k <= 5; k++) {
      const root = k * 9;
      const lean = root * 0.016;
      const long = 15 - Math.abs(k) * 1.3;
      if (at < long && Math.abs(x - root - lean * at) < 0.9) return { c: at < long * 0.6 ? "|" : ":" };
    }
  }
  return null;
};

/* ---------- Tempo: steady waves, one payment on them sealed ---------- */

const tempo: Shape = (x, y) => {
  const wave = (u: number) => 6 * Math.sin((2 * Math.PI * u) / 54);
  if (len(x - 13.5, y - 6) < 4.4) return { c: "@", s: true };
  for (let k = -3; k <= 3; k++) {
    const d = Math.abs(y - k * 13 - wave(x + k * 3));
    if (d < 1.2) return { c: k === 0 ? "#" : Math.abs(k) === 1 ? "+" : Math.abs(k) === 2 ? "-" : "." };
  }
  return null;
};

const SHAPES: Record<CoverId, { shape: Shape; ground: CoverGround }> = {
  finance: { shape: finance, ground: "ink" },
  yield: { shape: yieldShares, ground: "mint" },
  paper: { shape: paper, ground: "paper" },
  quantum: { shape: quantum, ground: "ink" },
  starknet: { shape: starknet, ground: "paper" },
  solana: { shape: solana, ground: "mint" },
  build: { shape: build, ground: "paper" },
  acp: { shape: acp, ground: "ink" },
  agents: { shape: agents, ground: "paper" },
  mainnet: { shape: mainnet, ground: "ink" },
  operator: { shape: operator, ground: "mint" },
  tempo: { shape: tempo, ground: "paper" },
};

export const coverGround = (id: CoverId): CoverGround => SHAPES[id].ground;

/** Every cover, drawn once when the module loads. */
export const COVERS = Object.fromEntries(
  (Object.keys(SHAPES) as CoverId[]).map((id) => [id, draw(SHAPES[id].shape)]),
) as Record<CoverId, CoverSeg[][]>;
