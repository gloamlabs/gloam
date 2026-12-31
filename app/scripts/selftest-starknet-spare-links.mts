/**
 * Self-test: spare claim links on Starknet (lib/starknetPrivacy/spareLink, and
 * the link step's spare path in lib/starknetPrivacy/claimSession).
 *
 *  - made: only for an account that sent a link from this browser (and while
 *    the relay sends moves), kept sealed before its account is opened, ready
 *    with its open block, never more than one;
 *  - used: Create takes it, keeps it under Sent links already open, and only
 *    the payment runs (the session's proveAfter gets the open block, nothing
 *    deploys or opens again); a locked link works the same;
 *  - none ready: the link is made in full, exactly as before;
 *  - two tabs: only one takes it, and a take never waits on a spare being made;
 *  - half made: finished (its open run again, or the head taken when it is
 *    open already), left alone while what a closed tab sent may still land,
 *    opened again on a new pool, dropped when its secret no longer gives its
 *    address;
 *  - failures: never thrown, never in Create's way, tried again only after a
 *    wait that grows (a day's limit waits the longest), never in a loop.
 *
 * No network. Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-starknet-spare-links.mts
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
env.NEXT_PUBLIC_STARKNET_ENABLED = "1";
env.NEXT_PUBLIC_STARKNET_NETWORK = "devnet";

const SP = await import("../src/lib/starknetPrivacy/spareLink");
const SL = await import("../src/lib/starknetPrivacy/sentLinks");
const S = await import("../src/lib/starknetPrivacy/payrollStore");
const L = await import("../src/lib/starknetPrivacy/claimLink");
const P = await import("../src/lib/starknetPrivacy/payroll");
const { starknetLinkDeps } = await import("../src/lib/starknetPrivacy/claimSession");
const { StarknetRelayError } = await import("../src/lib/starknetPrivacy/session");
const { keysFromSeed } = await import("../src/lib/starknetPrivacy/account");
const { STARKNET_ACCOUNT_CLASS_HASH } = await import("../src/lib/starknetPrivacy/config");
type Spare = import("../src/lib/starknetPrivacy/spareLink").StarknetSpareLink;
type SpareLocks = import("../src/lib/starknetPrivacy/spareLink").SpareLocks;
type PayrollRun = import("../src/lib/starknetPrivacy/payroll").PayrollRun;

let checks = 0;
const ok = (cond: unknown, msg: string) => {
  assert.ok(cond, msg);
  checks++;
};
const eq = <T,>(a: T, b: T, msg: string) => {
  assert.deepEqual(a, b, msg);
  checks++;
};

const ONE = 1_000_000n;
const OWNER = "0x68b843b246348a56c37e5b4f485ae3cc0df3d6f6ab80f8d89406a70780ee656";
const POOL = "0x5a1";
const NEW_POOL = "0x5a2";
const KEY = SP.spareLinksKey("devnet", OWNER);
const MIN = 60_000;
const HOUR = 60 * MIN;

const memStorage = () => {
  const mem = new Map<string, string>();
  return { mem, getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
};

/** Web Locks as a spare uses them (exclusive, ifAvailable), shared by every "tab" given the same one. */
function fakeLocks(): SpareLocks & { held: Set<string> } {
  const held = new Set<string>();
  return {
    held,
    async request<T>(name: string, _o: { ifAvailable: true }, fn: (lock: unknown) => Promise<T>): Promise<T> {
      if (held.has(name)) return fn(null);
      held.add(name);
      try {
        return await fn({ name });
      } finally {
        held.delete(name);
      }
    },
  };
}

function deferred<T>() {
  let res!: (v: T) => void;
  let rej!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    res = a;
    rej = b;
  });
  return { promise, resolve: res, reject: rej };
}

