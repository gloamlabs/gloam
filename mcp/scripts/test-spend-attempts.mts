/**
 * The caps the amount limits can't see: spend attempts a day, whatever became of
 * them, and the network fee the agent's own wallet paid on each network.
 *
 *   pnpm --filter @gloamtrade/mcp test
 *
 * A reverted or failed spend frees its reservation, so it never touches the
 * amount caps; before these caps an agent could retry a failing payment without
 * end and burn the wallet's gas. Nothing here touches a chain.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFunctionData, parseUnits, type Address, type Hex } from "viem";
import { GLOAM_NETWORKS, POOL_TRANSFER_ABI, RH_USDG, TEMPO_PATHUSD, stagePlan } from "@gloamtrade/sdk";
import { DEFAULT_MAX_ATTEMPTS_PER_DAY, checkUsage, gasTokenFor, loadPolicy, type Spend } from "../src/policy.js";
import { authorizeSpend, limitsReport, previewSpend, settleSpend, spendingReport } from "../src/spendGuard.js";
import { GasMeter, feePaid } from "../src/gasMeter.js";
import { walletTransfer } from "../src/walletSend.js";
import type { Signer } from "../src/signer.js";

type Env = Record<string, string | undefined>;

const TEMPO = GLOAM_NETWORKS.tempo;
const RH = GLOAM_NETWORKS.robinhood;
const NOW = Math.floor(Date.now() / 86_400_000) * 86_400_000 + 43_200_000;
const DAY = 86_400_000;
const PAYEE = "gloamr1.payee-tag-for-tests";
const WALLET = "0x0000000000000000000000000000000000000abc" as Address;
const SPONSOR = "0x0000000000000000000000000000000000000def" as Address;

const read = (p: string) => readFileSync(p, "utf8");

function setup(agentConfig: Record<string, unknown>): Env {
  const dir = mkdtempSync(join(tmpdir(), "gloam-attempts-"));
  const file = join(dir, "limits.json");
  writeFileSync(file, JSON.stringify({ agents: { bot: agentConfig } }));
  return { GLOAM_AGENT_ID: "bot", GLOAM_LIMITS_FILE: file, GLOAM_SPEND_LOG: join(dir, "spend-log.json") };
}

/** The Sage C3 agent: 5 PathUSD a payment, 10 a day, one payee. */
const C3 = { recipients: [PAYEE], tools: ["pay"], expiresAt: "2099-12-31", assets: { PathUSD: { maxPerPayment: "5", maxPerDay: "10" } } };

const pay = (n: string, over: Partial<Spend & { pool: Address }> = {}): Spend & { pool: Address } => ({
  tool: "pay",
  network: "tempo",
  chainId: TEMPO.chainId,
  asset: TEMPO_PATHUSD,
  amountWei: parseUnits(n, 6),
  recipient: PAYEE,
  pool: TEMPO.pool,
  ...over,
});
const rhPay = (n: string): Spend & { pool: Address } => ({
  tool: "pay",
  network: "robinhood",
  chainId: RH.chainId,
  asset: RH_USDG,
  amountWei: parseUnits(n, 6),
  recipient: PAYEE,
  pool: RH.pool,
});

/** A receipt as viem returns it: the wallet paid gasUsed x effectiveGasPrice. */
const receipt = (hash: string, gasUsed: bigint, price: bigint, from: Address = WALLET, extra: Record<string, unknown> = {}) => ({
  transactionHash: hash as Hex,
  gasUsed,
  effectiveGasPrice: price,
  from,
  status: "reverted" as const,
  ...extra,
});

// ------------------------------------------------------------------ Sage C3, now stopped

test("C3: a run of failing and reverting spends stops at the attempt cap, though none used the amount cap", () => {
  const e = setup(C3);
  let allowed = 0;
  let refusal: { code: string; message: string } | null = null;
  for (let i = 0; i < 500 && !refusal; i++) {
    const g = authorizeSpend(pay("5"), e, NOW + i);
    if (!g.ok) {
      refusal = g.refusal;
      break;
    }
    allowed++;
    settleSpend(g, i % 2 ? "reverted" : "failed", { hash: `0x${i.toString(16)}` });
  }
  assert.equal(allowed, DEFAULT_MAX_ATTEMPTS_PER_DAY, "the default allows 200 attempts a day, then refuses");
  assert.equal(refusal?.code, "over_attempts");
  assert.match(refusal!.message, /200 spend attempts in the last 24 hours/);
  assert.match(refusal!.message, /Failed and reverted attempts count too/);
  assert.match(refusal!.message, new RegExp(`More frees up from ${new Date(NOW + DAY).toISOString()}`));
  // a fresh payment is refused too, though the amount cap has its full 10 PathUSD
  const g = authorizeSpend(pay("1"), e, NOW + 1000);
  assert.equal(g.ok, false);
  if (!g.ok) assert.equal(g.refusal.code, "over_attempts");
  const report = spendingReport(10, e, NOW + 1001) as { today: { remainingToday: string }[]; attempts: { last24h: number; maxPerDay: number; remainingToday: number } };
  assert.equal(report.today[0]?.remainingToday, "10", "failed and reverted spends still leave the amount cap whole");
  assert.deepEqual(report.attempts, { last24h: 200, maxPerDay: 200, remainingToday: 0 });
});

