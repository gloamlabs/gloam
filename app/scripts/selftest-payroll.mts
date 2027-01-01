/**
 * Self-test: the payroll engine (lib/payroll) never writes off a payment that
 * could still land, and only calls a row paid when the pool holds that row's
 * own payment.
 *
 * Runs the app's own engine, note store and run store against an in-memory
 * pool that follows ShieldPool.transfer's rules (known root, nullifier spent
 * once, both outputs inserted, a duplicate commitment refused); proofs are not
 * checked here. Covers: a receipt that timed out and lands later, a retry past
 * the wait window (the same payment again, so only one copy can land), the
 * original landing while the retry is out, a good receipt for some other
 * transaction, the note spent by another payment (the only case its codes
 * go), a wallet prompt turned down, a relay that sent it but lost its reply,
 * the change counted only once its payment lands, and the backup side: unsettled runs are never pruned and come back from a
 * backup, and Sent links carry every unused code.
 * Review finding 4, 23 Oct 2026: two old copies of one run (two tabs, a page
 * left open) pay each person once; a run going in another tab is refused,
 * with and without Web Locks; a note spent elsewhere is never paid with; and
 * two tabs saving runs at once keep both.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-payroll.mts
 */
import assert from "node:assert/strict";
import { countEvents, resetBrowser } from "./browser-shim.mjs";
import type { Address, Hex, PublicClient } from "viem";
import {
  IncrementalMerkleTreePoseidon,
  fieldToHex,
  hexToField,
  noteCommitmentPoseidon,
  noteNullifierPoseidon,
  randomSecretField,
} from "@gloamtrade/sdk";

const { getActiveNetwork } = await import("../src/lib/networks");
const { getAllNotes } = await import("../src/lib/noteVault");
const { activeSpendableNotes, loadLocalNotes, saveLocalNote } = await import("../src/lib/shield");
const { decodeNotePackage } = await import("../src/lib/notePackage");
const { loadBatches, newBatch, runPayroll, saveBatch, RELAY_LIMIT_PAUSE, RUN_ELSEWHERE } = await import("../src/lib/payroll");
const { RelaySubmitError } = await import("../src/lib/relay/client");
const { payrollGasMost, payrollGasWei, gasInAsset, assetInGas } = await import("../src/lib/payrollGas");
const { PAYROLL_SAVED_EVENT, pendingPayrollRuns, restorePayrollRuns } = await import("../src/lib/payrollStore");
const { makeSentLink, paymentNullifier } = await import("../src/lib/sentLinks");
const { loadSentLinks, markSentLinksUsed, openSentLinks, restoreSentLinks, saveSentLink } = await import(
  "../src/lib/sentLinksStore"
);
type LocalNote = import("../src/lib/shield").LocalNote;
type PayrollBatch = import("../src/lib/payroll").PayrollBatch;
type PayrollEngineDeps = import("../src/lib/payroll").PayrollEngineDeps;
type SyncedTree = import("../src/lib/treeSync").SyncedTree;

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const net = getActiveNetwork();
const POOL = net.pool as Address;
const ASSET = "0x00000000000000000000000000000000000000ee" as Address;
const lc = (h: string) => h.toLowerCase();
let people = 0;
/** A fresh employer per test, so each test sees only its own notes. */
const employer = () => `0x${(++people).toString(16).padStart(40, "a")}` as Address;

type Transfer = { root: Hex; nullifier: Hex; commitments: readonly [Hex, Hex] };

/** The vault, following transfer's rules. A held transfer is sent but not mined yet. */
function mockPool() {
  const tree = new IncrementalMerkleTreePoseidon();
  const index = new Map<string, number>();
  const roots = new Set<string>();
  const spent = new Set<string>();
  const receipts = new Map<string, "success" | "reverted">();
  const held = new Map<string, Transfer>();
  let n = 0;
  const nextHash = () => `0x${(++n).toString(16).padStart(64, "0")}` as Hex;
  async function insert(c: Hex) {
    index.set(lc(c), await tree.insert(hexToField(c)));
    roots.add(lc(fieldToHex(tree.currentRoot)));
  }
  async function apply(t: Transfer) {
    const ok =
      roots.has(lc(t.root)) && !spent.has(lc(t.nullifier)) && t.commitments.every((c) => !index.has(lc(c)));
    if (ok) {
      spent.add(lc(t.nullifier));
      for (const c of t.commitments) await insert(c);
    }
    return ok;
  }
  const pool = {
    insert,
    index,
    spent,
    receipts,
    /** Sent and mined at once. */
    async land(t: Transfer): Promise<Hex> {
      const hash = nextHash();
      receipts.set(hash, (await apply(t)) ? "success" : "reverted");
      return hash;
    },
    /** Sent, still waiting to be mined. */
    hold(t: Transfer): Hex {
      const hash = nextHash();
      held.set(hash, t);
      return hash;
    },
    async mine(hash: Hex) {
      const t = held.get(hash)!;
      held.delete(hash);
      receipts.set(hash, (await apply(t)) ? "success" : "reverted");
    },
    /** Some other transaction that went through. */
    unrelatedSuccess(): Hex {
      const hash = nextHash();
      receipts.set(hash, "success");
      return hash;
    },
    client: {
      // One chain head: the engine reads a spend and a commitment at the same block.
      getBlockNumber: async () => BigInt(1),
      readContract: async ({ functionName, args }: { functionName: string; args: [Hex] }) => {
        if (functionName === "isSpent") return spent.has(lc(args[0]));
        if (functionName === "commitmentSeen") return index.has(lc(args[0]));
        throw new Error(`unexpected read ${functionName}`);
      },
      getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
        const status = receipts.get(hash);
        if (!status) throw new Error("Transaction receipt could not be found.");
        return { status };
      },
    } as unknown as PublicClient,
    /** Like waitForTransactionReceipt: a transfer that is not mined times out. */
    waitForTx: async (hash: Hex) => {
      const status = receipts.get(hash);
      if (!status) throw new Error("Timed out while waiting for transaction.");
      return status;
    },
    syncTree: async () =>
      ({
        scheme: "poseidon",
        leaves: [],
        root: fieldToHex(tree.currentRoot),
        leafCount: index.size,
        indexByCommitment: new Map(index),
        pathForLeaf: (i: number) => tree.path(i),
      }) as unknown as SyncedTree,
  };
  return pool;
}
type Pool = ReturnType<typeof mockPool>;

