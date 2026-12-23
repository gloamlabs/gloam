/**
 * Self-test: paying from more than one balance (lib/multiNotePay).
 *
 * Duke's report, 13 Dec 2026: his Robinhood Chain balance was several USDG
 * notes (497.37, 104.23, 14.27, 2.90). A private payment spends one note, so
 * $300 had to go by hand as 200 and 100. Pay now sends it as several private
 * payments, one per note.
 *
 * The planner, over the app's own balances:
 *  - the fewest notes, largest first; the last one leaves the change
 *  - one note that covers it is one payment (the smallest that does)
 *  - an exact fit leaves no change; not enough says by how much
 *  - other assets, other networks and busy balances are never used
 *  - 18-decimal amounts stay exact to the wei
 *
 * The run, against a fake chain and a stubbed relay:
 *  - every part goes once, each from its own balance, its change and code kept
 *    before it is sent, its heads-up posted after it lands
 *  - part 2 refused after part 1 landed: it says what was sent, and "Send the
 *    rest" sends part 2 from the same balance and never part 1 again
 *  - a reply lost after the part landed: looked up on chain, not sent again
 *  - a reply lost before anything moved: sent again from the same balance,
 *    and the chain still takes that balance once
 *  - a balance spent elsewhere: nothing sent in its place, the rest to pay
 *  - an unreadable chain: nothing sent while a part may be on its way
 *  - a slow confirmation, a revert: looked up, never guessed
 *  - from a partner's link: the code goes with the first part only, on every
 *    try of it, so the partner counts one payment (and one flat fee), not one
 *    per part, however the run goes
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-multi-note-pay.mts
 */
import assert from "node:assert/strict";
import "./browser-shim.mjs";
import { keccak256, toHex, type Address, type Hex } from "viem";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
globalThis.fetch = (async (url: string | URL) => {
  throw new Error(`selftest-multi-note-pay: no network calls allowed (${String(url)})`);
}) as typeof fetch;

const M = await import("../src/lib/multiNotePay");
const { RelaySubmitError } = await import("../src/lib/relay/client");
const { getNetwork } = await import("../src/lib/networks");
type LocalNote = import("../src/lib/shield").LocalNote;
type MultiPayRun = import("../src/lib/multiNotePay").MultiPayRun;
type MultiPayDeps = import("../src/lib/multiNotePay").MultiPayDeps;
type PreparedPart = import("../src/lib/multiNotePay").PreparedPart;

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const POOL = "0x39e28cde55cab798874746ac52cb4b5cc99a0194" as Address;
const NET = { ...getNetwork("robinhood-mainnet"), pool: POOL };
const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168" as Address;
const ETH = "0x0000000000000000000000000000000000000000" as Address;
const OWNER = "0x1111111111111111111111111111111111111111" as Address;
// a whole Gloam address (a P-256 key), as the payee's Receive page gives it
const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const TAG = `gloamr1.${Buffer.from(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey))).toString("base64url")}`;
const usd = (s: string) => {
  const [w, f = ""] = s.split(".");
  return BigInt(w!) * 1_000_000n + BigInt((f + "000000").slice(0, 6));
};

let seq = 0;
function note(id: string, amountWei: bigint | string, extra: Partial<LocalNote> = {}): LocalNote {
  seq++;
  return {
    id,
    chainId: NET.chainId,
    pool: POOL,
    asset: USDG,
    amountWei: amountWei.toString(),
    commitment: keccak256(toHex(`c:${id}`)),
    secret: keccak256(toHex(`s:${id}`)),
    nullifier: keccak256(toHex(`n:${id}`)),
    bound: true,
    scheme: "poseidon",
    from: OWNER,
    createdAt: seq,
    status: "open",
    source: "local",
    leafIndex: seq,
    ...extra,
  } as LocalNote;
}

const dukes = () => [note("a", usd("104.23")), note("b", usd("497.37")), note("c", usd("14.27")), note("d", usd("2.90"))];

// ---------------------------------------------------------------- planning

