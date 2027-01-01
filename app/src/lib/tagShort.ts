/**
 * A Gloam address in one line of text, by the characters that tell two apart (the phone's
 * src/money/tag.ts). Every gloamr1 address starts with the same 36 characters, the form of
 * its key, so a start made of those says nothing about whose it is. They are left out.
 */
const SAME = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE";

export function tagEnds(tag: string, ends = 8): string {
  const t = tag.trim();
  const m = /^(gloamr[0-9]+)\.(.+)$/.exec(t);
  if (!m) return t.length > 22 ? `${t.slice(0, 12)}…${t.slice(-6)}` : t;
  const own = m[2]!.startsWith(SAME) ? m[2]!.slice(SAME.length) : m[2]!;
  return own.length > ends * 2 + 1 ? `${m[1]}…${own.slice(0, ends)}…${own.slice(-ends)}` : t;
}
