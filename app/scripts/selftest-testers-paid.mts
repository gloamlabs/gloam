/**
 * The testnet round of tester applications (lib/testers) is closed, and its
 * records stay readable: the paid spots are the oldest applications by their
 * place in the list, whatever flag a record carries, and the spreadsheet for
 * paying rewards has everyone's full address.
 *
 * Run from app/: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-testers-paid.mts
 */
import assert from "node:assert/strict";

const env = process.env as Record<string, string | undefined>;
env.NODE_ENV = "test";
env.GLOAM_PARTNERS_STORE = "memory";
delete env.UPSTASH_REDIS_REST_URL;
delete env.UPSTASH_REDIS_REST_TOKEN;
delete env.GLOAM_TESTERS_CAP;

const testers = await import("../src/lib/testers");
const { kv } = await import("../src/lib/partnersKv");

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const cap = testers.testersCap();
const addr = (i: number) => `0x${(i + 1).toString(16).padStart(40, "0")}`;

// records exactly as the old form saved them: some before the paid flag existed, some with it
for (let i = 0; i < cap + 20; i++) {
  const record = {
    id: `id-${i}`,
    name: i === 3 ? "=HYPERLINK(1)" : `t${i}`,
    telegram: `tester${i}`,
    x: i % 2 ? `x${i}` : null,
    address: addr(i),
    network: i % 3 === 0 ? "tempo" : "both",
    setup: "iPhone, MetaMask",
    note: null,
    ...(i > 10 ? { paid: i < cap } : {}),
    createdAt: 1_790_000_000_000 + i * 1000,
  };
  await kv([
    ["SET", `gloam:testers:v1:app:${record.id}`, JSON.stringify(record)],
    ["LPUSH", "gloam:testers:v1:list", record.id],
  ]);
}

await test("every old application reads back, newest first", async () => {
  const apps = await testers.listTesterApplications();
  assert.equal(apps.length, cap + 20);
  assert.equal(apps[0]!.id, `id-${cap + 19}`);
  assert.equal(apps.at(-1)!.id, "id-0");
});

await test("the paid spots are the first applicants", async () => {
  const paid = (await testers.listTesterApplications()).filter((a) => a.paid).map((a) => a.address);
  assert.deepEqual(paid.sort(), Array.from({ length: cap }, (_, i) => addr(i)).sort());
});

await test("the spreadsheet has full addresses and no live formulas", async () => {
  const lines = testers.testersCsv(await testers.listTesterApplications()).trimEnd().split("\r\n");
  assert.equal(lines.length, cap + 21);
  assert.ok(lines.at(-1)!.includes(addr(0)));
  assert.ok(lines.some((l) => l.includes(`"'=HYPERLINK(1)"`)));
  assert.equal(lines.filter((l) => l.includes('"Paid"')).length, cap);
});

console.log(`selftest-testers-paid: ${passed} passed`);