test("attempt cap: the owner sets it, refusals do not use it, and it frees up a day after each attempt", () => {
  const e = setup({ ...C3, maxAttemptsPerDay: 3 });
  for (let i = 0; i < 3; i++) {
    const g = authorizeSpend(pay("1"), e, NOW + i);
    assert.ok(g.ok, `attempt ${i}`);
    if (g.ok) settleSpend(g, i === 0 ? "sent" : "failed");
  }
  const over = authorizeSpend(pay("1"), e, NOW + 10);
  assert.equal(over.ok, false);
  if (!over.ok) assert.equal(over.refusal.code, "over_attempts");
  // refusals do not count as attempts (each is logged, and the cap still reads 3)
  assert.equal((spendingReport(10, e, NOW + 11) as { attempts: { last24h: number } }).attempts.last24h, 3);
  // a day after the first attempt, one more is allowed
  assert.equal(authorizeSpend(pay("1"), e, NOW + DAY + 1).ok, true);
  // a counts:false gate (a swap's exit, a fee-free move) is still an attempt
  const e2 = setup({ ...C3, maxAttemptsPerDay: 1 });
  const free = authorizeSpend(pay("1"), e2, NOW, { counts: false });
  assert.ok(free.ok);
  if (free.ok) settleSpend(free, "reverted");
  assert.equal(authorizeSpend(pay("1"), e2, NOW + 1).ok, false);
  // previews say the same, and reserve nothing
  assert.equal(previewSpend(pay("1"), e2, NOW + 2).allowed, false);
});

test("attempt cap: through the environment variables, and a bad value is no permission", () => {
  const base = {
    GLOAM_AGENT_ID: "bot",
    GLOAM_LIMIT_ASSETS: "PathUSD",
    GLOAM_LIMIT_MAX_PER_PAYMENT: "5",
    GLOAM_LIMIT_MAX_PER_DAY: "10",
    GLOAM_LIMIT_RECIPIENTS: "any",
  };
  const ok = loadPolicy({ ...base, GLOAM_LIMIT_MAX_ATTEMPTS_PER_DAY: "7", GLOAM_LIMIT_MAX_GAS_PER_DAY: "eth=0.01, USD=2" }, read);
  assert.equal(ok.mode, "enforced");
  if (ok.mode === "enforced") {
    assert.equal(ok.policy.maxAttemptsPerDay, 7);
    assert.equal(ok.policy.maxGasPerDay.ETH, parseUnits("0.01", 18));
    assert.equal(ok.policy.maxGasPerDay.USD, parseUnits("2", 18));
    assert.equal(ok.policy.maxGasPerDay.BNB, parseUnits("0.1", 18), "a gas token left out keeps its default");
  }
  const dflt = loadPolicy(base, read);
  assert.ok(dflt.mode === "enforced" && dflt.policy.maxAttemptsPerDay === 200);
  for (const [k, v] of [
    ["GLOAM_LIMIT_MAX_ATTEMPTS_PER_DAY", "0"],
    ["GLOAM_LIMIT_MAX_ATTEMPTS_PER_DAY", "lots"],
    ["GLOAM_LIMIT_MAX_GAS_PER_DAY", "SOL=1"],
    ["GLOAM_LIMIT_MAX_GAS_PER_DAY", "0.01"],
    ["GLOAM_LIMIT_MAX_GAS_PER_DAY", "ETH=-1"],
  ] as const) {
    const p = loadPolicy({ ...base, [k]: v }, read);
    assert.equal(p.mode, "invalid", `${k}=${v}`);
  }
  // with a limits file the caps go in the file: the variable next to it is refused like any GLOAM_LIMIT_*
  const fileEnv = setup(C3);
  assert.equal(loadPolicy(fileEnv, read).mode, "enforced");
  const both = loadPolicy({ ...fileEnv, GLOAM_LIMIT_MAX_ATTEMPTS_PER_DAY: "5" }, read);
  assert.equal(both.mode, "invalid");
  if (both.mode === "invalid") assert.match(both.error, /Use one place/);
});

