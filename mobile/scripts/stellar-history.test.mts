import assert from "node:assert/strict";
import { test } from "node:test";
import { benchmark, fixture } from "./stellar-history-bench";
import { historyReader } from "../src/lib/stellarPrivate/history";
import { openKeys } from "../src/lib/stellarPrivate/keys";
import { fromWord, toWord } from "../src/lib/stellarPrivate/field";
import { computeScan, type Accelerate } from "../src/lib/stellarPrivate/scanEngine";
import { wireJournal } from "./stellar-history-batch";
import { prefetchDirectory, recordBatch } from "../src/lib/stellarPrivate/recordBatch";
import { HistoryChanged } from "../src/lib/stellarPrivate/history";

test("encrypted history scales to 1,000 records and bounds refresh page counts", async () => {
  await benchmark([100, 1000]);
});

test("packaged jobs reproduce every path, authenticated note and spend, including unpaired leaves", async () => {
  const { a, b, rows, roots } = fixture([150]);
  const original = rows.slice();
  const page = async (cursor: Uint8Array) => {
    const end = Number(fromWord(cursor)) || rows.length;
    const start = Math.max(0, end - 8);
    return [rows.length, toWord(roots[0]!), rows.slice(start, end).reverse(), toWord(BigInt(start))];
  };
  const jobs: string[] = [];
  const run: Accelerate = async job => {
    jobs.push(job.kind);
    return computeScan(JSON.parse(JSON.stringify(job)));
  };
  const read = historyReader(run);
  const history = await read(page);
  const direct = await historyReader()(page);
  for (let i = 0; i < history.tree.size; i++) assert.deepEqual(history.tree.path(i), direct.tree.path(i));
  for (const wallet of [a, b]) {
    const keys = openKeys(wallet.address, wallet.backup, run);
    assert.deepEqual(await keys.replayAsync(history), keys.replay(direct));
  }
  assert.deepEqual(jobs, ["tree", "points", "kem", "points", "kem"]);
  // Exercise a live recipient note by stopping at the third incoming payment.
  rows.length = 103;
  roots[0] = fromWord(rows[102]![3] as Uint8Array);
  const payee = openKeys(b.address, b.backup, run);
  const credited = await payee.replayAsync(await historyReader(run)(page));
  // Received, not yet secured: incoming, not balance.
  assert.deepEqual([credited.notes, credited.incoming.map(n => n.amount)], [[], [7000000n]]);
  assert.deepEqual(credited, payee.replay(await historyReader()(page)));
  const corrupt = (rows[102]![7] as Uint8Array).slice();
  corrupt[corrupt.length - 16] = corrupt[corrupt.length - 16]! ^ 1;
  rows[102] = [...original[102]!.slice(0, 7), corrupt];
  assert.deepEqual((await payee.replayAsync(await historyReader(run)(page))).incoming, []);
  rows[0] = [...original[0]!];
  rows[0]![3] = toWord(12n);
  await assert.rejects(historyReader(run)(page), /intermediate root/);
  rows[0] = original[0]!;
  await assert.rejects(historyReader(async job => computeScan(job).slice(1))(page), /parent/);
  const controller = new AbortController();
  await assert.rejects(historyReader(async job => {
    controller.abort();
    return computeScan(job);
  })(page, controller.signal), /disconnected/);
});

test("a payment spanning two different parents gives exactly the normal tree", async () => {
  const { NoteTree } = await import("../src/lib/stellarPrivate/tree");
  const a = new NoteTree(), b = new NoteTree();
  for (let i = 1n; i <= 9n; i++) {
    a.insert(i);
    b.insert(i);
    a.insertPair(i + 20n, i + 30n);
    b.insert(i + 20n);
    b.insert(i + 30n);
    assert.deepEqual(a, b);
  }
});

test("a verified append reuses unspent notes, including equal deposits and later spends", async () => {
  const { a, b, rows } = fixture([150]);
  let size = 100;
  const page = async (cursor: Uint8Array) => {
    const end = Number(fromWord(cursor)) || size;
    const start = Math.max(0, end - 8);
    const tip = rows.slice(0, size).reverse().find(r => r[0] !== "Withdrawal")!;
    return [size, tip[3], rows.slice(start, end).reverse(), toWord(BigInt(start))];
  };
  const jobs: string[] = [];
  const run: Accelerate = async job => { jobs.push(job.kind); return computeScan(job); };
  const read = historyReader(run);
  const wallets = [a, b].map(w => openKeys(w.address, w.backup, run));
  for (size = 100; size <= 105; size++) {
    const history = await read(page);
    for (const keys of wallets) {
      const actual = await keys.replayAsync(history);
      const expected = keys.replay(history);
      assert.deepEqual(actual, expected);
      actual.notes.length = actual.activity.length = 0;
      assert.deepEqual(await keys.replayAsync(history), expected);
    }
  }
  assert.deepEqual(jobs, ["tree", "points", "kem", "points", "kem"]);
  // A different reader must do the work again, even with the same tip.
  const fresh = await historyReader(run)(page);
  assert.deepEqual(await wallets[0]!.replayAsync(fresh), wallets[0]!.replay(fresh));
  assert.deepEqual(jobs.slice(5), ["tree", "points", "kem"]);
  // A new entry in the same ledger must preserve normal activity ordering.
  const reread = historyReader(run);
  size = 102;
  await wallets[1]!.replayAsync(await reread(page));
  size++;
  rows[102]![1] = rows[101]![1];
  jobs.length = 0;
  const tied = await reread(page);
  assert.deepEqual(await wallets[1]!.replayAsync(tied), wallets[1]!.replay(tied));
  assert.deepEqual(jobs, ["points", "kem"]);
});

