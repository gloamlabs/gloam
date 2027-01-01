/**
 * A Gloam address cut down for a line of text, to characters that tell two apart.
 *
 * Every gloamr1 address starts with the same 36 characters (the form of its key), so its
 * first ones say nothing about whose it is: an address made to look like a friend's only
 * had to match the end. Those are left out, and `ends` characters of what differs are
 * shown from each side.
 */
const SAME = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE';

export function shortTag(tag: string, ends = 8): string {
  const m = /^(gloamr[0-9]+)\.(.+)$/.exec(tag.trim());
  if (!m) return tag.length > 22 ? `${tag.slice(0, 12)}…${tag.slice(-4)}` : tag;
  const own = m[2].startsWith(SAME) ? m[2].slice(SAME.length) : m[2];
  return own.length > ends * 2 + 1 ? `${m[1]}…${own.slice(0, ends)}…${own.slice(-ends)}` : tag;
}