// ------------------------------------------------------------------ the fee cap

test("fee cap: each attempt logs the fee its wallet paid, revert or not, and the cap refuses once it is reached", () => {
  const e = setup({ ...C3, maxGasPerDay: { USD: "0.01" } });
  // Tempo charges fees in its dollar token, 18 decimals: 300k gas at 2e10 is 0.006 USD
  const a = authorizeSpend(pay("1"), e, NOW);
  assert.ok(a.ok);
  if (a.ok) {
    a.gas.add(receipt("0x01", 300_000n, 20_000_000_000n), WALLET);
    settleSpend(a, "reverted", { hash: "0x01" });
  }
  const log = JSON.parse(read(e.GLOAM_SPEND_LOG!)).entries as { gasWei?: string; status: string }[];
  assert.equal(log[0]!.gasWei, (300_000n * 20_000_000_000n).toString(), "the reverted attempt's fee is in the log");
  const b = authorizeSpend(pay("1"), e, NOW + 1);
  assert.ok(b.ok, "0.006 of 0.01 paid: still under");
  if (b.ok) {
    b.gas.add(receipt("0x02", 300_000n, 20_000_000_000n, WALLET, { status: "success" }), WALLET);
    settleSpend(b, "sent", { hash: "0x02" });
  }
  const c = authorizeSpend(pay("1"), e, NOW + 2);
  assert.equal(c.ok, false);
  if (!c.ok) {
    assert.equal(c.refusal.code, "over_gas");
    assert.match(c.refusal.message, /paid 0\.012 USD in network fees on Tempo testnet in the last 24 hours/);
    assert.match(c.refusal.message, /limit is 0\.01 USD a day \(maxGasPerDay\)/);
    assert.match(c.refusal.message, /through the Gloam relay/);
  }
  // the fee cap is per network: Robinhood Chain fees are ETH, and none was paid there
  assert.equal(gasTokenFor(RH.chainId), "ETH");
  assert.equal(authorizeSpend(rhPay("1"), setupSame(e), NOW + 3).ok, true);
  // a day after the first fee, room again
  assert.equal(authorizeSpend(pay("1"), e, NOW + DAY + 1).ok, true);
  const report = spendingReport(10, e, NOW + 4) as { networkFees: { network: string; token: string; paidToday: string; maxPerDay: string }[]; recentPayments: { networkFee?: string }[] };
  assert.deepEqual(
    report.networkFees.map((f) => [f.network, f.token, f.paidToday, f.maxPerDay]),
    [["Tempo testnet", "USD", "0.012", "0.01"]]
  );
  assert.ok(report.recentPayments.some((p) => p.networkFee === "0.006 USD"));
});

/** The same log with a config that also allows Robinhood Chain USDG. */
function setupSame(e: Env): Env {
  writeFileSync(
    e.GLOAM_LIMITS_FILE!,
    JSON.stringify({
      agents: { bot: { ...C3, maxGasPerDay: { USD: "0.01" }, assets: { PathUSD: { maxPerPayment: "5", maxPerDay: "10" }, USDG: { maxPerPayment: "5", maxPerDay: "10" } } } },
    })
  );
  return e;
}

test("fee cap: 0 means the wallet may not pay fees there; relay spends still go", () => {
  const e = setup({ ...C3, maxGasPerDay: { USD: "0" } });
  const own = authorizeSpend(pay("1"), e, NOW);
  assert.equal(own.ok, false);
  if (!own.ok) assert.equal(own.refusal.code, "over_gas");
  assert.equal(authorizeSpend(pay("1"), e, NOW + 1, { relay: true }).ok, true);
  assert.equal(previewSpend(pay("1"), e, NOW + 2).allowed, false);
  assert.equal(previewSpend(pay("1"), e, NOW + 3, { relay: true }).allowed, true);
});

