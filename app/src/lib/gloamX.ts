/** Gloam's public X profile. Telegram and npm have separate names. */
export const GLOAM_X = "gloam01";
export const X_HANDLE = `@${GLOAM_X}`;
export const X_URL = `https://x.com/${GLOAM_X}`;

/** Keep archived submissions intact, including their original text offsets. */
export function currentGloamLink(href: string): string {
  return href.replace(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/gloamtrade(?=[/?#]|$)/i, X_URL);
}

/** Apply after slicing an article by its original link offsets. Keep npm scopes intact. */
export function currentGloamText(text: string): string {
  return text
    .replace(/\b(x|twitter)\.com\/gloamtrade\b/gi, "x.com/" + GLOAM_X)
    .replace(/\bgloamtrade\/gloam\b/gi, "gloamlabs/gloam")
    .replace(/@gloamtrade\b(?!\/)/gi, X_HANDLE)
    .replace(/(?<![@/])\bgloamtrade\b(?!\/)/gi, "Gloam");
}
