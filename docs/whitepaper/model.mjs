/**
 * The small models behind the whitepaper's propositions (gloam.trade/whitepaper).
 *
 *   node docs/whitepaper/model.mjs
 *
 * Each one walks every state of a tiny version of the system and stops at the
 * first state that breaks a claim. They check the reasoning in the paper, not the
 * contracts: those have their own tests in contracts/test. No packages needed.
 */
import assert from "node:assert/strict";

const line = (label, value) => console.log(`${label.padEnd(66)} ${value}`);
const count = (n) => n.toLocaleString("en-US");

/* ---------- 1. The pool: notes, spends and what an observer can say ---------- */

/** An event as the chain shows it: a transfer names no asset and no amount. */
const shown = (e) => (e.kind === "transfer" ? "T" : `${e.kind === "shield" ? "S" : "U"}${e.asset}${e.amount}`);

/**
 * Every hidden history of up to `depth` moves. A note is { asset, amount, origin },
 * where origin is the index of the public entry its money came in with. A transfer
 * spends one note and makes two of the same asset; a cash out spends a whole note.
 */
function explore({ assets, max, depth, visit, moves = null }) {
  const walk = (notes, pool, trace, outs) => {
    visit({ notes, pool, trace, outs });
    if (trace.length === depth) return;
    const want = moves ? moves[trace.length] : null;
    if (!want || want.kind === "shield") {
      for (const asset of assets) {
        for (let amount = 1; amount <= max; amount++) {
          if (want && (want.asset !== asset || want.amount !== amount)) continue;
          walk(
            [...notes, { asset, amount, origin: trace.length }],
            { ...pool, [asset]: (pool[asset] ?? 0) + amount },
            [...trace, { kind: "shield", asset, amount }],
            outs,
          );
        }
      }
    }
    notes.forEach((n, i) => {
      if (n.amount === 0) return;
      const rest = notes.filter((_, j) => j !== i);
      if (!want || want.kind === "transfer") {
        for (let pay = 1; pay <= n.amount; pay++) {
          walk([...rest, { ...n, amount: pay }, { ...n, amount: n.amount - pay }], pool, [...trace, { kind: "transfer" }], outs);
        }
      }
      if (!want || (want.kind === "unshield" && want.asset === n.asset && want.amount === n.amount)) {
        walk(
          rest,
          { ...pool, [n.asset]: pool[n.asset] - n.amount },
          [...trace, { kind: "unshield", asset: n.asset, amount: n.amount }],
          [...outs, { at: trace.length, origin: n.origin }],
        );
      }
    });
  };
  walk([], {}, [], []);
}

/** The simple candidate set of the paper: earlier entries of the same asset, at least as large. */
const candidates = (trace, at) =>
  trace.flatMap((e, i) => (i < at && e.kind === "shield" && e.asset === trace[at].asset && e.amount >= trace[at].amount ? [i] : []));

function pool({ assets, max, depth }) {
  let histories = 0;
  const byTrace = new Map();
  explore({
    assets,
    max,
    depth,
    visit: ({ notes, pool: held, trace, outs }) => {
      histories++;
      // Per asset, the pool holds exactly what its unspent notes add up to.
      for (const a of assets) assert.equal(held[a] ?? 0, notes.reduce((s, n) => s + (n.asset === a ? n.amount : 0), 0));
      if (outs.length === 0) return;
      const key = trace.map(shown).join(" ");
      let t = byTrace.get(key);
      if (!t) {
        t = { trace, exact: outs.map((o) => ({ at: o.at, from: new Set() })) };
        byTrace.set(key, t);
      }
      outs.forEach((o, i) => t.exact[i].from.add(o.origin));
    },
  });
  let cashOuts = 0;
  let equal = 0;
  let simple = 0;
  let exact = 0;
  for (const { trace, exact: sets } of byTrace.values()) {
    for (const { at, from } of sets) {
      const c = candidates(trace, at);
      // The true origin is always in the simple candidate set.
      for (const o of from) assert.ok(c.includes(o), `${trace.map(shown).join(" ")}: ${o}`);
      cashOuts++;
      simple += c.length;
      exact += from.size;
      if (from.size === c.length) equal++;
    }
  }
  return { histories, traces: byTrace.size, cashOuts, equal, simple: simple / cashOuts, exact: exact / cashOuts };
}

/** For one public trace: the entries its last cash out can have come from. */
function origins(moves) {
  const from = new Set();
  explore({
    assets: ["d"],
    max: Math.max(...moves.map((m) => m.amount ?? 0)),
    depth: moves.length,
    moves,
    visit: ({ trace, outs }) => {
      if (trace.length === moves.length) from.add(outs.at(-1).origin);
    },
  });
  return [...from].sort((a, b) => a - b).map((i) => moves[i].amount);
}
const S = (amount) => ({ kind: "shield", asset: "d", amount });
const U = (amount) => ({ kind: "unshield", asset: "d", amount });
const T = { kind: "transfer" };

