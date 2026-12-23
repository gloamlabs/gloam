/**
 * Self-test: the activity list on Solana Home (lib/solanaRings/activity,
 * activityRecords, slotClock, activityDemo, components/app/SolanaActivity), and
 * the way out for money in the public wallet (Home, an empty Pay or Cash out).
 *
 *  - the rows: received, paid, added and cashed out, newest first; a split, a
 *    merge, a ring entry, a transfer to itself, a token Gloam doesn't list, a
 *    zero amount and a damaged signature are not rows;
 *  - what this browser's sealed records add, only on an exact match: a claim
 *    link by its one-time account's key, a payroll batch, a take back and a
 *    cash out's address by their transactions. Never by amount or time, and no
 *    recipient is ever guessed;
 *  - a cash out's fee is said on its row, and only when it is exactly that fee,
 *    the same token, and the next money out right after it;
 *  - the records read from a real account's sealed stores, with no request, and
 *    one list that can't be read costing only its own labels;
 *  - the slot clock: Solana's own times for slots between its points within ten
 *    minutes, a wrong browser clock never kept, close points one, the day alone
 *    where the minutes aren't known, never later than now, and getSlot with no
 *    slot, transaction or account in it as its only request;
 *  - the card drawn in each state: reading, empty, couldn't read, the list,
 *    amounts hidden with the screen's switch, View all past five, the link to
 *    each transaction;
 *  - the demo's sample rows, and its own moves on top;
 *  - an empty private balance with money in the public wallet: said on Home, and
 *    on Pay and Cash out with Send publicly and Add privately for that asset;
 *    with neither, as it was;
 *  - the source: nothing asks for a transaction or a block's time, and the copy rules.
 *
 * No network. Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-solana-activity.mts
 */
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};
const env = process.env as Record<string, string | undefined>;
env.NEXT_PUBLIC_SOLANA_RINGS_ENABLED = "1";
env.NEXT_PUBLIC_SOLANA_RINGS_NETWORK = "mainnet";
delete env.NEXT_PUBLIC_SOLANA_FEE_RECIPIENT;

// This browser's storage, and every request it makes.
const mem = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) },
});
const asked: { url: string; body: string }[] = [];
let answer: () => Response = () => new Response("{}", { status: 500 });
globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
  asked.push({ url: String(url), body: String(init?.body ?? "") });
  return answer();
}) as typeof fetch;

const A = await import("../src/lib/solanaRings/activity");
const C = await import("../src/lib/solanaRings/slotClock");
const T = await import("../src/lib/activityTime");
const { cashOutSplit } = await import("../src/lib/solanaRings/cashOutFee");
const { RINGS_SOL_MINT, RINGS_PROXY_PATHS, ringsAssets } = await import("../src/lib/solanaRings/config");
const { demoActivity } = await import("../src/lib/solanaRings/activityDemo");
const { ringsActivity } = await import("../src/lib/solanaRings/activityRecords");
const { accountFromSeed } = await import("../src/lib/solanaRings/account");
const client = await import("../src/lib/solanaRings/client");
const L = await import("../src/lib/solanaRings/claimLink");
const SL = await import("../src/lib/solanaRings/sentLinks");
const UI = await import("../src/components/app/SolanaActivity");
const { EmptyBalanceCard, publicMoneyLine } = await import("../src/components/app/SolanaParts");
type Row = import("../src/lib/solanaRings/activity").SolanaHistoryRow;
type Records = import("../src/lib/solanaRings/activity").SolanaActivityRecords;
type Point = import("../src/lib/solanaRings/slotClock").SlotPoint;
type Session = import("../src/lib/solanaRings/client").RingsSession;

let checks = 0;
const ok = (cond: unknown, msg: string) => {
  assert.ok(cond, msg);
  checks++;
};
const eq = <V,>(a: V, b: V, msg: string) => {
  assert.deepEqual(a, b, msg);
  checks++;
};

