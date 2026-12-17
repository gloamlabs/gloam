import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, Networks } from "@stellar/stellar-sdk/base";
import { TEST_VAULT as vault } from "../src/lib/stellarPrivate/deployment";
import { display, parseAmount } from "../src/lib/stellarPrivate/flow";
import { readHistory, type History } from "../src/lib/stellarPrivate/history";
import { newBackup, openKeys, recipient } from "../src/lib/stellarPrivate/keys";
import { makeNote } from "../src/lib/stellarPrivate/note";
import { poseidon3 } from "../src/lib/stellarPrivate/poseidon";
import { Prover } from "../src/lib/stellarPrivate/prover";
import { maximum, selectNotes } from "../src/lib/stellarPrivate/selection";
import { toWord } from "../src/lib/stellarPrivate/field";
import { confirmOnce } from "../src/lib/stellarPrivate/confirmation";
import { NoteTree } from "../src/lib/stellarPrivate/tree";

const account = () => Keypair.random().publicKey();
const asset = vault.assets.XLM;

test("Stellar precision and per-note cap are enforced without rounding", () => {
  for (const value of ["0.0000001", "0.01", "1.0000001", "10"]) assert.equal(display(parseAmount(value)), value);
  for (const value of ["0", "-1", "1e2", "1.00000001", "10.0000001", "Infinity"]) assert.throws(() => parseAmount(value));
});

test("backups bind to one account, and public receive codes cannot unlock notes", () => {
  const address = account();
  const backup = newBackup(address);
  const { tag } = openKeys(address, backup);
  assert.equal(openKeys(address, backup).tag, tag);
  assert.throws(() => openKeys(account(), backup));
  assert.throws(() => openKeys(address, tag));
  assert.throws(() => openKeys(address, backup.slice(0, -1)));
  assert.throws(() => recipient(tag.slice(0, -1)));
  assert.throws(() => recipient(backup));
  assert.throws(() => recipient(address));
});

for (const value of [6000000n, 10000000n]) {
  test("restore after sending " + display(value) + " XLM, including spend filtering", () => {
    const from = account(), to = account();
    const a = newBackup(from), b = newBackup(to);
    const payer = openKeys(from, a), payee = openKeys(to, b);
    const spent = new Set<bigint>();
    const tree = new NoteTree();
    const history: History = { tree, spent, vault: vault.contract, passphrase: Networks.TESTNET,
      memos: [], events: [], withdrawals: [] };
    const input = payer.deposit(asset, 10000000n, 0);
    assert.notEqual(input.commitment, payer.deposit(asset, input.amount, 1).commitment);
    tree.insert(input.commitment);
    history.events.push({ kind: "shield", index: 0, ledger: vault.ledger + 1, leaves: [input.commitment],
      root: tree.root(), nullifiers: [], deposit: { from, amount: input.amount, asset } });
    assert.deepEqual(openKeys(from, a).recover(history), [{ ...input, index: 0 }]);
    const payment = makeNote(value, asset);
    const remainder = input.amount - value;
    const changeKey = payer.changeKey(input.nullifier, payment.commitment);
    const change = poseidon3(changeKey, remainder, input.assetInput);
    const memo = payer.seal(payment, payee.tag, change, remainder);
    assert.ok(!new TextDecoder().decode(memo).includes(String(payment.secret)));
    tree.insert(payment.commitment);
    tree.insert(change);
    spent.add(input.nullifier);
    history.events.push({ kind: "transfer", index: 1, ledger: vault.ledger + 2, leaves: [payment.commitment, change],
      root: tree.root(), nullifiers: [input.nullifier] });
    history.memos.push({ index: 1, commitment: payment.commitment, memo });
    assert.deepEqual(openKeys(from, a).recover(history), remainder ? [{ ...makeNote(remainder, asset, changeKey), index: 2 }] : []);
    assert.deepEqual(openKeys(to, b).recover(history), [{ ...payment, index: 1 }]);
    assert.deepEqual(openKeys(to, newBackup(to)).recover(history), []);
    assert.throws(() => payee.recover({ ...history, passphrase: Networks.PUBLIC }));
    assert.equal(payee.recover({ ...history, memos: [...history.memos, ...history.memos] }).length, 1);
    const corrupt = memo.slice();
    corrupt[corrupt.length - 8] = corrupt[corrupt.length - 8] === 65 ? 66 : 65;
    assert.deepEqual(payee.recover({ ...history, memos: [{ index: 1, commitment: payment.commitment, memo: corrupt }] }), []);
    spent.add(payment.nullifier);
    assert.deepEqual(openKeys(to, b).recover(history), []);
  });
}

test("a proof for another amount is rejected before signing", async () => {
  const note = makeNote(1n, asset);
  const prover = new Prover(async () => ({ proof: Uint8Array.of(1),
    publicInputs: [String(note.commitment), "2", String(note.assetInput)] }));
  await assert.rejects(prover.shield(note), /Unexpected proof statement/);
});

test("prefer a single note, then the smallest sufficient same-asset pair", () => {
  const [a, b, c, d] = [2n, 5n, 6n, 8n].map(n => makeNote(n, asset));
  const all = [d!, b!, c!, a!];
  assert.deepEqual(selectNotes(all, asset, 7n), [d]);
  assert.deepEqual(selectNotes(all, asset, 10n), [a, d]);
  assert.deepEqual(selectNotes(all, asset, 11n), [b, c]);
  assert.deepEqual(selectNotes(all, asset, 15n), []);
  assert.deepEqual(selectNotes([d!, d!, makeNote(10n, vault.assets.USDC)], asset, 10n), []);
  assert.equal(maximum(all), 14n);
  assert.equal(parseAmount("20", true), 200000000n);
  assert.throws(() => parseAmount("20"));
  assert.throws(() => parseAmount("100.0000001", true));
});

