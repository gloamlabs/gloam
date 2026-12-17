/**
 * Self-test: admin sign-in fails closed when its try count can't be kept.
 *
 * The code tries are counted in Redis, shared by every instance. When Redis
 * does not answer, answers an error, or a production build has none, a try is
 * refused with a 503 and the code is never checked, the right code included: a
 * count in one instance's memory would let a guesser spread tries across
 * instances. With Redis answering, tries are held to 5 a minute per IP.
 *
 * 17 December sweep: an IPv6 client counted per /64, so one /48 (65,536 /64s)
 * got 65,536 times the tries, with no ceiling across addresses. Now an IPv6
 * client counts by its /48, and ADMIN_FAILS_PER_HOUR wrong codes across every
 * IP lock sign-in for the rest of that hour and the next. A short code still
 * signs in; the server warns about it, never saying the code.
 *
 * fetch is stubbed as an Upstash REST pipeline; nothing leaves this process.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-admin-login-limit.mts
 */
import assert from "node:assert/strict";
import Module from "node:module";
import { fileURLToPath } from "node:url";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};

const env = process.env as Record<string, string | undefined>;
env.NODE_ENV = "test";
env.GLOAM_RATE_LIMIT_KEY = "ab".repeat(32);
env.ADMIN_ACCESS_CODE = "a-long-random-admin-code-for-the-login-limit-test";
const CODE = env.ADMIN_ACCESS_CODE;

type Redis = "up" | "down" | "throws" | "error";
let redis: Redis = "up";
const counts = new Map<string, number>();
let redisCalls = 0;
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  if (!url.startsWith("https://redis.test/")) throw new Error(`selftest-admin-login-limit: no network calls allowed (${url})`);
  redisCalls++;
  if (redis === "down") return new Response("unavailable", { status: 503 });
  if (redis === "throws") throw new TypeError("fetch failed");
  const cmds = JSON.parse(String(init?.body ?? "[]")) as (string | number)[][];
  if (redis === "error") return new Response(JSON.stringify(cmds.map(() => ({ error: "ERR max daily request limit exceeded" }))), { status: 200 });
  return new Response(
    JSON.stringify(
      cmds.map((c) => {
        if (c[0] === "GET") return { result: counts.get(String(c[1])) ?? null };
        if (c[0] !== "INCR") return { result: 1 };
        const n = (counts.get(String(c[1])) ?? 0) + 1;
        counts.set(String(c[1]), n);
        return { result: n };
      }),
    ),
    { status: 200 },
  );
}) as typeof fetch;

const warn = console.warn;
const warnings: string[] = [];
console.warn = (...a: unknown[]) => void warnings.push(a.map(String).join(" "));

const { POST: login } = await import("../src/app/api/admin/login/route");
const { ADMIN_COOKIE, ADMIN_FAILS_PER_HOUR } = await import("../src/lib/adminAuth");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const tryCode = (code: string, ip: string) =>
  login(
    new Request("http://localhost:3000/api/admin/login", {
      method: "POST",
      body: JSON.stringify({ code }),
      headers: { host: "localhost:3000", origin: "http://localhost:3000", "content-type": "application/json", "x-forwarded-for": ip },
    }),
  );
const cookieSet = (res: Response) => (res.headers.get("set-cookie") ?? "").includes(`${ADMIN_COOKIE}=`);

function useRedis(on: boolean) {
  if (on) {
    env.UPSTASH_REDIS_REST_URL = "https://redis.test";
    env.UPSTASH_REDIS_REST_TOKEN = "test-token";
  } else {
    delete env.UPSTASH_REDIS_REST_URL;
    delete env.UPSTASH_REDIS_REST_TOKEN;
  }
}

await test("Redis answering: the count is shared, five tries a minute per IP, the right code signs in", async () => {
  useRedis(true);
  redis = "up";
  redisCalls = 0;
  for (let i = 0; i < 5; i++) assert.equal((await tryCode("wrong", "198.51.100.60")).status, 401, `try ${i + 1}`);
  const sixth = await tryCode(CODE, "198.51.100.60");
  assert.equal(sixth.status, 429, "the sixth try is refused, the right code too");
  assert.ok(Number(sixth.headers.get("retry-after")) > 0);
  assert.ok(!cookieSet(sixth));
  assert.ok(redisCalls >= 6, "counted in Redis");
  const ok = await tryCode(CODE, "198.51.100.61");
  assert.equal(ok.status, 200, "another IP signs in");
  assert.ok(cookieSet(ok));
});

for (const mode of ["down", "throws", "error"] as const) {
  await test(`Redis ${mode === "down" ? "answering 503" : mode === "throws" ? "not answering" : "refusing the command"}: 503, the code is never checked`, async () => {
    useRedis(true);
    redis = mode;
    warnings.length = 0;
    for (let i = 0; i < 12; i++) {
      const res = await tryCode(i % 2 ? CODE : "wrong", `198.51.100.${70 + (mode === "down" ? 0 : mode === "throws" ? 1 : 2)}`);
      assert.equal(res.status, 503, `try ${i + 1}`);
      assert.ok(!cookieSet(res), "no session");
      assert.equal(res.headers.get("retry-after"), "30");
      const j = (await res.json()) as { ok: boolean; error: string };
      assert.equal(j.ok, false);
      assert.match(j.error, /paused/);
    }
    assert.ok(warnings.some((w) => w.includes("gloam_admin_login_unavailable")), "said why");
    assert.ok(!warnings.some((w) => w.includes(CODE) || w.includes("test-token")), "never the code or the token");
  });
}

