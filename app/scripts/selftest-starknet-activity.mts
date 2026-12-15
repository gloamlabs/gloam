/**
 * Self-test: the activity list on the Starknet screen (lib/starknetPrivacy/activity,
 * activityHistory, components/app/StarknetActivity).
 *
 *  - a move's record: one per transaction, hex with no padding, a Starknet
 *    address normalized and an address on another network kept as written,
 *    nothing it wasn't given (no block, amount or chain made up);
 *  - the store: sealed under a key of its own (the payroll and sent-links keys
 *    can't open it, nor another account's), nothing readable at rest, newest
 *    first, the oldest dropped past its size, a list it can't open set aside;
 *  - the rows: each source as it should read (a claim of one's own link is a
 *    take back; a link nobody paid isn't activity; a payroll run is one row,
 *    its links in it; the history's payments to the account with the account
 *    that paid, an add net of its fee, the relay's fee never a cash out, the
 *    sender's fee and change in a payment never this account's), a
 *    transaction this browser kept never twice, no time on a row the history
 *    alone names, the order by block with rows that only have a time placed
 *    among those this browser timed;
 *  - the history reader against a fake service and the SDK's own classifier:
 *    the newest page at "latest", then the next from the cursor at the pinned
 *    block, the relay passed as the fee recipient, no row twice, an end;
 *  - the rows drawn: amounts hidden with the screen's switch, View all past
 *    five, the explorer link where a transaction is known, no time where none is;
 *  - the screen's source: every move writes its line when it lands, history
 *    asked through the sealed relay and never a block's time through Gloam's
 *    node proxy, the list placed on the screen, and the copy rules.
 *
 * No network. Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-starknet-activity.mts
 */
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};
const env = process.env as Record<string, string | undefined>;
env.NEXT_PUBLIC_STARKNET_ENABLED = "1";
// Mainnet: the explorer links and the hosted history are mainnet's.
env.NEXT_PUBLIC_STARKNET_NETWORK = "mainnet";

const A = await import("../src/lib/starknetPrivacy/activity");
const AH = await import("../src/lib/starknetPrivacy/activityHistory");
const S = await import("../src/lib/starknetPrivacy/payrollStore");
const SL = await import("../src/lib/starknetPrivacy/sentLinks");
const { classifyTransaction } = await import("@starkware-libs/starknet-privacy-sdk");
const UI = await import("../src/components/app/StarknetActivity");
type Item = import("../src/lib/starknetPrivacy/activity").ActivityItem;
type Record_ = import("../src/lib/starknetPrivacy/activity").StarknetActivityRecord;
type PayrollRun = import("../src/lib/starknetPrivacy/payroll").PayrollRun;
type SentLink = import("../src/lib/starknetPrivacy/sentLinks").StarknetSentLink;

let checks = 0;
const ok = (cond: unknown, msg: string) => {
  assert.ok(cond, msg);
  checks++;
};
const eq = <T,>(a: T, b: T, msg: string) => {
  assert.deepEqual(a, b, msg);
  checks++;
};

const SELF = "0x0068b8aa11e656";
const USDC = "0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const RELAYER = "0x0777";
const BOB = "0x0b0b";
const CAROL = "0x0ca401";
const LINK_ACCOUNT = "0x01111";
const OTHER_LINK = "0x02222";
const ONE = 1_000_000n;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 10, 12, 0, 0);

const memStorage = () => {
  const m = new Map<string, string>();
  return { m, storage: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } };
};

// ------------------------------------------------------------------ a move's record

