/**
 * Self-test: payroll on Stellar (lib/stellarPrivate/payroll). No request leaves the process, no
 * proof is made.
 *
 *  - the list: private addresses only, each row checked on its own, one reader for every network.
 *  - the run: everyone is paid once, whatever is cut off and wherever: a closed tab, a lost answer,
 *    a refusal, a full browser, a payment that never lands.
 *  - storage: a run is sealed to its account, and one from another vault is never resumed.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-stellar-payroll.mts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

globalThis.fetch = async (u) => { throw new Error("a request left the process: " + String(u)); };

const P = await import("../src/lib/stellarPrivate/payroll");
const { stellarPayrollStore } = await import("../src/lib/stellarPrivate/payrollStore");
const { openAccount, recipient } = await import("../src/lib/stellarPrivate/keys");
const { TEST_VAULT } = await import("../src/lib/stellarPrivate/deployment");
const { parseStarknetPayrollCsv } = await import("../src/lib/starknetPrivacy/payroll");
type Run = import("../src/lib/stellarPrivate/payroll").PayrollRun;
type Deps = import("../src/lib/stellarPrivate/payroll").PayrollDeps;

let pass = 0;
const step = async (name: string, f: () => unknown) => { await f(); pass++; console.log("ok", name); };
const token = { decimals: 7, symbol: "USDC" };
const account = () => openAccount(new Uint8Array(randomBytes(32)), TEST_VAULT);
const me = account(), ada = account(), tunde = account();
const read = (v: string) => { try { recipient(v, TEST_VAULT); return v.trim(); } catch { return null; } };
const parse = (text: string) => P.parseStellarPayroll(text, token, read);

await step("a list of private addresses", () => {
  const { rows, error } = parse(`name,address,amount\nAda Obi,${ada.tag},250.5\nTunde,${tunde.tag},"1,000"\nAda again,${ada.tag},1`);
  assert.equal(error, null);
  assert.deepEqual(rows.map((r) => [r.name, r.amount, r.error]), [["Ada Obi", 2_505_000_000n, null], ["Tunde", 10_000_000_000n, null], ["Ada again", 10_000_000n, null]]);
  assert.match(rows[2]!.note!, /Same account as line 2/);
  const named = parse(`amount,name,Stellar address\n5,Ada,${ada.tag}`).rows[0]!;
  assert.deepEqual([named.name, named.amount, named.address, named.error], ["Ada", 50_000_000n, ada.tag, null]);
});

await step("a bad row is skipped and says why", () => {
  const bad = (cell: string, amount = "5") => parse(`x,${cell},${amount}`).rows[0]!.error;
  assert.match(bad("")!, /private address on Stellar/);
  assert.match(bad("GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN")!, /public Stellar address/);
  assert.match(bad("gloamr1abc")!, /other networks/);
  assert.match(bad(ada.tag.slice(0, -1))!, /copy it again/);
  assert.match(bad(ada.tag.replace(/.\.([0-9a-f]+)$/, "A.$1") === ada.tag ? "nope" : ada.tag.slice(0, 900))!, /copy it again/);
  assert.ok(bad(ada.tag, "0") && bad(ada.tag, "-1") && bad(ada.tag, "1.123456789") && bad(ada.tag, "lots"));
  const rows = P.checkRows(parse(`me,${me.tag},1\nbig,${ada.tag},101\nok,${ada.tag},100`).rows, me.tag, 1_000_000_000n, 7, "USDC");
  assert.match(rows[0]!.error!, /your own/);
  assert.match(rows[1]!.error!, /at most 100 USDC/);
  assert.equal(rows[2]!.error, null);
  assert.deepEqual(P.summarize(rows, 400_000_000n), { ready: 1, skipped: 2, total: 1_000_000_000n, short: 600_000_000n });
  const many = Array.from({ length: P.PAYROLL_MAX_ROWS + 1 }, (_, i) => `p${i},${ada.tag},1`).join("\n");
  assert.match(parse(many).error!, /Up to 100 people/);
  // The same reader still reads Starknet's lists its own way.
  assert.match(parseStarknetPayrollCsv(`x,${ada.tag},1`, token).rows[0]!.error!, /Not a Starknet address/);
  assert.equal(parseStarknetPayrollCsv("x,0x0123,1", token).rows[0]!.address, "0x123");
});

/** A vault, a relay and a browser that fail where `script` says. The truth is `landed`. */
class Refused extends Error { constructor(readonly code: string) { super("refused: " + code); } }
type Fault = "refuse:stale" | "refuse:rate_limited" | "refuse:relay_day_used" | "refuse:already_spent" | "lost-landed" | "lost-never" | "close-before" | "close-after" | "close-unsent" | "unproven";
class Closed extends Error {}
function world(script: Partial<Record<number, Fault>> = {}) {
  let clock = 1_800_000_000_000, call = 0, next = 1;
  const landed: { to: string; amount: bigint; payment: string }[] = [], spent = new Set<string>();
  let stored: Run | null = null, full = false, waits = 0;
  const w: { landed: typeof landed; stored(): Run; fill(v: boolean): void; waits(): number; stop: boolean; deps: Deps } = {
    landed,
    stored: () => JSON.parse(JSON.stringify(stored)) as Run,
    fill: (v) => { full = v; },
    waits: () => waits,
    stop: false,
    deps: {
      save: async (r) => { if (full) throw new Error("quota"); stored = JSON.parse(JSON.stringify(r)); },
      pay: async ({ address, amount }, proved) => {
        const fault = script[call++];
        if (fault === "unproven") throw new Error("no network");
        const p = { payment: String(1000 + next), nullifiers: [String(next)] };
        const land = () => { landed.push({ to: address, amount, payment: p.payment }); spent.add(p.nullifiers[0]!); next++; };
        if (fault === "close-before") throw new Closed();
        await proved(p);
        if (fault === "close-unsent") throw new Closed();
        if (fault === "close-after") { land(); throw new Closed(); }
        if (fault === "lost-landed") { land(); throw new Error("no answer"); }
        if (fault === "lost-never") throw new Error("no answer");
        if (fault === "refuse:already_spent") { spent.add(p.nullifiers[0]!); next++; throw new Refused("already_spent"); }
        if (fault?.startsWith("refuse:")) throw new Refused(fault.slice(7));
        land();
        return "hash" + p.payment;
      },
      fate: async (f) => landed.some((l) => l.payment === f.payment) ? "landed" : f.nullifiers.some((n) => spent.has(n)) ? "never" : "open",
      refusal: (e) => (e instanceof Refused ? { code: e.code, message: e.message } : null),
      message: (e) => (e as Error).message,
      sleep: async (ms) => { waits++; clock += ms; },
      now: () => clock,
      stopRequested: () => w.stop,
    },
  };
  // A closed tab stops everything where it was: only what was stored is left.
  const close = w.deps.message;
  w.deps.message = (e) => { if (e instanceof Closed) throw e; return close(e); };
  const fate = w.deps.fate;
  let shut = false;
  const pay = w.deps.pay;
  w.deps.pay = async (...a) => { shut = false; try { return await pay(...a); } catch (e) { if (e instanceof Closed) shut = true; throw e; } };
  w.deps.fate = async (f) => { if (shut) { shut = false; throw new Closed(); } return fate(f); };
  return w;
}
const people = 5;
const run = () => P.newRun({ id: "r", network: "testnet", vault: TEST_VAULT.contract, now: 1, rows: parse(Array.from({ length: people }, (_, i) => `p${i},${i % 2 ? ada.tag : tunde.tag},${i + 1}`).join("\n")).rows });
const paidOnce = (w: ReturnType<typeof world>) => {
  assert.deepEqual(w.landed.map((l) => l.amount).sort(), Array.from({ length: people }, (_, i) => BigInt(i + 1) * 10_000_000n), "everyone is paid once, the right amount");
};