/** Engine deps over the mock pool. Every transfer handed out is kept in `sent`. */
function deps(pool: Pool, send: (t: Transfer) => Promise<Hex> | Hex, sent: Transfer[] = []): PayrollEngineDeps {
  return {
    client: pool.client,
    submitTransfer: async (a) => {
      const t = { root: a.root, nullifier: a.nullifier, commitments: a.commitments };
      sent.push(t);
      return send(t);
    },
    submitMemo: null,
    waitForTx: pool.waitForTx,
    onUpdate: () => {},
    shouldStop: () => false,
    syncTree: pool.syncTree,
    prove: async () => ({ proofBytes: "0xdeadbeef" }),
  };
}

/** Money the employer added privately: in the pool and in this browser. */
async function fund(pool: Pool, owner: Address, amount: bigint, id: string): Promise<LocalNote> {
  const secret = await randomSecretField();
  const commitment = fieldToHex(await noteCommitmentPoseidon(secret, amount, ASSET));
  const nullifier = fieldToHex(await noteNullifierPoseidon(secret, hexToField(commitment)));
  await pool.insert(commitment);
  const note: LocalNote = {
    id,
    chainId: net.chainId,
    pool: POOL,
    asset: ASSET,
    amountWei: amount.toString(),
    commitment,
    secret: fieldToHex(secret),
    nullifier,
    bound: true,
    scheme: "poseidon",
    from: owner,
    createdAt: Date.now(),
    status: "open",
    source: "local",
  };
  saveLocalNote(note);
  return note;
}

function runFor(owner: Address, amounts: bigint[]): PayrollBatch {
  return newBatch({
    title: "October",
    chainId: net.chainId,
    pool: POOL,
    asset: ASSET,
    employer: owner,
    relay: true,
    rows: amounts.map((amount, i) => ({
      line: i + 1,
      name: `Person ${i + 1}`,
      recipient: "",
      kind: "link" as const,
      amountInput: amount.toString(),
      amount,
      note: "",
      error: null,
    })),
  });
}

/** The run as stored, as a reload of the page would find it. */
async function stored(id: string): Promise<PayrollBatch> {
  const b = (await loadBatches(net.chainId, POOL)).find((x) => x.id === id);
  assert.ok(b, "the run is stored");
  return b;
}

/** The run as stored, its last send pushed past the ten-minute wait. */
async function storedLater(id: string): Promise<PayrollBatch> {
  const b = await stored(id);
  for (const r of b.rows) if (r.sentAt) r.sentAt -= 11 * 60_000;
  await saveBatch(b);
  return b;
}

const byId = (id: string) => getAllNotes().find((n) => n.id === id)!;
/** The notes the balance counts for this employer. */
const counted = (owner: Address) => activeSpendableNotes(loadLocalNotes(owner)).map((n) => n.id).sort();
const nothingSent = async (): Promise<Hex> => assert.fail("nothing should be sent");

