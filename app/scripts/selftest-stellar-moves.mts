/**
 * Self-test: what the Stellar screens lean on. No request leaves the process, no proof is made.
 *
 *  - moves: any amount up to the balance goes out whatever pieces it is in, the joins and splits
 *    before it pay nobody, and nothing is paid when the balance is short, slow to show or being
 *    spent on another device.
 *  - days: a ledger's day comes from two ledgers everyone shares.
 *  - deposits: the server reads who a signed deposit is from, and refuses anything else.
 *  - opening from a wallet: a new account signs twice, and a wallet that signs differently is refused.
 *  - the switch: the app lists Stellar on mainnet once pinned, and testnet only with both switches.
 *  - backup codes: malformed ones are left out, and the vault's tabs name what Stellar lacks.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-stellar-moves.mts
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { Account, Address, Keypair, Networks, Operation, TransactionBuilder, xdr } from "@stellar/stellar-sdk/base";

for (const k of Object.keys(process.env)) if (/STELLAR/.test(k)) delete process.env[k];
globalThis.fetch = async (u) => { throw new Error("a request left the process: " + String(u)); };

const { makeMove, movesBefore } = await import("../src/lib/stellarPrivate/moves");
const { ledgerAt, dayText } = await import("../src/lib/stellarPrivate/ledgerTime");
const { makeNote } = await import("../src/lib/stellarPrivate/note");
const { selectNotes } = await import("../src/lib/stellarPrivate/selection");
const { depositFrom } = await import("../src/lib/stellarPrivate/rpcPolicy");
const { seedSignedTwice } = await import("../src/lib/stellarPrivate/account");
const { MAIN_VAULT, TEST_VAULT, LEGACY_VAULT } = await import("../src/lib/stellarPrivate/deployment");
const { parseOwnerCodes } = await import("../src/lib/ownerCodes");
const { STELLAR_VAULT_ACTIONS, missingOnStellar } = await import("../src/lib/stellarPrivate/vaultActions");
type Note = import("../src/lib/stellarPrivate/note").Note;
type Intent = import("../src/lib/stellarPrivate/flow").Intent;
type Move = import("../src/lib/stellarPrivate/moves").Move;

let pass = 0;
const step = async (name: string, f: () => unknown) => { await f(); pass++; console.log("ok", name); };
const asset = TEST_VAULT.assets.USDC!, other = TEST_VAULT.contract;
const notes = (...amounts: bigint[]) => amounts.map((v) => makeNote(v, asset));
const total = (own: readonly Note[]) => own.reduce((sum, n) => sum + n.amount, 0n);

/** A vault that does what the real one does to one account's notes. `late`: reads that still show the old ones. */
function account(own: Note[], opts: { late?: number; meddle?: (own: Note[]) => Note[] } = {}) {
  const ran: Intent[] = [];
  let shown = own, stale = 0;
  return {
    ran,
    left: () => own,
    engine: {
      symbol: "USDC" as const,
      asset,
      wait: async () => {},
      read: async () => {
        if (stale > 0) { stale--; return shown; }
        return own;
      },
      run: async (i: Intent) => {
        ran.push(i);
        shown = own;
        stale = opts.late ?? 0;
        if (i.kind === "cash") {
          const n = own.find((x) => x.commitment === i.commitment);
          assert.ok(n && n.amount === i.amount, "a cash out takes a whole note");
          own = own.filter((x) => x !== n);
          return "hash";
        }
        if (i.kind === "payroll") {
          const n = own.filter((x) => x.amount >= i.amount).sort((a, b) => (a.amount < b.amount ? -1 : 1))[0];
          assert.ok(n, "a payroll spends one note");
          own = [...own.filter((x) => x !== n), ...(n.amount > i.amount ? [makeNote(n.amount - i.amount, asset)] : [])];
          return "hash";
        }
        assert.ok(i.kind === "send" || i.kind === "arrange");
        // As lib/stellarPrivate/flow does: it picks the notes, and refuses another count than it was told.
        const used = selectNotes(own, asset, i.amount);
        assert.equal(used.length, i.inputs, "as many notes as the move said");
        const change = total(used) - i.amount;
        own = own.filter((n) => !used.includes(n));
        if (i.kind === "arrange") own = [...own, makeNote(i.amount, asset)];
        if (change > 0n) own = [...own, makeNote(change, asset)];
        if (opts.meddle) own = opts.meddle(own);
        return "hash";
      },
    },
  };
}
const pay = (amount: bigint): Move => ({ kind: "pay", amount, tag: "tag" });
const payroll = (amount: bigint): Move => ({ kind: "payroll", amount, people: [{ tag: "tag", amount }] });
const cash = (amount: bigint): Move => ({ kind: "cash", amount, to: "G", feeBps: 50 });

