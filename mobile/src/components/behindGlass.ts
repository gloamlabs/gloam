import { BlurStyle, Skia, TileMode, type SkFont, type SkImage } from '@shopify/react-native-skia';

const LIGHT = { from: ['#F1F8F3', '#D5EADC', '#B4D8C1'], glow: ['rgba(255,255,255,0.95)', 'rgba(255,255,255,0)'], ink: '#0B0C0E' };
const DARK = { from: ['#12241B', '#1D3D2C', '#33664A'], glow: ['rgba(116,190,148,0.5)', 'rgba(116,190,148,0)'], ink: '#EEF4F0' };

/** Words behind the glass: where their baseline starts. `x` may be 'middle', or 'end' for the right edge. */
export type Shape = { text: string; x: number | 'middle' | 'end'; y: number };

/**
 * The soft light behind the glass, and shapes of words standing in for what it covers, already
 * out of focus. Never the real words: a picture of the screen holds nothing to undo. Drawn once,
 * at 1x: nothing in it is sharp.
 */
export function behindGlass(w: number, h: number, night: boolean, face: SkFont | null, shapes: readonly Shape[], blur = 4): SkImage | null {
  const surface = Skia.Surface.Make(Math.ceil(w), Math.ceil(h));
  if (!surface) return null;
  const canvas = surface.getCanvas();
  const c = night ? DARK : LIGHT;
  const all = Skia.XYWHRect(0, 0, Math.ceil(w), Math.ceil(h));
  const paint = Skia.Paint();
  paint.setShader(Skia.Shader.MakeLinearGradient(Skia.Point(0, h), Skia.Point(w, 0), c.from.map((x) => Skia.Color(x)), night ? [0, 0.45, 1] : [0, 0.5, 1], TileMode.Clamp));
  canvas.drawRect(all, paint);
  paint.setShader(Skia.Shader.MakeRadialGradient(Skia.Point(w * 0.78, h * 0.16), Math.max(w, h) * 0.62, c.glow.map((x) => Skia.Color(x)), [0, 1], TileMode.Clamp));
  canvas.drawRect(all, paint);
  if (face) {
    const text = Skia.Paint();
    text.setColor(Skia.Color(c.ink));
    text.setMaskFilter(Skia.MaskFilter.MakeBlur(BlurStyle.Normal, blur, true));
    for (const s of shapes) {
      const wide = s.x === 'middle' || s.x === 'end' ? face.measureText(s.text).width : 0;
      canvas.drawText(s.text, s.x === 'middle' ? (w - wide) / 2 : s.x === 'end' ? w - wide - 14 : s.x, s.y, text, face);
    }
  }
  surface.flush();
  return surface.makeImageSnapshot();
}