test("persistent records reconstruct two-input payment, change and both withdrawals without RPC events", async () => {
  const from = account(), to = account();
  const a = newBackup(from), b = newBackup(to);
  const payer = openKeys(from, a), payee = openKeys(to, b);
  const tree = new NoteTree(), rows: unknown[][] = [];
  const inputs = [4n, 6n].map(amount => payer.deposit(asset, amount, 0));
  const start = vault.ledger;
  for (const note of inputs) {
    const index = tree.insert(note.commitment);
    rows.push(["Deposit", start + index, index, toWord(tree.root()), toWord(note.commitment), from, asset, note.amount]);
  }
  const payment = makeNote(7n, asset);
  const change = makeNote(3n, asset, payer.changeKey(inputs[0]!.nullifier, payment.commitment));
  const memo = payer.seal(payment, payee.tag, change.commitment, 3n);
  tree.insert(payment.commitment);
  tree.insert(change.commitment);
  const root = toWord(tree.root());
  rows.push(["Payment", start + 2, 2, root, toWord(payment.commitment), toWord(change.commitment),
    inputs.map(n => toWord(n.nullifier)), memo]);
  const read = () => readHistory(async () => [rows.length, root, [...rows].reverse(), toWord(0n)]);
  const sent = await read();
  assert.deepEqual(openKeys(to, b).recover(sent), [{ ...payment, index: 2 }]);
  assert.deepEqual(openKeys(from, a).recover(sent), [{ ...change, index: 3 }]);
  rows.push(["Withdrawal", start + 3, toWord(payment.nullifier), asset, to, 7n, 0n]);
  rows.push(["Withdrawal", start + 4, toWord(change.nullifier), asset, from, 3n, 0n]);
  const final = await read();
  const outgoing = openKeys(from, a).replay(final);
  assert.equal(outgoing.notes.length, 0);
  assert.deepEqual(outgoing.activity.map(r => [r.label, r.amount]),
    [["Cashed out", 3n], ["Sent", 7n], ["Shielded", 6n], ["Shielded", 4n]]);
  assert.equal(outgoing.activity[1]!.inputs, 2);
  assert.deepEqual(openKeys(to, b).replay(final).activity.map(r => r.label), ["Cashed out", "Received"]);
  assert.equal(openKeys(to, newBackup(to)).replay(final).activity.length, 0);
  rows.push(rows[4]!);
  await assert.rejects(read(), /history/);
});

test("history is paginated and fails closed on a gap, a changed withdrawal count, or a wrong root", async () => {
  const tree = new NoteTree(), from = account();
  const rows = Array.from({ length: 9 }, (_, i) => {
    const n = makeNote(1n, asset);
    tree.insert(n.commitment);
    return ["Deposit", vault.ledger + i, i, toWord(tree.root()), toWord(n.commitment), from, asset, 1n];
  });
  const root = toWord(tree.root());
  const calls: number[] = [];
  const newest = [...rows].reverse();
  const page = (cursor: Uint8Array, count = 9, after = root) => {
    const i = cursor[31]!;
    return [count, after, newest.slice(i, i + 8), toWord(i ? 0n : 8n)];
  };
  const h = await readHistory(async cursor => {
    calls.push(cursor[31]!);
    return page(cursor);
  });
  assert.equal(h.tree.size, 9);
  assert.deepEqual(calls, [0, 8]);
  await assert.rejects(readHistory(async () => [9, root, newest.slice(0, 7), toWord(8n)]));
  await assert.rejects(readHistory(async () => [9, root, newest.slice(0, 8), toWord(0n)]));
  await assert.rejects(readHistory(async c => page(c, c[31] ? 10 : 9)));
  await assert.rejects(readHistory(async c => page(c, 9, toWord(1n))));
});

test("lost broadcast response and a failed confirmation read only retry the local hash", async () => {
  const signal = new AbortController().signal;
  let writes = 0, reads = 0;
  const hash = "a".repeat(64);
  const result = await confirmOnce(hash, "prepare2", signal,
    async () => { writes++; throw Error("lost response"); },
    async id => {
      assert.equal(id, hash);
      if (++reads === 1) throw TypeError("empty response");
      return { txHash: id, status: reads === 2 ? "NOT_FOUND" : "SUCCESS" };
    }, async () => {});
  assert.deepEqual([result, writes, reads], [hash, 1, 3]);
});

test("confirmation refuses a different hash, failed payment, disconnect or unknown outcome", async () => {
  const controller = new AbortController();
  const submit = async () => ({hash: "local", status: "PENDING"});
  const wait = async () => {};
  for (const tx of [{txHash:"wrong",status:"SUCCESS"}, {txHash:"local",status:"FAILED"}, {txHash:"local",status:"NOT_FOUND"}]) {
    await assert.rejects(confirmOnce("local", "settle2", controller.signal, submit, async () => tx, wait),
      /Unexpected Stellar receipt|Stellar rejected|Outcome unknown/);
  }
  let reads = 0;
  await assert.rejects(confirmOnce("local", "transfer", controller.signal, async () => ({hash:"wrong",status:"PENDING"}),
    async () => { reads++; return {txHash:"local",status:"SUCCESS"}; }, wait), /Submission/);
  assert.equal(reads, 0);
  await assert.rejects(confirmOnce("local", "transfer", controller.signal, submit, async () => {
    controller.abort();
    return {txHash:"local",status:"SUCCESS"};
  }, wait), /disconnected/);
});