await test("a receipt that times out is still checking, never failed, and keeps every code", async () => {
  const pool = mockPool();
  const me = employer();
  const spend = await fund(pool, me, 5_000n, "dep-a");
  const run = runFor(me, [1_200n]);
  let first: Hex | undefined;
  await runPayroll(run, deps(pool, (t) => (first = pool.hold(t))));
  const [row] = run.rows;
  assert.equal(run.status, "paused");
  assert.equal(row.status, "unconfirmed");
  assert.match(row.error ?? "", /hasn't confirmed/);
  assert.ok(row.ticket && row.paymentSecret && row.changeSecret && row.spendNullifier, "codes and secrets kept");
  assert.equal(byId(row.changeNoteId!).status, "open", "the change is kept");
  assert.equal(byId(spend.id).status, "open");
  // Until the payment lands the balance counts the note it spends, not its change as well.
  assert.equal(byId(row.changeNoteId!).sweepPending, true, "the change waits for the payment");
  assert.deepEqual(byId(row.changeNoteId!).sweptFrom, { id: spend.id, nullifier: row.spendNullifier });
  assert.deepEqual(counted(me), [spend.id], "only the note it spends counts meanwhile");
  assert.ok((await pendingPayrollRuns()).some((b) => b.id === run.id), "the backup carries this run");

  // It lands after the run stopped waiting: resuming settles it, sending nothing.
  await pool.mine(first!);
  const again = await stored(run.id);
  await runPayroll(again, deps(pool, nothingSent));
  const paid = again.rows[0];
  assert.equal(paid.status, "paid");
  assert.equal(again.status, "done");
  assert.equal(paid.ticket, row.ticket, "the payee's code is the one that landed");
  const pack = await decodeNotePackage(paid.ticket!);
  assert.ok(pool.index.has(lc(pack.commitment)), "the code opens a payment in the pool");
  assert.equal(byId(spend.id).status, "recovered");
  assert.equal(byId(paid.changeNoteId!).leafIndex, pool.index.get(lc(byId(paid.changeNoteId!).commitment)));
  assert.equal(byId(paid.changeNoteId!).sweepPending, false, "landed: the change counts");
  assert.deepEqual(counted(me), [paid.changeNoteId], "and the spent note no longer does");
  assert.equal((await pendingPayrollRuns()).some((b) => b.id === run.id), false, "settled runs leave the backup");
  // ...but the payee's code does not: Sent links keeps it (and backs it up) until the money moves.
  assert.ok(paid.codeKept, "the paid code was copied to Sent links");
  const kept = (await openSentLinks()).find((r) => r.code === paid.ticket);
  assert.ok(kept, "the paid code is in Sent links, carried by the backup");
  assert.equal(kept!.nullifier, await paymentNullifier(paid.paymentSecret!, paid.paymentCommitment!), "checked by the payee's own spend");
});

await test("past the wait, a retry sends the very same payment, so it can only land once", async () => {
  const pool = mockPool();
  const me = employer();
  await fund(pool, me, 5_000n, "dep-b");
  const run = runFor(me, [1_000n]);
  const sent: Transfer[] = [];
  let first: Hex | undefined;
  await runPayroll(run, deps(pool, (t) => (first = pool.hold(t)), sent));
  const before = { ...run.rows[0] };
  assert.equal(before.status, "unconfirmed");

  // Still not mined ten minutes on, and others have used the vault since: the
  // retry spends the same note into the same outputs, against today's root.
  await pool.insert(fieldToHex(await randomSecretField()));
  const later = await storedLater(run.id);
  await runPayroll(later, deps(pool, (t) => pool.land(t), sent));
  const row = later.rows[0];
  assert.equal(row.status, "paid");
  assert.equal(sent.length, 2);
  assert.equal(lc(sent[1].nullifier), lc(sent[0].nullifier), "the same note");
  assert.deepEqual(sent[1].commitments.map(lc), sent[0].commitments.map(lc), "the same payment and change");
  assert.notEqual(lc(sent[1].root), lc(sent[0].root), "proven against the vault as it is now");
  assert.equal(row.ticket, before.ticket);
  assert.equal(row.paymentSecret, before.paymentSecret);

  // The first copy turns up late: it cannot land a second time.
  await pool.mine(first!);
  assert.equal(pool.receipts.get(first!), "reverted");
  assert.ok(pool.index.has(lc(row.paymentCommitment!)));
});

await test("the original lands while the retry is out: paid with the row's own payment", async () => {
  const pool = mockPool();
  const me = employer();
  await fund(pool, me, 5_000n, "dep-c");
  const run = runFor(me, [2_000n]);
  let first: Hex | undefined;
  await runPayroll(run, deps(pool, (t) => (first = pool.hold(t))));
  const later = await storedLater(run.id);
  let retry: Hex | undefined;
  await runPayroll(
    later,
    deps(pool, async (t) => {
      await pool.mine(first!);
      return (retry = await pool.land(t));
    })
  );
  const row = later.rows[0];
  assert.equal(pool.receipts.get(first!), "success");
  assert.equal(pool.receipts.get(retry!), "reverted");
  assert.equal(row.status, "paid");
  assert.ok(pool.index.has(lc(row.paymentCommitment!)));
  const pack = await decodeNotePackage(row.ticket!);
  assert.equal(lc(pack.commitment), lc(row.paymentCommitment!), "the code the payee gets is the payment that landed");
});

await test("a good receipt alone is not paid: the pool must hold this row's payment", async () => {
  const pool = mockPool();
  const me = employer();
  await fund(pool, me, 5_000n, "dep-d");
  const run = runFor(me, [700n]);
  await runPayroll(run, deps(pool, () => pool.unrelatedSuccess()));
  const [row] = run.rows;
  assert.equal(row.status, "unconfirmed");
  assert.equal(pool.index.has(lc(row.paymentCommitment!)), false);
  assert.ok(row.ticket && row.paymentSecret, "codes kept");
});

await test("the note went into another payment: only then do its codes go, and a fresh payment goes out", async () => {
  const pool = mockPool();
  const me = employer();
  const small = await fund(pool, me, 5_000n, "dep-e1");
  await fund(pool, me, 9_000n, "dep-e2");
  const run = runFor(me, [1_000n]);
  let first: Hex | undefined;
  await runPayroll(run, deps(pool, (t) => (first = pool.hold(t))));
  const old = { ...run.rows[0] };
  assert.equal(old.spendNoteId, small.id);

  // Another tab spent that note elsewhere: this payment can never land now.
  pool.spent.add(lc(old.spendNullifier!));
  const again = await stored(run.id);
  await runPayroll(again, deps(pool, (t) => pool.land(t)));
  const row = again.rows[0];
  assert.equal(row.status, "paid");
  assert.equal(row.spendNoteId, "dep-e2");
  assert.notEqual(lc(row.paymentCommitment!), lc(old.paymentCommitment!));
  assert.equal(byId(old.changeNoteId!).status, "recovered", "the dead change leaves the balance");
  assert.equal(byId(small.id).status, "recovered");
  await pool.mine(first!);
  assert.equal(pool.receipts.get(first!), "reverted");
});

await test("turned down in the wallet before it ever went out: nothing kept, the row waits", async () => {
  const pool = mockPool();
  const me = employer();
  await fund(pool, me, 5_000n, "dep-f");
  const run = runFor(me, [1_500n]);
  await runPayroll(
    run,
    deps(pool, () => {
      const e = new Error("User rejected the request.");
      e.name = "UserRejectedRequestError";
      throw e;
    })
  );
  const [row] = run.rows;
  assert.equal(run.status, "paused");
  assert.equal(row.status, "queued");
  assert.equal(row.spendNullifier, undefined, "a payment that never went out is dropped");
  const changes = getAllNotes().filter((n) => n.id.startsWith(`chg-pr-${row.id}-`));
  assert.ok(changes.length === 1 && changes[0].status === "recovered", "its change never counts");

  const again = await stored(run.id);
  await runPayroll(again, deps(pool, (t) => pool.land(t)));
  assert.equal(again.rows[0].status, "paid");
});

await test("a relay that sent it but lost its reply: paid once the pool shows it", async () => {
  const pool = mockPool();
  const me = employer();
  await fund(pool, me, 5_000n, "dep-g");
  const run = runFor(me, [900n]);
  await runPayroll(
    run,
    deps(pool, async (t) => {
      await pool.land(t);
      throw new Error("Could not reach the relay. Check your connection.");
    })
  );
  assert.equal(run.rows[0].status, "paid");
  assert.equal(run.status, "done");
});

await test("a relay that refuses a payment: nothing went out, so the run stops, says why, and resumes at once", async () => {
  for (const code of ["spend_cap", "rate_limit", "relay_empty", "busy", "check_failed"]) {
    const pool = mockPool();
    const me = employer();
    const spend = await fund(pool, me, 9_000n, `dep-${code}`);
    const batch = runFor(me, [1_000n, 2_000n]);
    const said = `The relay said no: ${code}.`;
    // the hourly limit gets payroll's own words: what happened to the run, and when to go on
    const why = code === "spend_cap" ? RELAY_LIMIT_PAUSE : said;
    let asked = 0;
    await assert.rejects(
      runPayroll(
        batch,
        deps(pool, (t) => {
          asked += 1;
          if (asked === 1) return pool.land(t);
          throw new RelaySubmitError(said, code);
        })
      ),
      (e: Error) => e.message === why
    );
    const left = await stored(batch.id);
    assert.equal(asked, 2, "the run stops at the refusal, and asks nothing more of the relay");
    assert.equal(left.status, "paused");
    assert.deepEqual(left.rows.map((r) => r.status), ["paid", "queued"], "the person not paid waits; nobody is called sent or failed");
    const row = left.rows[1];
    assert.equal(row.error, why);
    assert.equal(row.sentAt, undefined, "never called sent");
    assert.equal(row.spendNullifier, undefined, "a payment the relay refused was never handed out, so nothing is kept of it");
    assert.equal(byId(spend.id).status, "recovered");
    assert.deepEqual(counted(me), [left.rows[0].changeNoteId], "the rest of the money still counts");

    // Resumed straight away, with no ten-minute wait: the second person is paid, once.
    const sent: Transfer[] = [];
    const done = await runPayroll(left, deps(pool, pool.land, sent));
    assert.equal(done.status, "done");
    assert.deepEqual(done.rows.map((r) => r.status), ["paid", "paid"]);
    assert.equal(sent.length, 1);
  }
});

await test("a refused resend of a payment that went out before keeps it exactly as it is", async () => {
  const pool = mockPool();
  const me = employer();
  await fund(pool, me, 5_000n, "dep-resend");
  let first: Hex | undefined;
  const run = await runPayroll(
    runFor(me, [1_000n]),
    deps(pool, (t) => (first = pool.hold(t)))
  );
  assert.equal(run.rows[0].status, "unconfirmed");
  const later = await storedLater(run.id);
  const before = { ...later.rows[0] };
  await assert.rejects(
    runPayroll(
      later,
      deps(pool, () => {
        throw new RelaySubmitError("The relay has reached its limit.", "spend_cap");
      })
    ),
    (e: Error) => e.message === RELAY_LIMIT_PAUSE
  );
  const kept = (await stored(run.id)).rows[0];
  assert.equal(kept.status, "unconfirmed", "its first send may still land");
  for (const k of ["spendNullifier", "paymentCommitment", "ticket", "paymentSecret", "changeNoteId", "sentAt", "txHash"] as const)
    assert.equal(kept[k], before[k], `${k} is kept`);
  // the first one lands after all: settled from the chain, nothing sent again
  await pool.mine(first!);
  const done = await runPayroll(await stored(run.id), deps(pool, nothingSent));
  assert.equal(done.rows[0].status, "paid");
});

await test("a note spent on another device while the relay refuses: a fresh note pays, the run goes on", async () => {
  const pool = mockPool();
  const me = employer();
  const small = await fund(pool, me, 1_000n, "dep-small");
  await fund(pool, me, 5_000n, "dep-big");
  let asked = 0;
  const done = await runPayroll(
    runFor(me, [1_000n]),
    deps(pool, (t) => {
      if (++asked > 1) return pool.land(t);
      pool.spent.add(lc(t.nullifier));
      throw new RelaySubmitError("This note was already spent.", "AlreadySpent");
    })
  );
  assert.equal(done.status, "done");
  assert.equal(done.rows[0].status, "paid");
  assert.equal(asked, 2);
  assert.equal(byId(small.id).status, "recovered");
});

await test("a run holding a payment that may land is never pruned", async () => {
  const pool = mockPool();
  const me = employer();
  await fund(pool, me, 5_000n, "dep-h");
  const run = runFor(me, [800n]);
  await runPayroll(run, deps(pool, (t) => pool.hold(t)));
  assert.equal(run.rows[0].status, "unconfirmed");
  const saves = countEvents(PAYROLL_SAVED_EVENT);
  for (let i = 0; i < 35; i++) await saveBatch({ ...runFor(me, [1n]), id: `pr-done-${i}`, createdAt: Date.now() + i + 1, status: "done" });
  assert.ok(saves() >= 35, "every write tells the backup");
  const kept = await loadBatches(net.chainId, POOL);
  assert.ok(kept.some((b) => b.id === run.id), "the unsettled run survives 35 newer runs");
  assert.equal(kept.filter((b) => b.id.startsWith("pr-done-")).length, 30);
});

await test("Sent links: the backup carries every unused code, and a restore never rolls a status back", async () => {
  const link = (n: number) =>
    makeSentLink({
      code: `gloam1.${Buffer.from(`payroll-test-${n}`).toString("base64url")}`,
      chainId: net.chainId,
      pool: POOL,
      asset: ASSET,
      symbol: "USD",
      amountWei: "1000",
      now: 1_700_000_000_000 + n,
    });
  const unused = link(1);
  const spentOne = link(2);
  await saveSentLink(unused);
  await saveSentLink(spentOne);
  await markSentLinksUsed([spentOne.id]);
  const carried = (await openSentLinks()).filter((r) => r.id === unused.id || r.id === spentOne.id);
  assert.deepEqual(carried.map((r) => r.id), [unused.id], "only codes whose money has not moved");

  const fresh = link(3);
  const added = await restoreSentLinks([{ ...spentOne, usedAt: undefined }, fresh]);
  assert.equal(added, 1);
  const list = await loadSentLinks(net.chainId, POOL);
  assert.ok(list.find((r) => r.id === spentOne.id)?.usedAt, "a used code stays used");
  assert.ok(list.some((r) => r.code === fresh.code));
});

await test("a backup brings an unsettled run back on a new device, under the wallet signed in there", async () => {
  const runs = await pendingPayrollRuns();
  assert.ok(runs.length >= 1);
  const restored = JSON.parse(JSON.stringify(runs)) as unknown;
  resetBrowser();
  const owner = employer();
  assert.equal(await restorePayrollRuns(restored, owner), runs.length);
  const back = await loadBatches(net.chainId, POOL);
  assert.equal(back.length, runs.length);
  assert.ok(back.every((b) => b.employer === owner));
  assert.ok(back.every((b) => b.rows.some((r) => r.ticket && r.paymentSecret)), "codes and secrets came back");
  assert.equal(await restorePayrollRuns(restored, owner), 0, "a run already here is kept as it is");
  assert.equal(await restorePayrollRuns([{ junk: true }, null, "x"], owner), 0);
});

/** Run `fn` as a browser without Web Locks (the localStorage lease stands in). */
async function withoutLocks(fn: () => Promise<void>) {
  const real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: undefined });
  try {
    await fn();
  } finally {
    if (real) Object.defineProperty(globalThis, "navigator", real);
  }
}

