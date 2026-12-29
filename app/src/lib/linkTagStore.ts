/**
 * Daily totals for tagged links (lib/linkTags). Server only. One small hash per
 * UTC day, kept about 13 months: "x-payroll:visit" and "x-payroll:app", each a
 * number. Nothing else lives here.
 */
import { kv } from "@/lib/partnersKv";
import { isLinkTag, isTagStep, type LinkTag, type TagStep } from "@/lib/linkTags";

const PREFIX = "gloam:linktags:v1:";
const TTL_SEC = 400 * 24 * 60 * 60;

export type TagCounts = Record<TagStep, number>;
export type TagRow = { tag: LinkTag } & TagCounts & { /** The last UTC day it was opened. */ last: string };

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function addTag(tag: LinkTag, step: TagStep, now = Date.now()): Promise<void> {
  const key = `${PREFIX}${utcDay(now)}`;
  await kv([
    ["HINCRBY", key, `${tag}:${step}`, 1],
    ["EXPIRE", key, TTL_SEC],
  ]);
}

/** Every tag opened in the last `days` UTC days, most visits first. */
export async function readTags(days: number, now = Date.now()): Promise<TagRow[]> {
  const list = Array.from({ length: days }, (_, i) => utcDay(now - (days - 1 - i) * 86_400_000));
  const res = await kv(list.map((d) => ["HGETALL", `${PREFIX}${d}`]));
  const rows = new Map<LinkTag, TagRow>();
  list.forEach((day, i) => {
    const flat = Array.isArray(res[i]) ? (res[i] as unknown[]) : [];
    for (let j = 0; j + 1 < flat.length; j += 2) {
      const [tag, step] = String(flat[j]).split(":");
      const v = Number(flat[j + 1]) || 0;
      if (!isLinkTag(tag) || !isTagStep(step) || v <= 0) continue;
      const row = rows.get(tag) ?? { tag, visit: 0, app: 0, last: day };
      row[step] += v;
      row.last = day;
      rows.set(tag, row);
    }
  });
  return [...rows.values()].sort((a, b) => b.visit - a.visit || b.app - a.app || a.tag.localeCompare(b.tag));
}