/** A new link key as the app makes one: its secret, and the address its seed gives. */
async function realKey(): Promise<{ secret: string; address: string }> {
  const secret = L.newClaimSecret();
  const keys = await keysFromSeed(await L.claimSeed(secret), 0, STARKNET_ACCOUNT_CLASS_HASH);
  return { secret: L.hexOf(secret), address: `0x${BigInt(keys.address).toString(16)}` };
}

const cipher = await S.runCipher(77n, OWNER, SP.SPARE_LINK_DOMAIN);

type TabOpts = {
  storage: ReturnType<typeof memStorage>;
  locks: SpareLocks | null;
  clock: { t: number };
  pool?: string;
  wanted?: () => boolean;
  open?: (s: Spare) => Promise<number>;
  check?: (s: Spare) => Promise<boolean>;
};

/** One tab's spare over shared storage and locks, with the chain side faked. */
function tab(o: TabOpts) {
  const store = SP.spareStore({ key: KEY, cipher, storage: o.storage });
  const calls = { open: 0, check: 0, newKey: 0, head: 0 };
  const spares = SP.spareLinks({
    store,
    network: "devnet",
    owner: OWNER,
    pool: o.pool ?? POOL,
    locks: o.locks,
    wanted: async () => (o.wanted ? o.wanted() : true),
    newKey: async () => {
      calls.newKey++;
      return realKey();
    },
    open: async (s) => {
      calls.open++;
      return o.open ? o.open(s) : 1234;
    },
    head: async () => {
      calls.head++;
      return 900;
    },
    check: async (s) => {
      calls.check++;
      return o.check ? o.check(s) : true;
    },
    now: () => o.clock.t,
    checkMs: 40,
  });
  return { spares, store, calls };
}

// ------------------------------------------------------------------ the record

{
  const base: Spare = { v: 1, id: "sns-1", network: "devnet", owner: OWNER, pool: POOL, secret: "ab".repeat(16), address: "0x123", createdAt: 1, state: "ready", openBlock: 5 };
  ok(SP.isSpareLink(base) && SP.isSpareLink({ ...base, state: "new", openBlock: undefined }), "a spare reads back, ready or new");
  ok(!SP.isSpareLink({ ...base, openBlock: undefined }) && !SP.isSpareLink({ ...base, openBlock: 0 }), "ready means its open block is known");
  ok(!SP.isSpareLink({ ...base, secret: "nothex" }) && !SP.isSpareLink({ ...base, state: "paid" }) && !SP.isSpareLink({ ...base, seed: 3 }), "a bad record doesn't read");
  ok(SP.spareLinksKey("devnet", OWNER) !== SP.spareLinksKey("sepolia", OWNER) && SP.spareLinksKey("devnet", OWNER) !== SP.spareLinksKey("devnet", "0x1"), "one list per network and account");
  ok(SP.spareLinksKey("devnet", OWNER) !== SL.sentLinksKey("devnet", OWNER), "kept apart from Sent links");
  const t = 1_000_000;
  eq(
    [1, 2, 3, 4, 9].map((f) => SP.spareRetryAt(t, f) - t),
    [5 * MIN, 30 * MIN, 3 * HOUR, 12 * HOUR, 12 * HOUR],
    "after each failure it waits longer: 5 minutes, 30, 3 hours, then 12"
  );
  eq(SP.spareRetryAt(t, 1, new StarknetRelayError("relay_day_used", "x")) - t, 12 * HOUR, "a day's limit waits the longest at once");
  eq(SP.spareRetryAt(t, 1, new Error("Starknet is busy. Try again later.")) - t, 12 * HOUR, "the prover's day used up too");
}

// ------------------------------------------------------------------ made