await test("the fewest balances, largest first, the last leaving the change", () => {
  const p = M.planPayment(dukes(), NET, USDG, usd("550"));
  assert.equal(p.kind, "multi");
  assert.deepEqual(
    p.parts.map((x) => [x.noteId, x.amount, x.change]),
    [
      ["b", usd("497.37"), 0n],
      ["a", usd("52.63"), usd("51.60")],
    ]
  );
  const three = M.planPayment(dukes(), NET, USDG, usd("615"));
  assert.equal(three.kind, "multi");
  assert.deepEqual(three.parts.map((x) => [x.noteId, x.amount, x.change]).at(-1), ["c", usd("13.40"), usd("0.87")], "three when two fall short");
  const all = M.planPayment(dukes(), NET, USDG, usd("617"));
  assert.deepEqual(all.parts.map((x) => x.noteId), ["b", "a", "c", "d"], "all four when it takes all four");
  assert.equal(all.parts[3]!.change, usd("1.77"), "2.90 pays 1.13, 1.77 stays");
});

await test("one balance that covers it is one payment, the smallest that does", () => {
  const p = M.planPayment(dukes(), NET, USDG, usd("300"));
  assert.equal(p.kind, "single");
  assert.equal(p.parts[0]!.noteId, "b");
  const small = M.planPayment(dukes(), NET, USDG, usd("100"));
  assert.equal(small.kind === "single" && small.parts[0]!.noteId, "a", "104.23 pays 100, 497.37 stays whole");
});

await test("an exact fit leaves no change; not enough says by how much", () => {
  const exact = M.planPayment(dukes(), NET, USDG, usd("601.60"));
  assert.equal(exact.kind, "multi");
  assert.ok(exact.parts.every((x) => x.change === 0n));
  const short = M.planPayment(dukes(), NET, USDG, usd("700"));
  assert.equal(short.kind, "short");
  assert.equal(short.kind === "short" && short.short, usd("81.23"));
  assert.equal(short.available, usd("618.77"));
});

await test("other assets, other networks and busy balances are never used", () => {
  const mixed = [
    ...dukes(),
    note("eth", 10n ** 21n, { asset: ETH }),
    note("other-chain", usd("1000"), { chainId: 8453 }),
    note("other-pool", usd("1000"), { pool: "0x89d3042390204f57b8b4f8949d3c2203e4002164" }),
    note("spent", usd("1000"), { status: "recovered" }),
    note("change-waiting", usd("1000"), { sweepPending: true }),
    note("unfunded", usd("1000"), { unfunded: true }),
    note("imp-claim", usd("1000")),
  ];
  const p = M.planPayment(mixed, NET, USDG, usd("550"));
  assert.equal(p.kind, "multi");
  assert.deepEqual(p.parts.map((x) => x.noteId), ["b", "a"], "only this vault's open USDG");
  assert.equal(p.available, usd("618.77"));
  assert.equal(M.planPayment(mixed, NET, USDG.toUpperCase().replace("0X", "0x"), usd("550")).kind, "multi", "the asset's case aside");
  const secured = M.planPayment([note("imp-claim", usd("1000"), { secured: true })], NET, USDG, usd("1"));
  assert.equal(secured.kind, "single", "a claim once secured is a balance like any other");
});

await test("18-decimal amounts stay exact to the wei", () => {
  const e = (s: string) => {
    const [w, f = ""] = s.split(".");
    return BigInt(w!) * 10n ** 18n + BigInt((f + "0".repeat(18)).slice(0, 18));
  };
  const notes = [note("x", e("1.000000000000000001"), { asset: ETH }), note("y", e("0.7"), { asset: ETH }), note("z", e("0.300000000000000007"), { asset: ETH })];
  const p = M.planPayment(notes, NET, ETH, e("1.9"));
  assert.equal(p.kind, "multi");
  assert.equal(p.parts.reduce((t, x) => t + x.amount, 0n), e("1.9"));
  assert.equal(p.parts[2]!.change, e("0.100000000000000008"));
});

// ---------------------------------------------------------------- a fake chain and relay

type Script = "ok" | "refuse" | "lost-after-landing" | "lost-before-sending" | "slow" | "revert";