await step("how many moves come first", () => {
  assert.equal(movesBefore(notes(10n), asset, 4n, "pay"), 0);
  assert.equal(movesBefore(notes(3n, 3n), asset, 6n, "pay"), 0);
  assert.equal(movesBefore(notes(3n, 3n, 3n), asset, 9n, "pay"), 1);
  assert.equal(movesBefore(notes(1n, 1n, 1n, 1n, 1n), asset, 5n, "pay"), 3);
  assert.equal(movesBefore(notes(10n), asset, 10n, "cash"), 0);
  assert.equal(movesBefore(notes(10n), asset, 4n, "cash"), 1);
  assert.equal(movesBefore(notes(3n, 3n, 3n), asset, 9n, "cash"), 2);
  assert.deepEqual([[10n], [3n, 3n], [3n, 3n, 3n], [6n, 1n]].map((set) => movesBefore(notes(...set), asset, 6n, "payroll")), [0, 1, 1, 0]);
  assert.equal(movesBefore(notes(3n), asset, 4n, "pay"), null);
  assert.equal(movesBefore(notes(3n), asset, 0n, "pay"), null);
  assert.equal(movesBefore([makeNote(9n, other)], asset, 4n, "pay"), null, "another asset never counts");
});

await step("every amount goes out once, in as many moves as said", async () => {
  const sets = [[10n], [6n, 4n], [5n, 3n, 2n], [4n, 3n, 2n, 1n], [2n, 2n, 2n, 2n, 2n], [7n, 1n, 1n, 1n]];
  for (const set of sets) for (let amount = 1n; amount <= 10n; amount++) for (const move of [pay(amount), cash(amount), payroll(amount)]) {
    const own = notes(...set), acc = account(own, { late: 2 });
    const before = movesBefore(own, asset, amount, move.kind)!;
    const seen: number[] = [];
    assert.equal(await makeMove(acc.engine, move, (n) => seen.push(n)), "hash");
    const last = acc.ran.at(-1)!;
    assert.equal(last.kind, move.kind === "pay" ? "send" : move.kind);
    assert.equal(last.amount, amount);
    assert.ok(acc.ran.slice(0, -1).every((i) => i.kind === "arrange"), "only the last move pays anyone");
    assert.ok(acc.ran.length - 1 <= before, `${set} ${move.kind} ${amount}: ${acc.ran.length - 1} moves first, said ${before}`);
    assert.deepEqual(seen, seen.map((_, i) => i));
    assert.equal(total(acc.left()), 10n - amount, "the rest stays in the balance");
  }
});

await step("nothing is paid when the balance can't carry it", async () => {
  const paid = (acc: ReturnType<typeof account>) => acc.ran.some((i) => i.kind !== "arrange");
  const short = account(notes(3n, 3n));
  await assert.rejects(makeMove(short.engine, pay(7n)), /more than your private balance/);
  assert.equal(short.ran.length, 0);
  const slow = account(notes(3n, 3n, 3n), { late: 99 });
  await assert.rejects(makeMove(slow.engine, pay(9n)), /nobody was paid/);
  assert.ok(!paid(slow));
  const drained = account(notes(3n, 3n, 3n), { meddle: () => notes(1n) });
  await assert.rejects(makeMove(drained.engine, pay(9n)), /Your balance changed/);
  assert.ok(!paid(drained));
  const busy = account(notes(3n, 3n, 3n), { meddle: () => notes(3n, 3n, 3n) });
  await assert.rejects(makeMove(busy.engine, pay(9n)), /another device/);
  assert.ok(!paid(busy));
});

await step("a ledger's day", () => {
  const first = [100, 1_000_000] as const, latest = [200, 1_500_000] as const;
  assert.equal(ledgerAt(150, first, latest), 1_250_000);
  assert.equal(ledgerAt(999, first, latest), 1_500_000, "a ledger newer than the latest read is now");
  assert.equal(ledgerAt(99, first, latest), null);
  assert.equal(ledgerAt(150, latest, first), null);
  const now = new Date(2026, 11, 23, 9).getTime(), at = (m: number, d: number, y = 2026) => new Date(y, m, d, 23, 59).getTime();
  assert.equal(dayText(now, now), "Today");
  assert.equal(dayText(at(11, 22), now), "Yesterday");
  assert.equal(dayText(at(11, 12), now), "12 Dec");
  assert.equal(dayText(at(11, 12, 2025), now), "12 Dec 2025");
});