{
  const storage = memStorage();
  const locks = fakeLocks();
  const clock = { t: 10 * HOUR };
  let wanted = false;
  let keptFirst = false;
  const a = tab({
    storage,
    locks,
    clock,
    wanted: () => wanted,
    open: async (s) => {
      // Kept (sealed) before anything is sent for it, marked as being made.
      const rec = (await SP.spareStore({ key: KEY, cipher, storage }).load()).find((x) => x.id === s.id);
      keptFirst = Boolean(rec && rec.state === "new" && rec.startedAt === clock.t && rec.secret === s.secret);
      return 1234;
    },
  });
  eq(await a.spares.prepare(), "not_needed", "no link sent from here (or the relay sends no moves): no spare");
  eq([a.calls.open, a.calls.newKey, storage.mem.size], [0, 0, 0], "nothing made, nothing kept");
  wanted = true;
  eq(await a.spares.prepare(), "made", "a link sent before: a spare is made");
  ok(keptFirst, "kept before its account is opened, marked as being made");
  const [rec] = await a.store.load();
  ok(rec && rec.state === "ready" && rec.openBlock === 1234 && rec.startedAt === undefined && rec.fails === undefined, "ready, with the block its open landed in");
  ok(await a.spares.ready(), "and says so");
  ok(!storage.mem.get(KEY)!.includes(rec!.secret), "its secret is sealed in this browser");
  eq(await a.spares.prepare(), "ready", "asked again: the one it has");
  eq([a.calls.open, a.calls.newKey, (await a.store.load()).length], [1, 1, 1], "never a second one");

  // Another tab while this one makes it: it waits for nobody and makes none.
  const storage2 = memStorage();
  const hold = deferred<number>();
  const busyA = tab({ storage: storage2, locks, clock, open: () => hold.promise });
  const busyB = tab({ storage: storage2, locks, clock });
  const making = busyA.spares.prepare();
  await new Promise((r) => setTimeout(r, 5));
  eq(await busyB.spares.prepare(), "busy", "a second tab doesn't make one while the first does");
  eq(await busyB.spares.take(), null, "and finds none to take, without waiting on it");
  hold.resolve(77);
  eq(await making, "made", "the first finishes");
  eq([busyB.calls.newKey, (await busyA.store.load()).length], [0, 1], "one spare between them");

  // No Web Locks: none made, none used.
  const bare = tab({ storage: memStorage(), locks: null, clock });
  eq([await bare.spares.prepare(), await bare.spares.take(), await bare.spares.ready()], ["off", null, false], "without Web Locks no spare is made or used");
  eq(bare.calls.newKey, 0, "and nothing is made");
}

// ------------------------------------------------------------------ taken by one tab only

{
  const storage = memStorage();
  const locks = fakeLocks();
  const clock = { t: 10 * HOUR };
  const a = tab({ storage, locks, clock });
  const b = tab({ storage, locks, clock });
  await a.spares.prepare();
  const [x, y] = await Promise.all([a.spares.take(), b.spares.take()]);
  eq([x, y].filter(Boolean).length, 1, "two tabs take at once: one gets it");
  eq((await a.store.load()).length, 0, "and it is out of the list before it is used");
  eq(await b.spares.take(), null, "taken once, never again");

  // A take that is still checking holds it: another tab gets none, at once.
  const slow = deferred<boolean>();
  const c = tab({ storage, locks, clock, check: () => slow.promise });
  const d = tab({ storage, locks, clock });
  await c.spares.prepare();
  const first = c.spares.take();
  await new Promise((r) => setTimeout(r, 5));
  eq(await d.spares.take(), null, "a tab finding the take lock held gets none (and makes its link in full)");
  slow.resolve(true);
  ok((await first)?.state === "ready", "the first take gets it");

  // The check can't answer: the spare stays for later. It says not open: dropped.
  const e = tab({ storage, locks, clock, check: () => Promise.reject(new Error("node down")) });
  await e.spares.prepare();
  eq(await e.spares.take(), null, "a check that fails: none taken");
  ok(await e.spares.ready(), "and the spare stays for the next one");
  const f = tab({ storage, locks, clock, check: () => new Promise<boolean>(() => undefined) });
  const t0 = Date.now();
  eq(await f.spares.take(), null, "a check that never answers: none taken");
  ok(Date.now() - t0 < 2_000 && (await f.spares.ready()), "within its time, and the spare stays");
  const g = tab({ storage, locks, clock, check: async () => false });
  eq(await g.spares.take(), null, "its account isn't open any more: none taken");
  ok(!(await g.spares.ready()) && (await g.store.load()).length === 0, "and it is dropped");

  // Real Web Locks, where this Node has them.
  const real = SP.webLocks();
  if (real) {
    const st = memStorage();
    const ra = tab({ storage: st, locks: real, clock });
    const rb = tab({ storage: st, locks: real, clock });
    await ra.spares.prepare();
    const both = await Promise.all([ra.spares.take(), rb.spares.take()]);
    eq(both.filter(Boolean).length, 1, "with the platform's Web Locks too: one tab gets it");
  }
}