const USDC = ringsAssets("mainnet").find((a) => a.id === "usdc")!;
const USDT = ringsAssets("mainnet").find((a) => a.id === "usdt")!;
const sig = (c: string) => c.repeat(88);
const BOB = "7Gh4nW2pKqYd5cRtLm9sVbXeJ8uFzA3iToPqN6kDx9Qa";
const row = (c: string, slot: number, kind: Row["kind"], direction: Row["direction"], amount: bigint, more: Partial<Row> = {}): Row => ({
  signature: sig(c), slot: BigInt(slot), index: 0n, kind, direction, mint: USDC.mint!, amount, ...more,
});
const build = (rows: Row[], records: Records | null = null) => A.buildSolanaActivity({ network: "mainnet", rows, records });
const none: Records = { links: [], payroll: [], cashOuts: [] };

// ------------------------------------------------------------------ the rows

{
  const items = build([
    row("A", 100, "deposit", "inbound", 5_000_000n),
    row("B", 200, "privateTransfer", "inbound", 1_000_000n),
    row("C", 300, "privateTransfer", "outbound", 2_000_000n),
    row("D", 400, "publicWithdrawal", "outbound", 3_000_000n),
    row("E", 500, "deposit", "inbound", 7n, { mint: RINGS_SOL_MINT }),
    row("F", 501, "split", "selfTransfer", 9n),
    row("G", 502, "merge", "selfTransfer", 9n),
    row("H", 503, "ringEntry", "selfTransfer", 9n),
    row("J", 504, "privateTransfer", "selfTransfer", 9n),
    row("K", 505, "privateTransfer", "inbound", 9n, { mint: BOB }),
    row("L", 506, "privateTransfer", "inbound", 0n),
    row("M", 507, "privateTransfer", "inbound", 9n, { signature: "not a signature" }),
  ]);
  eq(items.map((i) => i.kind), ["added", "cashedOut", "paid", "received", "added"], "the four kinds of row, newest first, and nothing else");
  eq(items.map((i) => i.asset.id), ["sol", "usdc", "usdc", "usdc", "usdc"], "SOL by the address the history gives it");
  const two = build([row("A", 9, "privateTransfer", "inbound", 1n, { index: 1n }), row("A", 9, "privateTransfer", "inbound", 2n, { index: 2n })]);
  eq(two.map((i) => i.amount), [2n, 1n], "two lines of one transaction, by their index");
  eq(new Set(two.map((i) => i.id)).size, 2, "each with an id of its own");
  ok(items.every((i) => i.to === null && i.link === null && i.people === 0), "with no record, no row says who");
}

// ------------------------------------------------------------------ what the records prove

{
  const rows = [
    row("A", 100, "privateTransfer", "outbound", 25_000_000n, { to: "aa" }),
    row("B", 200, "privateTransfer", "outbound", 25_000_000n, { to: "bb" }),
    row("C", 300, "privateTransfer", "outbound", 90_000_000n),
    row("D", 400, "privateTransfer", "inbound", 25_000_000n),
    row("E", 500, "privateTransfer", "inbound", 25_000_000n),
    row("F", 600, "publicWithdrawal", "outbound", 10_000_000n),
    row("G", 700, "publicWithdrawal", "outbound", 10_000_000n),
  ];
  const items = build(rows, {
    links: [{ id: "l", key: "aa", used: false, takenBack: true, backTx: [sig("D")] }],
    payroll: [{ signature: sig("C"), people: 12 }],
    cashOuts: [{ signature: sig("F"), to: BOB }],
  });
  const by = (c: string) => items.find((i) => i.signature === sig(c))!;
  eq([by("A").kind, by("B").kind], ["linkSent", "paid"], "a claim link by its account's key; the same amount to someone else is a payment");
  eq(by("A").link, { used: false, takenBack: true }, "with where the link stands");
  eq([by("C").kind, by("C").people], ["payroll", 12], "a payroll batch by its transaction");
  eq([by("D").kind, by("E").kind], ["tookBack", "received"], "a take back by its transaction; the same amount from someone else is received");
  eq([by("F").to, by("G").to], [BOB, null], "a cash out's address only when this browser sent it");
  eq(build(rows, none).map((i) => i.kind), ["cashedOut", "cashedOut", "received", "received", "paid", "paid", "paid"], "with nothing kept here, plain rows");
}

