import { test } from "node:test";
import assert from "node:assert/strict";
import { historyReader } from "../src/lib/stellarPrivate/history";
import { toWord } from "../src/lib/stellarPrivate/field";
import { benchmark, fixture } from "./stellar-history-bench";
import { wireJournal } from "./stellar-history-batch";
import { recordBatch } from "../src/lib/stellarPrivate/recordBatch";
import { HistoryChanged } from "../src/lib/stellarPrivate/history";
import { Networks } from "@stellar/stellar-sdk/base";
import type { Server } from "@stellar/stellar-sdk/rpc";
import { TEST_VAULT } from "../src/lib/stellarPrivate/deployment";
import { advanceIndex, type State } from "../src/lib/stellarPrivate/indexServer";
import { answerSoon } from "../src/lib/stellarPrivate/answerSoon";

test("encrypted history scales to 1,000 records and bounds refresh page counts", async () => {
  await benchmark([100, 1000]);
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

test("the public directory resumes after event expiry, including appends during backfill", async () => {
  const server = {
    getNetwork: async () => ({ passphrase: Networks.TESTNET }),
    getHealth: async () => ({ status: "healthy", latestLedger: TEST_VAULT.ledger + 5005, oldestLedger: TEST_VAULT.ledger + 1 }),
  } as unknown as Server;
  const zero = "0".repeat(64);
  const ids = Array.from({ length: 5000 }, (_, i) => (i + 1).toString(16).padStart(64, "0"));
  let calls = 0;
  const page = async (cursor: string) => {
    calls++;
    const end = cursor === zero ? ids.length : ids.indexOf(cursor) + 1;
    const start = Math.max(0, end - 8);
    return { count: ids.length, ids: ids.slice(start, end).reverse(), next: ids[start - 1] ?? zero };
  };
  let state: State = await advanceIndex(server, {}, page);
  assert.ok(state.progress);
  assert.equal(state.complete, undefined);
  ids.push("a".repeat(64));
  for (let i = 0; i < 60 && !state.complete; i++) {
    calls = 0;
    state = await advanceIndex(server, state, page);
    assert.ok(calls <= 13);
  }
  assert.deepEqual(state.complete?.ids, ids.slice(0, -1));
  calls = 0;
  state = await advanceIndex(server, state, page);
  assert.equal(calls, 1);
  assert.deepEqual(state.complete?.ids, ids);
});

test("a slow refresh gives the caller the older list, and with none yet they wait for the read", async () => {
  const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
  const took = async (run: () => Promise<void>) => { const at = Date.now(); await run(); return Date.now() - at; };
  // a list from before: answered after the short wait, not the refresh's
  assert.ok(await took(() => answerSoon(wait(400), () => true, 40)) < 250);
  // a quick refresh is not made to wait
  assert.ok(await took(() => answerSoon(wait(5), () => true, 400)) < 250);
  // nothing yet: the read itself, however long
  let have = false;
  await answerSoon(wait(120).then(() => { have = true; }), () => have, 20);
  assert.equal(have, true);
  // a failed refresh is never thrown at the caller
  await answerSoon(Promise.reject(Error("node down")), () => false, 20);
  await answerSoon(wait(30).then(() => { throw Error("node down"); }), () => true, 5);
  await answerSoon(undefined, () => false);
  await wait(60);
});
