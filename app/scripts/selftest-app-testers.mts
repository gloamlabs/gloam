/**
 * Applying to test the phone app (gloam.trade/testers): the rules the form and
 * the server share, one application per email, what an answer gives away, and
 * the admin's view of both rounds.
 *
 * Run from app/: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-app-testers.mts
 */
import assert from "node:assert/strict";
import Module from "node:module";
import { fileURLToPath } from "node:url";

// the admin check the route imports is server-only, and reads next/headers; stub both as the other route tests do
const STUBS: Record<string, string> = {
  "server-only": fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url)),
  "next/headers": fileURLToPath(new URL("./next-headers-stub.cjs", import.meta.url)),
};
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return STUBS[req] ?? resolve.call(this, req, ...rest);
};

const env = process.env as Record<string, string | undefined>;
env.NODE_ENV = "test";
env.GLOAM_PARTNERS_STORE = "memory";
delete env.UPSTASH_REDIS_REST_URL;
delete env.UPSTASH_REDIS_REST_TOKEN;
env.ADMIN_ACCESS_CODE = "a-long-random-admin-code-for-the-app-testers-selftest";

const rules = await import("../src/lib/appTesters");
const store = await import("../src/lib/appTestersStore");
const old = await import("../src/lib/testers");
const route = await import("../src/app/api/testers/route");
const { kv } = await import("../src/lib/partnersKv");
const { ADMIN_COOKIE, createAdminSession } = await import("../src/lib/adminAuth");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const good = { phone: "iphone", name: "Ada", email: "ada@example.com", telegram: "@ada_test", uses: ["pay"] };
const fieldOf = (over: Record<string, unknown>) => {
  try {
    rules.parseAppTesterInput({ ...good, ...over });
    return null;
  } catch (e) {
    assert.ok(e instanceof rules.AppTesterInputError);
    return e.field;
  }
};
const post = (body: unknown, headers: Record<string, string> = {}) =>
  route.POST(
    new Request("https://www.gloam.trade/api/testers", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.90", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

await test("a full application is tidied and kept", () => {
  assert.deepEqual(
    rules.parseAppTesterInput({
      phone: "android",
      model: "  Galaxy   S24 ",
      name: " Ada\nL ",
      email: " Ada@Example.com ",
      telegram: "https://t.me/ada_test?x=1",
      x: "https://x.com/ada/status/1",
      uses: ["other", "pay", "nonsense", "pay"],
      note: "hello",
      address: "0xabc",
      extra: 1,
    }),
    {
      phone: "android",
      model: "Galaxy S24",
      name: "Ada L",
      email: "ada@example.com",
      telegram: "ada_test",
      x: "ada",
      uses: ["pay", "other"],
      note: "hello",
    },
  );
});

await test("what is missing or wrong is named by its field", () => {
  assert.equal(fieldOf({}), null);
  assert.equal(fieldOf({ phone: undefined }), "phone");
  assert.equal(fieldOf({ phone: "windows" }), "phone");
  assert.equal(fieldOf({ name: "  " }), "name");
  for (const email of ["", "ada", "ada@", "a b@example.com", "ada@example", 5, "ada@example.com, eve@example.com"]) assert.equal(fieldOf({ email }), "email", String(email));
  for (const telegram of ["", "abc", "ada test"]) assert.equal(fieldOf({ telegram }), "telegram", telegram);
  assert.equal(fieldOf({ x: "way_too_long_for_an_x_handle" }), "x");
  for (const uses of [undefined, [], "pay", ["nonsense"]]) assert.equal(fieldOf({ uses }), "uses");
  for (const raw of [null, 5, "text", []]) assert.throws(() => rules.parseAppTesterInput(raw), rules.AppTesterInputError);
});

await test("one application per email, and the first one stays", async () => {
  const input = rules.parseAppTesterInput(good);
  const both = await Promise.all([store.saveAppTester(input), store.saveAppTester(input)]);
  assert.deepEqual(both.map((r) => r.duplicate).sort(), [false, true]);
  const again = await store.saveAppTester(rules.parseAppTesterInput({ ...good, email: "ADA@example.com", name: "Someone else", phone: "android" }));
  assert.equal(again.duplicate, true);
  const apps = await store.listAppTesters();
  assert.equal(apps.length, 1);
  assert.equal(apps[0]!.name, "Ada");
  assert.equal(apps[0]!.phone, "iphone");
});

await test("the answer says only whether the email had applied", async () => {
  const body = { ...good, email: "bea@example.com", phone: "android", uses: ["payroll", "links"], note: "=1+1" };
  const first = await post(body);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { ok: true, data: { duplicate: false } });
  assert.deepEqual(await (await post(body)).json(), { ok: true, data: { duplicate: true } });
});

await test("a bot, a page elsewhere and a bad field are turned away and nothing is kept", async () => {
  const before = (await store.listAppTesters()).length;
  const bot = await post({ ...good, email: "bot@example.com", hp: "x" });
  assert.deepEqual(await bot.json(), { ok: true, data: { duplicate: false } });
  assert.equal((await post({ ...good, email: "cross@example.com" }, { "sec-fetch-site": "cross-site" })).status, 403);
  const bad = await post({ ...good, email: "nope" });
  assert.equal(bad.status, 400);
  assert.equal(((await bad.json()) as { error: { field: string } }).error.field, "email");
  assert.equal((await post("{nope")).status, 400);
  assert.equal((await post({ ...good, email: "long@example.com", note: "x".repeat(5_000) })).status, 413);
  assert.equal((await store.listAppTesters()).length, before);
});

await test("one connection can only send so many applications an hour", async () => {
  const ip = { "x-forwarded-for": "203.0.113.91" };
  const codes: number[] = [];
  for (let i = 0; i < 12; i++) codes.push((await post({ ...good, email: `flood${i}@example.com` }, ip)).status);
  assert.deepEqual(codes, [...Array(10).fill(200), 429, 429]);
});

await test("the two rounds are kept apart, and the spreadsheet has no live formulas", async () => {
  assert.equal((await old.listTesterApplications()).length, 0);
  const csv = store.appTestersCsv(await store.listAppTesters());
  assert.ok(csv.startsWith('"Applied (UTC)","Name","Email","Phone"'));
  assert.ok(csv.includes('"bea@example.com","Android"'));
  assert.ok(csv.includes('"Payroll, Claim links"'));
  assert.ok(csv.includes(`"'=1+1"`));
});

await test("nobody reads the list without an admin session", async () => {
  (globalThis as { __testCookies?: Record<string, string> }).__testCookies = {};
  for (const q of ["", "?format=csv", "?format=csv&round=testnet"]) {
    const res = await route.GET(new Request(`https://www.gloam.trade/api/testers${q}`));
    assert.equal(res.status, 401, q);
    assert.ok(!(await res.text()).includes("@example.com"));
  }
});

await test("the admin reads both rounds, each with its own spreadsheet", async () => {
  await kv([
    ["SET", "gloam:testers:v1:app:old-1", JSON.stringify({ id: "old-1", name: "Old", telegram: "old_one", x: null, address: `0x${"1".repeat(40)}`, network: "both", setup: null, note: null, createdAt: 1 })],
    ["LPUSH", "gloam:testers:v1:list", "old-1"],
  ]);
  (globalThis as { __testCookies?: Record<string, string> }).__testCookies = { [ADMIN_COOKIE]: createAdminSession()! };
  const get = (q: string) => route.GET(new Request(`https://www.gloam.trade/api/testers${q}`));
  const res = await get("");
  assert.equal(res.headers.get("cache-control"), "no-store");
  const { data } = (await res.json()) as { data: { app: { email: string }[]; testnet: { cap: number; applications: { name: string; paid: boolean }[] } } };
  assert.equal(data.app.length, 12);
  assert.ok(data.app.some((a) => a.email === "ada@example.com"));
  assert.deepEqual(data.testnet.applications.map((a) => [a.name, a.paid]), [["Old", true]]);
  const app = await (await get("?format=csv")).text();
  const testnet = await (await get("?format=csv&round=testnet")).text();
  assert.ok(app.includes("ada@example.com") && !app.includes("old_one"));
  assert.ok(testnet.includes("old_one") && !testnet.includes("@example.com"));
});

console.log(`selftest-app-testers: ${passed} passed`);