test("bulk replay rejects stale links, corrupt entries, missing data and mid-read changes", async () => {
  const { rows, roots } = fixture([100]);
  const wire = wireJournal(rows);
  let pages = 0;
  const page = async (cursor: Uint8Array) => { pages++; return wire.page(cursor, toWord(roots[0]!)); };
  const expected = await historyReader()(page);
  pages = 0;
  assert.deepEqual(await historyReader()(page, undefined, wire.bulk), expected);
  assert.equal(pages, 2);
  const dir = await wire.load();
  const partial = recordBatch(wire.server, async () => ({ ...dir, ids: dir.ids.slice(0, 85) }));
  pages = 0;
  assert.deepEqual(await historyReader()(page, undefined, partial), expected);
  assert.equal(pages, 3);
  const swapped = dir.ids.slice();
  [swapped[2], swapped[3]] = [swapped[3]!, swapped[2]!];
  for (const bad of [
    recordBatch(wire.server, async () => ({...dir, vault: "not-the-vault"})),
    recordBatch(wire.server, async () => ({...dir, ids: swapped})),
    recordBatch(wire.server, async () => { throw Error("offline"); }),
    recordBatch({getLedgerEntries: async (...keys) => {
      const reply = await wire.server.getLedgerEntries(...keys);
      reply.entries.pop();
      return reply;
    }}, wire.load),
    recordBatch({getLedgerEntries: async (...keys) => {
      const reply = await wire.server.getLedgerEntries(...keys);
      reply.entries[1]!.val = reply.entries[0]!.val;
      return reply;
    }}, wire.load),
  ]) {
    pages = 0;
    assert.deepEqual(await historyReader()(page, undefined, bad), expected);
    assert.equal(pages, 13);
  }
  const lock = new AbortController();
  await assert.rejects(historyReader()(page, lock.signal, recordBatch(wire.server, async () => {
    lock.abort(); return dir;
  })), /disconnected/);
  const read = historyReader();
  pages = 0;
  await assert.rejects(read(async cursor => {
    const result = await page(cursor);
    if (pages === 2) result[0] = 101; // withdrawal, identical root
    return result;
  }, undefined, wire.bulk), HistoryChanged);
  pages = 0;
  assert.deepEqual(await read(page, undefined, wire.bulk), expected);
  assert.equal(pages, 2);
});

test("cold directory overlaps the tip and retries only a transient failure, once", async () => {
  const { rows, roots } = fixture([50]);
  const wire = wireJournal(rows);
  const payload = JSON.stringify(await wire.load());
  for (const fault of ["timeout", "offline", "gateway", "always-offline", "bad-json", "wrong-vault", "429", "backoff", "ok"]) {
    let calls = 0, pages = 0;
    const hints = prefetchDirectory(undefined, async (_url, options) => {
      calls++;
      assert.equal(options?.credentials, "omit");
      if (fault === "always-offline" || (fault === "offline" && calls === 1)) throw new TypeError("offline");
      if (fault === "gateway" && calls === 1) return new Response(null, { status: 502 });
      if (fault === "timeout" && calls === 1) {
        return new Promise<Response>((_, reject) => options!.signal!.addEventListener("abort", () => reject(Error("deadline"))));
      }
      if (fault === "429") return new Response(null, { status: 429 });
      if (fault === "backoff") return new Response(null, { status: 503, headers: { "Retry-After": "15" } });
      if (fault === "bad-json") return new Response("bad");
      if (fault === "wrong-vault") return new Response(JSON.stringify({vault: "other", ids: wire.ids}));
      return new Response(payload);
    }, 15);
    assert.equal(calls, 1);
    const read = historyReader();
    const page = async (cursor: Uint8Array) => { pages++; return wire.page(cursor, toWord(roots[0]!)); };
    const result = await read(page, undefined, recordBatch(wire.server, hints));
    const fast = ["offline", "timeout", "gateway", "ok"].includes(fault);
    assert.equal(pages, fast ? 2 : 7, fault);
    assert.equal(calls, ["offline", "timeout", "gateway", "always-offline"].includes(fault) ? 2 : 1, fault);
    assert.equal(result.tree.root(), roots[0]);
    const before = calls;
    assert.equal(await read(page, undefined, recordBatch(wire.server, hints)), result);
    assert.equal(calls, before);
  }
});

test("a lock aborts an in-flight index fetch without starting a retry", async () => {
  const lock = new AbortController();
  let calls = 0;
  const hints = prefetchDirectory(lock.signal, async (_url, options) => {
    calls++;
    return new Promise<Response>((_, reject) => options!.signal!.addEventListener("abort", () => reject(new TypeError("aborted"))));
  });
  lock.abort();
  await assert.rejects(hints(), /disconnected/);
  assert.equal(calls, 1);
  assert.throws(() => prefetchDirectory(lock.signal), /disconnected/);
});