// ------------------------------------------------------------------ half made, failures

{
  const storage = memStorage();
  const locks = fakeLocks();
  const clock = { t: 100 * HOUR };
  const store = SP.spareStore({ key: KEY, cipher, storage });
  const k = await realKey();
  const half: Spare = { v: 1, id: "sns-half", network: "devnet", owner: OWNER, pool: POOL, secret: k.secret, address: k.address, createdAt: 1, state: "new", startedAt: clock.t - MIN };

  // A tab closed a minute ago while making it: what it sent may still land.
  await store.save(half);
  const a = tab({ storage, locks, clock, open: async () => 0 });
  eq(await a.spares.prepare(), "waiting", "half made a minute ago: left alone for now");
  eq(a.calls.open, 0, "nothing sent for it");
  // Later: finished. Its open had landed (open says 0): the head is taken as its open block.
  clock.t += 10 * MIN;
  eq(await a.spares.prepare(), "made", "half made, later: finished");
  const [done] = await store.load();
  eq([done!.id, done!.state, done!.openBlock, done!.startedAt], ["sns-half", "ready", 900, undefined], "the same spare, ready, its open block the head when it was found open");
  eq(a.calls.newKey, 0, "never a second one made for it");

  // The pool moved: not taken on the new one until its account is opened there.
  const moved = tab({ storage, locks, clock, pool: NEW_POOL, open: async () => 2000 });
  eq([await moved.spares.ready(), await moved.spares.take()], [false, null], "a spare opened on another pool isn't used");
  eq(await moved.spares.prepare(), "made", "it is opened on this one");
  const [again] = await store.load();
  eq([again!.id, again!.pool, again!.openBlock], ["sns-half", NEW_POOL, 2000], "the same account, on the new pool");

  // Its secret no longer gives its address (another account class): dropped, and a new one made next time.
  await store.remove("sns-half");
  await store.save({ ...half, id: "sns-gone", startedAt: undefined });
  const gone = tab({ storage, locks, clock, open: () => Promise.reject(new SP.SpareGone()) });
  eq(await gone.spares.prepare(), "dropped", "a spare its secret doesn't open: dropped");
  eq((await store.load()).length, 0, "nothing left of it");
  const next = tab({ storage, locks, clock });
  eq(await next.spares.prepare(), "made", "the next ask makes a new one");
  ok((await store.load())[0]?.id !== "sns-gone", "a new one");

  // Failures: never thrown, tried again only after a wait.
  const st2 = memStorage();
  const fails = tab({ storage: st2, locks, clock, open: () => Promise.reject(new StarknetRelayError("relay_paused", "Private payments on Starknet are paused for a moment.")) });
  eq(await fails.spares.prepare(), "failed", "a spare that fails says so, never throws");
  const [f1] = await fails.store.load();
  eq([f1!.state, f1!.fails, f1!.retryAt! - clock.t, f1!.startedAt], ["new", 1, 5 * MIN, undefined], "kept half made, to be tried again in 5 minutes");
  eq(await fails.spares.prepare(), "waiting", "asked again at once: it waits");
  eq(await fails.spares.prepare(), "waiting", "and again: still waiting");
  eq(fails.calls.open, 1, "no second try inside the wait (never a loop)");
  ok(!(await fails.spares.ready()) && (await fails.spares.take()) === null, "Create finds none and makes its link in full");
  clock.t += 5 * MIN;
  eq(await fails.spares.prepare(), "failed", "after the wait it is tried again");
  const [f2] = await fails.store.load();
  eq([fails.calls.open, f2!.fails, f2!.retryAt! - clock.t, fails.calls.newKey], [2, 2, 30 * MIN, 1], "the same spare, the wait longer");

  const st3 = memStorage();
  const limited = tab({ storage: st3, locks, clock, open: () => Promise.reject(new StarknetRelayError("rate_limited", "Too many requests.")) });
  eq(await limited.spares.prepare(), "failed", "the relay's day used up");
  eq((await limited.store.load())[0]!.retryAt! - clock.t, 12 * HOUR, "waits the longest at once");

  // Storage that can't be read or written: never thrown, nothing sent.
  const broken = { mem: new Map<string, string>(), getItem: () => { throw new Error("storage off"); }, setItem: () => { throw new Error("storage off"); } };
  const off = tab({ storage: broken as unknown as ReturnType<typeof memStorage>, locks, clock });
  eq([await off.spares.prepare(), await off.spares.take(), await off.spares.ready()], ["failed", null, false], "storage off: no spare, nothing thrown");
  eq(off.calls.open, 0, "and nothing sent");
}

