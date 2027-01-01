/**
 * Self-test: the activity list on Stellar (lib/stellarPrivate/activity, recordTimes, timesServer,
 * components/app/StellarActivity). No request leaves the process.
 *
 *  - every row names the vault's record it came from, and its public side when it has one.
 *  - the shared list: the whole vault's records with their transactions, read on from where it
 *    stopped, over quiet stretches and a gap the node no longer keeps, and merged between servers.
 *  - who was paid: kept sealed in this browser before the payment goes, or said by a payroll run,
 *    and otherwise unknown. A payment that never landed shows nowhere.
 *  - a payroll: one row that says how many people, never one of them; everyone it paid finds the
 *    same record.
 *  - a cash out to another network: where it went, never the contract it was paid to.
 *  - the screen: filters, status, hour or day, the link, and nothing guessed.
 *  - no caller tells the server or a node which rows are its own.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-stellar-activity.mts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk/base";

const asked: string[] = [];
globalThis.fetch = async (u) => { asked.push(String(u)); throw new Error("a request left the process: " + String(u)); };
// The rows below are from 20 December 2026, and a row of another year shows its year in place
// of its hour: the clock stands five days after them, whatever day this runs.
Date.now = () => Date.parse("2026-12-25T10:00:00Z");
const env = process.env as Record<string, string | undefined>;
env.NEXT_PUBLIC_STELLAR_TESTNET = "1";
env.NEXT_PUBLIC_STELLAR_APP_TESTNET = "1";

const A = await import("../src/lib/stellarPrivate/activity");
const T = await import("../src/lib/stellarPrivate/recordTimes");
const S = await import("../src/lib/stellarPrivate/timesServer");
const { openAccount } = await import("../src/lib/stellarPrivate/keys");
const { toWord } = await import("../src/lib/stellarPrivate/field");
const { TEST_VAULT: vault } = await import("../src/lib/stellarPrivate/deployment");
const { STELLAR_NETS } = await import("../src/lib/stellarNet");
const UI = await import("../src/components/app/StellarActivity");
const { book } = await import("./stellar-book");

let pass = 0;
const step = async (name: string, f: () => unknown) => { await f(); pass++; console.log("ok", name); };
const asset = vault.assets.USDC!;
const account = () => openAccount(new Uint8Array(randomBytes(32)), vault);
const G = () => Keypair.random().publicKey();
const src = (p: string) => readFileSync(new URL("../src/" + p, import.meta.url), "utf8");

const me = account(), ada = account(), wallet = G(), shop = G();
const b = book(vault, asset);
const first = b.add(me, wallet, 100_0000000n);
const toAda = b.pay(me, first, 30_0000000n, ada.tag);
const theirs = b.add(ada, G(), 50_0000000n);
const kept = b.pay(ada, theirs, 5_0000000n, me.tag), open = b.pay(ada, kept.change, 6_0000000n, me.tag), back = b.pay(ada, open.change, 7_0000000n, me.tag);
b.accept(me, kept.payment);
b.takeBack(back.payment);
b.cashOut(toAda.change, shop, 700000n);
const rows = me.replay(b.history).activity;
const row = (label: string, amount?: bigint) => rows.find((r) => r.label === label && (amount === undefined || r.amount === amount))!;

await step("a row names the vault's record and its public side", () => {
  assert.deepEqual(rows.map((r) => r.label).sort(), ["Cashed out", "Received", "Received", "Received", "Sent", "Shielded"]);
  assert.deepEqual([row("Shielded").record, row("Shielded").party], [[0, first.commitment], wallet]);
  assert.deepEqual([row("Sent").record, row("Sent").party], [[1, toAda.payment.commitment], undefined]);
  assert.deepEqual([row("Cashed out").record, row("Cashed out").party], [[2, toAda.change.nullifier], shop]);
  assert.deepEqual([row("Received", 5_0000000n).record, row("Received", 5_0000000n).party], [[1, kept.payment.commitment], undefined]);
  assert.equal(new Set(rows.map(A.rowKey)).size, rows.length);
});

// ---- the shared list

const word = (n: bigint) => xdr.ScVal.scvBytes(toWord(n));
const sym = (s: string) => xdr.ScVal.scvSymbol(s);
type Ev = { ledger: number; topic: xdr.ScVal[]; value: xdr.ScVal; tx: string; failed?: boolean };
const hex = () => randomBytes(32).toString("hex");
const DAY = 17_280;
const t0 = Date.parse("2026-12-20T10:00:00Z");
/** A node that keeps `keeps` ledgers and reads 10,000 at a time, as Stellar's do. */
function node(events: Ev[], latest: number, keeps = 120_960) {
  const seen: { startLedger?: number; cursor?: string }[] = [];
  return { seen, latest,
    getNetwork: async () => ({ passphrase: STELLAR_NETS.testnet.passphrase }),
    getHealth: async () => ({ status: "healthy", latestLedger: latest, oldestLedger: latest - keeps }),
    getEvents: async (q: { startLedger?: number; cursor?: string; filters: { contractIds: string[] }[]; limit: number }) => {
      seen.push(q);
      assert.deepEqual(q.filters, [{ type: "contract", contractIds: [vault.contract] }], "only ever the whole vault");
      const from = q.cursor ? Number(BigInt(q.cursor.split("-")[0]!) >> 32n) + 1 : q.startLedger!;
      if (from < latest - keeps) throw Error("startLedger must be within the ledger range");
      const to = Math.min(latest, from + 9_999);
      return { latestLedger: latest, cursor: ((BigInt(to) << 32n) | 0xffffffffn).toString() + "-4294967295",
        events: events.filter((e) => e.ledger >= from && e.ledger <= to).map((e) => ({ ledger: e.ledger, topic: e.topic, value: e.value, txHash: e.tx,
          ledgerClosedAt: new Date(t0 + (e.ledger - vault.ledger) * 5000).toISOString().replace(".000", ""), inSuccessfulContractCall: !e.failed, contractId: { contractId: () => vault.contract } })) };
    } } as never as Parameters<typeof S.advanceTimes>[0] & { seen: typeof seen; latest: number };
}
const asEvent = (r: (typeof rows)[number], ledger: number): Ev => ({ ledger, tx: hex(),
  topic: r.record![0] === 1 ? [sym("transferred"), word(1n)] : [sym(r.record![0] === 0 ? "shielded" : "unshielded"), word(r.record![1])],
  value: r.record![0] === 1 ? xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: sym("payment"), val: word(r.record![1]) })]) : nativeToScVal(0) });