const transfersOut = (sent: Transfer[]) => new Set(sent.map((t) => lc(t.nullifier))).size;

await test("two old copies of a paused run, resumed one after the other, pay each person once", async () => {
  const pool = mockPool();
  const me = employer();
  await fund(pool, me, 1_000n, "dep-s1");
  await fund(pool, me, 1_000n, "dep-s2");
  const run = runFor(me, [990n]);
  await saveBatch(run); // started, then paused before anyone was paid
  const tabA = await stored(run.id);
  const tabB = await stored(run.id); // a second tab, or the page left open
  const sent: Transfer[] = [];
  await runPayroll(tabA, deps(pool, (t) => pool.land(t), sent));
  assert.equal(tabA.rows[0].status, "paid");
  await runPayroll(tabB, deps(pool, (t) => pool.land(t), sent));
  assert.equal(sent.length, 1, "one transfer submitted");
  assert.equal(transfersOut(sent), 1, "one note spent");
  assert.equal(tabB.status, "done");
  assert.equal(tabB.rows[0].status, "paid");
  assert.equal(tabB.rows[0].paymentCommitment, tabA.rows[0].paymentCommitment, "the old copy shows the payment that went out");
  const left = activeSpendableNotes(loadLocalNotes(me)).reduce((sum, n) => sum + BigInt(n.amountWei), 0n);
  assert.equal(left, 1_010n, "the other note and the change are still there");
});