function world(start: LocalNote[]) {
  const notes = new Map(start.map((n) => [n.id, { ...n }]));
  const chain = { spent: new Set<string>(), seen: new Set<string>(), readsFail: false, landedBy: new Map<string, number>() };
  const relay = { calls: [] as { nullifier: Hex; partnerCode?: string }[], script: [] as Script[], memos: 0 };
  const slow = new Set<string>();
  const reverted = new Set<string>();
  const saved: LocalNote[] = [];
  const links = new Map<string, unknown>();
  const linkLog: string[] = [];
  const updates: MultiPayRun[] = [];
  const settled: Hex[] = [];
  let attempt = 0;
  let hashes = 0;

  const prepare = async (a: Parameters<MultiPayDeps["prepare"]>[0]): Promise<PreparedPart> => {
    attempt++;
    const n = a.note;
    const change = BigInt(n.amountWei) - BigInt(a.part.amount);
    return {
      transfer: { proof: "0x01", root: "0x02", nullifier: n.nullifier!, commitments: [keccak256(toHex(`pay:${attempt}`)), keccak256(toHex(`chg:${attempt}`))] },
      paymentCommitment: keccak256(toHex(`pay:${attempt}`)),
      ticket: `gloam2t.part${a.part.index}of${a.run.parts.length}.${a.run.id}.${attempt}`,
      change: change > 0n ? note(`chg-${attempt}`, change, { sweptFrom: { id: n.id, nullifier: n.nullifier! }, commitment: keccak256(toHex(`chg:${attempt}`)) }) : null,
      link: { id: `lnk-${attempt}`, code: "x", kind: "address", chainId: n.chainId, pool: n.pool, asset: n.asset, symbol: "USDG", amountWei: a.part.amount, createdAt: 0, locked: false },
    };
  };

  const deps: MultiPayDeps = {
    owner: OWNER,
    noteById: (id) => {
      const n = notes.get(id);
      return n ? { ...n } : null;
    },
    pathFor: async () => ({ pathElements: [], pathIndices: [] }) as never,
    prepare: prepare as MultiPayDeps["prepare"],
    isSpent: async (nf) => {
      if (chain.readsFail) throw new Error("rpc down");
      return chain.spent.has(nf.toLowerCase());
    },
    commitmentSeen: async (c) => {
      if (chain.readsFail) throw new Error("rpc down");
      return chain.seen.has(c.toLowerCase());
    },
    relayTransfer: (async (a: { nullifier: Hex; commitments: readonly [Hex, Hex]; partnerCode?: string }) => {
      relay.calls.push({ nullifier: a.nullifier, partnerCode: a.partnerCode });
      const step = relay.script.shift() ?? "ok";
      if (step === "refuse") throw new RelaySubmitError("The relay is busy. Try again in a minute.", "rate_limited");
      if (step === "lost-before-sending") throw new RelaySubmitError("Could not reach the relay. Check your connection.", "network");
      // the vault takes a nullifier once: a second spend of the same note never lands
      if (chain.spent.has(a.nullifier.toLowerCase())) throw new RelaySubmitError("This money was already spent. Refresh your balance.", "AlreadySpent");
      const hash = keccak256(toHex(`tx:${++hashes}`));
      if (step === "revert") {
        reverted.add(hash);
        return hash;
      }
      chain.spent.add(a.nullifier.toLowerCase());
      chain.seen.add(a.commitments[0].toLowerCase());
      chain.seen.add(a.commitments[1].toLowerCase());
      chain.landedBy.set(a.nullifier.toLowerCase(), (chain.landedBy.get(a.nullifier.toLowerCase()) ?? 0) + 1);
      if (step === "lost-after-landing") throw new RelaySubmitError("The relay may have sent it.", "maybe_sent");
      if (step === "slow") slow.add(hash);
      return hash;
    }) as MultiPayDeps["relayTransfer"],
    relayMemo: (async () => {
      relay.memos++;
      return keccak256(toHex(`memo:${relay.memos}`));
    }) as MultiPayDeps["relayMemo"],
    waitForTx: async (h) => {
      if (slow.has(h)) throw new Error("timed out");
      return reverted.has(h) ? "reverted" : "success";
    },
    saveNote: async (n) => {
      saved.push(n);
      notes.set(n.id, { ...n });
    },
    updateNote: (id, patch) => {
      const n = notes.get(id);
      if (n) notes.set(id, { ...n, ...patch });
    },
    dropNote: (id) => {
      const n = notes.get(id);
      if (n?.sweepPending && !n.txHash) notes.delete(id);
    },
    saveLink: async (l) => {
      links.set(l.id, l);
      linkLog.push(`+${l.id}`);
    },
    removeLink: async (id) => {
      links.delete(id);
      linkLog.push(`-${id}`);
    },
    settlePartner: (r) => settled.push(r.txHash),
    onUpdate: (r) => updates.push(r),
  };
  /** Before each send: the change (if any) and the code are already kept. */
  const relayTransfer = deps.relayTransfer;
  deps.relayTransfer = (async (a: Parameters<typeof relayTransfer>[0]) => {
    const kept = [...links.keys()].at(-1);
    assert.ok(kept, "the code is kept before the part is sent");
    return relayTransfer(a);
  }) as MultiPayDeps["relayTransfer"];
  return { notes, chain, relay, saved, links, linkLog, updates, settled, deps, slow, reverted };
}