// ------------------------------------------------------------------ the cash-out fee

{
  const { out, fee } = cashOutSplit(100_000_000n);
  const cash = row("A", 1_000, "publicWithdrawal", "outbound", out);
  const feeRow = row("B", 1_040, "publicWithdrawal", "outbound", fee);
  const fees = (rows: Row[], records: Records | null = null) => build(rows, records).map((i) => [i.amount, i.fee]);
  eq([out, fee], [99_500_000n, 500_000n], "the fee as it is sent");
  eq(fees([cash, feeRow]), [[out, fee]], "the fee is said on its cash out, not as a cash out of its own");
  eq(fees([cash, row("C", 1_020, "privateTransfer", "inbound", 1n), feeRow]).length, 2, "money in between changes nothing");
  eq(fees([cash, { ...feeRow, amount: fee + 1n }]).length, 2, "one unit off is a cash out");
  eq(fees([cash, { ...feeRow, mint: USDT.mint! }]).length, 2, "so is another token");
  eq(fees([cash, { ...feeRow, slot: 1_000n + 3_001n }]).length, 2, "and one long after");
  eq(fees([cash, row("C", 1_020, "privateTransfer", "outbound", 1n), feeRow]).length, 3, "and one after another payment");
  eq(fees([cash, feeRow, { ...feeRow, signature: sig("D"), slot: 1_080n }]).length, 2, "a cash out has one fee");
  eq(fees([cash, feeRow], { ...none, cashOuts: [{ signature: sig("B"), to: BOB }] }).length, 2, "and one this browser sent to an address is a cash out");
}

// ------------------------------------------------------------------ a real account's sealed records

{
  const keypair = await accountFromSeed(new Uint8Array(32).fill(7));
  const history: unknown[] = [];
  const s = { network: "mainnet", address: keypair.toSolanaSigner().address, keypair, wallet: { privateTransactions: () => history } } as unknown as Session;
  const body = (n: number) => L.encodeClaim(L.newClaim("mainnet", USDC, BigInt(n)));
  const [mine, back] = [body(25_000_000), body(30_000_000)];
  const store = await client.ringsSentLinksStore(s);
  const [recMine, recBack] = [SL.makeSolanaSentLink({ body: mine }), SL.makeSolanaSentLink({ body: back })];
  await store.add(recMine);
  await store.add(recBack);
  await store.markTakenBack(recBack.id, 88, [sig("D")]);
  await store.markTakenBack(recMine.id, 99);
  const rec = async (id: string) => (await store.load()).find((r) => r.id === id)!;
  eq((await rec(recBack.id)).takenBackTx, [sig("D")], "a take back keeps its transactions with the link");
  ok(!("takenBackTx" in (await rec(recMine.id))), "and none when there is none to keep");
  const payRow = (n: number, signature?: string) => ({ line: n, name: "", address: BOB, amount: "1", status: signature ? "paid" : "queued", ...(signature ? { signature } : {}) });
  await (await client.ringsPayrollStore(s)).save({ v: 1, id: "r", network: "mainnet", owner: s.address, asset: "usdc", createdAt: 5, rows: [payRow(1, sig("C")), payRow(2, sig("C")), payRow(3)], inflight: null, state: "paused" } as never);
  await (await client.solanaRecipients(s)).save({ id: sig("F"), to: BOB, createdAt: 5 });

  type Key = { toBytes(): Uint8Array };
  const to = async (b: string): Promise<Key> => (await client.claimDestination(b, "mainnet")).shielded.viewingPublicKey;
  const sdk = (c: string, slot: number, kind: string, direction: string, amount: bigint, counterpartyViewingPublicKey?: Key) => ({
    id: { signature: sig(c), slot: BigInt(slot), index: 1n << 63n }, kind, direction, status: "confirmed", asset: USDC.mint, amount, ...(counterpartyViewingPublicKey ? { counterpartyViewingPublicKey } : {}),
  });
  history.push(
    sdk("A", 484_028_200, "privateTransfer", "outbound", 25_000_000n, await to(mine)),
    sdk("B", 484_028_300, "privateTransfer", "outbound", 25_000_000n, await to(body(25_000_000))),
    sdk("C", 484_028_400, "privateTransfer", "outbound", 2n),
    sdk("D", 484_028_500, "privateTransfer", "inbound", 30_000_000n),
    sdk("F", 484_028_600, "publicWithdrawal", "outbound", 10_000_000n)
  );
  asked.length = 0;
  const engine = ringsActivity(s);
  const items = A.buildSolanaActivity({ network: "mainnet", rows: engine.rows(), records: await engine.records() });
  eq(items.map((i) => i.kind), ["cashedOut", "tookBack", "payroll", "paid", "linkSent"], "every label from a real account's sealed stores; a payment to a link not made here stays a payment");
  eq([items[0]!.to, items[2]!.people], [BOB, 2], "the address, and the people in that one batch");
  ok(engine.when(484_028_200n)!.exact, "and a time from the clock");
  eq(asked.length, 0, "with nothing asked of anyone");

  mem.set([...mem.keys()].find((k) => k.includes("payroll"))!, "damaged");
  const after = await engine.records();
  eq([after.payroll.length, after.links.length, after.cashOuts.length], [0, 2, 1], "a payroll list that can't be read costs only its own labels");
  const dev = ringsActivity({ ...s, network: "devnet" } as Session);
  eq([dev.when(484_028_200n), await dev.tick()], [null, false], "devnet's slots aren't mainnet's: no time, and no read");
}