{
  const r = A.activityRecord({ network: "mainnet", kind: "pay", txHash: "0x00ABC", now: T0, block: 900, amount: 5n * ONE, to: "0x0000B0B" });
  eq(r, { v: 1, id: "0xabc", network: "mainnet", kind: "pay", createdAt: T0, txHash: "0xabc", block: 900, amount: "5000000", to: "0xb0b" }, "one record per transaction, hex with no padding");
  ok(A.isActivityRecord(r), "and it reads back as one");
  const bare = A.activityRecord({ network: "mainnet", kind: "add", txHash: "0x1", now: T0, block: 0, amount: null });
  eq(Object.keys(bare).sort(), ["createdAt", "id", "kind", "network", "txHash", "v"], "no block (0 is none), no amount it wasn't given");
  const evm = "0x52908400098527886E0F7030069857D2E4169EE7";
  const toBase = A.activityRecord({ network: "mainnet", kind: "cashout", txHash: "0x2", now: T0, amount: ONE, to: evm, chainId: 8453, chain: "Base" });
  eq([toBase.to, toBase.chainId, toBase.chain], [evm, 8453, "Base"], "an address on another network is kept as written (its case, its zeros)");
  const sol = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
  eq(A.activityRecord({ network: "mainnet", kind: "cashout", txHash: "0x3", now: T0, to: sol, chainId: 1399811149, chain: "Solana" }).to, sol, "a Solana address too");
  ok(!("to" in A.activityRecord({ network: "mainnet", kind: "cashout", txHash: "0x4", now: T0, to: "not an address", chainId: 8453 })), "anything else is left out, never guessed at");
  ok(!("to" in A.activityRecord({ network: "mainnet", kind: "pay", txHash: "0x5", now: T0, to: sol })), "and a Starknet payment's recipient is a Starknet address or nothing");
  ok(A.isActivityRecord(toBase) && A.isActivityRecord(A.activityRecord({ network: "mainnet", kind: "cashout", txHash: "0x3", now: T0, to: sol, chainId: 1, chain: "Solana" })), "both read back");
  for (const [bad, why] of [
    [{ ...r, id: "0xdef" }, "an id that isn't its transaction"],
    [{ ...r, kind: "swap" }, "a kind it doesn't know"],
    [{ ...r, amount: "-1" }, "a negative amount"],
    [{ ...r, block: 1.5 }, "a block that isn't one"],
    [{ ...r, to: "<script>" }, "an address that isn't one"],
    [{ ...r, network: "testnet" }, "another network name"],
    [{ ...r, v: 2 }, "another version"],
  ] as const) {
    ok(!A.isActivityRecord(bad), `refused: ${why}`);
  }
}

// ------------------------------------------------------------------ the store

{
  const { m, storage } = memStorage();
  const key = A.activityKey("mainnet", SELF);
  eq(key, "gloam:starknet-activity:v1:mainnet:68b8aa11e656", "one list per network and account");
  const store = A.activityStore({ key, cipher: await S.runCipher(77n, SELF, A.ACTIVITY_DOMAIN), storage });
  await store.save(A.activityRecord({ network: "mainnet", kind: "pay", txHash: "0xaa", now: T0, block: 10, amount: 12_345_678n, to: BOB }));
  await store.save(A.activityRecord({ network: "mainnet", kind: "add", txHash: "0xbb", now: T0 + 1000, block: 20, amount: 2n * ONE }));
  const raw = m.get(key)!;
  // Bob as written in the clear (0xb0b or padded). A bare "b0b" turns up in random base64 about once in 570 runs.
  ok(raw.startsWith("gsnp1.") && !raw.includes("12345678") && !/0x0*b0b/.test(raw) && !raw.includes("0xaa"), "sealed at rest: no amount, address or transaction readable");
  eq((await store.load()).map((r) => r.id), ["0xbb", "0xaa"], "newest first");
  await store.save(A.activityRecord({ network: "mainnet", kind: "pay", txHash: "0xaa", now: T0, block: 10, amount: 12_345_678n, to: BOB }));
  eq((await store.load()).length, 2, "the same transaction saved again is still one line");

  const sealedByPayroll = await (await S.runCipher(77n, SELF)).open(raw).catch(() => null);
  eq(sealedByPayroll, null, "the payroll key can't open it");
  const sealedByLinks = await (await S.runCipher(77n, SELF, SL.SENT_LINKS_DOMAIN)).open(raw).catch(() => null);
  eq(sealedByLinks, null, "nor the sent links key");
  const now = m.get(key)!;
  const other = A.activityStore({ key, cipher: await S.runCipher(78n, SELF, A.ACTIVITY_DOMAIN), storage });
  eq(await other.load(), [], "another account's key reads nothing");
  ok(m.get(`${key}:unreadable`) === now, "and the list it couldn't open is set aside, never written over");

  const { storage: big } = memStorage();
  const many = A.activityStore({ key: "k", cipher: await S.runCipher(79n, SELF, A.ACTIVITY_DOMAIN), storage: big });
  for (let i = 1; i <= A.KEEP_RECORDS + 5; i++) await many.save(A.activityRecord({ network: "mainnet", kind: "add", txHash: `0x${i.toString(16)}`, now: T0 + i, block: i, amount: ONE }));
  const kept = await many.load();
  eq([kept.length, kept[0]!.block, kept.at(-1)!.block], [A.KEEP_RECORDS, A.KEEP_RECORDS + 5, 6], `the newest ${A.KEEP_RECORDS} are kept`);
}