await test("an old copy resumed while the first payment is still landing waits for it, sending nothing", async () => {
  const pool = mockPool();
  const me = employer();
  await fund(pool, me, 1_000n, "dep-t1");
  await fund(pool, me, 1_000n, "dep-t2");
  const run = runFor(me, [400n]);
  await saveBatch(run);
  const tabB = await stored(run.id);
  const sent: Transfer[] = [];
  let first: Hex | undefined;
  await runPayroll(run, deps(pool, (t) => (first = pool.hold(t)), sent));
  assert.equal(run.rows[0].status, "unconfirmed");
  await runPayroll(tabB, deps(pool, (t) => pool.land(t), sent));
  assert.equal(sent.length, 1, "nothing new from the old copy");
  assert.equal(tabB.rows[0].status, "unconfirmed");
  assert.equal(tabB.rows[0].spendNullifier, run.rows[0].spendNullifier);
  await pool.mine(first!);
  await runPayroll(tabB, deps(pool, nothingSent));
  assert.equal(tabB.rows[0].status, "paid");
});

for (const locks of [true, false]) {
  const how = locks ? "with Web Locks" : "without Web Locks (a lease in storage)";
  await test(`a run going in another tab is refused, ${how}`, async () => {
    const go = async () => {
      const pool = mockPool();
      const me = employer();
      await fund(pool, me, 5_000n, `dep-l-${locks}`);
      const run = runFor(me, [500n]);
      await saveBatch(run);
      const tabA = await stored(run.id);
      const tabB = await stored(run.id);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const sent: Transfer[] = [];
      const going = runPayroll(
        tabA,
        deps(
          pool,
          async (t) => {
            await gate;
            return pool.land(t);
          },
          sent
        )
      );
      while (!sent.length) await new Promise((r) => setTimeout(r, 5));
      await assert.rejects(runPayroll(tabB, deps(pool, nothingSent)), (e: unknown) => (e as Error).message === RUN_ELSEWHERE);
      assert.equal(tabB.rows[0].status, "queued", "the refused copy is left as it was");
      release();
      await going;
      await runPayroll(tabB, deps(pool, nothingSent));
      assert.equal(tabB.rows[0].status, "paid");
      assert.equal(sent.length, 1);
    };
    if (locks) await go();
    else await withoutLocks(go);
  });
}