// ------------------------------------------------------------------ Create with a spare, and without

const token = { symbol: "USDC", name: "USD Coin", address: "0x1", decimals: 6 };
/** The sender's session as the link step reads it. Its network names no pool: opening a link the full way here throws, so a run that finishes opened nothing. */
function fakeSession() {
  const after: number[] = [];
  const session = {
    cfg: { network: "devnet", accountClassHash: STARKNET_ACCOUNT_CLASS_HASH },
    address: OWNER,
    relayInfo: { fee: {}, relayer: "" },
    proveAfter: (b: number) => void after.push(b),
  } as unknown as import("../src/lib/starknetPrivacy/session").StarknetSession;
  return { session, after };
}

function linkRunOf(amount: bigint): PayrollRun {
  return P.newRun({
    id: crypto.randomUUID(),
    network: "devnet",
    owner: OWNER,
    token: token.address,
    rows: [{ line: 1, name: "Ada", address: "", amountInput: "", amount, error: null, link: true }],
    now: Date.now(),
  });
}

/** The engine's chain side, faked: what was proven and sent. */
function chainSide() {
  const proven: { address: string; amount: bigint; link?: boolean }[][] = [];
  const deps: Pick<import("../src/lib/starknetPrivacy/payroll").PayrollDeps, "prove" | "send" | "confirm" | "resolve" | "message" | "sleep" | "now" | "stopRequested" | "save"> = {
    async save() {},
    async prove(payments) {
      proven.push(payments);
      return { count: payments.length, spends: ["0xa"], change: ["0xc"], changeAmounts: ["1"], pays: payments.map((p) => [p.address, p.amount.toString()]), provedAt: 1, fee: 0n, payload: null };
    },
    async send() {
      return "0xabc";
    },
    async confirm() {},
    async resolve() {
      return { state: "pending" };
    },
    message: (e) => (e instanceof Error ? e.message : String(e)),
    sleep: async () => {},
    now: () => Date.now(),
    stopRequested: () => false,
  };
  return { deps, proven };
}