// ------------------------------------------------------------------ the rows

const rec = (kind: Record_["kind"], tx: string, at: number, block: number | undefined, amount: bigint, extra: Partial<Parameters<typeof A.activityRecord>[0]> = {}) =>
  A.activityRecord({ network: "mainnet", kind, txHash: tx, now: at, block, amount, ...extra });

const link = (id: string, over: Partial<SentLink>): SentLink => ({
  v: 1,
  id,
  network: "mainnet",
  owner: SELF,
  secret: "00".repeat(16),
  address: LINK_ACCOUNT,
  amount: (3n * ONE).toString(),
  claimFee: "0",
  name: "Ada",
  createdAt: T0,
  state: "paid",
  ...over,
});

const run = (id: string, createdAt: number, rows: { status: string; amount: bigint; txHash?: string; link?: object }[], token = USDC): PayrollRun =>
  ({
    v: 1,
    id,
    network: "mainnet",
    owner: SELF,
    token,
    createdAt,
    rows: rows.map((r, i) => ({ line: i + 1, name: `P${i}`, address: `0x${(i + 100).toString(16)}`, amount: r.amount.toString(), status: r.status, ...(r.txHash ? { txHash: r.txHash } : {}), ...(r.link ? { link: r.link } : {}) })),
    inflight: null,
    state: "done",
    proofs: 1,
    feesPaid: "0",
  }) as PayrollRun;

const tx = (hash: string, block: number, actions: import("../src/lib/starknetPrivacy/activity").HistoryAction[]) => ({ transactionHash: BigInt(hash), blockNumber: block, actions });
const usdc = BigInt(USDC);

{
  // From this browser alone.
  const items = A.buildActivity({
    self: SELF,
    token: USDC,
    records: [
      rec("add", "0xa1", T0, 100, 10n * ONE),
      rec("pay", "0xa2", T0 + 60_000, 120, 4n * ONE, { to: BOB }),
      rec("cashout", "0xa3", T0 + 120_000, 130, 2n * ONE, { to: "0x52908400098527886E0F7030069857D2E4169EE7", chainId: 8453, chain: "Base" }),
      rec("claim", "0xa4", T0 + 180_000, 140, ONE, { link: LINK_ACCOUNT }),
      rec("claim", "0xa5", T0 + 240_000, 150, ONE, { link: OTHER_LINK }),
      rec("add", "0xa6", T0 + 300_000, 160, 5n * ONE, { chainId: 8453, chain: "Base" }),
    ],
    links: [link("l1", { address: LINK_ACCOUNT, state: "used", takenBack: true, txHash: "0xa0", createdAt: T0 - 60_000 })],
    runs: [],
    history: null,
  });
  eq(
    items.map((i) => i.kind),
    ["added", "claimed", "tookBack", "cashedOut", "paid", "added", "linkSent"],
    "newest first; a claim of one's own link is a take back, of someone else's a claim"
  );
  const cash = items.find((i) => i.kind === "cashedOut")!;
  eq([cash.counterparty, cash.chain, cash.txHash, cash.at], ["0x52908400098527886E0F7030069857D2E4169EE7", "Base", "0xa3", T0 + 120_000], "a cash out to another network: where, which network, its transaction, when");
  ok(items.every((i) => i.source === "device" && i.at !== null), "every row from this browser has the time it saw it land");
  ok(items.find((i) => i.kind === "claimed")!.counterparty === null, "a claim names no account (the link's one-time account means nothing to them)");
  const linkRow = items.find((i) => i.kind === "linkSent")!;
  eq([linkRow.amount, linkRow.link?.name, linkRow.link?.takenBack, linkRow.block], [3n * ONE, "Ada", true, null], "a sent link: what they get, who for, taken back; no block nobody named");
}