const ordered = [...rows].reverse();
const events = ordered.map((r, i) => asEvent(r, vault.ledger + 5 + i * 9_000));
const noise: Ev[] = [
  { ledger: vault.ledger, tx: hex(), topic: [sym("deposit_limit_set")], value: nativeToScVal(0) },
  { ledger: vault.ledger + 7, tx: hex(), topic: [sym("something_new"), word(9n)], value: nativeToScVal(0) },
  { ledger: vault.ledger + 8, tx: hex(), topic: [sym("shielded"), word(10n)], value: nativeToScVal(0), failed: true },
];
const latest = vault.ledger + 5 * DAY;

await step("the list covers the whole vault, across quiet stretches", async () => {
  const n = node([...noise, ...events], latest);
  const s = await S.advanceTimes(n, S.emptyTimes(vault), vault);
  assert.equal(s.rows.length, rows.length);
  assert.equal(s.through, latest);
  assert.equal(n.seen[0]!.startLedger, vault.ledger);
  const times = T.readTimes({ vault: vault.contract, rows: s.rows }, vault);
  ordered.forEach((r, i) => assert.deepEqual(T.timeOf(times, T.activityId(r.record!)), { tx: events[i]!.tx, at: t0 + (events[i]!.ledger - vault.ledger) * 5000 }));
  assert.ok(S.timesValid(JSON.parse(JSON.stringify(s)), vault));
  assert.ok(!S.timesValid({ ...s, vault: "C" }, vault) && !S.timesValid(null, vault));
});