console.log("1. The pool");
for (const run of [
  { assets: ["d", "s"], max: 2, depth: 5 },
  { assets: ["d"], max: 3, depth: 6 },
]) {
  const r = pool(run);
  line(`   ${run.assets.length} asset(s), amounts to ${run.max}, ${run.depth} moves: histories checked`, count(r.histories));
  line("     public traces with a cash out / cash outs in them", `${count(r.traces)} / ${count(r.cashOuts)}`);
  line("     mean origins by the simple rule / still possible", `${r.simple.toFixed(2)} / ${r.exact.toFixed(2)}`);
  line("     cash outs where the two agree", `${((100 * r.equal) / r.cashOuts).toFixed(0)}%`);
}
console.log("   What one cash out can have come from (one unit is $50)");
for (const [name, moves, want] of [
  ["in $250, $400, $1000; out $250", [S(5), S(8), S(20), U(5)], [5]],
  ["in $250, $400, $1000; one private payment; out $250", [S(5), S(8), S(20), T, U(5)], [5, 8, 20]],
  ["in $250, $400, $1000; one private payment; out $1000", [S(5), S(8), S(20), T, U(20)], [20]],
  ["in $500, $500, $500; out $500", [S(10), S(10), S(10), U(10)], [10, 10, 10]],
]) {
  const got = origins(moves);
  assert.deepEqual(got, want);
  line(`     ${name}`, `${got.length} of 3 (${got.map((n) => `$${n * 50}`).join(", ")})`);
}

/* ---------- 2. Shares, and balances that move by themselves ---------- */

/** Two holders of one lending vault: `assets` back the shares, and every payout rounds down. */
function shares() {
  let runs = 0;
  let stranded = 0;
  let short = 0;
  const steps = [-100, 0, 37, 250]; // basis points a period
  for (const a of [1, 3, 999, 100_000]) {
    for (const b of [1, 7, 25_000]) {
      for (const s1 of steps) {
        for (const s2 of steps) {
          for (const s3 of steps) {
            runs++;
            const start = a + b;
            let assets = start;
            for (const s of [s1, s2, s3]) assets += Math.trunc((assets * s) / 10_000);
            // A note of shares never changes, and paying every note out never needs more than the vault holds.
            let left = assets;
            let supply = start;
            for (const n of [a, b]) {
              const out = Math.floor((n * left) / supply);
              left -= out;
              supply -= n;
              assert.ok(left >= 0);
            }
            assert.equal(left, 0);
            // The same notes in units of a token whose balances move by themselves:
            // the notes still add up to `start`, and the pool holds something else.
            if (assets > start) stranded++;
            if (assets < start) short++;
          }
        }
      }
    }
  }
  return { runs, stranded, short };
}
console.log("2. Holding a share");
const y = shares();
line("   price paths checked, every note of shares paid in full", count(y.runs));
line("   same paths, token with moving balances: gain no note can claim", count(y.stranded));
line("   same paths, token with moving balances: last holder left short", count(y.short));

/* ---------- 3. Out in one step, with someone copying the call ---------- */

/**
 * One note of shares, cashed out to SHOP. The proof names one address: the
 * one-use address derived from the note and SHOP. Anyone may send any call, in
 * any order, while the lending vault may or may not have cash to pay.
 */
function door(depth) {
  let orders = 0;
  const calls = [
    { kind: "first", to: "SHOP" },
    { kind: "first", to: "THIEF" },
    { kind: "all", to: "SHOP" },
    { kind: "all", to: "THIEF" },
    { kind: "cash" },
    { kind: "dry" },
  ];
  const act = (s, c) => {
    if (c.kind === "cash") return { ...s, cash: true };
    if (c.kind === "dry") return { ...s, cash: false };
    let n = s;
    if (n.spent) {
      if (c.kind === "first") return s; // the nullifier is spent
    } else {
      if (c.to !== "SHOP") return s; // the proof was made for another address
      n = { ...n, spent: true, pool: 0, waiting: { ...n.waiting, SHOP: 1 } };
      if (c.kind === "first") return n;
    }
    if (n.waiting[c.to] === 0 || !n.cash) return s; // nothing there, or no cash: the whole call is undone
    return { ...n, waiting: { ...n.waiting, [c.to]: 0 }, paid: { ...n.paid, [c.to]: n.paid[c.to] + 1 } };
  };
  const walk = (s, d) => {
    orders++;
    // One share, in one place, and never the thief's.
    assert.equal(s.pool + s.waiting.SHOP + s.waiting.THIEF + s.paid.SHOP + s.paid.THIEF, 1);
    assert.equal(s.waiting.THIEF + s.paid.THIEF, 0);
    // From every state, once there is cash, the owner's own call finishes it.
    assert.equal(act({ ...s, cash: true }, { kind: "all", to: "SHOP" }).paid.SHOP, 1);
    if (d < depth) for (const c of calls) walk(act(s, c), d + 1);
  };
  walk({ pool: 1, spent: false, cash: true, waiting: { SHOP: 0, THIEF: 0 }, paid: { SHOP: 0, THIEF: 0 } }, 0);
  return orders;
}
console.log("3. Out in one step");
line("   orders of calls checked, the money always the shop's", count(door(7)));
console.log("Every claim held.");