await step("everyone is paid once, in order", async () => {
  const w = world(), seen: string[] = [];
  const done = await P.runPayroll(run(), { ...w.deps, onChange: (r) => { seen.push(r.rows.map((x) => x.status[0]).join("")); } });
  assert.equal(done.state, "done");
  paidOnce(w);
  assert.ok(done.rows.every((r) => r.status === "paid" && r.hash?.startsWith("hash")));
  assert.ok(seen.every((s) => (s.match(/s/g) ?? []).length <= 1), "one at a time");
  assert.deepEqual(w.stored(), JSON.parse(JSON.stringify(done)));
  assert.ok(!P.runOpen(done));
  assert.deepEqual(P.runCounts(done), { paid: 5, toPay: 0, skipped: 0, paidAmount: 150_000_000n, total: 150_000_000n });
});

await step("cut off anywhere, a resume pays the rest and nobody twice", async () => {
  for (const fault of ["close-before", "close-after", "close-unsent"] as const) for (let at = 0; at < people; at++) {
    const w = world({ [at]: fault });
    await assert.rejects(P.runPayroll(run(), w.deps), Closed, `${fault} at ${at}`);
    const left = w.stored();
    assert.ok(P.runOpen(left));
    assert.equal(left.inflight !== null, fault !== "close-before", "a payment is stored before it is sent");
    if (left.inflight) assert.throws(() => P.closeRun(left), /may still land/);
    const done = await P.runPayroll(left, w.deps);
    assert.equal(done.state, "done", `${fault} at ${at}: ${done.error}`);
    paidOnce(w);
  }
});