await step("it reads on from where it stopped, and past a gap the node dropped", async () => {
  const early = node(events, vault.ledger + 20_000);
  const s1 = await S.advanceTimes(early, S.emptyTimes(vault), vault);
  assert.equal(s1.rows.length, 3);
  const later = node(events, latest);
  const s2 = await S.advanceTimes(later, s1, vault);
  assert.equal(s2.rows.length, rows.length);
  assert.ok(later.seen.every((q) => q.cursor), "no ledger read twice");
  assert.deepEqual(await S.advanceTimes(node(events, latest), s2, vault), s2);
  // Two weeks unread: the old rows stay, and it starts again at the oldest ledger the node has.
  const extra = { ...asEvent(rows[0]!, latest + 14 * DAY - 10), topic: [sym("shielded"), word(77n)] };
  const far = node([...events, extra], latest + 14 * DAY);
  const s3 = await S.advanceTimes(far, s2, vault);
  assert.equal(far.seen[0]!.startLedger, latest + 14 * DAY - 120_960);
  assert.equal(s3.rows.length, rows.length + 1);
  const joined = S.mergeTimes(s1, s3);
  assert.deepEqual([joined.rows.length, joined.through, joined.cursor], [s3.rows.length, s3.through, s3.cursor]);
  assert.deepEqual(joined.rows.map((r) => r[2]), [...joined.rows.map((r) => r[2])].sort((x, y) => x - y));
});

await step("a list for another vault, or a damaged one, is refused", () => {
  const good = [T.activityId([0, 5n]).slice(0, 24), hex(), 1_800_000_000];
  assert.equal(T.readTimes({ vault: vault.contract, rows: [good] }, vault).size, 1);
  for (const bad of [null, {}, { vault: "other", rows: [good] }, { vault: vault.contract, rows: [["x", good[1], 1]] }, { vault: vault.contract, rows: [[good[0], "zz", 1]] }, { vault: vault.contract, rows: [[good[0], good[1], "1"]] }])
    assert.throws(() => T.readTimes(bad, vault));
});

// ---- who was paid

const box = new Map<string, string>();
const storage = { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => void box.set(k, v) };

await step("who was paid is sealed to the account that paid", async () => {
  const store = await A.paidStore(me, storage);
  await store.save({ v: 1, id: T.activityId([1, toAda.payment.commitment]), createdAt: 1, to: ada.tag });
  await store.save({ v: 1, id: T.activityId([1, 12345n]), createdAt: 2, to: ada.tag });
  assert.equal((await store.load()).length, 2);
  assert.ok(![...box].some(([k, v]) => (k + v).includes(ada.tag.slice(5, 60))), "nothing readable at rest");
  const others = await A.paidStore(ada, storage);
  assert.deepEqual(await others.load(), []);
  // Even handed another account's list, it doesn't open.
  const [k1, sealed] = [...box][0]!;
  const elsewhere = { getItem: (k: string) => (k.includes("unreadable") ? null : sealed), setItem: () => {} };
  assert.ok(k1.includes("gloam:stellar-paid:v1:testnet:"));
  assert.deepEqual(await (await A.paidStore(ada, elsewhere)).load(), []);
  assert.ok(!A.isPaidRecord({ v: 1, id: "ab", createdAt: 1, to: ada.tag }) && !A.isPaidRecord({ v: 1, id: hex(), createdAt: 1, to: wallet }));
});

const ids = new Map(rows.map((r) => [A.rowKey(r), T.activityId(r.record!)]));
const times = new Map(ordered.map((r, i) => [T.activityId(r.record!), { tx: events[i]!.tx, at: t0 + i * 3_600_000 }]));
const base = { ids, time: (id: string) => times.get(id) ?? null, day: () => t0, paid: [], payroll: [], links: new Map<string, string>(), exits: new Map<string, { to: string; network: string }>() };