function runFor(w: ReturnType<typeof world>, amount: bigint, extra: { partnerCode?: string } = {}) {
  const plan = M.planPayment([...w.notes.values()], NET, USDG, amount);
  assert.equal(plan.kind, "multi");
  return M.startMultiPayRun(plan as Extract<typeof plan, { kind: "multi" }>, { net: NET, asset: USDG, tag: TAG, toLabel: "@yomi", id: "0a1b2c3d", ...extra });
}

const landedOnce = (w: ReturnType<typeof world>) => [...w.chain.landedBy.values()].every((n) => n === 1);

// ---------------------------------------------------------------- the run

await test("the path and spent check overlap, but no proof starts before both pass", async () => {
  const w = world(dukes());
  const paths = new Set<string>();
  const checked = new Set<string>();
  const deps = { ...w.deps };
  deps.pathFor = async (note) => {
    paths.add(note.nullifier!);
    return w.deps.pathFor(note);
  };
  deps.isSpent = async (nf) => {
    await Promise.resolve();
    assert.ok(paths.has(nf));
    checked.add(nf);
    return w.deps.isSpent(nf);
  };
  deps.prepare = async (args) => {
    assert.ok(checked.has(args.note.nullifier!));
    return w.deps.prepare(args);
  };
  const end = await M.runMultiNotePayment(runFor(w, usd("550")), deps);
  assert.ok(M.multiPayDone(end));
  assert.equal(paths.size, 2);
});

await test("every part goes once, each from its own balance, and lands", async () => {
  const w = world(dukes());
  const end = await M.runMultiNotePayment(runFor(w, usd("550"), { partnerCode: "acme" }), w.deps);
  assert.ok(M.multiPayDone(end), "paid");
  assert.equal(M.multiPaySent(end), usd("550"));
  assert.deepEqual(
    w.relay.calls.map((c) => c.nullifier),
    [w.notes.get("b")!.nullifier, w.notes.get("a")!.nullifier],
    "497.37 then 104.23, one send each"
  );
  assert.deepEqual(
    w.relay.calls.map((c) => c.partnerCode),
    ["acme", undefined],
    "the link's code goes with the first part only"
  );
  assert.deepEqual(w.settled, [end.parts[0]!.hash], "so the partner counts one payment, not two");
  assert.equal(w.notes.get("b")!.status, "recovered");
  assert.equal(w.notes.get("a")!.status, "recovered");
  assert.equal(w.saved.length, 1, "one change, from the last part");
  assert.equal(w.saved[0]!.amountWei, usd("51.60").toString());
  assert.equal(w.saved[0]!.sweepPending, true, "kept out of the balance before it is sent");
  assert.equal(w.notes.get(w.saved[0]!.id)!.sweepPending, false, "and counted once it landed");
  assert.equal(w.relay.memos, 2, "each part's heads-up is posted");
  assert.equal(w.links.size, 0, "so no code is left under Sent links");
  assert.ok(end.parts.every((p) => p.memo === "posted"));
  assert.ok(w.updates.some((r) => r.parts[0]!.state === "landed" && r.parts[1]!.state !== "landed"), "the page sees each part land in turn");
  assert.ok(landedOnce(w));
});