await test("a note spent elsewhere is retired, never paid with", async () => {
  const pool = mockPool();
  const me = employer();
  const gone = await fund(pool, me, 1_000n, "dep-x1");
  await fund(pool, me, 5_000n, "dep-x2");
  pool.spent.add(lc(gone.nullifier!)); // another tab or device spent it
  const run = runFor(me, [900n]);
  const sent: Transfer[] = [];
  await runPayroll(run, deps(pool, (t) => pool.land(t), sent));
  assert.equal(run.rows[0].status, "paid");
  assert.equal(sent.length, 1, "no transfer the vault would refuse");
  assert.equal(run.rows[0].spendNoteId, "dep-x2");
  assert.equal(byId(gone.id).status, "recovered");
});

for (const locks of [true, false]) {
  const how = locks ? "with Web Locks" : "without Web Locks (re-read before write)";
  await test(`two tabs saving runs at once keep both, ${how}`, async () => {
    const go = async () => {
      const other = (await import(`../src/lib/payrollStore.ts?tab=${locks}`)) as typeof import("../src/lib/payrollStore");
      const me = employer();
      const a = { ...runFor(me, [1n]), id: `pr-race-a-${locks}` };
      const b = { ...runFor(me, [2n]), id: `pr-race-b-${locks}` };
      await Promise.all([saveBatch(a), other.saveBatch(b)]);
      const ids = (await loadBatches(net.chainId, POOL)).map((x) => x.id);
      assert.ok(ids.includes(a.id) && ids.includes(b.id), "both runs are stored");
    };
    if (locks) await go();
    else await withoutLocks(go);
  });
}

// ---------------------------------------------------------------- the run's gas (lib/payrollGas)

type GasDeps = NonNullable<PayrollEngineDeps["gas"]>;
/** A relay that takes gas: what it was asked, and a cash out that spends the note in the vault. */
function gasRelay(pool: Pool, owner: Address, over: Partial<GasDeps> & { price?: bigint; most?: number | null } = {}) {
  const seen = { quotes: [] as number[], aside: [] as bigint[], out: [] as Hex[], claims: [] as string[], passes: [] as unknown[] };
  const { price = 500n, most = null, ...rest } = over;
  const nullifierOf = async (n: LocalNote) =>
    fieldToHex(await noteNullifierPoseidon(hexToField(n.secret), hexToField(n.commitment)));
  const gas: GasDeps = {
    quote: async (people) => (seen.quotes.push(people), { amount: price.toString(), most }),
    // what splitNote does: the note is spent into the amount and its change, both saved
    setAside: async (note, amount) => {
      seen.aside.push(amount);
      pool.spent.add(lc(await nullifierOf(note)));
      const { updateLocalNote } = await import("../src/lib/shield");
      updateLocalNote(note.id, { status: "recovered" });
      await fund(pool, owner, BigInt(note.amountWei) - amount, `${note.id}-chg-${seen.aside.length}`);
      return fund(pool, owner, amount, `${note.id}-gas-${seen.aside.length}`);
    },
    cashOut: async (note) => {
      const n = await nullifierOf(note);
      seen.out.push(n);
      if (pool.spent.has(lc(n))) throw new RelaySubmitError("This note is already spent.", "AlreadySpent");
      pool.spent.add(lc(n));
      return pool.unrelatedSuccess();
    },
    claim: async (p) => (seen.claims.push(p.amount), { tx: p.tx ?? (`0x${"9".repeat(64)}` as Hex), token: "pass" }),
    ...rest,
  };
  return { gas, seen };
}
const withGas = (b: PayrollBatch, amount: bigint): PayrollBatch => ({ ...b, gas: { amount: amount.toString(), status: "due" } });
function gasDeps(pool: Pool, gas: GasDeps, passes: unknown[] = []): PayrollEngineDeps {
  const d = deps(pool, pool.land);
  return { ...d, gas, submitTransfer: (a) => (passes.push(a.gasPass), d.submitTransfer(a)) };
}

await test("gas: paid once before anyone, out of the balance, and every payment carries its pass", async () => {
  const pool = mockPool();
  const owner = employer();
  await fund(pool, owner, 10_000n, "g1");
  const { gas, seen } = gasRelay(pool, owner);
  const done = await runPayroll(withGas(runFor(owner, [1_000n, 2_000n]), 500n), gasDeps(pool, gas, seen.passes));
  assert.equal(done.status, "done");
  assert.deepEqual(seen.quotes, [2]);
  assert.deepEqual(seen.aside, [500n]);
  assert.equal(seen.out.length, 1);
  assert.equal(done.gas?.status, "paid");
  assert.deepEqual(done.gas?.pass?.token, "pass");
  assert.equal(done.gas?.secret, undefined, "its key goes once the pass is in");
  assert.deepEqual(seen.passes.map((p) => (p as { token: string }).token), ["pass", "pass"]);
  const left = activeSpendableNotes(loadLocalNotes(owner)).reduce((s, n) => s + BigInt(n.amountWei), 0n);
  assert.equal(left, 6_500n, "10,000 less 3,000 of pay and 500 of gas");
});

