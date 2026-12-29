/**
 * The shape of the ribbed-glass band on the whitepaper's cover and its share card:
 * a rising balance seen through glass. Each rib bends what is behind it, so the
 * line is there but cannot be read off. Plain numbers, so a page can draw it with
 * theme tokens and an image route with fixed colours.
 */

const r1 = (n: number) => Math.round(n * 10) / 10;

/** A smooth climb, 0 to 1, with two pauses in it. */
const climb = (t: number) => {
  const s = (a: number, b: number) => {
    const u = Math.min(1, Math.max(0, (t - a) / (b - a)));
    return u * u * (3 - 2 * u);
  };
  return 0.1 + 0.3 * s(0, 0.42) + 0.22 * s(0.34, 0.72) + 0.34 * s(0.62, 1.04);
};

export type GlassRib = { x: number; w: number; back: string; front: string };

export function glassRibs(width: number, height: number, ribs: number): GlassRib[] {
  const w = width / ribs;
  const reach = w * 2.6;
  const y = (x: number, k: number, lift: number) => r1(height * (1 - k * climb(x / width)) - lift);
  return Array.from({ length: ribs }, (_, i) => {
    const x0 = i * w;
    const mid = x0 + w / 2;
    const seen = (k: number, lift: number) =>
      `M${r1(x0)} ${y(mid - reach, k, lift)} L${r1(x0 + w)} ${y(mid + reach, k, lift)} V${height} H${r1(x0)} Z`;
    return { x: r1(x0), w: r1(w + 0.4), back: seen(1, height * 0.16), front: seen(0.86, 0) };
  });
}