{
  // Links and payroll runs.
  const items = A.buildActivity({
    self: SELF,
    token: USDC,
    records: [],
    links: [
      link("new", { state: "new", txHash: undefined }),
      link("open", { state: "open", txHash: undefined }),
      link("paid", { state: "paid", txHash: "0xc1" }),
      link("inrun", { state: "paid", txHash: "0xc2", runId: "run1", address: "0x3333" }),
    ],
    runs: [
      run("run1", T0 + DAY, [
        { status: "paid", amount: 10n * ONE, txHash: "0xc2" },
        { status: "paid", amount: 5n * ONE, txHash: "0xc2", link: { id: "inrun" } },
        { status: "skipped", amount: 0n },
        { status: "not_paid", amount: 7n * ONE },
      ]),
      run("run2", T0 + 2 * DAY, [
        { status: "paid", amount: ONE, txHash: "0xd1" },
        { status: "paid", amount: ONE, txHash: "0xd2" },
      ]),
      run("nothing", T0 + 3 * DAY, [{ status: "queued", amount: ONE }]),
      run("strk", T0 + 4 * DAY, [{ status: "paid", amount: ONE, txHash: "0xd3" }], STRK),
    ],
    history: null,
  });
  eq(items.map((i) => i.id), ["run:run2", "run:run1", "link:paid"], "a link nothing was paid into isn't activity; a run that paid nobody isn't either; another token's run isn't listed");
  const r1 = items.find((i) => i.id === "run:run1")!;
  eq([r1.amount, r1.people, r1.txHash], [15n * ONE, 2, "0xc2"], "a run: what was paid, to how many (its claim link counted in it, not listed again), its one transaction");
  eq(items.find((i) => i.id === "run:run2")!.txHash, null, "a run sent in two proofs has no single transaction to show");
}

{
  // The history, with what this browser kept.
  const history = [
    tx("0xf9", 300, [{ type: "transferReceived", fromAddress: BigInt(CAROL), token: usdc, amount: 7n * ONE, noteCount: 1 }]),
    // Someone's payment to this account: their fee and their change came in its transaction too (the service attaches them).
    tx("0xf8", 290, [
      { type: "transferReceived", fromAddress: BigInt(BOB), token: usdc, amount: 3n * ONE, noteCount: 1 },
      { type: "withdrawal", toAddress: 0x999n, token: usdc, amount: ONE / 100n },
    ]),
    // An add on another device: the fee comes out of it.
    tx("0xf7", 280, [
      { type: "deposit", fromAddress: BigInt(SELF), token: usdc, amount: 20n * ONE },
      { type: "fee", toAddress: BigInt(RELAYER), token: usdc, amount: ONE / 10n },
    ]),
    tx("0xf6", 270, [
      { type: "withdrawal", toAddress: BigInt(BOB), token: usdc, amount: 2n * ONE },
      { type: "fee", toAddress: BigInt(RELAYER), token: usdc, amount: ONE / 10n },
    ]),
    tx("0xf5", 260, [{ type: "transferSent", toAddress: BigInt(CAROL), token: usdc, amount: ONE, noteCount: 1 }]),
    // Already kept by this browser: never twice.
    tx("0xa2", 250, [{ type: "transferSent", toAddress: BigInt(BOB), token: usdc, amount: 4n * ONE, noteCount: 1 }]),
    // The payment into a link this browser keeps, with no hash kept for it.
    tx("0xf4", 240, [{ type: "transferSent", toAddress: BigInt(LINK_ACCOUNT), token: usdc, amount: 3n * ONE, noteCount: 1 }]),
    // A take back from another device: from one of this browser's links.
    tx("0xf3", 235, [{ type: "transferReceived", fromAddress: BigInt(LINK_ACCOUNT), token: usdc, amount: 3n * ONE, noteCount: 1 }]),
    tx("0xf2", 230, [{ type: "transferReceived", fromAddress: BigInt(BOB), token: BigInt(STRK), amount: 9n, noteCount: 1 }]),
    tx("0xf1", 220, [{ type: "transferSelf", token: usdc, amount: 5n * ONE, noteCount: 2 }]),
    tx("0xf0", 200, [{ type: "register", pubkey: 1n }]),
  ];
  const items = A.buildActivity({
    self: SELF,
    token: USDC,
    records: [rec("pay", "0xa2", T0, undefined, 4n * ONE, { to: BOB })],
    links: [link("l", { address: LINK_ACCOUNT, txHash: undefined, state: "paid", createdAt: T0 - DAY })],
    runs: [],
    history,
  });
  eq(
    items.map((i) => `${i.kind}:${i.id}`),
    [
      "received:tx:0xf9:0",
      "received:tx:0xf8:0",
      "added:tx:0xf7:0",
      "cashedOut:tx:0xf6:0",
      "paid:tx:0xf5:0",
      "paid:rec:0xa2",
      "linkSent:link:l",
      "tookBack:tx:0xf3:0",
      "opened:tx:0xf0:0",
    ],
    "the history fills in what this browser didn't keep, by block; another token, merged notes and fees aren't rows"
  );
  const by = (id: string) => items.find((i) => i.id === id)!;
  eq([by("tx:0xf9:0").counterparty, by("tx:0xf9:0").amount], ["0xca401", 7n * ONE], "a payment to this account: who paid and how much");
  ok(!items.some((i) => i.kind === "cashedOut" && i.counterparty === "0x999"), "the payer's own fee or change in their payment is never this account's cash out");
  eq(by("tx:0xf7:0").amount, 20n * ONE - ONE / 10n, "an add from the history: what reached the private balance, after its fee");
  eq([by("tx:0xf6:0").amount, by("tx:0xf6:0").counterparty], [2n * ONE, "0xb0b"], "a cash out: what went and where; its fee is not a second one");
  eq(by("rec:0xa2").block, 250, "a kept move takes its block from the history");
  eq(by("link:l").block, 240, "and a link its payment's block, without a second row for it");
  eq(by("tx:0xf3:0").counterparty, null, "a take back from another device reads as one");
  ok(items.filter((i) => i.source === "chain").every((i) => i.at === null), "no row the history alone names has a time");
  eq(by("tx:0xf0:0").amount, null, "the account's open has no amount");
}