await step("a payment's payee comes from this browser or a payroll run, or is unknown", async () => {
  const find = (known: Parameters<typeof A.buildActivity>[1]) => A.buildActivity(rows, known).find((i) => i.kind === "paid")!;
  assert.deepEqual([find(null).party, find(null).at, find(null).tx], [null, null, null]);
  assert.equal(find(base).party, null);
  const paid = await (await A.paidStore(me, storage)).load();
  const mine = find({ ...base, paid });
  assert.deepEqual([mine.party, mine.name, mine.exact], [ada.tag, null, true]);
  assert.equal(A.buildActivity(rows, { ...base, paid }).length, rows.length, "a payment that never landed is no row");
  const tx = times.get(ids.get(A.rowKey(row("Sent")))!)!.tx;
  const team = { name: "Ada", address: ada.tag, amount: "300000000", hash: tx };
  assert.deepEqual([find({ ...base, payroll: [team] }).name, find({ ...base, payroll: [team] }).party], ["Ada", ada.tag]);
  assert.equal(find({ ...base, payroll: [{ ...team, amount: "1" }] }).party, null);
  assert.equal(find({ ...base, payroll: [team, { ...team, name: "Tunde", address: me.tag }] }).party, null, "two fit, so neither is said");
  assert.equal(find({ ...base, time: null, payroll: [team] }).party, null);
});

await step("each row's line, its filters and its hour or day", () => {
  const items = A.buildActivity(rows, base);
  assert.deepEqual(A.activityKinds(items), ["received", "paid", "added", "cashedOut"]);
  assert.deepEqual(A.activityKinds(items.filter((i) => i.kind === "paid")), []);
  const line = (f: (i: (typeof items)[number]) => boolean, list = items) => UI.activityLine(list.find(f)!);
  assert.match(line((i) => i.status === "open"), /^Waiting for you to accept · Dec 20.*\d:\d\d [AP]M$/);
  assert.match(line((i) => i.status === "taken back"), /^Taken back by its sender/);
  assert.match(line((i) => i.status === "final"), /^Dec 20/);
  assert.ok(line((i) => i.kind === "added").startsWith(`From ${wallet.slice(0, 5)}...${wallet.slice(-4)} · `));
  assert.ok(line((i) => i.kind === "cashedOut").startsWith(`To ${shop.slice(0, 5)}`));
  const days = A.buildActivity(rows, { ...base, time: null });
  assert.equal(line((i) => i.status === "final", days), "Dec 20", "no hour is made up");
});

await step("the screen: opens on its rows, hides amounts, links only what is known", () => {
  const items = A.buildActivity(rows, base);
  const card = (o: Partial<Parameters<typeof UI.ActivityCard>[0]>) => renderToStaticMarkup(h(UI.ActivityCard, { items, hidden: false, read: true, ...o }));
  assert.match(card({}), /aria-pressed="true"[^>]*>All</);
  for (const w of ["Received", "Paid", "Added", "Cashed out"]) assert.ok(card({}).includes(`>${w}</button>`));
  assert.ok(card({}).includes("-30.00 USDC") && !card({ hidden: true }).includes("30.00"));
  assert.ok(card({ items: null }).includes("gl-skeleton") && !card({ items: null }).includes("Nothing yet"));
  assert.ok(card({ items: [] }).includes("Nothing yet"));
  const many = Array.from({ length: 9 }, (_, i) => ({ ...items[0]!, id: String(i) }));
  assert.equal((card({ items: many }).match(/<li/g) ?? []).length, 6);
  assert.ok(card({ items: many }).includes("Show more") && !card({}).includes("Show more"));

  const detail = (i: (typeof items)[number], read = true) => renderToStaticMarkup(h(UI.ActivityDetail, { item: i, hidden: false, read }));
  const paid = items.find((i) => i.kind === "paid")!;
  assert.ok(detail(paid).includes("Not known on this device") && detail(paid).includes(`${STELLAR_NETS.testnet.explorer}/tx/${paid.tx}`));
  assert.ok(!detail(paid, false).includes("Not known"), "not said before this device has looked");
  assert.ok(detail({ ...paid, party: ada.tag, name: "Ada" }).includes("Ada, ..." + ada.tag.slice(-8)));
  assert.ok(!detail({ ...paid, tx: null }).includes("/tx/"));
  assert.ok(detail(items.find((i) => i.status === "final")!).includes("Accepted"));
});