await test("part 2 refused after part 1 landed: says what was sent, and the rest goes from the same balance", async () => {
  const w = world(dukes());
  w.relay.script = ["ok", "refuse"];
  const run = runFor(w, usd("550"));
  const mid = await M.runMultiNotePayment(run, w.deps);
  assert.ok(!M.multiPayDone(mid));
  assert.equal(mid.parts[0]!.state, "landed");
  assert.equal(mid.parts[1]!.state, "failed");
  assert.equal(mid.parts[1]!.error, "The relay is busy. Try again in a minute.");
  assert.equal(M.multiPaySent(mid), usd("497.37"), "sent: 497.37");
  assert.equal(M.multiPayRest(mid), usd("52.63"), "to send: 52.63");
  assert.ok(M.multiPayRetryable(mid), "Send the rest is offered");
  assert.equal(w.saved.length, 1);
  assert.equal(w.notes.has(w.saved[0]!.id), false, "the refused part's change is dropped: it never went out");
  assert.equal(w.links.size, 0, "and its code too");
  assert.equal(w.notes.get("a")!.status, "open", "104.23 is untouched");

  const end = await M.runMultiNotePayment(mid, w.deps);
  assert.ok(M.multiPayDone(end), "the rest is paid");
  assert.deepEqual(
    w.relay.calls.map((c) => c.nullifier),
    [w.notes.get("b")!.nullifier, w.notes.get("a")!.nullifier, w.notes.get("a")!.nullifier],
    "part 1 never again; part 2 again from 104.23, never another balance"
  );
  assert.equal(M.multiPaySent(end), usd("550"));
  assert.ok(landedOnce(w));
});

await test("a reply lost after the part landed: looked up on chain, never sent again", async () => {
  const w = world(dukes());
  w.relay.script = ["ok", "lost-after-landing"];
  const mid = await M.runMultiNotePayment(runFor(w, usd("550")), w.deps);
  assert.equal(mid.parts[1]!.state, "unknown");
  assert.equal(mid.parts[1]!.error, M.PART_MAYBE_SENT);
  assert.ok(M.multiPayUnsure(mid));
  assert.equal(M.multiPaySent(mid), usd("497.37"), "not shown as sent until the chain shows it");
  assert.equal(w.saved.length, 1);
  assert.equal(w.notes.get(w.saved[0]!.id)?.sweepPending, true, "its change stays kept, out of the balance");
  assert.equal(w.links.size, 1, "and its code under Sent links");

  const calls = w.relay.calls.length;
  const end = await M.runMultiNotePayment(mid, w.deps);
  assert.equal(w.relay.calls.length, calls, "nothing sent: the chain says it landed");
  assert.ok(M.multiPayDone(end));
  assert.equal(w.notes.get(w.saved[0]!.id)!.sweepPending, false);
  assert.equal(w.links.size, 0, "its heads-up posted, its code no longer needed");
  assert.ok(landedOnce(w));
});

await test("a reply lost before anything moved: sent again from the same balance, which the chain takes once", async () => {
  const w = world(dukes());
  w.relay.script = ["lost-before-sending"];
  const mid = await M.runMultiNotePayment(runFor(w, usd("550")), w.deps);
  assert.equal(mid.parts[0]!.state, "unknown");
  assert.equal(mid.parts[1]!.state, "waiting", "nothing else goes while part 1 may be on its way");
  assert.equal(w.relay.calls.length, 1);

  const end = await M.runMultiNotePayment(mid, w.deps);
  assert.ok(M.multiPayDone(end));
  assert.deepEqual(
    w.relay.calls.map((c) => c.nullifier),
    [w.notes.get("b")!.nullifier, w.notes.get("b")!.nullifier, w.notes.get("a")!.nullifier],
    "497.37 tried twice, landed once"
  );
  assert.equal(end.parts[0]!.attempts.length, 2, "both tries remembered");
  assert.ok(landedOnce(w));
  assert.ok(!w.links.has("lnk-1"), "the first try's code is dropped: its balance went with the second");
});