{
  const storage = memStorage();
  const locks = fakeLocks();
  const clock = { t: 10 * HOUR };
  const sentStore = SL.sentLinksStore({ key: "sent", cipher: await S.runCipher(77n, OWNER, SL.SENT_LINKS_DOMAIN), storage });
  const maker = tab({ storage, locks, clock, open: async () => 4321 });
  eq(await maker.spares.prepare(), "made", "a spare made in the background");
  const spare = (await maker.store.load())[0]!;

  // Create: the spare is taken, kept under Sent links already open, and only the payment runs.
  const { session, after } = fakeSession();
  const used: boolean[] = [];
  const linkDeps = starknetLinkDeps(session, token, sentStore, "https://www.gloam.trade", 1, { spare: () => maker.spares.take(), onSpare: (u) => used.push(u) });
  const chain = chainSide();
  const run = await P.runPayroll(linkRunOf(5n * ONE), { ...chain.deps, ...linkDeps });
  eq([run.state, run.rows[0]!.status, run.error], ["done", "paid", undefined], "Create with a spare: paid, with nothing opened again (the full open would throw here)");
  eq(used, [true], "the link step says it took the spare");
  eq(after, [4321], "the payment proves after the spare's open block");
  eq(chain.proven.length, 1, "one proof: the payment");
  eq(chain.proven[0]!.map((p) => [p.address, p.amount, p.link]), [[spare.address, 5n * ONE, true]], "paid into the spare's account");
  const [l] = await sentStore.load();
  eq([l!.address, l!.secret, l!.state, l!.openBlock, l!.txHash], [spare.address, spare.secret, "paid", 4321, "0xabc"], "kept under Sent links with its secret, paid");
  eq(`0x${BigInt((await keysFromSeed(await L.linkAccountSeed(SL.sentLinkKey(l!), "devnet"), 0, STARKNET_ACCOUNT_CLASS_HASH)).address).toString(16)}`, spare.address, "its link opens the very account that was paid");
  eq([(await maker.store.load()).length, await maker.spares.ready()], [0, false], "the spare is gone from its list");
  eq(await maker.spares.prepare(), "made", "the next one is made after it");
  const nextSpare = (await maker.store.load())[0]!;
  ok(nextSpare.secret !== spare.secret && nextSpare.address !== spare.address, "a new account, never the one just paid");

  // A link locked with a phrase, from a spare.
  const lockedDeps = starknetLinkDeps(session, token, sentStore, "https://www.gloam.trade", 1, { phrase: "Coffee Tuesday", spare: () => maker.spares.take() });
  const made = await lockedDeps.newLink({ name: "Bo", amount: 2n * ONE, runId: "r" });
  const kept = (await sentStore.load()).find((x) => x.id === made.id)!;
  ok(SL.isLockedLink(kept) && kept.address === nextSpare.address, "a locked link can come from a spare");
  eq(L.hexOf((await L.unlockClaimBody(kept.locked!, "coffee tuesday"))!.secret), nextSpare.secret, "its phrase opens the spare's secret");
  ok(!storage.mem.get("sent")!.includes("Coffee"), "the phrase is never kept");

  // No spare ready: the link is made in full, as before.
  const none: boolean[] = [];
  const fallback = starknetLinkDeps(session, token, sentStore, "https://www.gloam.trade", 1, { spare: () => maker.spares.take(), onSpare: (u) => none.push(u) });
  const full = await fallback.newLink({ name: "Cy", amount: ONE, runId: "r" });
  const fresh = (await sentStore.load()).find((x) => x.id === full.id)!;
  eq([fresh.state, fresh.openBlock, none], ["new", undefined, [false]], "no spare: a new link, not open yet");
  ok(![spare.address, nextSpare.address].includes(fresh.address), "on a new account");
  await assert.rejects(fallback.openLink(full.id, () => undefined), /No Starknet privacy pool is set/);
  checks++;
  // (that throw is linkSession being built: the link's account is opened the full way, as before)
  const before = after.length;
  const plain = starknetLinkDeps(session, token, sentStore, "https://www.gloam.trade", 1);
  const payroll = await plain.newLink({ name: "Di", amount: ONE, runId: "r" });
  eq([(await sentStore.load()).find((x) => x.id === payroll.id)!.state, after.length], ["new", before], "payroll's link step (no spare asked) is unchanged");

  // Taking fails in any way: the link is made in full, nothing thrown.
  const failing = starknetLinkDeps(session, token, sentStore, "https://www.gloam.trade", 1, { spare: () => Promise.reject(new Error("storage off")) });
  const ok2 = await failing.newLink({ name: "Ed", amount: ONE, runId: "r" });
  eq((await sentStore.load()).find((x) => x.id === ok2.id)!.state, "new", "a spare that can't be taken never stops Create");

  // Two tabs press Create at once with one spare: one link gets it, the other a new account.
  const st = memStorage();
  const lk = fakeLocks();
  const sentA = SL.sentLinksStore({ key: "sent", cipher: await S.runCipher(77n, OWNER, SL.SENT_LINKS_DOMAIN), storage: st });
  const tabA = tab({ storage: st, locks: lk, clock, open: async () => 55 });
  const tabB = tab({ storage: st, locks: lk, clock });
  await tabA.spares.prepare();
  const only = (await tabA.store.load())[0]!;
  const [ma, mb] = await Promise.all([
    starknetLinkDeps(session, token, sentA, "https://www.gloam.trade", 1, { spare: () => tabA.spares.take() }).newLink({ name: "A", amount: ONE, runId: "a" }),
    starknetLinkDeps(session, token, sentA, "https://www.gloam.trade", 1, { spare: () => tabB.spares.take() }).newLink({ name: "B", amount: ONE, runId: "b" }),
  ]);
  eq([ma.address, mb.address].filter((x) => x === only.address).length, 1, "two Creates at once: exactly one pays into the spare");
  const recs = await sentA.load();
  eq(new Set(recs.map((r) => r.secret)).size, recs.length, "no two Sent links share a secret");

  // A bad open block on a Sent link is ignored, never a reason to drop the money's record.
  const bad = { ...l!, openBlock: "x" as unknown as number };
  ok(SL.isSentLink(bad) && SL.sentLinkOpenBlock(bad) === null, "a bad open block reads, and is ignored");
  eq([SL.sentLinkOpenBlock({ state: "open", openBlock: 9 }), SL.sentLinkOpenBlock({ state: "new", openBlock: 9 }), SL.sentLinkOpenBlock({ state: "open" })], [9, null, null], "only a link kept open names its open block");
}

