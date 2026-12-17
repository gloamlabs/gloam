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
      memos: [], events: [] };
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

test("an incomplete RPC history cannot appear as an empty wallet", async () => {
  const rpc = { getEvents: async () => ({ oldestLedger: vault.ledger + 1, latestLedger: vault.ledger + 2, oldestLedgerCloseTime: "1", latestLedgerCloseTime: "6", events: [], cursor: "" }) };
  await assert.rejects(readHistory(rpc, vault.contract, Networks.TESTNET, vault.ledger), /Full vault history required/);
});

test("a proof for another amount is rejected before signing", async () => {
  const note = makeNote(1n, asset);
  const prover = new Prover(async () => ({ proof: Uint8Array.of(1),
    publicInputs: [String(note.commitment), "2", String(note.assetInput)] }));
  await assert.rejects(prover.shield(note), /Unexpected proof statement/);
});
