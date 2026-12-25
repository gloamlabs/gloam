import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, Networks } from "@stellar/stellar-sdk/base";
import { DECEMBER_VAULT, LEGACY_VAULT, PREVIOUS_VAULT, TEST_VAULT as vault, VAULTS } from "../src/lib/stellarPrivate/deployment";
import { display, execute, parseAmount } from "../src/lib/stellarPrivate/flow";
import { HistoryChanged, historyReader, readHistory, type History } from "../src/lib/stellarPrivate/history";
import { newBackup, openKeys, recipient } from "../src/lib/stellarPrivate/keys";
import { makeNote } from "../src/lib/stellarPrivate/note";
import { poseidon3 } from "../src/lib/stellarPrivate/poseidon";
import { Prover } from "../src/lib/stellarPrivate/prover";
import { maximum, selectNotes } from "../src/lib/stellarPrivate/selection";
import { toWord } from "../src/lib/stellarPrivate/field";
import { confirmOnce } from "../src/lib/stellarPrivate/confirmation";
import { rpcRead } from "../src/lib/stellarPrivate/rpcRead";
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
    // Received, but its payer still knows the secret: incoming, not balance.
    assert.deepEqual(openKeys(to, b).recover(history), []);
    assert.deepEqual(openKeys(to, b).replay(history).incoming, [{ ...payment, index: 1 }]);
    assert.equal(openKeys(to, b).replay(history).activity[0]!.status, "open");
    assert.deepEqual(openKeys(to, newBackup(to)).replay(history).incoming, []);
    assert.throws(() => payee.recover({ ...history, passphrase: Networks.PUBLIC }));
    assert.equal(payee.replay({ ...history, memos: [...history.memos, ...history.memos] }).incoming.length, 1);
    const corrupt = memo.slice();
    corrupt[corrupt.length - 8] = corrupt[corrupt.length - 8] === 65 ? 66 : 65;
    assert.deepEqual(payee.replay({ ...history, memos: [{ index: 1, commitment: payment.commitment, memo: corrupt }] }).incoming, []);
    // The payer spends it back before the payee secures it: nothing was received.
    spent.add(payment.nullifier);
    const after = openKeys(to, b).replay(history);
    assert.deepEqual([after.notes, after.incoming], [[], []]);
    assert.deepEqual(after.activity.map(r => [r.label, r.status]), [["Received", "taken back"]]);
  });
}

/** A payer shields 10 and pays `value` to the payee in one note. Returns the history and both keys. */
function paid(value = 6000000n) {
  const from = account(), to = account();
  const payer = openKeys(from, newBackup(from));
  const backup = newBackup(to);
  const payee = openKeys(to, backup);
  const tree = new NoteTree(), spent = new Set<bigint>();
  const history: History = { tree, spent, vault: vault.contract, passphrase: Networks.TESTNET, memos: [], events: [], withdrawals: [] };
  const input = payer.deposit(asset, 10000000n, 0);
  tree.insert(input.commitment);
  history.events.push({ kind: "shield", index: 0, ledger: vault.ledger + 1, leaves: [input.commitment], root: tree.root(), nullifiers: [],
    deposit: { from, amount: input.amount, asset } });
  const payment = makeNote(value, asset);
  const changeKey = payer.changeKey(input.nullifier, payment.commitment);
  const change = poseidon3(changeKey, input.amount - value, input.assetInput);
  const memo = payer.seal(payment, payee.tag, change, input.amount - value);
  const move = (nullifier: bigint, leaves: [bigint, bigint], memo: Uint8Array) => {
    const index = tree.size;
    leaves.forEach(l => tree.insert(l));
    spent.add(nullifier);
    history.events.push({ kind: "transfer", index, ledger: vault.ledger + 2 + history.events.length, leaves, root: tree.root(), nullifiers: [nullifier] });
    history.memos.push({ index, commitment: leaves[0], memo });
    return index;
  };
  const index = move(input.nullifier, [payment.commitment, change], memo);
  return { history, payer, payee, restore: () => openKeys(to, backup), to, from, payment: { ...payment, index }, move };
}

/** The payee's securing move, as flow.ts builds it. */
function secureMove(payee: ReturnType<typeof openKeys>, payment: ReturnType<typeof makeNote>) {
  const fresh = payee.secured(payment);
  const secret = payee.changeKey(payment.nullifier, fresh.commitment);
  const change = poseidon3(secret, 0n, payment.assetInput);
  return { fresh, change, memo: payee.seal(fresh, payee.tag, change, 0n, payment.nullifier) };
}