await step("a payment that may still land is waited for, not made again", async () => {
  const w = world({ 1: "close-unsent" });
  await assert.rejects(P.runPayroll(run(), w.deps), Closed);
  const left = w.stored(), f = left.inflight!;
  const looks: number[] = [];
  const done = await P.runPayroll(left, { ...w.deps, fate: async (x) => { looks.push(w.deps.now() - f.at); return w.deps.fate(x); } });
  assert.ok(looks.at(-1)! >= P.COULD_LAND_MS && looks.slice(0, -1).every((ms) => ms < P.COULD_LAND_MS), "until it can't land any more");
  assert.equal(done.state, "done");
  paidOnce(w);
  // Asked to stop meanwhile, it says so and keeps the payment in flight.
  const v = world({ 1: "close-unsent" });
  await assert.rejects(P.runPayroll(run(), v.deps), Closed);
  v.stop = true;
  const held = await P.runPayroll(v.stored(), v.deps);
  assert.deepEqual([held.state, held.error, held.inflight !== null, v.landed.length], ["paused", P.STILL_LANDING, true, 1]);
});

await step("lost answers and passing refusals settle by themselves", async () => {
  for (const fault of ["lost-landed", "lost-never", "refuse:stale", "refuse:rate_limited", "refuse:already_spent"] as const) for (const at of [0, 2, 4]) {
    const w = world({ [at]: fault });
    const done = await P.runPayroll(run(), w.deps);
    assert.equal(done.state, "done", `${fault}: ${done.error}`);
    assert.equal(done.inflight, null);
    paidOnce(w);
  }
});

await step("it pauses, with the reason, when it can't go on", async () => {
  const day = world({ 2: "refuse:relay_day_used" });
  const paused = await P.runPayroll(run(), day.deps);
  assert.deepEqual([paused.state, paused.error, paused.inflight, day.landed.length], ["paused", "refused: relay_day_used", null, 2]);
  assert.equal((await P.runPayroll(day.stored(), day.deps)).state, "done");
  paidOnce(day);

  const busy = world({ 0: "refuse:rate_limited", 1: "refuse:rate_limited", 2: "refuse:rate_limited", 3: "refuse:rate_limited" });
  const limited = await P.runPayroll(run(), busy.deps);
  assert.deepEqual([limited.state, busy.waits(), busy.landed.length], ["paused", 3, 0]);

  const off = world({ 1: "unproven" });
  assert.equal((await P.runPayroll(run(), off.deps)).error, "no network");
  assert.equal(off.landed.length, 1);

  const full = world();
  full.fill(true);
  const unsaved = await P.runPayroll(run(), full.deps);
  assert.deepEqual([unsaved.error, unsaved.inflight, full.landed.length], [P.SAVE_FAILED, null, 0], "nothing is sent that wasn't stored");
  full.fill(false);
  await P.runPayroll(unsaved, full.deps);
  paidOnce(full);

  const other = world({ 0: "refuse:already_spent", 1: "refuse:already_spent", 2: "refuse:already_spent" });
  assert.equal((await P.runPayroll(run(), other.deps)).error, P.ELSEWHERE);

  const stop = world();
  const half = await P.runPayroll(run(), { ...stop.deps, onChange: (r) => { if (P.runCounts(r).paid === 3) stop.stop = true; } });
  assert.deepEqual([half.state, half.error, stop.landed.length], ["paused", undefined, 3]);
  const closed = P.closeRun(half);
  assert.deepEqual(closed.rows.map((r) => r.status), ["paid", "paid", "paid", "not_paid", "not_paid"]);
  assert.ok(!P.runOpen(closed));
});

