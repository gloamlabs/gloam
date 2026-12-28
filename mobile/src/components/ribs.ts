/**
 * The one idea in the app's look, drawn on the GPU: 36 thin lines are the balance
 * over time, and the same 36 lines widen into ribbed glass that covers the number.
 *
 * Every pixel finds the rib it is in and is painted as that rib: a thin line at
 * q 0, a lens at q 1. A lens shows a squeezed slice of what is behind it, with a
 * light edge on its left and a shaded one on its right.
 */
const shader = (lines: number, uniforms: string, behind: string, drawn = 'float3 drawn(float3 line, float i) { return line; }') => `
${uniforms}
uniform float2 size;   // points
uniform float px;      // one device pixel, in points
uniform float q;       // 0 lines, 1 glass
uniform float spread;  // how far a rib bends what is behind it
uniform float corner;  // the glass's corner radius once whole
uniform float night;   // 1 in dark mode
uniform float v[${lines}];   // each line's height, points
uniform float3 ink;
uniform float3 bar;
uniform float2 lit;    // the first and last line in ink; the others are grey

const float N = ${lines}.0;
const float LINE = 2.0;

float slow(float x) { x = clamp(x, 0.0, 1.0); float y = 2.0 - 2.0 * x; return x < 0.5 ? 4.0 * x * x * x : 1.0 - y * y * y / 2.0; }
float box(float2 p, float2 b, float r) { float2 k = abs(p) - b + r; return length(max(k, float2(0.0))) + min(max(k.x, k.y), 0.0) - r; }
float cover(float d) { return clamp(0.5 - d / px, 0.0, 1.0); }

${behind}
${drawn}

half4 main(float2 xy) {
  float pitch = size.x / N;
  float here = floor(xy.x / pitch);
  // A line sits a little off its rib's middle near the edges, so this rib and its two neighbours are looked at.
  float3 tall = float3(0.0);
  for (int i = 0; i < ${lines}; i++) {
    float f = float(i) - here;
    if (f == -1.0) { tall.x = v[i]; }
    if (f == 0.0) { tall.y = v[i]; }
    if (f == 1.0) { tall.z = v[i]; }
  }
  float3 sum = float3(0.0);
  float a = 0.0;
  for (int j = 0; j < 3; j++) {
    float i = here + float(j) - 1.0;
    if (i >= 0.0 && i < N) {
      float h = j == 0 ? tall.x : (j == 1 ? tall.y : tall.z);
      // The glass closes from the right, where today is.
      float u = q * 1.55 - (N - 1.0 - i) / N * 0.55;
      float rise = slow(u / 0.62);
      float wide = slow((u - 0.34) / 0.66);
      float glass = slow((u - 0.12) / 0.5);
      float w = mix(LINE, pitch, wide);
      float edge = i / (N - 1.0) * (size.x - w);
      float x0 = edge + ((i + 0.5) * pitch - w / 2.0 - edge) * min(1.0, glass * 2.0);
      float top = (size.y - h) * (1.0 - rise);
      float2 mid = float2(x0 + w / 2.0, (top + size.y) / 2.0);
      float c = cover(box(xy - mid, float2(w / 2.0, (size.y - top) / 2.0), w / 2.0 * (1.0 - wide)));
      if (c > 0.0) {
        float3 line = mix(bar, ink, clamp(i - lit.x + 1.0, 0.0, 1.0) * clamp(lit.y - i + 1.0, 0.0, 1.0));
        if (glass < 1.0) { line = drawn(line, i); }
        float3 col = line;
        if (glass > 0.0) {
          float t = clamp((xy.x - x0) / w * 2.0 - 1.0, -1.0, 1.0);
          float sx = clamp(x0 + w / 2.0 + sin(t * 1.35) * pitch * spread, 0.5, size.x - 0.5);
          col = seen(float2(sx, xy.y));
          float e = (t + 0.62) / 0.2;
          float hi = exp(-e * e) * 0.42 + max(0.0, 0.1 - 0.1 * t);
          float lo = max(0.0, t - 0.35);
          lo = lo * lo * 0.62;
          col = mix(col, night > 0.5 ? float3(0.812, 0.933, 0.855) : float3(1.0), hi * (night > 0.5 ? 0.34 : 1.0));
          col = mix(col, night > 0.5 ? float3(0.02, 0.039, 0.027) : float3(0.298, 0.518, 0.4), lo * (night > 0.5 ? 1.0 : 0.5));
          col = mix(line, col, glass);
        }
        sum += col * c;
        a += c;
      }
    }
  }
  a = min(a, 1.0);
  float r = corner * slow((q - 0.55) / 0.45);
  float inside = cover(box(xy - size / 2.0, size / 2.0, r));
  return half4(half3(min(sum, float3(1.0)) * inside), half(a * inside));
}
`;

/** Home's: 36 lines, over a picture of figures that stand in for the balance. */
export const RIBS = shader(
  36,
  `uniform shader behind;
uniform float way[36];  // a price's lines: 1 rose, -1 fell. 0 for every other line
uniform float3 up;
uniform float3 down;`,
  'float3 seen(float2 p) { return behind.eval(p).rgb; }',
  `float3 drawn(float3 line, float i) {
  for (int k = 0; k < 36; k++) {
    if (float(k) == i && way[k] != 0.0) { return way[k] > 0.0 ? up : down; }
  }
  return line;
}`,
);

/** How many ribs the pane over the whole app has. */
export const PANE_RIBS = 26;

/**
 * The pane over the whole app: the splash, the lock and the welcome before it opens.
 * Only soft light is behind it, worked out here, so the first frame needs nothing loaded.
 */
export const PANE = shader(
  PANE_RIBS,
  '',
  `
float3 seen(float2 p) {
  float2 up = float2(size.x, -size.y);
  float t = clamp(dot(p - float2(0.0, size.y), up) / dot(up, up), 0.0, 1.0);
  float3 a = night > 0.5 ? float3(0.071, 0.141, 0.106) : float3(0.945, 0.973, 0.953);
  float3 b = night > 0.5 ? float3(0.114, 0.239, 0.173) : float3(0.835, 0.918, 0.863);
  float3 c = night > 0.5 ? float3(0.200, 0.400, 0.290) : float3(0.706, 0.847, 0.757);
  float m = night > 0.5 ? 0.45 : 0.5;
  float3 col = t < m ? mix(a, b, t / m) : mix(b, c, (t - m) / (1.0 - m));
  float far = clamp(length(p - size * float2(0.78, 0.16)) / (max(size.x, size.y) * 0.62), 0.0, 1.0);
  return mix(col, night > 0.5 ? float3(0.455, 0.745, 0.580) : float3(1.0), (1.0 - far) * (night > 0.5 ? 0.5 : 0.95));
}`,
);

/** The splash picture's shape, in points. It fills the screen from the middle, so the pane drawn after it does the same. */
export const SPLASH = { width: 440, height: 956, mark: 84 };

/** Where that picture lands on a screen: its scale, and how much of it is off each side. */
export function fill(width: number, height: number) {
  const scale = Math.max(width / SPLASH.width, height / SPLASH.height);
  const w = SPLASH.width * scale;
  const h = SPLASH.height * scale;
  return { width: w, height: h, left: (width - w) / 2, top: (height - h) / 2, mark: SPLASH.mark * scale };
}

/** How long the lines take to become the glass, and the glass the lines. The shader does the easing, so these run straight. */
export const CLOSE_MS = 900;
export const LIFT_MS = 760;