test("a received payment becomes balance only once secured, and the move is not a send", () => {
  const { history, payee, restore, payment, move } = paid();
  const { fresh, change, memo } = secureMove(payee, payment);
  assert.notEqual(fresh.secret, payment.secret);
  assert.equal(payee.secured(payment).commitment, fresh.commitment, "the same note every time");
  const index = move(payment.nullifier, [fresh.commitment, change], memo);
  for (const keys of [payee, restore()]) {
    const view = keys.replay(history);
    assert.deepEqual(view.notes, [{ ...fresh, index }]);
    assert.deepEqual(view.incoming, []);
    assert.deepEqual(view.activity.map(r => [r.label, r.amount, r.status]), [["Received", payment.amount, "final"]]);
  }
});

test("a note only counts as secured when this backup made it and its send spent that payment", () => {
  const { history, payee, payment, move } = paid();
  // Right marker, wrong secret: what a payer who cannot derive the secured secret would write.
  const fake = makeNote(payment.amount, asset);
  move(makeNote(1n, asset).nullifier, [fake.commitment, 1n], payee.seal(fake, payee.tag, 1n, 0n, payment.nullifier));
  // Right secret, but its send spent some other note.
  const look = payee.secured(payment);
  move(makeNote(2n, asset).nullifier, [look.commitment, 2n], payee.seal(look, payee.tag, 2n, 0n, payment.nullifier));
  const view = payee.replay(history);
  assert.deepEqual(view.notes, []);
  assert.deepEqual(view.incoming.map(n => n.commitment).sort(), [payment.commitment, fake.commitment, look.commitment].sort());
  assert.ok(view.activity.every(r => r.label === "Received" && r.status === "open"));
  assert.throws(() => payee.seal(look, paid().payee.tag, 2n, 0n, payment.nullifier), /only to this backup/);
});

test("a payment its payer cashes out elsewhere reads taken back, not cashed out", () => {
  const { history, payee, payment, to } = paid();
  history.withdrawals.push({ ledger: vault.ledger + 9, nullifier: payment.nullifier, asset, to: account(), amount: payment.amount, fee: 0n });
  (history.spent as Set<bigint>).add(payment.nullifier);
  const view = payee.replay(history);
  assert.deepEqual([view.notes, view.incoming], [[], []]);
  assert.deepEqual(view.activity.map(r => [r.label, r.status]), [["Received", "taken back"]]);
  // Cashed out to the payee's own account instead: final.
  history.withdrawals[0] = { ...history.withdrawals[0]!, to };
  assert.deepEqual(payee.replay(history).activity.map(r => [r.label, r.status]), [["Cashed out", undefined], ["Received", "final"]]);
});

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
  assert.deepEqual(openKeys(to, b).replay(sent).incoming, [{ ...payment, index: 2 }]);
  assert.deepEqual(openKeys(from, a).recover(sent), [{ ...change, index: 3 }]);
  rows.push(["Withdrawal", start + 3, toWord(payment.nullifier), asset, to, 7n, 0n]);
  rows.push(["Withdrawal", start + 4, toWord(change.nullifier), asset, from, 3n, 0n]);
  const final = await read();
  const outgoing = openKeys(from, a).replay(final);
  assert.deepEqual(await payer.replayAsync(final), outgoing);
  assert.deepEqual(await payee.replayAsync(final), payee.replay(final));
  assert.equal(outgoing.notes.length, 0);
  assert.deepEqual(outgoing.activity.map(r => [r.label, r.amount]),
    [["Cashed out", 3n], ["Sent", 7n], ["Shielded", 6n], ["Shielded", 4n]]);
  assert.equal(outgoing.activity[1]!.inputs, 2);
  // Cashed out whole to the payee's own account: final.
  assert.deepEqual(openKeys(to, b).replay(final).activity.map(r => [r.label, r.status]), [["Cashed out", undefined], ["Received", "final"]]);
  assert.equal(openKeys(to, newBackup(to)).replay(final).activity.length, 0);
  rows.push(rows[4]!);
  await assert.rejects(read(), /history/);
});