{
  // The order: rows with only a time, among those this browser timed.
  const it = (id: string, block: number | null, at: number | null): Item => ({ id, kind: "paid", amount: ONE, at, block, txHash: null, counterparty: null, source: "device" });
  const order = (xs: Item[]) => A.orderActivity(xs).map((i) => i.id);
  eq(order([it("a", 100, T0), it("b", 200, T0 + 10), it("t1", null, T0 + 5), it("h", 150, null), it("t2", null, T0 + 20), it("h0", 50, null)]), ["t2", "b", "h", "t1", "a", "h0"], "a time-only row goes just above the newest timed row before it");
  eq(order([it("a", 100, T0), it("h", 80, null), it("t0", null, T0 - 5)]), ["a", "t0", "h"], "with none before it, just under the oldest after it");
  eq(order([it("x", null, T0), it("y", null, T0 + 1)]), ["y", "x"], "with nothing but times: by time");
  eq(order([it("h1", 5, null), it("h2", 9, null), it("none", null, null)]), ["h2", "h1", "none"], "with nothing but blocks: by block; a row with neither, last");
  eq(order([{ ...it("open", 1, null), kind: "opened" }, it("t", null, T0), it("x", null, null)]), ["t", "x", "open"], "opening the account is last, whatever else is known");
}

{
  const now = new Date(2026, 11, 13, 15, 30).getTime();
  eq(A.activityTime(new Date(2026, 11, 13, 9, 5).getTime(), now), "Today, 9:05 AM", "today");
  eq(A.activityTime(new Date(2026, 11, 12, 21, 0).getTime(), now), "Yesterday, 9:00 PM", "yesterday");
  eq(A.activityTime(new Date(2026, 10, 3, 14, 4).getTime(), now), "Nov 3, 2:04 PM", "this year");
  eq(A.activityTime(new Date(2025, 10, 3, 14, 4).getTime(), now), "Nov 3, 2025", "another year");
}

// ------------------------------------------------------------------ the history reader