await test("gas: a run from the company's own wallet, or one that was already paying people, pays none", async () => {
  const pool = mockPool();
  const owner = employer();
  await fund(pool, owner, 10_000n, "g2");
  const { gas, seen } = gasRelay(pool, owner);
  const own = await runPayroll({ ...runFor(owner, [100n]), relay: false }, gasDeps(pool, gas));
  assert.equal(own.status, "done");
  const old = runFor(owner, [100n, 200n]);
  old.rows[0]!.status = "paid";
  const resumed = await runPayroll(old, gasDeps(pool, gas));
  assert.equal(resumed.status, "done");
  assert.equal(resumed.gas, undefined);
  assert.deepEqual([seen.quotes, seen.out], [[], []]);
});

await test("gas: a price that went up is said and never taken unseen; resuming pays the one that was said", async () => {
  const pool = mockPool();
  const owner = employer();
  await fund(pool, owner, 10_000n, "g3");
  const { gas, seen } = gasRelay(pool, owner, { price: 601n });
  const run = withGas(runFor(owner, [1_000n]), 500n);
  await assert.rejects(runPayroll(run, gasDeps(pool, gas)), /network cost for this run is .* now\. Nothing was sent/);
  assert.equal((await stored(run.id)).gas?.amount, "601");
  assert.equal(seen.aside.length + seen.out.length, 0);
  const done = await runPayroll(await stored(run.id), gasDeps(pool, gas));
  assert.equal(done.status, "done");
  assert.deepEqual(seen.aside, [601n]);
  // inside the room the price carries, what was shown is what is taken; cheaper than shown, the cheaper one is
  const near = gasRelay(pool, owner, { price: 600n });
  await runPayroll(withGas(runFor(owner, [10n]), 500n), gasDeps(pool, near.gas));
  const less = gasRelay(pool, owner, { price: 400n });
  await runPayroll(withGas(runFor(owner, [11n]), 500n), gasDeps(pool, less.gas));
  assert.deepEqual([near.seen.aside, less.seen.aside], [[500n], [400n]]);
});

await test("gas: a run the page never priced (an old one nobody was paid in) says its cost first", async () => {
  const pool = mockPool();
  const owner = employer();
  await fund(pool, owner, 10_000n, "g4");
  const { gas, seen } = gasRelay(pool, owner);
  const run = runFor(owner, [1_000n]);
  await assert.rejects(runPayroll(run, gasDeps(pool, gas)), /Nothing was sent/);
  assert.equal(seen.out.length, 0);
  assert.equal((await runPayroll(await stored(run.id), gasDeps(pool, gas))).status, "done");
});

await test("gas: a run bigger than the relay can pay for now is turned away, and charged nothing", async () => {
  const pool = mockPool();
  const owner = employer();
  await fund(pool, owner, 10_000n, "g5");
  const { gas, seen } = gasRelay(pool, owner, { most: 1 });
  const run = withGas(runFor(owner, [100n, 100n]), 500n);
  await assert.rejects(runPayroll(run, gasDeps(pool, gas)), /can pay up to 1 person/);
  assert.equal(seen.aside.length + seen.out.length, 0);
  assert.equal((await stored(run.id)).rows[0]!.status, "queued");
});

await test("gas: the tab closes after it was set aside: the same entry pays, nothing is taken twice", async () => {
  const pool = mockPool();
  const owner = employer();
  await fund(pool, owner, 10_000n, "g6");
  const first = gasRelay(pool, owner, {
    cashOut: async () => {
      throw new RelaySubmitError("The relay has reached its limit.", "spend_cap");
    },
  });
  const run = withGas(runFor(owner, [1_000n]), 500n);
  await assert.rejects(runPayroll(run, gasDeps(pool, first.gas)), new RegExp(RELAY_LIMIT_PAUSE.slice(0, 40)));
  const paused = await stored(run.id);
  assert.ok(paused.gas?.noteId);
  assert.equal(paused.gas?.nullifier, undefined, "nothing went out");
  // dearer by then: what was set aside is what was agreed
  const second = gasRelay(pool, owner, { price: 900n });
  const done = await runPayroll(paused, gasDeps(pool, second.gas));
  assert.equal(done.status, "done");
  assert.deepEqual([first.seen.aside, second.seen.aside, second.seen.out.length], [[500n], [], 1]);
});