await test("Redis back: tries count again from where Redis left them", async () => {
  redis = "up";
  const res = await tryCode(CODE, "198.51.100.62");
  assert.equal(res.status, 200);
});

await test("a production build with no Redis: 503, never a count in memory", async () => {
  useRedis(false);
  env.NODE_ENV = "production";
  try {
    for (let i = 0; i < 8; i++) {
      const res = await tryCode(CODE, "198.51.100.80");
      assert.equal(res.status, 503, `try ${i + 1}`);
      assert.ok(!cookieSet(res));
    }
  } finally {
    env.NODE_ENV = "test";
  }
});

await test("local development with no Redis: counted in memory, still five a minute", async () => {
  useRedis(false);
  for (let i = 0; i < 5; i++) assert.equal((await tryCode("wrong", "198.51.100.90")).status, 401);
  assert.equal((await tryCode(CODE, "198.51.100.90")).status, 429);
  assert.equal((await tryCode(CODE, "198.51.100.91")).status, 200);
});

await test("IPv6: one /48 is one client, so walking its /64s gets no fresh tries", async () => {
  useRedis(true);
  redis = "up";
  const statuses: number[] = [];
  // the sweep's walk: a new /64 for every try, all inside 2001:db8:aaaa::/48
  for (let p = 0; p < 40; p++) statuses.push((await tryCode("wrong", `2001:db8:aaaa:${(p + 2).toString(16)}::1`)).status);
  assert.equal(statuses.filter((x) => x === 401).length, 5, "five tries a minute for the whole /48");
  assert.equal(statuses.filter((x) => x === 429).length, 35);
  const right = await tryCode(CODE, "2001:db8:aaaa:ffff::1");
  assert.equal(right.status, 429, "the right code from a fresh /64 in the same /48 waits too");
  assert.ok(!cookieSet(right));
  assert.equal((await tryCode(CODE, "2001:db8:bbbb:1::1")).status, 200, "another /48 signs in");
});

const realNow = Date.now;
const at = (ms: number) => (Date.now = () => ms);
// a fixed hour, well inside it, so each step below lands where it says
const H = Math.floor(realNow() / 3_600_000) * 3_600_000 + 3 * 3_600_000 + 60_000;

await test(`${ADMIN_FAILS_PER_HOUR} wrong codes an hour across every IP lock sign-in for the rest of the hour and the next`, async () => {
  useRedis(true);
  redis = "up";
  warnings.length = 0;
  try {
    at(H);
    let wrong = 0;
    for (let i = 0; wrong < ADMIN_FAILS_PER_HOUR; i++) {
      // a fresh address for every guess, IPv4 and IPv6 /48s alike
      const ip = i % 2 ? `203.0.${Math.floor(i / 250)}.${i % 250}` : `2001:db8:${(0x100 + i).toString(16)}::1`;
      const res = await tryCode(`guess-${i}`, ip);
      assert.equal(res.status, 401, `guess ${i + 1}`);
      wrong++;
    }
    const locked = await tryCode(CODE, "198.51.100.120");
    assert.equal(locked.status, 429, "the right code is refused once the cap is reached");
    assert.ok(!cookieSet(locked));
    assert.match(((await locked.json()) as { error: string }).error, /locked/);
    const wait = Number(locked.headers.get("retry-after"));
    assert.ok(wait > 3_600 && wait <= 7_200, `locked until the end of the next hour (${wait} s)`);
    assert.equal(warnings.filter((w) => w.includes("gloam_admin_login_locked")).length, 1, "said once");
    assert.ok(!warnings.some((w) => w.includes(CODE)), "never the code");
    at(H + 3_600_000);
    assert.equal((await tryCode(CODE, "198.51.100.121")).status, 429, "still locked the next hour");
    at(H + 2 * 3_600_000);
    assert.equal((await tryCode(CODE, "198.51.100.122")).status, 200, "open again the hour after");
  } finally {
    Date.now = realNow;
  }
});

await test("Redis failing on the lock read: 503, the code is never checked", async () => {
  useRedis(true);
  redis = "throws";
  try {
    at(H + 5 * 3_600_000);
    const res = await tryCode(CODE, "198.51.100.130");
    assert.equal(res.status, 503);
    assert.ok(!cookieSet(res));
  } finally {
    Date.now = realNow;
    redis = "up";
  }
});

await test("a short code still signs in; the server warns once, without the code", async () => {
  useRedis(true);
  redis = "up";
  warnings.length = 0;
  const longCode = env.ADMIN_ACCESS_CODE;
  env.ADMIN_ACCESS_CODE = "short-1234";
  try {
    at(H + 6 * 3_600_000);
    assert.equal((await tryCode("short-1234", "198.51.100.140")).status, 200);
    assert.equal((await tryCode("short-1234", "198.51.100.141")).status, 200);
    assert.equal(warnings.filter((w) => w.includes("gloam_admin_code_short")).length, 1, "warned once");
    assert.ok(!warnings.some((w) => w.includes("short-1234") || /"length"/.test(w)), "never the code or its length");
  } finally {
    env.ADMIN_ACCESS_CODE = longCode;
    Date.now = realNow;
  }
});

console.warn = warn;
console.log(`\nadmin login limit: ${passed} passed`);
