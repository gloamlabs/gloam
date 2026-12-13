/**
 * A logo's <img> sources: the small WebP copies made next to its PNG
 * (scripts/brand/make-logo-webp.mjs), so a 256 px PNG is not sent to draw a
 * 34 px mark. Plain static files: no image service.
 *
 * Every PNG in these folders has both copies (scripts/selftest-logo-webp.mts),
 * so no list is shipped: the path says which. Marks are drawn at 16 to 56 px
 * and have 64 and 128 px copies, with the PNG (256 px or less) kept as the
 * choice for a dense screen drawing a big one; chain logos are drawn at 12 to
 * 32 px and have 48 and 96 px copies, as wide as their PNGs. Anything else (an
 * SVG, a picture from elsewhere) keeps its own src alone.
 *
 * `size` is the CSS width it is drawn at. Spread the result onto the <img>.
 */
const MARK = /^\/brand\/(?:logos|logos\/wallets|tokens|networks)\/[^/]+\.png$|^\/brand\/kit\/gloam-avatar-ink\.png$/;
const CHAIN = /^\/brand\/chains\/[^/]+\.png$/;

export function logoImg<S extends string | undefined>(src: S, size: number): { src: S; srcSet?: string; sizes?: string } {
  if (!src) return { src };
  const base = src.slice(0, -".png".length);
  if (MARK.test(src)) return { src, srcSet: `${base}-64.webp 64w, ${base}-128.webp 128w, ${src} 256w`, sizes: `${size}px` };
  if (CHAIN.test(src)) return { src, srcSet: `${base}-48.webp 48w, ${base}-96.webp 96w`, sizes: `${size}px` };
  return { src };
}