{
  const hist = (hash: string, block: number, over: Partial<import("@starkware-libs/starknet-privacy-sdk").HistoryTransaction> = {}) => ({
    blockNumber: block,
    transactionHash: BigInt(hash),
    notes: [],
    deposits: [],
    withdrawals: [],
    openNoteDeposits: [],
    ...over,
  });
  const pages = [
    {
      blockRef: { block_number: 500 },
      transactions: [
        // An add: the deposit, the relay's fee, the rest into the account's own channel.
        hist("0x10", 450, {
          deposits: [{ fromAddress: BigInt(SELF), token: usdc, amount: 10n * ONE }],
          withdrawals: [{ toAddress: BigInt(RELAYER), token: usdc, amount: ONE / 10n }],
          notes: [{ channelKind: "self_channel", token: usdc, noteIndex: 0, noteId: 1n, counterparty: BigInt(SELF), amount: 10n * ONE - ONE / 10n, salt: 2n }],
        }),
        // Bob pays this account; the service attaches his relay's fee to it.
        hist("0x11", 440, {
          notes: [{ channelKind: "incoming", token: usdc, noteIndex: 0, noteId: 2n, counterparty: BigInt(BOB), amount: 3n * ONE, salt: 2n }],
          withdrawals: [{ toAddress: 0x4444n, token: usdc, amount: ONE / 100n }],
        }),
      ],
      cursor: { subchannels: [], beginBlockNumber: 440, historyComplete: false },
    },
    {
      blockRef: { block_number: 500 },
      transactions: [
        hist("0x11", 440, { notes: [{ channelKind: "incoming", token: usdc, noteIndex: 0, noteId: 2n, counterparty: BigInt(BOB), amount: 3n * ONE, salt: 2n }] }),
        // A payment from this account, with its change and the relay's fee.
        hist("0x12", 400, {
          notes: [
            { channelKind: "outgoing", token: usdc, noteIndex: 0, noteId: 3n, counterparty: BigInt(CAROL), amount: ONE, salt: 2n },
            { channelKind: "self_channel", token: usdc, noteIndex: 1, noteId: 4n, counterparty: BigInt(SELF), amount: 5n * ONE, salt: 2n },
          ],
          withdrawals: [{ toAddress: BigInt(RELAYER), token: usdc, amount: ONE / 10n }],
        }),
      ],
      cursor: { subchannels: [], beginBlockNumber: 400, historyComplete: true },
    },
  ];
  const calls: { kind: string; params?: unknown; options?: Record<string, unknown> }[] = [];
  let at = 0;
  const source: import("../src/lib/starknetPrivacy/activityHistory").HistorySource = {
    discoverNotes: async (_a, _vk, params) => {
      calls.push({ kind: "notes", params });
      return { cursor: { blockId: "latest", incomingChannels: new Map() } };
    },
    discoverChannels: async (_a, _vk, recipients, params) => {
      calls.push({ kind: `channels:${recipients}`, params });
      return { channels: new Map() };
    },
    fetchHistory: async (_a, _n, channelCursor, options) => {
      calls.push({ kind: "history", options: { ...(options as Record<string, unknown>), channelCursor } });
      return pages[at++]! as never;
    },
  };
  const seenFees: bigint[][] = [];
  const classify = ((t: never, o?: { feeRecipients?: bigint[] }) => {
    seenFees.push(o?.feeRecipients ?? []);
    return classifyTransaction(t, o);
  }) as unknown as import("../src/lib/starknetPrivacy/activityHistory").Classify;
  const reader = await AH.openHistory({ source, classify, address: SELF, viewingKey: 5n, feeRecipients: [RELAYER], pageSize: 2 });
  eq(calls.map((c) => c.kind), ["notes", "channels:all", "history"], "notes and every channel first, then the newest page (the SDK's recipe)");
  eq([calls[2]!.options!.maxTransactions, calls[2]!.options!.blockIdentifier, "historyCursor" in calls[2]!.options!], [2, "latest", false], "the newest page, at the latest block");
  ok(seenFees.every((f) => f.length === 1 && f[0] === BigInt(RELAYER)), "the relay is the fee recipient");
  eq([reader.txs.length, reader.done], [2, false], "a page, and more to read");
  await reader.more();
  eq([calls[3]!.options!.blockIdentifier, calls[3]!.options!.historyCursor], [{ block_number: 500 }, pages[0]!.cursor], "the next from where it stopped, at the block the first pinned");
  eq([reader.txs.map((t) => t.transactionHash), reader.done], [[0x10n, 0x11n, 0x12n], true], "no transaction twice; then the end");
  await reader.more();
  eq(calls.length, 4, "nothing read past the end");

  const items = A.buildActivity({ self: SELF, token: USDC, records: [], links: [], runs: [], history: reader.txs });
  eq(
    items.map((i) => [i.kind, i.amount, i.counterparty]),
    [
      ["added", 10n * ONE - ONE / 10n, null],
      ["received", 3n * ONE, "0xb0b"],
      ["paid", ONE, "0xca401"],
    ],
    "through the SDK's own classifier: the add after its fee, Bob's payment (his relay's fee not ours), the payment to Carol (its change and fee not rows)"
  );

  // A page that reads nothing and moves the cursor nowhere would only repeat.
  const still = { subchannels: [], historyComplete: false };
  let n = 0;
  const stuck = await AH.openHistory({
    source: { ...source, fetchHistory: async () => (n++, { blockRef: "latest", transactions: [], cursor: still }) as never },
    classify,
    address: SELF,
    viewingKey: 5n,
    feeRecipients: [],
  });
  ok(!stuck.done, "an empty page is not yet the end");
  await stuck.more();
  ok(stuck.done && n === 2, "the same cursor twice with nothing read is");
}