await test("gas: the relay's answer is lost: waited for, settled from the vault, never paid twice", async () => {
  const pool = mockPool();
  const owner = employer();
  await fund(pool, owner, 10_000n, "g7");
  let out: Hex | null = null;
  const lost = gasRelay(pool, owner, {
    cashOut: async (note) => {
      out = fieldToHex(await noteNullifierPoseidon(hexToField(note.secret), hexToField(note.commitment)));
      throw new RelaySubmitError("Could not reach the relay.", "network");
    },
  });
  const run = withGas(runFor(owner, [1_000n]), 500n);
  await assert.rejects(runPayroll(run, gasDeps(pool, lost.gas)), /hasn't confirmed it yet/);
  // at once: still inside its time to land, so it is not sent again
  const again = gasRelay(pool, owner);
  await assert.rejects(runPayroll(await stored(run.id), gasDeps(pool, again.gas)), /hasn't confirmed it yet/);
  assert.equal(again.seen.out.length, 0);
  // it landed after all
  pool.spent.add(lc(out!));
  const done = await runPayroll(await stored(run.id), gasDeps(pool, again.gas, again.seen.passes));
  assert.equal(done.status, "done");
  assert.deepEqual([again.seen.out.length, again.seen.aside.length, again.seen.claims.length], [0, 0, 1]);
  assert.equal(done.gas?.pass?.tx, `0x${"9".repeat(64)}`, "the relay looked its own send up");
});

await test("gas: one that never landed goes out again as the same entry, even if this browser lost its copy", async () => {
  const pool = mockPool();
  const owner = employer();
  await fund(pool, owner, 10_000n, "g8");
  const lost = gasRelay(pool, owner, {
    cashOut: async () => {
      throw new RelaySubmitError("Could not reach the relay.", "network");
    },
  });
  const run = withGas(runFor(owner, [1_000n]), 500n);
  await assert.rejects(runPayroll(run, gasDeps(pool, lost.gas)));
  const later = await stored(run.id);
  later.gas!.sentAt! -= 11 * 60_000;
  await saveBatch(later);
  const was = later.gas!.nullifier;
  const { updateLocalNote } = await import("../src/lib/shield");
  await updateLocalNote(later.gas!.noteId!, { status: "recovered" });
  const again = gasRelay(pool, owner);
  const done = await runPayroll(later, gasDeps(pool, again.gas));
  assert.equal(done.status, "done");
  assert.deepEqual([again.seen.aside, again.seen.out], [[], [was]]);
});

await test("gas: paid, but no pass comes: people are still paid, and the next resume asks again", async () => {
  const pool = mockPool();
  const owner = employer();
  await fund(pool, owner, 10_000n, "g9");
  const { gas, seen } = gasRelay(pool, owner, {
    claim: async () => {
      throw new RelaySubmitError("Too old.", "too_old");
    },
  });
  const done = await runPayroll(withGas(runFor(owner, [1_000n]), 500n), gasDeps(pool, gas, seen.passes));
  assert.equal(done.status, "done");
  assert.equal(done.gas?.status, "paid");
  assert.deepEqual(seen.passes, [undefined]);
});

await test("gas: not enough for it in the balance: the run waits for money, nothing is sent", async () => {
  const pool = mockPool();
  const owner = employer();
  await fund(pool, owner, 400n, "g10");
  const { gas, seen } = gasRelay(pool, owner);
  const run = await runPayroll(withGas(runFor(owner, [100n]), 500n), gasDeps(pool, gas));
  assert.equal(run.status, "needs_funds");
  assert.equal(seen.aside.length + seen.out.length, 0);
});

await test("gas: refused before approval: an unapproved run is charged nothing", async () => {
  const pool = mockPool();
  const owner = employer();
  await fund(pool, owner, 10_000n, "g11");
  const { gas, seen } = gasRelay(pool, owner);
  const run = withGas(runFor(owner, [100n]), 500n);
  await assert.rejects(runPayroll(run, { ...gasDeps(pool, gas), approval: async () => "This run needs an approval." }), /needs an approval/);
  assert.equal(seen.quotes.length + seen.out.length, 0);
});

await test("gas: the price covers everyone, the two moves and a fifth more; what it buys back is never more", () => {
  const gwei = 1_000_000_000n;
  const p = { chainId: 4663, pq: true, people: 200, gasPriceWei: gwei / 50n };
  const wei = payrollGasWei(p);
  // 200 people on Robinhood Chain measured 22.6M gas each on 1 January 2027: $146 before the two moves and the room
  const usd = Number(gasInAsset({ wei, coinMicros: 1_619_130_000n, assetMicros: 1_000_000n, decimals: 6, stable: true })) / 1e6;
  assert.ok(usd > 170 && usd < 185, `${usd}`);
  const amount = gasInAsset({ wei, coinMicros: 1_619_130_000n, assetMicros: 1_000_000n, decimals: 6, stable: true });
  assert.equal(amount % 10_000n, 0n, "whole cents");
  const back = assetInGas({ amount, coinMicros: 1_619_130_000n, assetMicros: 1_000_000n, decimals: 6 });
  assert.ok(back >= wei && back < wei + wei / 1_000n);
  // a relay holding exactly that much can pay exactly that many
  assert.equal(payrollGasMost({ ...p, balanceWei: wei }), 200);
  assert.equal(payrollGasMost({ ...p, balanceWei: 0n }), 0);
  return Promise.resolve();
});

await test("an ETH run asks for the ETH it needs, not 0.01 ETH steps; its totals show two places", async () => {
  const { fundingPlan } = await import("../src/lib/payroll");
  const { assetDecimals, formatAssetAmount, formatAssetAmountExact, summaryDecimals } = await import("../src/lib/shield");
  const ETH = "0x0000000000000000000000000000000000000000";
  const units = (s: string) => BigInt(Math.round(Number(s) * 1e6)) * 10n ** 12n;
  const step = 10n ** BigInt(assetDecimals(ETH) - summaryDecimals(ETH));
  // 0.0123 + 0.0087 ETH with nothing private: add 0.021 ETH, not 0.03
  assert.equal(fundingPlan([units("0.0123"), units("0.0087")], [], step).shortfall, units("0.021"));
  assert.equal(summaryDecimals(ETH), 6);
  // shown: two places, cut down (lib/amountShort); the exact one keeps every unit
  assert.equal(formatAssetAmount(units("0.004"), ETH), "<0.01");
  assert.equal(formatAssetAmount(units("0.0129"), ETH), "0.01");
  assert.equal(formatAssetAmountExact(units("0.004"), ETH), "0.004");
  // a 6-decimal stablecoin (USDC on Base) still rounds to cents
  assert.equal(summaryDecimals("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"), 2);
});

console.log(`\n${passed} payroll checks passed`);