await step("the results, and the same team again", async () => {
  const w = world();
  const r = P.newRun({ id: "r", network: "testnet", vault: TEST_VAULT.contract, now: 1, rows: parse(`=cmd(),${ada.tag},1.5\n"Obi, Ada",${tunde.tag},2\nbad,nope,1`).rows });
  const done = await P.runPayroll(r, w.deps);
  const lines = P.resultsCsv(done, token).split("\n");
  assert.equal(lines.length, 4);
  assert.ok(lines[1]!.startsWith("1,'=cmd(),") && lines[1]!.includes(",1.5,USDC,paid,hash"));
  assert.ok(lines[2]!.startsWith('2,"Obi, Ada",'));
  assert.ok(lines[3]!.includes(",skipped,,Not a full private address"));
  const again = parse(P.runAsList(done, 7));
  assert.deepEqual(again.rows.map((x) => [x.address, x.amount, x.error]), [[ada.tag, 15_000_000n, null], [tunde.tag, 20_000_000n, null]]);
  assert.deepEqual([P.aboutTime(1), P.aboutTime(2), P.aboutTime(100)], ["about a minute", "about a minute", "about 42 minutes"]);
});

await step("a run is sealed to its account and vault", async () => {
  const box = new Map<string, string>();
  const storage = { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => { box.set(k, v); } };
  const mine = await stellarPayrollStore(me, storage);
  await mine.save(run());
  const raw = [...box.values()].join("");
  assert.ok(!raw.includes(ada.tag.slice(5, 60)) && !raw.includes('"rows"'), "nothing readable is stored");
  assert.deepEqual(await mine.load(), [run()]);
  assert.deepEqual(await (await stellarPayrollStore(ada, storage)).load(), []);
  // Another account's list put in this one's place doesn't open.
  const [key] = [...box.keys()];
  await (await stellarPayrollStore(ada, storage)).save(run());
  box.set(key!, box.get([...box.keys()].find((k) => k !== key && !k.endsWith("unreadable"))!)!);
  assert.deepEqual(await mine.load(), []);
  box.clear();
  await mine.save({ ...run(), id: "old", vault: "CDIFFERENT" });
  assert.deepEqual(await mine.load(), [], "a run from another vault is never resumed");
  for (const bad of [null, {}, { ...run(), v: 2 }, { ...run(), rows: [{}] }, { ...run(), inflight: { row: 99, payment: "1", nullifiers: ["1"], at: 1 } }, { ...run(), inflight: { row: 0, payment: "x", nullifiers: ["1"], at: 1 } }]) assert.equal(P.isRun(bad), false);
});
await step("paydays: a saved team is due on its day, once, and only for its account", async () => {
  const S = await import("../src/lib/starknetPrivacy/payrollSchedule");
  const { stellarScheduleStore } = await import("../src/lib/stellarPrivate/payrollStore");
  const box = new Map<string, string>();
  const storage = { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => { box.set(k, v); } };
  const good = (a: string) => read(a) === a;
  const store = await stellarScheduleStore(me, good, storage);
  const rows = parse(`Ada,${ada.tag},2\nbad,nope,1`).rows;
  const s = S.newSchedule({ id: "s", name: "Team", network: "testnet", owner: TEST_VAULT.contract, token: "USDC", cadence: { kind: "monthly", day: 28 }, startsOn: "2026-12-28", people: S.peopleFromRows(rows), now: 1 });
  await store.save(s);
  assert.deepEqual(await store.load(), [s]);
  assert.ok(![...box.values()].join("").includes("Team"));
  assert.deepEqual(await (await stellarScheduleStore(ada, good, storage)).load(), []);
  assert.deepEqual(parse(S.scheduleListText(s, token)).rows.map((r) => [r.address, r.amount, r.error]), [[ada.tag, 20_000_000n, null]]);
  assert.equal(S.paydayToRun(s, "2026-12-27"), null);
  assert.equal(S.paydayToRun(s, "2026-12-28"), "2026-12-28");
  assert.equal(S.paydayToRun(S.withPaid(s, "2026-12-28", "r", 2), "2026-12-28"), null, "paid once");
  const r = P.newRun({ id: "r", network: "testnet", vault: TEST_VAULT.contract, now: 1, rows, schedule: { id: "s", payday: "2026-12-28" } });
  assert.deepEqual((await P.runPayroll(r, world().deps)).schedule, { id: "s", payday: "2026-12-28" });
  // Starknet's store still takes only Starknet's own.
  assert.equal(S.isSchedule(s), false);
});
console.log(pass + " passed");
