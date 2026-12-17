// Offline only. Generated records use the client's real note tree and encrypted memos.
// Timings exclude fixture generation, network latency and transaction proving.
import { base64 } from "@scure/base";
import type { Accelerate } from "../src/lib/stellarPrivate/scanEngine";
import { Keypair } from "@stellar/stellar-sdk/base";
import { TEST_VAULT as vault } from "../src/lib/stellarPrivate/deployment";
import { wireJournal } from "./stellar-history-batch";
import { BATCH } from "../src/lib/stellarPrivate/recordBatch";
import { toWord } from "../src/lib/stellarPrivate/field";
import { newBackup, openKeys } from "../src/lib/stellarPrivate/keys";
import { makeNote } from "../src/lib/stellarPrivate/note";
import { NoteTree } from "../src/lib/stellarPrivate/tree";
import { historyReader } from "../src/lib/stellarPrivate/history";

function wallet() {
  const address = Keypair.random().publicKey(),
    backup = newBackup(address);
  return { address, backup, keys: openKeys(address, backup), ordinal: 0 };
}

export function fixture(sizes: number[]) {
  const roots: bigint[] = [];
  const a = wallet(),
    b = wallet(),
    other = wallet(),
    outsider = wallet();
  const tree = new NoteTree(),
    rows: unknown[][] = [];
  const asset = vault.assets.XLM,
    w = toWord;
  let ledger = Number(vault.ledger);
  for (const size of sizes) {
    if (size % 50 || size <= rows.length || size > 100000) throw Error("Use increasing multiples of 50");
    while (rows.length < size) {
      const own = rows.length % 50 === 0;
      const sender = own ? a : other,
        target = own ? b : outsider;
      const input = [4000000n, 6000000n].map((amount) => {
        const n = sender.keys.deposit(asset, amount, sender.ordinal);
        const index = tree.insert(n.commitment);
        rows.push([
          "Deposit",
          ++ledger,
          index,
          w(tree.root()),
          w(n.commitment),
          sender.address,
          asset,
          amount,
        ]);
        return n;
      });
      sender.ordinal++;
      const pay = makeNote(7000000n, asset);
      const change = makeNote(3000000n, asset, sender.keys.changeKey(input[0]!.nullifier, pay.commitment));
      const memo = sender.keys.seal(pay, target.keys.tag, change.commitment, change.amount);
      const index = tree.insert(pay.commitment);
      tree.insert(change.commitment);
      rows.push([
        "Payment",
        ++ledger,
        index,
        w(tree.root()),
        w(pay.commitment),
        w(change.commitment),
        input.map((n) => w(n.nullifier)),
        memo,
      ]);
      rows.push(["Withdrawal", ++ledger, w(pay.nullifier), asset, target.address, pay.amount, 0n]);
      rows.push(["Withdrawal", ++ledger, w(change.nullifier), asset, sender.address, change.amount, 0n]);
    }
    roots.push(tree.root());
  }
  return { a: { address: a.address, backup: a.backup }, b: { address: b.address, backup: b.backup }, rows, roots, sizes };
}

type Fixture = ReturnType<typeof fixture>;

export function unpack(text: string): Fixture {
  return JSON.parse(text, (_, v) => {
    if (typeof v !== "string") return v;
    if (v.startsWith("bytes:")) return base64.decode(v.slice(6));
    if (v.startsWith("int:")) return BigInt(v.slice(4));
    return v;
  });
}

export async function benchmark(sizes = [100, 1000, 5000], report: (line: string) => void = console.log,
  accelerate?: Accelerate, data: Fixture = fixture(sizes)) {
  const { a, b, roots } = data;
  const asset = vault.assets.XLM, w = toWord;
  for (const [i, size] of data.sizes.entries()) {
    const rows = data.rows.slice(0, size);
    const ledger = vault.ledger + size;
    const wire = wireJournal(rows);
    let pages = 0;
    let root = roots[i]!;
    const page = async (cursor: Uint8Array) => {
      pages++;
      return wire.page(cursor, w(root));
    };
    const read = historyReader(accelerate);
    const start = performance.now();
    const history = await read(page, undefined, wire.bulk);
    const parsed = performance.now();
    const payerKeys = openKeys(a.address, a.backup, accelerate);
    const payer = await payerKeys.replayAsync(history);
    const paid = performance.now();
    const recipient = await openKeys(b.address, b.backup, accelerate).replayAsync(history);
    const done = performance.now();
    const sends = payer.activity.filter((e) => e.label === "Sent" && e.inputs === 2 && e.amount === 7000000n);
    const received = recipient.activity.filter((e) => e.label === "Received" && e.amount === 7000000n);
    if (
      history.tree.root() !== roots[i] ||
      history.spent.size !== (size * 4) / 5 ||
      pages !== 2 || wire.stats.indexes !== 1 || wire.stats.batches !== Math.ceil((size - 8) / BATCH) ||
      wire.stats.peak !== Math.min(wire.stats.batches, 3) ||
      sends.length !== size / 50 ||
      received.length !== size / 50 ||
      payer.activity.length !== (size * 4) / 50 ||
      recipient.activity.length !== (size * 2) / 50 ||
      payer.notes.length ||
      recipient.notes.length
    )
      throw Error("History mismatch");
    const coldPages = pages;
    const tick = performance.now();
    const again = await read(page, undefined, wire.bulk);
    const warmMs = performance.now() - tick;
    if (again !== history || pages !== coldPages + 1) throw Error("Unchanged refresh repeated the scan");
    const warmPages = pages - coldPages;
    const extra = history.tree.clone(),
      n = payerKeys.deposit(asset, 1000000n, 0);
    const index = extra.insert(n.commitment);
    root = extra.root();
    rows.push(["Deposit", ledger + 1, index, w(root), w(n.commitment), a.address, asset, n.amount]);
    const before = performance.now();
    const updated = await read(page, undefined, wire.bulk);
    const appendMs = performance.now() - before;
    const appendPages = pages - coldPages - warmPages;
    const refreshed = await payerKeys.replayAsync(updated);
    const appendWithReplayMs = performance.now() - before;
    if (refreshed.notes.length !== 1 || refreshed.notes[0]?.commitment !== n.commitment ||
      refreshed.activity.length !== payer.activity.length + 1)
      throw Error("Appended note mismatch");
    if (
      appendPages !== 2 || wire.stats.indexes !== 1 ||
      updated.tree.root() !== root ||
      updated.events.length !== history.events.length + 1 ||
      history.tree.root() !== roots[i]
    )
      throw Error("Incremental refresh mismatch");
    rows.pop();
    report(
      JSON.stringify({
        size,
        pages: coldPages,
        batches: wire.stats.batches,
        indexes: wire.stats.indexes,
        concurrency: wire.stats.peak,
        warmPages,
        appendPages,
        appendMs: +appendMs.toFixed(2),
        appendWithReplayMs: Math.round(appendWithReplayMs),
        warmMs: +warmMs.toFixed(2),
        memos: history.memos.length,
        treeMs: Math.round(parsed - start),
        payerMs: Math.round(paid - parsed),
        recipientMs: Math.round(done - paid),
        coldPayerMs: Math.round(paid - start),
      }),
    );
  }
}