// ------------------------------------------------------------------ the rows drawn

{
  const { ActivityRows, describeActivity, linkChip, ACTIVITY_SHORT } = UI;
  const token = { symbol: "USDC", decimals: 6 };
  const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  const items = A.buildActivity({
    self: SELF,
    token: USDC,
    records: [rec("pay", "0xa2", Date.now() - 60_000, 250, 12_345_678n, { to: BOB })],
    links: [],
    runs: [],
    history: [tx("0xf9", 300, [{ type: "transferReceived", fromAddress: BigInt(CAROL), token: usdc, amount: 7n * ONE, noteCount: 1 }])],
  });
  const shown = renderToString(h(ActivityRows, { items, token, hidden: false, standing: {}, notice: null, older: null }));
  const t = text(shown);
  ok(t.includes("Received 7.00 USDC") && t.includes("From 0xca401"), `a payment to you: amount and who paid (${t})`);
  ok(t.includes("Paid 12.34 USDC") && /To 0xb0b · Today, \d/.test(t), "a payment made here: amount, who, when");
  ok(!/From 0xca401 ·/.test(t), "no time on the row the history alone names");
  ok(shown.includes('href="https://voyager.online/tx/0xf9"') && shown.includes('href="https://voyager.online/tx/0xa2"') && shown.includes('rel="noreferrer"'), "each row with a transaction opens it on the explorer");
  ok(t.includes("View"), "and says so");
  const hidden = text(renderToString(h(ActivityRows, { items, token, hidden: true, standing: {}, notice: null, older: null })));
  ok(!hidden.includes("7.00") && !hidden.includes("12.34") && hidden.includes("Received") && hidden.includes("From 0xca401"), "hide amounts hides every amount, and nothing else");
  ok(!t.includes("View all"), "a short list has no View all");
  const many = Array.from({ length: ACTIVITY_SHORT + 3 }, (_, i) => ({ ...items[0]!, id: `x${i}`, block: 1000 - i }));
  const long = text(renderToString(h(ActivityRows, { items: many, token, hidden: false, standing: {}, notice: null, older: { reading: false, failed: false, onClick: () => {} } })));
  ok(long.includes(`View all (${ACTIVITY_SHORT + 3})`), "a long list shows the newest few, then View all with the count");
  eq((long.match(/Received/g) ?? []).length, ACTIVITY_SHORT, `${ACTIVITY_SHORT} rows until then`);
  ok(!long.includes("Show older"), "older history is offered once every row read is on screen");
  const short = text(renderToString(h(ActivityRows, { items, token, hidden: false, standing: {}, notice: null, older: { reading: false, failed: false, onClick: () => {} } })));
  ok(short.includes("Show older"), "and then it is");
  const devnetRow = text(renderToString(h(ActivityRows, { items: [{ ...items[0]!, txHash: null }], token, hidden: false, standing: {}, notice: null, older: null })));
  ok(!devnetRow.includes("View"), "no transaction: no explorer link");

  const linkItem = A.buildActivity({ self: SELF, token: USDC, records: [], links: [link("c", { state: "paid", txHash: "0xc1", name: "" })], runs: [], history: null })[0]!;
  eq(describeActivity(linkItem).sub, "Claim link", "a link with no name");
  eq([linkChip(linkItem), linkChip(linkItem, "waiting"), linkChip(linkItem, "used")], [null, "Waiting", "Claimed"], "a paid link says where it stands once read, nothing before");
  eq(linkChip({ ...linkItem, link: { ...linkItem.link!, state: "used", takenBack: true } }), "Taken back", "taken back");
  eq(describeActivity({ ...linkItem, kind: "payroll", people: 1 }).sub, "Payroll, 1 person", "a payroll run of one");
  eq(describeActivity({ ...linkItem, kind: "cashedOut", counterparty: null, chain: "Base" }).sub, "To Base", "a cash out with no address kept names its network");
}

// ------------------------------------------------------------------ the screens, read from their source