await step("who a signed deposit is from", () => {
  const key = Keypair.random();
  const build = (contract: string, fn: string, sign = true) => {
    const tx = new TransactionBuilder(new Account(key.publicKey(), "1"), { networkPassphrase: Networks.TESTNET, fee: "100" })
      .addOperation(Operation.invokeContractFunction({ contract, function: fn, args: [new Address(key.publicKey()).toScVal(), xdr.ScVal.scvU32(1)] }))
      .setTimeout(60).build();
    if (sign) tx.sign(key);
    return tx.toXDR();
  };
  assert.equal(depositFrom(build(TEST_VAULT.contract, "shield"), TEST_VAULT), key.publicKey());
  assert.equal(depositFrom(build(TEST_VAULT.contract, "shield", false), TEST_VAULT), null);
  assert.equal(depositFrom(build(TEST_VAULT.contract, "unshield"), TEST_VAULT), null);
  assert.equal(depositFrom(build(LEGACY_VAULT.contract, "shield"), TEST_VAULT), null);
  for (const bad of [null, 1, "", "AAAA", "x".repeat(1 << 20)]) assert.equal(depositFrom(bad, TEST_VAULT), null);
});

await step("opening from a wallet that hands back 64 bytes", async () => {
  const same = async (m: string) => { assert.match(m, /Gloam/); return new Uint8Array(64).fill(7); };
  let asked = 0, second = 0;
  const known = await seedSignedTwice(async (m) => { asked++; return same(m); }, 0, async () => false);
  assert.equal(asked, 1, "an account already used is opened with one signature");
  const fresh = await seedSignedTwice(async (m) => { asked++; return same(m); }, 0, async () => true, () => { second++; });
  assert.deepEqual([asked, second], [3, 1]);
  assert.deepEqual(known, fresh);
  let n = 1;
  await assert.rejects(seedSignedTwice(async () => new Uint8Array(64).fill(n++), 0, async () => true), /signs differently/);
});

await step("the app lists Stellar only behind its switches", () => {
  const app = (extra: Record<string, string>) =>
    execFileSync(process.execPath, [...process.execArgv, "-e", 'import("./src/lib/stellarPrivate/deployment.ts").then((d)=>{const m=d.default??d;process.stdout.write(m.STELLAR_APP+"/"+m.STELLAR_NAME)})'], {
      env: { ...process.env, ...extra }, encoding: "utf8", input: "",
    });
  assert.equal(app({}), "null/Stellar");
  assert.equal(app({ NEXT_PUBLIC_STELLAR_TESTNET: "1" }), "null/Stellar", "the test page alone doesn't list it");
  assert.equal(app({ NEXT_PUBLIC_STELLAR_APP_TESTNET: "1" }), "null/Stellar");
  assert.equal(app({ NEXT_PUBLIC_STELLAR_TESTNET: "1", NEXT_PUBLIC_STELLAR_APP_TESTNET: "1" }), "testnet/Stellar testnet");
  assert.equal(app({ NEXT_PUBLIC_STELLAR_ENABLED: "1" }), (MAIN_VAULT ? "mainnet" : "null") + "/Stellar", "mainnet waits for its vault");
});

await step("backup codes and the vault's tabs", () => {
  const owner = "0x" + "ab".repeat(20);
  const secret = Object.values(parseOwnerCodes({ [owner]: "cd".repeat(16), [owner.toUpperCase()]: "cd".repeat(16) }));
  const longer = Object.values(parseOwnerCodes({ [owner]: "cd".repeat(32) }));
  assert.equal(secret.length + longer.length, 1, "one length is a code, whole");
  for (const bad of [null, [], "x", { [owner]: "zz" }, { nope: "cd".repeat(32) }]) assert.deepEqual(parseOwnerCodes(bad), {});
  assert.deepEqual(STELLAR_VAULT_ACTIONS.map((x) => x.id).sort(), ["cashout", "pay", "receive", "shield"]);
  assert.deepEqual(["swap", "topups", "trade", "send", "shield", null].map(missingOnStellar), ["Swap", "Agent top-ups", "Trade", "Public send", null, null]);
});
console.log(pass + " passed");