await step("a cash out to another network says where it went, never the contract it was paid to", async () => {
  const one = account(), p = book(vault, asset), exit = vault.contract, to = "0x" + "ab".repeat(20);
  const all = p.add(one, G(), 9_0000000n);
  p.cashOut(all, exit, 0n);
  const mine = one.replay(p.history).activity;
  const out = (exits: ReadonlyMap<string, { to: string; network: string }>) => A.buildActivity(mine, { ...base, exits }).find((i) => i.kind === "cashedOut")!;
  const detail = (i: ReturnType<typeof out>) => renderToStaticMarkup(h(UI.ActivityDetail, { item: i, hidden: false, read: true }));
  const known = out(new Map([[exit, { to, network: "Base" }]])), lost = out(new Map());
  assert.deepEqual([known.party, known.network, lost.party, lost.network], [to, "Base", null, ""]);
  assert.ok(UI.activityLine(known).startsWith("To 0xaba...abab on Base"), UI.activityLine(known));
  assert.ok(UI.activityLine(lost).startsWith("To another network"), UI.activityLine(lost));
  assert.ok(detail(known).includes("0xaba...abab on Base") && detail(lost).includes("Another network"));
  // Before this browser's record is read the row says nothing, and that record never waits for the network's times.
  const early = A.buildActivity(mine, null).find((x) => x.kind === "cashedOut")!;
  assert.deepEqual([early.party, early.network, UI.activityLine(early)], [null, null, ""]);
  const order: string[] = [];
  const { readKnown } = await import("../src/lib/stellarPrivate/activityRead");
  const was = globalThis.fetch;
  globalThis.fetch = (async () => { order.push("network"); await new Promise((r) => setTimeout(r, 300)); throw new Error("offline"); }) as typeof fetch;
  try {
    const all = await readKnown(one, mine, undefined, (k) => order.push(`own ${k.exits.size} ${k.time}`));
    assert.ok(order.includes("own 0 null") && all.time === null, String(order));
  } finally { globalThis.fetch = was; }
  for (const i of [known, lost, A.buildActivity(mine, null).find((x) => x.kind === "cashedOut")!])
    assert.ok(!UI.activityLine(i).includes(exit.slice(-4)) && !detail(i).includes(exit.slice(-4)));
  // One on Stellar keeps its account, and only those are offered again as an address to cash out to.
  assert.deepEqual([A.buildActivity(rows, base).find((i) => i.kind === "cashedOut")!.party, A.buildActivity(rows, base).find((i) => i.kind === "cashedOut")!.network], [shop, null]);
  const { sentTo } = await import("../src/lib/stellarPrivate/activityRead");
  assert.deepEqual((await sentTo(me, rows, "cashout")).map((x) => x.to), [shop]);
  assert.deepEqual(await sentTo(one, mine, "cashout"), []);
});

