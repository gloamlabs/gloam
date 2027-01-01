import { createHash } from "node:crypto";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { kv1 } from "@/lib/partnersKv";

export const runtime = "nodejs";
const ttl = 30 * 86400;
const hex = /^[a-f0-9]{64}$/;
const reply = (status: number, body: object = {}) =>
  Response.json(
    { v: 1, ...body },
    {
      status,
      headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    },
  );

// Independent, expiring ciphertext mailbox. No wallet IDs, no query strings,
// no recovery credentials. A tombstone wins even over an in-flight upload.
export async function POST(req: Request) {
  try {
    if (!req.headers.get("content-type")?.startsWith("application/json")) return reply(415);
    const ip = clientIp(req);
    if (!(await hitRateLimit(ip, "phone-view", 90, Date.now(), 60, { failClosed: true })).allowed) return reply(429);
    const size = Number(req.headers.get("content-length"));
    if (size > 2_501_000) return reply(413);
    const reader = req.body?.getReader();
    if (!reader) return reply(400);
    let raw = "",
      length = 0;
    const decoder = new TextDecoder();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.length;
      if (length > 2_501_000) {
        await reader.cancel();
        return reply(413);
      }
      raw += decoder.decode(chunk.value, { stream: true });
    }
    raw += decoder.decode();
    if (raw.length > 2_501_000) return reply(413);
    const { op, id, write, packet, after } = JSON.parse(raw);
    if (typeof id !== "string" || !hex.test(id)) return reply(400);
    const key = "gloam:phone:v1:" + id;
    const stopped = key + ":off";
    if (
      op !== "read" &&
      (typeof write !== "string" || !hex.test(write) || createHash("sha256").update(write).digest("hex") !== id)
    )
      return reply(403);
    if (op === "stop") {
      if (!(await kv1(["GET", key]))) return reply(200);
      await kv1(["SET", stopped, "1", "EX", ttl + 60]);
      await kv1(["DEL", key]);
      return reply(200);
    }
    if (await kv1(["GET", stopped])) return reply(410);
    if (op === "read") {
      const entry = await kv1(["GET", key]);
      if (typeof entry !== "string") return reply(404);
      const value = JSON.parse(entry);
      return reply(200, value.at === after ? { same: true } : { packet: value });
    }
    if (op !== "start" && op !== "update") return reply(400);
    const { pub, blob, at } = packet ?? {};
    if (
      typeof pub !== "string" ||
      !hex.test(pub) ||
      typeof blob !== "string" ||
      blob.length > 2_500_000 ||
      !/^[\w-]{40,}$/.test(blob) ||
      !Number.isSafeInteger(at) ||
      Math.abs(at - Date.now()) > 300_000
    )
      return reply(400);
    if (op === "start") {
      if (
        !(await hitRateLimit(ip, "phone-start", 8, Date.now(), 86400, { failClosed: true, v6Bits: 48 })).allowed ||
        !(await hitRateLimit("all", "phone-global", 200, Date.now(), 86400, { failClosed: true })).allowed
      )
        return reply(429);
    } else {
      const old = await kv1(["GET", key]);
      if (typeof old !== "string") return reply(410);
      const previous = JSON.parse(old);
      if (previous.pub !== pub || previous.at >= at) return reply(409);
    }
    const ok = await kv1([
      "SET",
      key,
      JSON.stringify({ pub, blob, at }),
      "EX",
      ttl,
      ...(op === "start" ? ["NX"] : ["XX"]),
    ]);
    return reply(ok === "OK" ? 200 : 409);
  } catch (error) {
    return reply(error instanceof SyntaxError ? 400 : 503);
  }
}