// ------------------------------------------------------------------ the screens

{
  const { readFileSync } = await import("node:fs");
  const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  const links = read("src/components/app/StarknetLinks.tsx");
  ok(links.includes("links.linkDeps({ ...(needsPhrase(fresh) ? { phrase: linkPhrase } : {}), spare: true, onSpare })"), "Create asks the link step for a spare");
  ok(/links\.prepareSpare\(\)/.test(links), "the link form makes one in the background, on arrival and after each Create");
  ok(/Ready in a moment/.test(links) && /It takes two proofs now and one when it is claimed\./.test(links), "it says when a link is ready ahead, and the longer way when not");
  const payroll = read("src/components/app/StarknetPayrollView.tsx");
  ok(/links\.linkDeps\(\)/.test(payroll), "payroll runs make their links as before");
  const account = read("src/components/app/StarknetAccount.tsx");
  ok(/if \(on && links\) void links\.prepareSpare\(\);/.test(account), "the open account makes one in the background, never awaited");
  for (const f of ["src/lib/starknetPrivacy/spareLink.ts", "src/lib/starknetPrivacy/claimSession.ts", "src/components/app/StarknetLinks.tsx"]) {
    const code = read(f);
    ok(!code.includes("—"), `${f}: no em dash`);
  }
}

console.log(`selftest-starknet-spare-links: ${checks} checks passed`);
