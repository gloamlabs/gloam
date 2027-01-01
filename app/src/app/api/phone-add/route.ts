import { createHash } from "node:crypto";
import { MAX_ENVELOPE, validEnvelope } from "@/lib/addPhoneProtocol";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { kv1 } from "@/lib/partnersKv";

export const runtime = "nodejs";

// Single-use mailbox for adding a phone (lib/addPhoneProtocol). It holds one
// sealed envelope for minutes, under the hash of a slot only the two devices
// can derive; every call proves the slot. It never sees a wallet address, a
// backup id or anything it could open. Kept apart from the read-only phone view.
const TTL_SEC = 15 * 60;
const MAX_BODY = MAX_ENVELOPE + 1_000;
const hex = /^[a-f0-9]{64}$/;
const reply = (status: number, body: object = {}) =>
  Response.json(
    { v: 1, ...body },
    { status, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } },
  );

export async function POST(req: Request) {
  try {
    if (!req.headers.get("content-type")?.startsWith("application/json")) return reply(415);
    if (Number(req.headers.get("content-length")) > MAX_BODY) return reply(413);
    const ip = clientIp(req);
    // a phone checks every few seconds while it waits
    if (!(await hitRateLimit(ip, "phone-add", 60, Date.now(), 60, { failClosed: true })).allowed) return reply(429);
    const raw = await req.text();
    if (raw.length > MAX_BODY) return reply(413);
    const { op, slot, envelope } = JSON.parse(raw) ?? {};
    if (typeof slot !== "string" || !hex.test(slot)) return reply(400);
    const key = "gloam:phone-add:v1:" + createHash("sha256").update(slot).digest("hex");

    if (op === "read") {
      const entry = await kv1(["GET", key]);
      if (typeof entry !== "string") return reply(404);
      const held = JSON.parse(entry);
      // the phone opened it and turned it down (a wrong code, a changed wallet)
      if (held?.refused === true) return reply(410);
      return reply(200, { envelope: held });
    }
    if (op === "done") {
      await kv1(["DEL", key]);
      return reply(200);
    }
    if (op === "refuse") {
      // only over an envelope that is there, so no one fills the store through this
      if (typeof (await kv1(["GET", key])) !== "string") return reply(404);
      await kv1(["SET", key, JSON.stringify({ refused: true }), "EX", TTL_SEC]);
      return reply(200);
    }
    if (op !== "put") return reply(400);
    if (!validEnvelope(envelope)) return reply(400);
    if (
      !(await hitRateLimit(ip, "phone-add-put", 10, Date.now(), 86400, { failClosed: true, v6Bits: 48 })).allowed ||
      !(await hitRateLimit("all", "phone-add-global", 500, Date.now(), 86400, { failClosed: true })).allowed
    )
      return reply(429);
    const { pub, at, blob } = envelope;
    // one envelope per slot: a second put, honest or not, is refused
    const ok = await kv1(["SET", key, JSON.stringify({ pub, at, blob }), "EX", TTL_SEC, "NX"]);
    return reply(ok === "OK" ? 200 : 409);
  } catch (error) {
    return reply(error instanceof SyntaxError ? 400 : 503);
  }
}
