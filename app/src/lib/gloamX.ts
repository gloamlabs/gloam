/** Gloam's public X profile. Telegram and npm have separate names. */
export const GLOAM_X = "gloamfi";
export const X_HANDLE = `@${GLOAM_X}`;
export const X_URL = `https://x.com/${GLOAM_X}`;

/** Keep archived submissions intact, including their original text offsets. */
export function currentGloamLink(href: string): string {
  return href
    .replace(/[\u200b-\u200d\u2063]+$/u, "")
    .replace(/^https?:\/\/x\.com\/hashtag\/(?:gloamtrade|gloam01)$/i, "https://x.com/hashtag/Gloam")
    .replace(/^https?:\/\/(?:www\.)?github\.com\/gloamtrade\/(?:gloam|glo…)(?=[/?#]|$)/i, "https://github.com/gloamlabs/gloam")
    .replace(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/@?(?:gloamtrade|gloam01)(?=[/?#]|$)/i, X_URL);
}

/** Apply after slicing an article by its original link offsets. Keep npm scopes intact. */
export function currentGloamText(text: string): string {
  return text
    .replace(/\b(x|twitter)\.com\/@?(?:gloamtrade|gloam01)\b/gi, "x.com/" + GLOAM_X)
    .replace(/\bgloamtrade\/(?:gloam\b|glo…)/gi, "gloamlabs/gloam")
    .replace(/@(?:gloamtrade|gloam01)\b(?!\/)/gi, X_HANDLE)
    .replace(/(?<![@/])\b(?:gloamtrade|gloam01)\b(?!\/)/gi, "Gloam");
}
