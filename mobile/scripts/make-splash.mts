/**
 * Draws the splash pictures from the app's own glass shader, so the picture the phone
 * shows first and the glass the app draws a moment later are the same thing.
 *
 *   npx tsx scripts/make-splash.mts      (writes assets/images/splash-glass*.png)
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PANE, PANE_RIBS, SPLASH } from '../src/components/ribs';

const require = createRequire(import.meta.url);
const bin = dirname(require.resolve('canvaskit-wasm/bin/full/canvaskit.js'));
const kit = await require('canvaskit-wasm/bin/full/canvaskit.js')({ locateFile: (f: string) => join(bin, f) });
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'images');
const PX = 3;

const effect = kit.RuntimeEffect.Make(PANE, (e: string) => {
  throw new Error(e);
});
const named: Record<string, number[]> = {};
for (const night of [0, 1]) {
  const surface = kit.MakeSurface(SPLASH.width * PX, SPLASH.height * PX);
  const canvas = surface.getCanvas();
  canvas.scale(PX, PX);
  Object.assign(named, { size: [SPLASH.width, SPLASH.height], px: [1 / PX], q: [1], spread: [4], corner: [0], night: [night], v: Array(PANE_RIBS).fill(0), ink: [0, 0, 0], bar: [0, 0, 0] });
  const flat: number[] = [];
  for (let i = 0; i < effect.getUniformCount(); i++) flat.push(...named[effect.getUniformName(i)]);
  const paint = new kit.Paint();
  paint.setShader(effect.makeShader(flat));
  canvas.drawRect(kit.LTRBRect(0, 0, SPLASH.width, SPLASH.height), paint);

  // The mark, as components/Mark draws it.
  const k = SPLASH.mark / 140;
  const x = (SPLASH.width - SPLASH.mark) / 2;
  const y = (SPLASH.height - SPLASH.mark) / 2;
  const tile = new kit.Paint();
  tile.setAntiAlias(true);
  const block = (l: number, t: number, s: number, r: number, hex: string) => {
    tile.setColor(kit.parseColorString(hex));
    canvas.drawRRect(kit.RRectXY(kit.XYWHRect(l, t, s, s), r, r), tile);
  };
  block(x, y, SPLASH.mark, 39.4 * k, night ? '#F4F5F6' : '#0B0C0E');
  block(x + 65.6 * k, y + 17.5 * k, 52.5 * k, 15.3 * k, night ? '#0B0C0E' : '#FFFFFF');

  surface.flush();
  const file = join(out, night ? 'splash-glass-dark.png' : 'splash-glass.png');
  writeFileSync(file, surface.makeImageSnapshot().encodeToBytes());
  console.log(file);
  surface.delete();
}