const src = (f: string) => readFileSync(fileURLToPath(new URL(`../src/${f}`, import.meta.url)), "utf8");
const code = (f: string) => src(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");
{
  const acct = src("components/app/StarknetAccount.tsx");
  ok(/if \(hash\) void remember\(s, \{ kind, txHash: hash, block: s\.landedBlock, \.\.\.note\(s, t\) \}\);/.test(acct), "an add, a payment and a cash out write their line once they land");
  ok(/move\(\s*"add",[\s\S]*?amount > fee \? amount - fee : amount/.test(acct), "an add keeps what reached the private balance");
  ok(/move\(\s*"pay",[\s\S]*?\(\) => \(\{ amount, to \}\)/.test(acct) && /move\(\s*"cashout",[\s\S]*?\(\) => \(\{ amount, to \}\)/.test(acct), "a payment and a cash out keep the amount and who");
  ok(/if \(r\.state === "claimed"\) void remember\(s, \{ kind: "claim", txHash: r\.txHash, block: a\.landedBlock, amount: r\.amount, link: a\.address \}\);/.test(acct), "a claim or a take back writes its line");
  ok(/onAdding: \(amount\) => \{\s*adding = amount;/.test(acct) && /kind: "add",\s*txHash: hash,[\s\S]*?chainId: fromChain/.test(acct), "a bring-in writes its add and where it came from");
  ok(/if \(done\) void remember\(s, \{ kind: "cashout", txHash: done\.txHash, block: s\.landedBlock, amount: done\.arrives, to: recipient, chainId: dest\.chainId, chain: dest\.name \}\);/.test(acct), "a cash out to another network writes what arrives and where");
  ok(/catch \{\s*\/\* storage off or full: the move went through, its line just isn't kept here \*\/\s*\}/.test(acct), "a line that can't be written never fails the move");
  ok(/s\.cfg\.discovery\.kind === "indexer"/.test(acct) && /discoveryFor\(s\.cfg, s\.provider, `\$\{window\.location\.origin\}\$\{STARKNET_PROXY_PATHS\.discovery\}`\)/.test(acct), "the history is mainnet's, asked through Gloam's sealed relay as the balance is");
  ok(acct.includes("feeRecipients: s.relayInfo.relayer ? [s.relayInfo.relayer] : []"), "with the relay as the fee recipient");
  ok(src("lib/starknetPrivacy/cctpClient.ts").includes("input.onAdding?.(amount);\n  return session.add("), "the bring-in says what it adds just before it does");

  for (const f of ["lib/starknetPrivacy/activity.ts", "lib/starknetPrivacy/activityHistory.ts", "components/app/StarknetActivity.tsx"]) {
    const c = code(f);
    ok(!/getBlockWithTxHashes|getTransactionReceipt|getBlock\(|STARKNET_PROXY_PATHS\.rpc|fetch\(/.test(c), `${f}: no block or transaction asked of Gloam's node proxy, nothing sent to Gloam`);
  }
  ok(!/localStorage|sessionStorage/.test(code("components/app/StarknetActivity.tsx")), "the list keeps nothing itself: every record is sealed in the stores");

  const view = src("components/app/StarknetPortfolioView.tsx");
  ok(/<\/section>\s*<StarknetActivity \/>\s*<\/div>/.test(view), "the list sits under On your Starknet account");

  const ui = code("components/app/StarknetActivity.tsx");
  ok(ui.includes("No activity yet") && ui.includes("Couldn&apos;t read your activity. Try again in a moment.") && ui.includes("Reading your activity..."), "loading, empty and couldn't-read are each said");
  ok((ui.match(/onClick=\{retry\}/g) ?? []).length === 1 && ui.includes('onAction={retry}'), "couldn't-read has Try again");
  ok(/<button type="button"/.test(ui) && !/<div[^>]*onClick/.test(ui), "every control is a real button");
  for (const f of ["components/app/StarknetActivity.tsx", "lib/starknetPrivacy/activity.ts", "lib/starknetPrivacy/activityHistory.ts"]) {
    const all = src(f);
    ok(!all.includes("\u2014") && !/happy to/i.test(all), `${f}: no em dash, never "happy to"`);
  }
  const strings = [...ui.matchAll(/"([^"\n]*)"|>([^<>{}\n]+)</g)].map((m) => m[1] ?? m[2] ?? "").filter((s) => /[a-z] [a-z]/i.test(s));
  ok(strings.length > 10 && strings.every((s) => !/\b(first|only)\b/i.test(s)), "the list's copy never says first or only");
  ok(!/Voyager|Starkscan|OHTTP|Cloudflare|Vercel|Alchemy|Infura/.test(strings.join(" ")), "and names no provider");
  ok(UI.KEPT_HERE.length < 90 && /kept here, sealed with your private account/.test(UI.KEPT_HERE) && ui.includes("<KeptHere />"), "where its records live, in one short line on the list");
}

console.log(`selftest-starknet-activity: ${checks} checks passed`);