test("relay: a relay spend logs no fee and skips the fee cap, but counts as an attempt", () => {
  const e = setup({ ...C3, maxAttemptsPerDay: 3, maxGasPerDay: { USD: "0.001" } });
  // the wallet's own spend uses up the fee cap
  const own = authorizeSpend(pay("1"), e, NOW);
  assert.ok(own.ok);
  if (own.ok) {
    own.gas.add(receipt("0x0a", 100_000n, 20_000_000_000n), WALLET);
    settleSpend(own, "reverted", { hash: "0x0a" });
  }
  assert.equal(authorizeSpend(pay("1"), e, NOW + 1).ok, false, "the wallet cannot pay another fee today");
  // the relay's send is not the wallet's: a receipt handed to a relay gate is never logged
  const r1 = authorizeSpend(pay("1"), e, NOW + 2, { relay: true });
  assert.ok(r1.ok, "the relay pays the fee, so the fee cap does not apply");
  if (r1.ok) {
    r1.gas.add(receipt("0x0b", 9_000_000n, 10n ** 12n), WALLET);
    settleSpend(r1, "reverted", { hash: "0x0b" });
  }
  const r2 = authorizeSpend(pay("1"), e, NOW + 3, { relay: true });
  assert.ok(r2.ok);
  if (r2.ok) settleSpend(r2, "failed");
  const r3 = authorizeSpend(pay("1"), e, NOW + 4, { relay: true });
  assert.equal(r3.ok, false, "relay attempts count against the attempt cap");
  if (!r3.ok) assert.equal(r3.refusal.code, "over_attempts");
  const log = JSON.parse(read(e.GLOAM_SPEND_LOG!)).entries as { relay?: boolean; gasWei?: string; status: string }[];
  const relayed = log.filter((x) => x.relay && x.status !== "refused");
  assert.equal(relayed.length, 2);
  assert.ok(relayed.every((x) => x.gasWei === undefined), "no fee on a relay entry");
  const report = spendingReport(10, e, NOW + 5) as { networkFees: { paidToday: string }[] };
  assert.equal(report.networkFees[0]?.paidToday, "0.002", "only the wallet's own fee");
});

test("an old log, written before fees were kept, reads as no fee and still counts its attempts", () => {
  const e = setup({ ...C3, maxAttemptsPerDay: 3, maxGasPerDay: { USD: "0.001" } });
  const old = (i: number, status: string) => ({
    id: `old-${i}`,
    agent: "bot",
    tool: "pay",
    network: "tempo",
    chainId: TEMPO.chainId,
    asset: TEMPO_PATHUSD,
    symbol: "PathUSD",
    amountWei: "1000000",
    amount: "1",
    recipient: PAYEE,
    status,
    hash: `0x0${i}`,
    at: new Date(NOW - 1000 + i).toISOString(),
  });
  writeFileSync(e.GLOAM_SPEND_LOG!, JSON.stringify({ version: 1, entries: [old(1, "reverted"), old(2, "failed"), { ...old(3, "sent"), gasWei: "junk" }] }));
  const g = authorizeSpend(pay("1"), e, NOW);
  assert.equal(g.ok, false, "three old attempts fill a cap of three");
  if (!g.ok) assert.equal(g.refusal.code, "over_attempts", "and none of them counts a fee");
  const e2 = setup({ ...C3, maxGasPerDay: { USD: "0.001" } });
  writeFileSync(e2.GLOAM_SPEND_LOG!, JSON.stringify({ version: 1, entries: [old(1, "reverted"), old(2, "failed")] }));
  assert.equal(authorizeSpend(pay("1"), e2, NOW).ok, true, "no gasWei field means no fee");
});

test("a flood of refused calls cannot push today's failed attempts or their fees out of the log", () => {
  const e = setup({ ...C3, maxAttemptsPerDay: 2, recipients: [PAYEE] });
  for (let i = 0; i < 2; i++) {
    const g = authorizeSpend(pay("1"), e, NOW + i);
    assert.ok(g.ok);
    if (g.ok) settleSpend(g, "reverted");
  }
  for (let i = 0; i < 2005; i++) authorizeSpend(pay("1", { recipient: "gloamr1.someone-else" }), e, NOW + 10 + i);
  const g = authorizeSpend(pay("1"), e, NOW + 5_000);
  assert.equal(g.ok, false);
  if (!g.ok) assert.equal(g.refusal.code, "over_attempts");
  const log = JSON.parse(read(e.GLOAM_SPEND_LOG!)).entries as { status: string }[];
  assert.equal(log.filter((x) => x.status === "reverted").length, 2);
});

