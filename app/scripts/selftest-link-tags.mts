/**
 * Tags on posted links (lib/linkTags, lib/linkTagStore, /api/link).
 * Run from app/: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-link-tags.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.GLOAM_PARTNERS_STORE = "memory";
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;

const { POST } = await import("../src/app/api/link/route");
const { addTag, readTags } = await import("../src/lib/linkTagStore");
const { CHANNEL_KEYS, IDEA_KEYS, isAppPath, isLinkTag, readTag, tagName, taggedLink } = await import("../src/lib/linkTags");

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}
let ip = 0;
const post = (body: string, from = `203.0.113.${++ip}`) =>
  POST(new Request("https://www.gloam.trade/api/link", { method: "POST", body, headers: { "x-forwarded-for": from } }));

await test("only a channel and an idea from the lists make a tag", () => {
  for (const c of CHANNEL_KEYS) for (const i of IDEA_KEYS) assert.ok(isLinkTag(`${c}-${i}`));
  for (const bad of ["", "x", "x-", "-payroll", "x-payroll-duke", "x-someone", "someone-payroll", "X-payroll", "x_payroll", "constructor-payroll", "x-toString", null, 5, ["x-payroll"]]) {
    assert.equal(isLinkTag(bad), false, String(bad));
  }
});

await test("a posted link round-trips, and the clean address keeps everything but the tag", () => {
  assert.equal(taggedLink("/payroll", "x", "payroll"), "https://www.gloam.trade/payroll?c=x-payroll");
  assert.equal(taggedLink("/", "email", "news"), "https://www.gloam.trade/?c=email-news");
  assert.equal(tagName("x-payroll"), "X, Payroll");
  assert.deepEqual(readTag("https://www.gloam.trade/payroll?c=x-payroll"), { tag: "x-payroll", clean: "/payroll" });
  assert.deepEqual(readTag("https://www.gloam.trade/payroll?c=X-Payroll"), { tag: "x-payroll", clean: "/payroll" });
  // another parameter, written its own way, and what sits after the # stay exactly as they were
  assert.deepEqual(readTag("https://www.gloam.trade/c?net=base&c=tg-send&q=a%20b+c#gloam1.eyJ2IjoxfQ=="), {
    tag: "tg-send",
    clean: "/c?net=base&q=a%20b+c#gloam1.eyJ2IjoxfQ==",
  });
});

await test("an address with no tag we know is left alone", () => {
  for (const href of ["https://www.gloam.trade/payroll", "https://www.gloam.trade/?c=duke", "https://www.gloam.trade/#c=x-payroll", "not a url"]) assert.equal(readTag(href), null, href);
});

await test("app paths are the app's only", () => {
  for (const p of ["/app", "/app/vault", "/app?x=1", "/app#pay"]) assert.ok(isAppPath(p), p);
  for (const p of ["/apple", "/docs/app", "https://elsewhere.example/app", "", "#app"]) assert.equal(isAppPath(p), false, p);
});

await test("the endpoint takes a known tag and step, and nothing else", async () => {
  assert.equal((await post(JSON.stringify({ t: "x-payroll", s: "visit" }))).status, 204);
  assert.equal((await post(JSON.stringify({ t: "x-payroll", s: "app" }))).status, 204);
  assert.equal((await post(JSON.stringify({ t: "x-payroll", s: "deposit" }))).status, 400);
  assert.equal((await post(JSON.stringify({ t: "x-duke", s: "visit" }))).status, 400);
  assert.equal((await post(JSON.stringify({ s: "visit" }))).status, 400);
  assert.equal((await post("null")).status, 400);
  assert.equal((await post("not json")).status, 400);
  assert.equal((await post(JSON.stringify({ t: "x-payroll", s: "visit", pad: "x".repeat(200) }))).status, 413);
  const [row, ...rest] = await readTags(1);
  assert.deepEqual(rest, []);
  assert.deepEqual([row.tag, row.visit, row.app], ["x-payroll", 1, 1]);
});

await test("one address cannot run a total up", async () => {
  const codes: number[] = [];
  for (let i = 0; i < 25; i++) codes.push((await post(JSON.stringify({ t: "reddit-xray", s: "visit" }), "198.51.100.7")).status);
  assert.equal(codes.filter((c) => c === 204).length, 20);
  assert.equal(codes.filter((c) => c === 429).length, 5);
});

await test("totals add up over the days asked for, most visits first, and older days drop out", async () => {
  const now = Date.UTC(2030, 0, 31, 12);
  const day = 86_400_000;
  await addTag("yt-send", "visit", now - 40 * day);
  await addTag("yt-send", "visit", now - 3 * day);
  await addTag("yt-send", "app", now - 3 * day);
  await addTag("email-news", "visit", now - 29 * day);
  await addTag("email-news", "visit", now);
  assert.deepEqual(await readTags(30, now), [
    { tag: "email-news", visit: 2, app: 0, last: "2030-01-31" },
    { tag: "yt-send", visit: 1, app: 1, last: "2030-01-28" },
  ]);
});

await test("the counter writes nothing to the browser, and the policies say what runs", () => {
  const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
  const counter = read("components/LinkTagCount.tsx");
  assert.ok(!/localStorage|sessionStorage|document\.cookie|indexedDB/.test(counter));
  assert.ok(read("app/layout.tsx").includes("<LinkTagCount />"));
  for (const p of ["app/privacy/page.tsx", "app/cookies/page.tsx"]) assert.ok(read(p).includes("Visits from links we post."), p);
});

console.log(`\n${passed} passed`);