test("history is paginated and fails closed on a gap or a wrong root", async () => {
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
  // The older page is the same whatever landed after the first one.
  assert.deepEqual(await readHistory(async c => page(c, c[31] ? 10 : 9, c[31] ? toWord(1n) : root)), h);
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

test("unlocked history rechecks the tip, appends withdrawals and never publishes a failed refresh", async () => {
  const read = historyReader(), from = account(), tree = new NoteTree();
  const rows: unknown[][] = [];
  let calls = 0;
  const page = async (cursor: Uint8Array) => {
    calls++;
    const end = cursor[31] || rows.length, start = Math.max(0, end - 8);
    return [rows.length, toWord(tree.root()), rows.slice(start, end).reverse(), toWord(BigInt(start))];
  };
  const deposit = () => {
    const n = makeNote(3n, asset);
    const index = tree.insert(n.commitment);
    rows.push(["Deposit", vault.ledger + rows.length, index, toWord(tree.root()), toWord(n.commitment), from, asset, 3n]);
    return n;
  };
  assert.equal((await read(page)).tree.size, 0);
  const note = deposit();
  for (let i = 1; i < 24; i++) deposit();
  const initial = await read(page);
  calls = 0;
  assert.equal(await read(page), initial);
  assert.equal(calls, 1);
  calls = 0;
  assert.notEqual(await historyReader()(page), initial);
  assert.equal(calls, 3);

  const row = ["Withdrawal", vault.ledger + rows.length, toWord(note.nullifier), asset, from, 3n, 0n];
  rows.push(row);
  calls = 0;
  const after = await read(page);
  assert.equal(calls, 2);
  assert.equal(after.tree.root(), initial.tree.root());
  assert.ok(after.spent.has(note.nullifier));
  assert.ok(!initial.spent.has(note.nullifier));
  rows.pop();
  await assert.rejects(read(page), /history/);
  rows.push([...row.slice(0, 5), 4n, 0n]);
  await assert.rejects(read(page), /history/);
  rows.pop();
  rows.push(row);
  await assert.rejects(read(async c => (await page(c)).slice(0, 3).concat([toWord(2n)])), /history/);
  assert.equal(await read(page), after);

  deposit();
  rows.push(row);
  await assert.rejects(read(page), /history/);
  rows.pop();
  assert.equal(after.tree.size, 24);
  await assert.rejects(read(async c => {
    if (c[31]) throw Error("Missing archive page");
    return page(c);
  }), /Missing archive/);
  for (let i = 0; i < 7; i++) deposit();
  const updated = await read(page);
  assert.deepEqual(updated, await readHistory(page));
  assert.equal(updated.tree.size, 32);
});

/** A vault in use: `busy()` runs after every page it serves. */
function busyVault() {
  const from = account(), tree = new NoteTree();
  const rows: unknown[][] = [], roots: bigint[] = [tree.root()], notes: ReturnType<typeof makeNote>[] = [];
  const server = {
    rows, roots, notes, calls: 0, busy: () => {},
    deposit() {
      const n = makeNote(3n, asset), index = tree.insert(n.commitment);
      notes.push(n);
      rows.push(["Deposit", vault.ledger + rows.length, index, toWord(tree.root()), toWord(n.commitment), from, asset, 3n]);
      roots.push(tree.root());
    },
    cashOut() {
      rows.push(["Withdrawal", vault.ledger + rows.length, toWord(notes.shift()!.nullifier), asset, from, 3n, 0n]);
      roots.push(tree.root());
    },
    // The journal as it was with `count` entries, or as it is.
    page: async (cursor: Uint8Array, count = rows.length) => {
      const end = cursor[31] || count, start = Math.max(0, end - 8);
      return [count, toWord(roots[count]!), rows.slice(start, end).reverse(), toWord(BigInt(start))];
    },
    live: async (cursor: Uint8Array) => {
      server.calls++;
      const answer = await server.page(cursor);
      server.busy();
      return answer;
    },
  };
  return server;
}

test("a read finishes as of its first page while others pay and cash out", async () => {
  const v = busyVault(), read = historyReader();
  for (let i = 0; i < 40; i++) v.deposit();
  v.busy = () => { v.deposit(); v.cashOut(); };
  const at = async (count: number) => readHistory(c => v.page(c, count));
  const first = await read(v.live);
  assert.equal(v.calls, 5);
  assert.deepEqual(first, await at(40));
  // The next refresh adds what came in since, itself while more comes in.
  assert.equal(v.rows.length, 50);
  const second = await read(v.live);
  assert.deepEqual(second, await at(50));
  assert.ok(v.rows.length > 50);
  v.busy = () => {};
  assert.deepEqual(await read(v.live), await at(v.rows.length));
});

test("overlapping refreshes of a vault in use all finish, and none goes back in time", async () => {
  const v = busyVault(), read = historyReader();
  for (let i = 0; i < 20; i++) v.deposit();
  await read(v.live);
  v.busy = () => v.deposit();
  const seen = await Promise.all(Array.from({ length: 6 }, () => read(v.live)));
  v.busy = () => {};
  const last = await read(v.live);
  for (const h of seen) {
    assert.ok(h.tree.size >= 20 && h.tree.size <= last.tree.size);
    assert.deepEqual(h, await readHistory(c => v.page(c, h.tree.size)));
  }
  assert.deepEqual(last, await readHistory(v.page));
});

test("a node behind the last read is a retry, not a vault to doubt", async () => {
  const v = busyVault(), read = historyReader();
  for (let i = 0; i < 12; i++) v.deposit();
  const good = await read(v.live);
  await assert.rejects(read(c => v.page(c, 11)), HistoryChanged);
  assert.equal(await read(v.live), good);
});

test("lock cancels both the paged scan and private replay without publishing the result", async () => {
  const address = account(), keys = openKeys(address, newBackup(address));
  const read = historyReader(), lock = new AbortController();
  const page = async () => [0, toWord(new NoteTree().root()), [], toWord(0n)];
  await assert.rejects(read(async () => {
    lock.abort();
    return page();
  }, lock.signal), /disconnected/);
  const good = await read(page);
  await assert.rejects(keys.replayAsync(good, lock.signal), /disconnected/);
  await assert.rejects(read(async () => { throw Error("Should never fetch"); }, lock.signal), /disconnected/);
  assert.equal(await read(page), good);
});

test("unsigned reads retry transport failures only, stop at three and respect disconnect", async () => {
  const waits: number[] = [];
  const wait = async (ms: number) => { waits.push(ms); };
  let attempts = 0;
  const result = await rpcRead(async () => {
    if (++attempts < 3) throw TypeError("Cannot convert undefined or null to object");
    return { error: "Contract rejected the operation" };
  }, undefined, wait);
  assert.deepEqual(result, { error: "Contract rejected the operation" });
  assert.deepEqual(waits, [750, 1500]);
  attempts = 0;
  await assert.rejects(rpcRead(async () => {
    attempts++;
    throw TypeError("empty");
  }, undefined, wait), /empty/);
  assert.equal(attempts, 3);
  attempts = 0;
  await assert.rejects(rpcRead(async () => {
    attempts++;
    throw Error("Wrong network");
  }, undefined, wait), /Wrong network/);
  assert.equal(attempts, 1);
  const controller = new AbortController();
  attempts = 0;
  await assert.rejects(rpcRead(async () => {
    attempts++;
    throw Error("Preflight queue is full");
  }, controller.signal, async () => controller.abort()), /disconnected/);
  assert.equal(attempts, 1);
});

for (const previous of [LEGACY_VAULT, PREVIOUS_VAULT, DECEMBER_VAULT]) test(`a backup for the earlier vault ${previous.contract.slice(0, 6)} recovers its own journal and is restricted to cash out`, async () => {
  const address = account();
  // Reconstruct the previous encoding independently of the new backup writer.
  const body = "gst-key1." + Buffer.alloc(32, 42).toString("base64url");
  const context = "gloam/stellar/testnet/v1/" + previous.contract + "/";
  const sum = createHash("sha256").update(context + address + "/" + body).digest("hex").slice(0, 12);
  const old = openKeys(address, body + "." + sum);
  assert.equal(old.legacy, true);
  assert.equal(old.vault, previous);
  assert.throws(() => openKeys(account(), body + "." + sum));
  assert.throws(() => recipient(old.tag));
  assert.equal(openKeys(address, newBackup(address)).legacy, false);
  const note = old.deposit(asset, 42n, 0);
  const tree = new NoteTree();
  tree.insert(note.commitment);
  const read = historyReader(previous);
  const row = ["Deposit", previous.ledger, 0, toWord(tree.root()), toWord(note.commitment), address, asset, 42n];
  const history = await read(async () => [1, toWord(tree.root()), [row], new Uint8Array(32)]);
  assert.equal(history.vault, previous.contract);
  assert.equal(old.recover(history)[0]?.commitment, note.commitment);
  assert.throws(() => old.recover({ ...history, vault: vault.contract }));
  const forbidden = () => { throw Error("Unexpected proof or signature"); };
  for (const intent of [
    { kind: "shield", amount: 1n, symbol: "XLM" },
    { kind: "send", amount: 1n, symbol: "XLM", inputs: 1, tag: old.tag },
  ] as const) {
    await assert.rejects(execute({ keys: old, intent, signal: new AbortController().signal,
      prove: forbidden, progress: forbidden, pending: forbidden }, forbidden), /withdrawal only/);
  }
});

test("the vaults are distinct, the current one first, and a new backup opens the current one", () => {
  assert.equal(VAULTS[0], vault);
  assert.equal(new Set(VAULTS.map(v => v.contract)).size, VAULTS.length);
  const address = account();
  const keys = openKeys(address, newBackup(address));
  assert.equal(keys.vault, vault);
  assert.equal(keys.legacy, false);
});

test("Stellar confirmation sees an early receipt without resubmitting or shortening recovery", async () => {
  for (const ready of [2, 0]) {
    let sends = 0, reads = 0, elapsed = 0;
    const confirmation = confirmOnce("local", "transfer", new AbortController().signal,
      async () => { sends++; return { hash: "local", status: "PENDING" }; },
      async hash => ({ txHash: hash, status: ++reads === ready ? "SUCCESS" : "NOT_FOUND" }),
      async ms => { elapsed += ms; });
    if (ready) assert.equal(await confirmation, "local");
    else await assert.rejects(confirmation, /Outcome unknown/);
    assert.equal(sends, 1);
    assert.equal(elapsed, ready ? 500 : 90_000);
  }
});