await test("a balance spent elsewhere: nothing goes in its place, and the rest is a new payment", async () => {
  const w = world(dukes());
  w.relay.script = ["ok"];
  const run = runFor(w, usd("550"));
  // another tab spends 104.23 while part 1 goes
  const real = w.deps.waitForTx;
  w.deps.waitForTx = async (h) => {
    w.chain.spent.add(w.notes.get("a")!.nullifier!.toLowerCase());
    return real(h);
  };
  const end = await M.runMultiNotePayment(run, w.deps);
  assert.equal(end.parts[0]!.state, "landed");
  assert.equal(end.parts[1]!.state, "failed");
  assert.equal(end.parts[1]!.gone, true);
  assert.equal(end.parts[1]!.error, M.PART_GONE);
  assert.equal(w.relay.calls.length, 1, "no send for the spent balance, and none from another one");
  assert.ok(!M.multiPayRetryable(end), "not Send the rest: that balance is gone");
  assert.equal(M.multiPayRest(end), usd("52.63"), "Pay the rest: 52.63");
  const again = await M.runMultiNotePayment(end, w.deps);
  assert.equal(w.relay.calls.length, 1, "running it again sends nothing");
  assert.equal(again.parts[1]!.gone, true);
});

await test("a balance no longer here is never replaced", async () => {
  const w = world(dukes());
  const run = runFor(w, usd("550"));
  w.notes.delete("a");
  const end = await M.runMultiNotePayment(run, w.deps);
  assert.equal(end.parts[0]!.state, "landed");
  assert.equal(end.parts[1]!.error, M.PART_MISSING);
  assert.equal(w.relay.calls.length, 1);
});

await test("an unreadable chain: nothing goes while a part may be on its way", async () => {
  const w = world(dukes());
  w.relay.script = ["ok", "lost-after-landing"];
  const mid = await M.runMultiNotePayment(runFor(w, usd("550")), w.deps);
  assert.equal(mid.parts[1]!.state, "unknown");
  w.chain.readsFail = true;
  const calls = w.relay.calls.length;
  const still = await M.runMultiNotePayment(mid, w.deps);
  assert.equal(w.relay.calls.length, calls, "nothing sent");
  assert.equal(still.parts[1]!.state, "unknown");
  assert.equal(still.parts[1]!.error, M.PART_STILL_UNSURE);
  w.chain.readsFail = false;
  const end = await M.runMultiNotePayment(still, w.deps);
  assert.ok(M.multiPayDone(end), "once the chain answers, it landed");
  assert.equal(w.relay.calls.length, calls);
  assert.ok(landedOnce(w));
});

await test("an unreadable chain before part 1: nothing is sent and it says so", async () => {
  const w = world(dukes());
  w.chain.readsFail = true;
  const end = await M.runMultiNotePayment(runFor(w, usd("550")), w.deps);
  assert.equal(w.relay.calls.length, 0);
  assert.equal(end.parts[0]!.state, "failed");
  assert.match(end.parts[0]!.error!, /Nothing was sent/);
  assert.ok(M.multiPayRetryable(end));
});

await test("a slow confirmation is looked up, never guessed", async () => {
  const w = world(dukes());
  w.relay.script = ["slow"];
  const mid = await M.runMultiNotePayment(runFor(w, usd("550")), w.deps);
  assert.equal(mid.parts[0]!.state, "unknown");
  assert.equal(mid.parts[0]!.error, M.PART_SLOW);
  assert.equal(w.relay.calls.length, 1, "part 2 waits");
  const end = await M.runMultiNotePayment(mid, w.deps);
  assert.ok(M.multiPayDone(end));
  assert.equal(w.relay.calls.length, 2, "part 1 found on chain, part 2 sent");
  assert.ok(landedOnce(w));
});

await test("a revert with the balance unspent: that try is dropped and can go again", async () => {
  const w = world(dukes());
  w.relay.script = ["ok", "revert"];
  const mid = await M.runMultiNotePayment(runFor(w, usd("550")), w.deps);
  assert.equal(mid.parts[1]!.state, "failed");
  assert.equal(mid.parts[1]!.attempts.length, 0, "the reverted try is forgotten");
  assert.equal([...w.notes.values()].filter((n) => n.sweepPending).length, 0, "its change dropped");
  const end = await M.runMultiNotePayment(mid, w.deps);
  assert.ok(M.multiPayDone(end));
  assert.ok(landedOnce(w));
});