await step("a payroll is one row for its payer, by how many it paid", async () => {
  const boss = account(), tunde = account(), p = book(vault, asset);
  const people = [{ tag: ada.tag, amount: 10_0000000n }, { tag: tunde.tag, amount: 20_0000000n }, { tag: ada.tag, amount: 5_0000000n }];
  const run = p.payroll(boss, p.add(boss, G(), 90_0000000n), people);
  const event = p.history.events.at(-1)!, id = T.activityId([3, run.payments[0]!]);
  assert.equal(T.eventId(event), id);
  assert.deepEqual(p.history.events.slice(0, 1).map(T.eventId), [T.activityId([0, p.history.events[0]!.leaves[0]!])]);
  assert.equal(T.eventId(b.history.events.find((e) => e.kind === "transfer")!), T.activityId([1, toAda.payment.commitment]));

  // The shared list has it, under the name every one of its rows looks for.
  const tx = hex();
  const n = node([{ ledger: vault.ledger + 5, tx, topic: [sym("paid_many")], value: xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: sym("payments"), val: xdr.ScVal.scvVec(run.payments.map(word)) })]) }], vault.ledger + 100);
  const listed = T.readTimes({ vault: vault.contract, rows: (await S.advanceTimes(n, S.emptyTimes(vault), vault)).rows }, vault);
  assert.equal(T.timeOf(listed, id)?.tx, tx);

  const sent = boss.replay(p.history).activity.filter((r) => r.label === "Sent");
  assert.deepEqual(sent.map((r) => [r.amount, r.payroll, r.record]), [[35_0000000n, 5, [3, run.payments[0]!]]]);
  const known = { ...base, ids: new Map([[A.rowKey(sent[0]!), id]]), time: (x: string) => T.timeOf(listed, x) };
  const rowsPaid = people.map((x, i) => ({ name: "P" + i, address: x.tag, amount: String(x.amount), hash: tx }));
  const item = (k: Parameters<typeof A.buildActivity>[1]) => A.buildActivity(sent, k)[0]!;
  const detail = (i: ReturnType<typeof item>) => renderToStaticMarkup(h(UI.ActivityDetail, { item: i, hidden: false, read: true }));
  // Without this browser's run: about how many. With it: exactly, and still nobody by name.
  assert.deepEqual([item(null).people, item(known).people, item(known).tx], [{ n: 5, exact: false }, { n: 5, exact: false }, tx]);
  assert.deepEqual(item({ ...known, payroll: rowsPaid }).people, { n: 2, exact: true }, "two people, one of them paid twice");
  assert.deepEqual(item({ ...known, payroll: rowsPaid.slice(1) }).people, { n: 5, exact: false }, "a run that doesn't add up says nothing");
  for (const k of [known, { ...known, payroll: rowsPaid }, { ...known, payroll: [{ ...rowsPaid[0]!, amount: "350000000" }] }, { ...known, paid: [{ v: 1 as const, id, createdAt: 1, to: ada.tag }] }]) {
    const i = item(k);
    assert.deepEqual([i.kind, i.party, i.name, i.link], ["paid", null, null, false], "never a single payee");
    assert.ok(!detail(i).includes("P0") && !detail(i).includes(ada.tag.slice(-8)) && detail(i).includes("/tx/" + tx));
  }
  assert.match(UI.activityLine(item(known)), /^Up to 5 people · Dec 20/);
  assert.match(UI.activityLine(item({ ...known, payroll: rowsPaid })), /^2 people · /);
  assert.ok(detail(item(known)).includes("Up to 5 people") && detail(item(known)).includes("never who"));
  const all = A.buildActivity(boss.replay(p.history).activity, known);
  const card = renderToStaticMarkup(h(UI.ActivityCard, { items: all, hidden: false, read: true }));
  assert.ok(card.includes(">Payroll<") && card.includes("-35.00 USDC"));
  assert.deepEqual(A.activityKinds(all), ["paid", "added"], "it counts as paid");

  // Those it paid: each payment is a row of its own, found under the payroll's one record.
  const hers = ada.replay(p.history).activity;
  assert.deepEqual(hers.map((r) => [r.label, r.status, r.payroll, r.record![0], r.record![1]]), [["Received", "open", undefined, 3, run.payments[0]!], ["Received", "open", undefined, 3, run.payments[0]!]]);
  assert.deepEqual(hers.map((r) => r.note).sort(), [run.payments[0]!, run.payments[2]!].sort());
  const items = A.buildActivity(hers, known);
  assert.equal(new Set(items.map((i) => i.id)).size, 2);
  assert.ok(items.every((i) => i.people === null && i.exact && i.tx === tx && UI.activityLine(i).startsWith("Waiting for you to accept")));
});

await step("nothing asks about one row, and nothing is sent about who was paid", () => {
  assert.deepEqual(asked, []);
  const route = src("app/api/stellar/history-times/route.ts");
  assert.deepEqual(route.match(/searchParams\.get\("(\w+)"\)/g), ['searchParams.get("network")']);
  assert.match(src("lib/stellarPrivate/recordTimes.ts"), /credentials: "omit", referrerPolicy: "no-referrer"/);
  for (const f of ["components/app/StellarActivity.tsx", "lib/stellarPrivate/activity.ts", "lib/stellarPrivate/activityRead.ts"])
    assert.doesNotMatch(src(f), /getTransaction|getEvents|getLedgerEntries|fetch\(/, f);
  assert.match(src("components/app/StellarAccount.tsx"), /req\.proved = proved \?\? \(async \(\{ payment \}\)/);
});

console.log(`${pass} checks passed`);