test("get_limits shows the attempt and fee caps", () => {
  const e = setup({ ...C3, maxAttemptsPerDay: 50, maxGasPerDay: { ETH: "0.02" } });
  const r = limitsReport(e) as { maxAttemptsPerDay: number; maxGasPerDay: Record<string, string>; usageNote: string };
  assert.equal(r.maxAttemptsPerDay, 50);
  assert.equal(r.maxGasPerDay.ETH, "0.02");
  assert.equal(r.maxGasPerDay.USD, "50");
  assert.match(r.usageNote, /failed and reverted ones too/);
});

test("checkUsage: no fee cap where fees are not metered (a chain this build does not map)", () => {
  const loaded = loadPolicy(setup({ ...C3, maxGasPerDay: { USD: "0" } }), read);
  assert.ok(loaded.mode === "enforced");
  if (loaded.mode !== "enforced") return;
  assert.equal(checkUsage(loaded.policy, 0, [], NOW), null);
  assert.equal(checkUsage(loaded.policy, 999_999_999, [], NOW), null);
  assert.equal(checkUsage(loaded.policy, TEMPO.chainId, [], NOW)?.code, "over_gas");
});

// ------------------------------------------------------------------ the meter

test("GasMeter: gasUsed x effectiveGasPrice, once per transaction, only what the wallet paid", () => {
  const m = new GasMeter();
  assert.equal(feePaid({ gasUsed: 21_000n, effectiveGasPrice: 3n }), 63_000n);
  assert.equal(feePaid({}), 0n);
  m.add(receipt("0xAA", 21_000n, 3n), WALLET);
  m.add(receipt("0xaa", 21_000n, 3n), WALLET);
  assert.equal(m.wei, 63_000n, "the same transaction read twice adds once");
  m.add(receipt("0xbb", 50_000n, 2n, SPONSOR), WALLET);
  assert.equal(m.wei, 63_000n, "another account's send adds nothing");
  m.add(receipt("0xcc", 10_000n, 1n, WALLET, { feePayer: SPONSOR }), WALLET);
  assert.equal(m.wei, 63_000n, "a Tempo send whose fee a sponsor paid adds nothing");
  m.add(receipt("0xdd", 10_000n, 1n, SPONSOR, { feePayer: WALLET.toUpperCase().replace("0X", "0x") }), WALLET);
  assert.equal(m.wei, 73_000n, "the wallet as fee payer adds, whatever the case of the address");
  m.add(null, WALLET);
  assert.equal(m.wei, 73_000n);
});

test("walletTransfer meters every staged write of a post-quantum send, the reverted one too", async () => {
  const proof = `0x${"ab".repeat(152_000)}` as Hex;
  const args = [proof, `0x${"01".repeat(32)}`, `0x${"02".repeat(32)}`, [`0x${"03".repeat(32)}`, `0x${"04".repeat(32)}`]] as const;
  const plan = stagePlan(TEMPO.chainId, TEMPO.pool, encodeFunctionData({ abi: POOL_TRANSFER_ABI, functionName: "transfer", args }));
  assert.ok(plan, "a 152 KB proof is staged");
  const writes = plan!.writes.length;
  const sent: Hex[] = [];
  let n = 0;
  const signerWith = (revertAt: number | null) =>
    ({
      account: { address: WALLET },
      network: { chainId: TEMPO.chainId },
      walletClient: {
        sendTransaction: async () => {
          const h = `0x${(++n).toString(16).padStart(64, "0")}` as Hex;
          sent.push(h);
          return h;
        },
        writeContract: async () => {
          throw new Error("not this path");
        },
      },
      publicClient: {
        getCode: async ({ address }: { address: Address }) => (address.toLowerCase() === plan!.stage.toLowerCase() ? ("0x60" as Hex) : undefined),
        waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => ({
          transactionHash: hash,
          status: revertAt !== null && sent.indexOf(hash) === revertAt ? "reverted" : "success",
          gasUsed: 1_000_000n,
          effectiveGasPrice: 2n,
          from: WALLET,
        }),
      },
    }) as unknown as Signer;

  const meter = new GasMeter();
  const hash = await walletTransfer(signerWith(null), TEMPO.pool, args, meter);
  assert.equal(sent.length, writes + 1, "the writes, then the forward()");
  assert.equal(hash, sent.at(-1));
  assert.equal(meter.wei, BigInt(writes) * 2_000_000n, "each write's fee; the caller adds the forward()'s");

  sent.length = 0;
  const failing = new GasMeter();
  await assert.rejects(walletTransfer(signerWith(0), TEMPO.pool, args, failing), /reverted/);
  assert.equal(failing.wei, 2_000_000n, "a write that reverted still cost its fee");
});