await test("a part whose code can't be kept is not sent", async () => {
  const w = world(dukes());
  w.deps.saveLink = async () => {
    throw new Error("quota");
  };
  const end = await M.runMultiNotePayment(runFor(w, usd("550")), w.deps);
  assert.equal(w.relay.calls.length, 0);
  assert.match(end.parts[0]!.error!, /Nothing was sent/);
  assert.equal([...w.notes.values()].filter((n) => n.sweepPending).length, 0, "nothing kept for it either");
});

// ---------------------------------------------------------------- a partner's link counts one payment

await test("from a partner's link: one payment counts once, with four parts", async () => {
  const w = world(dukes());
  const end = await M.runMultiNotePayment(runFor(w, usd("617"), { partnerCode: "acme" }), w.deps);
  assert.ok(M.multiPayDone(end));
  assert.equal(end.parts.length, 4);
  assert.deepEqual(
    w.relay.calls.map((c) => c.partnerCode),
    ["acme", undefined, undefined, undefined],
    "one code for the payment, on its first part"
  );
  assert.equal(w.settled.length, 1, "one count asked for");
  assert.equal(w.settled[0], end.parts[0]!.hash, "for the part that carried the code");
  assert.deepEqual(
    end.parts.map((p) => M.partnerCodeFor(end, p)),
    ["acme", undefined, undefined, undefined]
  );
  assert.equal(M.partnerCodeFor({}, { index: 1 }), undefined, "no link, no code");
});

await test("from a partner's link: a retried first part keeps the code, the rest never gets it", async () => {
  const w = world(dukes());
  // part 1's reply is lost before it went out, then part 2 is refused
  w.relay.script = ["lost-before-sending", "ok", "refuse"];
  const run = runFor(w, usd("550"), { partnerCode: "acme" });
  const first = await M.runMultiNotePayment(run, w.deps);
  assert.equal(first.parts[0]!.state, "unknown");
  assert.equal(w.settled.length, 0, "nothing counted while nothing landed");
  const mid = await M.runMultiNotePayment(first, w.deps);
  assert.equal(mid.parts[0]!.state, "landed");
  assert.equal(mid.parts[1]!.state, "failed");
  const end = await M.runMultiNotePayment(mid, w.deps);
  assert.ok(M.multiPayDone(end), "Send the rest paid it");
  assert.deepEqual(
    w.relay.calls.map((c) => [c.nullifier, c.partnerCode]),
    [
      [w.notes.get("b")!.nullifier, "acme"],
      [w.notes.get("b")!.nullifier, "acme"],
      [w.notes.get("a")!.nullifier, undefined],
      [w.notes.get("a")!.nullifier, undefined],
    ],
    "both tries of part 1 carry it; neither try of part 2 does"
  );
  assert.equal(w.settled.length, 1, "counted once, for the part 1 that landed");
  assert.ok(landedOnce(w));
});

await test("from a partner's link: a partly sent payment still counts once", async () => {
  const w = world(dukes());
  w.relay.script = ["ok", "refuse"];
  const end = await M.runMultiNotePayment(runFor(w, usd("550"), { partnerCode: "acme" }), w.deps);
  assert.equal(end.parts[0]!.state, "landed");
  assert.equal(end.parts[1]!.state, "failed");
  assert.deepEqual(w.settled, [end.parts[0]!.hash], "part 1 landed: the payment is counted once");
});

await test("a run starts only for a Gloam address", () => {
  const plan = M.planPayment(dukes(), NET, USDG, usd("550"));
  assert.throws(() => M.startMultiPayRun(plan as never, { net: NET, asset: USDG, tag: "0xabc", toLabel: "x" }), /Gloam address/);
  const run = M.startMultiPayRun(plan as never, { net: NET, asset: USDG, tag: TAG, toLabel: "x" });
  assert.match(run.id, /^[0-9a-f]{8}$/, "a fresh id for its parts");
  assert.deepEqual(run.parts.map((p) => p.index), [1, 2]);
});

console.log(`\n${passed} multi-note pay checks passed`);