// ------------------------------------------------------------------ the slot clock

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const last = C.BUILT_POINTS[C.BUILT_POINTS.length - 1]!;
{
  for (let i = 1; i < C.BUILT_POINTS.length; i++) {
    const [s0, t0] = C.BUILT_POINTS[i - 1]!;
    const [s1, t1] = C.BUILT_POINTS[i]!;
    const rate = (t1 - t0) / 1000 / (s1 - s0);
    ok(rate > 0.2 && rate < 0.23, "the points run on in slot and time");
  }
  eq(C.BUILT_POINTS.map(([s]) => C.slotWhen(s)), C.BUILT_POINTS.map(([, at]) => ({ at, exact: true })), "a slot it knows reads its own time");
  // Solana's own times (getBlockTime, read 21 December 2026) for slots between the points.
  for (const [slot, secs] of [[474278155, 1795724060], [483278155, 1797656448], [467000000, 1794159127]] as const) {
    ok(Math.abs(C.slotWhen(slot).at - secs * 1000) < 10 * MIN, `slot ${slot} within ten minutes of Solana's own time`);
  }
  eq([C.slotWhen(last[0] + 10_000).exact, C.slotWhen(last[0] + 2_000_000).exact], [true, false], "minutes near the last point, the day alone far past it");
  const seen: Point = [last[0] + 1_000_000, last[1] + 1_000_000 * 220];
  eq(C.slotWhen(last[0] + 500_000, [seen]), { at: Math.round(last[1] + 500_000 * 220), exact: true }, "a point this browser saw pulls the slots before it");

  const now = last[1] + 3 * DAY;
  const slot = last[0] + Math.round((3 * DAY) / 216);
  eq(C.withPoint([], [slot, now], now).length, 1, "a point that fits is kept");
  eq(C.withPoint([], [slot, now + 5 * 365 * DAY], now), [], "a browser clock years ahead is not");
  eq(C.withPoint([], [slot, last[1] - DAY], now), [], "nor one behind");
  const a: Point = [last[0] + 1_000_000, last[1] + 1_000_000 * 216];
  const wrong: Point = [last[0] + 1_500_000, last[1] + 1_000];
  const b: Point = [last[0] + 1_400_000, last[1] + 1_400_000 * 216];
  eq(C.withPoint([a, wrong], b, now), [a, b], "a point the newest contradicts goes");
  eq(C.withPoint([a, b], [b[0] + 1400, b[1] + 5 * MIN], now), [a, b], "two close points are one");
  let many: Point[] = [];
  for (let t = now - 2 * DAY + HOUR; t < now; t += 11 * MIN) many = C.withPoint(many, [last[0] + Math.round((t - last[1]) / 216), t], now);
  ok(many.length > 200 && many.length <= C.KEEP_POINTS, "recent points stay");
  const later = now + 30 * DAY;
  const thin = C.withPoint(many, [last[0] + Math.round((later - last[1]) / 216), later], later);
  ok(thin.length < 12, "old ones are thinned");
  eq([null, "{", '{"a":1}', '[[1,2],["x",3],[4]]'].map((t) => C.parsePoints(t).length), [0, 0, 0, 1], "anything else in storage reads as none");
}
{
  const now = last[1] + 3 * DAY;
  const current = last[0] + Math.round((3 * DAY) / 216);
  asked.length = 0;
  answer = () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: current }), { status: 200 });
  const clock = C.slotClock({ now: () => now });
  ok(!clock.when(current - 1_000).exact, "days past the points, the day alone");
  ok(await clock.tick(), "the current slot is read");
  eq(asked.map((x) => [x.url, x.body]), [[RINGS_PROXY_PATHS.rpc, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot", params: [{ commitment: "confirmed" }] })]], "with getSlot, naming no slot, transaction or account");
  eq(clock.when(current), { at: now, exact: true }, "and the times read to the minute");
  ok(clock.when(current + 50_000).at === now, "never later than now");
  ok(!(await clock.tick()) && asked.length === 1, "read once in ten minutes");
  ok(!(await C.slotClock({ now: () => now }).tick()) && asked.length === 1, "a reload keeps the point");
  mem.delete(C.SLOT_CLOCK_KEY);
  answer = () => new Response("no", { status: 502 });
  ok(!(await C.slotClock({ now: () => now }).tick()), "Solana not answering leaves the clock as it was");
  const off = async (): Promise<number | null> => Promise.reject(new Error("off"));
  ok(!(await C.slotClock({ now: () => now, storage: null, read: off }).tick()), "and never throws");
}
{
  const now = new Date(2026, 11, 13, 18, 0).getTime();
  eq(T.activityTime(new Date(2026, 11, 13, 9, 5).getTime(), now), "Today, 9:05 AM", "a time known to minutes");
  eq([new Date(2026, 11, 13, 9), new Date(2026, 11, 12, 23), new Date(2026, 10, 3), new Date(2025, 10, 3)].map((d) => T.activityDay(d.getTime(), now)), ["Today", "Yesterday", "Nov 3", "Nov 3, 2025"], "a day alone");
}

// ------------------------------------------------------------------ the card, drawn

const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, "|").replace(/\|+/g, "|").replace(/&#x27;/g, "'");
const NOW = Date.now();
const card = (p: Partial<Parameters<typeof UI.SolanaActivityCard>[0]>) =>
  renderToString(h(UI.SolanaActivityCard, { view: "list", items: [], network: "mainnet", hidden: false, when: (s: bigint) => ({ at: Number(s), exact: true }), onRetry: () => {}, ...p }));
{
  ok(text(card({ view: "reading" })).includes("Reading your activity..."), "reading is said");
  const failed = card({ view: "error" });
  ok(text(failed).includes("Couldn't read your activity. Try again in a moment.") && /<button[^>]*>Try again<\/button>/.test(failed), "couldn't read has Try again");
  ok(!text(failed).includes("No activity yet"), "and never says there is none");
  ok(text(card({})).includes("No activity yet"), "an empty account says so");

  const t = (ago: number) => NOW - ago;
  const rows = [
    row("A", t(60 * DAY), "publicWithdrawal", "outbound", 99_500_000n),
    row("B", t(60 * DAY) + 1, "publicWithdrawal", "outbound", 500_000n),
    row("C", t(5 * DAY), "privateTransfer", "outbound", 90_000_000n),
    row("D", t(4 * DAY), "privateTransfer", "outbound", 25_000_000n, { to: "aa" }),
    row("E", t(3 * DAY), "privateTransfer", "outbound", 40_000_000n),
    row("F", t(2 * DAY), "deposit", "inbound", 4_250_000_000n, { mint: RINGS_SOL_MINT }),
    row("G", t(1 * DAY), "privateTransfer", "inbound", 250_000_000n),
  ];
  const items = build(rows, { links: [{ id: "l", key: "aa", used: true, takenBack: false, backTx: [] }], payroll: [{ signature: sig("C"), people: 1 }], cashOuts: [{ signature: sig("A"), to: BOB }] });
  const five = card({ items });
  eq((five.match(/<li/g) ?? []).length, UI.ACTIVITY_SHORT, "five rows until View all");
  const shown = text(five);
  ok(shown.includes("|View all (6)|"), "which says how many there are");
  for (const s of ["Received 250", "Added 4.25", "Paid 40", "Sent 25", "Claim link · ", "|Claimed|", "Payroll, 1 person · "]) ok(shown.includes(s), `a row says "${s}"`);
  ok(five.includes(`href="https://solscan.io/tx/${sig("G")}"`) && /target="_blank" rel="noreferrer"/.test(five), "each row opens its transaction");
  const oldest = items.slice(-1);
  const cashed = text(card({ items: oldest }));
  ok(/Cashed out 99\.50? USDC/.test(cashed) && /To 7Gh4\.\.\.x9Qa · Fee 0\.50? USDC · /.test(cashed), "a cash out says where, and its fee");
  const sealed = text(card({ items: oldest, hidden: true }));
  ok(!/99\.5|0\.5|Fee/.test(sealed) && sealed.includes("To 7Gh4...x9Qa"), "hidden amounts hide the fee too");
  const newest = items.slice(0, 1);
  ok(!/Today|Yesterday|AM|PM/.test(text(card({ items: newest, when: () => null }))), "no time where none is known");
  ok(/\|Yesterday\|/.test(text(card({ items: newest, when: (s) => ({ at: Number(s), exact: false }) }))), "the day alone where the minutes aren't");
}

// ------------------------------------------------------------------ the demo

{
  const moves: import("../src/lib/solanaRings/activityDemo").DemoMove[] = [];
  const engine = demoActivity("mainnet", async () => ({ load: async () => [] }), moves, NOW);
  const read = async () => A.buildSolanaActivity({ network: "mainnet", rows: engine.rows(), records: await engine.records() });
  eq((await read()).map((i) => i.kind), ["received", "paid", "linkSent", "cashedOut", "payroll", "added", "added"], "sample rows of every kind");
  moves.push({ kind: "cashout", asset: USDC, amount: 10_000_000n, signature: sig("Z"), at: NOW, to: BOB });
  const next = await read();
  eq([next.length, next[0]!.kind, next[0]!.amount, next[0]!.fee, next[0]!.to], [8, "cashedOut", 9_950_000n, 50_000n, BOB], "and what the demo does next goes on top");
}

// ------------------------------------------------------------------ public money, nothing private

{
  const line = (main: string, rest: string | null, hidden = false) => publicMoneyLine({ main, rest }, hidden);
  eq(line("$50.75", null), "Your $50.75 is in your public wallet below. Add it to make it private.", "Home says where the money is");
  eq(line("$50.74", "+ 0.02 SOL"), "Your $50.74 + 0.02 SOL is in your public wallet below. Add it to make it private.", "with what has no price yet");
  eq(line("$50.75", null, true), "Your money is in your public wallet below. Add it to make it private.", "and no figure while amounts are hidden");
  eq([line("$0.00", null), line("$0.00", null, true)], [null, null], "nothing said of an empty wallet");

  const empty = (p: Partial<Parameters<typeof EmptyBalanceCard>[0]>) => renderToString(h(EmptyBalanceCard, { kind: "cashout", held: { asset: USDC, raw: 50_740_000n }, hidden: false, onReceive: () => {}, ...p }));
  const links = (html: string) => [...html.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => [m[2], m[1]!.replace(/&amp;/g, "&")]);
  const send = ["Send publicly", "/app/vault?tab=send&asset=usdc"];
  const add = ["Add privately", "/app/vault?tab=shield&asset=usdc"];
  const out = empty({});
  ok(text(out).includes("You have 50.74 USDC in your public wallet."), "Cash out says the money in the wallet");
  eq(links(out), [send, add], "and both ways it moves, sending it leading");
  eq(links(empty({ kind: "pay" })), [add, send], "Pay leads with adding it");
  const sealed = text(empty({ hidden: true }));
  ok(!sealed.includes("50.74") && sealed.includes("USDC in your public wallet."), "hidden amounts stay hidden");
  const bare = empty({ held: null });
  ok(text(bare).includes("Add money first, or share your private address to get paid.") && />Receive<\/button>/.test(bare), "with an empty wallet too, the screen it was");
  eq(links(bare), [["Add money", "/app/vault?tab=shield"]], "with Add money");
}

// ------------------------------------------------------------------ the source

const src = (f: string) => readFileSync(fileURLToPath(new URL(`../src/${f}`, import.meta.url)), "utf8");
const code = (f: string) => src(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
{
  const files = ["lib/solanaRings/activity.ts", "lib/solanaRings/activityRecords.ts", "lib/solanaRings/activityDemo.ts", "lib/solanaRings/slotClock.ts", "components/app/SolanaActivity.tsx"];
  for (const f of files) {
    ok(!/getTransaction\b|getBlockTime|getBlock\b|getSignature|proxyRpc|syncRings|readClaimAccount/.test(code(f)), `${f}: never asks about a transaction, a block or a link`);
    ok(!src(f).includes("\u2014") && !/happy to/i.test(src(f)), `${f}: no em dash, never "happy to"`);
    eq((code(f).match(/fetch\(/g) ?? []).length, f.endsWith("slotClock.ts") ? 1 : 0, `${f}: the clock's read is the one request`);
  }
  const ui = code("components/app/SolanaActivity.tsx");
  ok(!/<div[^>]*onClick/.test(ui), "every control is a real button");
  const said = [...ui.matchAll(/"([^"\n]*)"|>([^<>{}\n]+)</g)].map((m) => m[1] ?? m[2] ?? "").filter((s) => /[a-z] [a-z]/i.test(s));
  ok(said.length > 10 && said.every((s) => !/\b(first|only)\b|Helius|Solscan|Turnkey|Vercel/i.test(s)), "its copy never says first or only, and names no provider");
  const home = src("components/app/SolanaPortfolioView.tsx");
  ok(/<\/section>\s*<SolanaActivity \/>\s*<\/div>/.test(home), "the list sits under In your wallet");
  ok(home.includes("publicMoneyLine(walletParts, hidden) ??"), "an empty private balance says where the public money is");
  ok(/r\.raw > 0n && \(\s*<IntentLink href=\{sendAssetHref\(r\.id\)\}[^>]*>\s*Send publicly/.test(home), "a wallet row with money in it can be sent publicly");
  const vault = src("components/app/SolanaVault.tsx");
  ok(/const want = useSearchParams\(\)\.get\("asset"\);[\s\S]{0,160}ringsAssets\(\)\.find\(\(a\) => a\.id === want\)/.test(vault.slice(vault.indexOf("function SolanaSendView"))), "and the send opens on that asset");
  ok(/markTakenBack\(takeBack, Date\.now\(\), result\.moved\.map\(\(m\) => m\.signature\)\)/.test(src("components/app/SolanaAccount.tsx")), "a take back keeps its transactions");
}

console.log(`selftest-solana-activity: ${checks} checks passed`);
process.exit(0);
