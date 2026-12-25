/**
 * Tags on the links Gloam posts: https://www.gloam.trade/payroll?c=x-payroll.
 *
 * A tag says where a link was posted and what the post was about, and nothing
 * else. Both halves come from the short lists below, so a tag cannot be made
 * for one person: every reader of a post gets the same one, and the server
 * refuses any other. What is counted is "add 1 to today's total for this tag",
 * once when the page opens and once if that visit goes on to open the app. No
 * cookie, no id, nothing kept in the browser (components/LinkTagCount).
 *
 * To count a new idea, add it to TAG_IDEAS. Old ones stay, or their past
 * totals stop showing in the admin.
 */

export const TAG_CHANNELS = {
  x: "X",
  email: "Email",
  tg: "Telegram",
  dm: "Direct message",
  yt: "YouTube",
  reddit: "Reddit",
  li: "LinkedIn",
  blog: "Article",
} as const;

export const TAG_IDEAS = {
  payroll: "Payroll",
  xray: "Wallet X-ray",
  send: "Send privately",
  agents: "Agents",
  quantum: "Post-quantum",
  hunt: "Hunt",
  news: "News",
} as const;

export type TagChannel = keyof typeof TAG_CHANNELS;
export type TagIdea = keyof typeof TAG_IDEAS;
export type LinkTag = `${TagChannel}-${TagIdea}`;

/** `visit`: the page opened from the link. `app`: that same visit then opened the app. */
export type TagStep = "visit" | "app";
export const TAG_STEPS: readonly TagStep[] = ["visit", "app"];

/** The query parameter a tag travels in. */
export const TAG_PARAM = "c";

export const CHANNEL_KEYS = Object.keys(TAG_CHANNELS) as TagChannel[];
export const IDEA_KEYS = Object.keys(TAG_IDEAS) as TagIdea[];

export function isLinkTag(v: unknown): v is LinkTag {
  if (typeof v !== "string") return false;
  const [channel, idea, more] = v.split("-");
  return more === undefined && Object.hasOwn(TAG_CHANNELS, channel) && idea !== undefined && Object.hasOwn(TAG_IDEAS, idea);
}

export function isTagStep(v: unknown): v is TagStep {
  return v === "visit" || v === "app";
}

/** "X, Payroll" for a tag. */
export function tagName(tag: LinkTag): string {
  const [channel, idea] = tag.split("-") as [TagChannel, TagIdea];
  return `${TAG_CHANNELS[channel]}, ${TAG_IDEAS[idea]}`;
}

/** The address to post: a page of the site with its tag. */
export function taggedLink(path: string, channel: TagChannel, idea: TagIdea): string {
  const url = new URL(path, "https://www.gloam.trade");
  url.searchParams.set(TAG_PARAM, `${channel}-${idea}`);
  return url.toString();
}

/** The tag an address carries, and the address without it. Null when it has none we know. */
export function readTag(href: string): { tag: LinkTag; clean: string } | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const tag = url.searchParams.get(TAG_PARAM)?.toLowerCase();
  if (!isLinkTag(tag)) return null;
  // cut the one parameter out as text, so nothing else in the address is written differently
  const query = url.search
    .slice(1)
    .split("&")
    .filter((part) => part.split("=")[0] !== TAG_PARAM)
    .join("&");
  return { tag, clean: `${url.pathname}${query ? `?${query}` : ""}${url.hash}` };
}

/** Whether a path is the app's, not the site's. */
export function isAppPath(path: string): boolean {
  return /^\/app(?:[/?#]|$)/.test(path);
}
