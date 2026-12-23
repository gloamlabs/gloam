/**
 * Payroll on Stellar: pay a list of private addresses from one private balance. Up to 25 people
 * are paid by one transaction, all of them or none (flow.ts "payroll"). The explorer shows how
 * many payments it made, rounded up to the next 5, and nobody and no amount.
 *
 * Pure rules and the run engine; the vault, the relay and storage are passed in (payrollSession
 * for the page's, payrollStore for storage). Checked by scripts/selftest-stellar-payroll.mts.
 *
 *  - The list: name, private address, amount (the reader every network's list goes through,
 *    starknetPrivacy/payroll parsePayeeList). Every row is checked before anyone is paid, and a
 *    bad one is skipped and says why.
 *  - Never twice: a payment is saved with a note it makes and the notes it spends before it goes
 *    to the relay. One left in flight (a closed tab, a lost answer) is settled by the vault's own
 *    history before anyone else is paid: its note is there, or its notes went elsewhere so it can
 *    never land, or the time it could still land in has passed with them unspent.
 *  - One transaction at a time: each spends the change of the one before it. One or two people
 *    left over are paid by ordinary payments, and so is everyone if the network won't take the
 *    larger proof.
 */
import { formatUnits } from "../solanaRings/payroll";
import { parsePayeeList, type DraftRow, type ParsedList, type PayeeText } from "../starknetPrivacy/payroll";
import type { StellarNetwork } from "../stellarNet";
import { MAX_LINES } from "./payrollMessage";

export type { DraftRow };

/** Most people per run: the relay sends so many a day. */
export const PAYROLL_MAX_ROWS = 100;
/** Most people one transaction pays. */
export const PEOPLE_TOGETHER = MAX_LINES;
/** Fewer than this are paid one by one: a payroll's transaction costs more than two payments. */
const TOGETHER_FROM = 3;
/** About how long one transaction takes, proof to landed, in seconds, for one person or for 25 (testnet, 23 December 2026). */
export const SECONDS_EACH = 25;
/**
 * How long after it is handed over a payment could still land: the request (110 s), the relay's own
 * limit (200 s) and the minute its last transaction stays valid, with some to spare.
 */
export const COULD_LAND_MS = 7 * 60_000;
export const LOOK_AGAIN_MS = 5_000;

// ------------------------------------------------------------------ the list

export function parseStellarPayroll(text: string, token: { decimals: number; symbol: string }, read: PayeeText["read"]): ParsedList {
  return parsePayeeList(text, token, {
    read,
    missing: "Add their private address on Stellar.",
    wrong: (v) =>
      /^G[A-Z2-7]{55}$/.test(v)
        ? "That is a public Stellar address. Use their private address from Gloam."
        : v.startsWith("gloamr")
          ? "That is a Gloam address for the other networks. Use their private address on Stellar."
          : "Not a full private address on Stellar. Ask them to copy it again.",
    keys: ["stellar_address", "stellar address", "stellar", "gloam address"],
    max: PAYROLL_MAX_ROWS,
  });
}

/** Flag what a list can't know: the payer's own address, and an amount over what one payment may move. */
export function checkRows(rows: readonly DraftRow[], own: string, maxSend: bigint, decimals: number, symbol: string): DraftRow[] {
  return rows.map((r) => {
    if (r.error) return r;
    if (r.address === own) return { ...r, error: "That is your own private address.", amount: null };
    if (r.amount !== null && r.amount > maxSend) return { ...r, error: `One payment is at most ${formatUnits(maxSend, decimals)} ${symbol}.`, amount: null };
    return r;
  });
}

export type DraftSummary = { ready: number; skipped: number; total: bigint; short: bigint };

export function summarize(rows: readonly DraftRow[], balance: bigint): DraftSummary {
  const good = rows.filter((r) => !r.error && r.amount !== null);
  const total = good.reduce((sum, r) => sum + r.amount!, 0n);
  return { ready: good.length, skipped: rows.length - good.length, total, short: total > balance ? total - balance : 0n };
}

/** How many of `people` waiting the next transaction pays, when one can pay `most`. */
export const nextGroup = (people: number, most = PEOPLE_TOGETHER): number => {
  const n = Math.min(people, most);
  return n >= TOGETHER_FROM ? n : Math.min(people, 1);
};

/** About how long paying `people` takes, in words. */
export function aboutTime(people: number, most = PEOPLE_TOGETHER): string {
  let transactions = 0;
  for (let left = people; left > 0; left -= nextGroup(left, most)) transactions++;
  const min = Math.ceil((transactions * SECONDS_EACH) / 60);
  return min <= 1 ? "about a minute" : `about ${min} minutes`;
}

/** Short form of a private address, with the end that tells two apart. */
export const shortTag = (a: string) => (a.length > 20 ? `${a.slice(0, 10)}...${a.slice(-6)}` : a);

// ------------------------------------------------------------------ the run

export type RowStatus = "queued" | "sending" | "checking" | "paid" | "skipped" | "not_paid";
export type RunRow = { line: number; name: string; address: string; amount: string; status: RowStatus; reason?: string; hash?: string };
/** The transaction handed to the relay and not settled yet, and the rows it pays. Decimal strings, so it stores as JSON. */
export type Inflight = { rows: number[]; payment: string; nullifiers: string[]; at: number };
export type PayrollRun = {
  v: 1;
  id: string;
  network: StellarNetwork;
  /** The vault it pays from: a run never resumes on another. */
  vault: string;
  createdAt: number;
  rows: RunRow[];
  inflight: Inflight | null;
  state: "running" | "paused" | "done";
  error?: string;
  /** The saved schedule's payday this run covers. */
  schedule?: { id: string; payday: string };
};

export function newRun(a: { id: string; network: StellarNetwork; vault: string; rows: readonly DraftRow[]; now: number; schedule?: PayrollRun["schedule"] }): PayrollRun {
  return {
    v: 1,
    id: a.id,
    network: a.network,
    vault: a.vault,
    createdAt: a.now,
    rows: a.rows.map((r) => {
      const good = !r.error && r.amount !== null;
      return {
        line: r.line,
        name: r.name,
        address: r.address,
        amount: good ? r.amount!.toString() : "0",
        status: good ? "queued" : "skipped",
        ...(r.error ? { reason: r.error } : {}),
      };
    }),
    inflight: null,
    state: "paused",
    ...(a.schedule ? { schedule: a.schedule } : {}),
  };
}

export type RunCounts = { paid: number; toPay: number; skipped: number; paidAmount: bigint; total: bigint };

export function runCounts(run: PayrollRun): RunCounts {
  const c: RunCounts = { paid: 0, toPay: 0, skipped: 0, paidAmount: 0n, total: 0n };
  for (const r of run.rows) {
    if (r.status === "skipped") {
      c.skipped++;
      continue;
    }
    c.total += BigInt(r.amount);
    if (r.status === "paid") {
      c.paid++;
      c.paidAmount += BigInt(r.amount);
    } else if (r.status !== "not_paid") c.toPay++;
  }
  return c;
}

/** Someone is still to pay, or one payment isn't settled. */
export const runOpen = (run: PayrollRun): boolean =>
  run.inflight !== null || run.rows.some((r) => r.status === "queued" || r.status === "sending" || r.status === "checking");

/** End a paused run early: whoever isn't paid stays unpaid. Refused while a payment may still land. */
export function closeRun(run: PayrollRun): PayrollRun {
  if (run.inflight) throw new Error("The last payment may still land. Resume to check it first.");
  return { ...run, state: "done", error: undefined, rows: run.rows.map((r) => (r.status === "queued" ? { ...r, status: "not_paid" as const } : r)) };
}

/** A run's people as a list again, to pay the same team next time. */
export function runAsList(run: PayrollRun, decimals: number): string {
  const rows = run.rows.filter((r) => r.status !== "skipped");
  return ["name,address,amount", ...rows.map((r) => [r.name, r.address, formatUnits(BigInt(r.amount), decimals)].map(csvCell).join(","))].join("\n");
}

// ------------------------------------------------------------------ engine

/** The relay said no before anything was sent. `code`: its own word for why. */
export type Refusal = { code: string; message: string };

export type PayrollDeps = {
  /** Resolves once the run is stored. */
  save(run: PayrollRun): Promise<void>;
  /** The most people one transaction can pay on this vault (1: it takes no payrolls). */
  most: number;
  /**
   * Pay these people in one transaction, all or none: any moves of the account to itself it needs
   * first, then the payment. `proved` is called with it once proven, and must resolve before it is
   * sent; if it throws, nothing is sent. Gives the transaction, or null when it landed and that
   * isn't known.
   */
  pay(to: readonly { address: string; amount: bigint }[], proved: (p: { payment: string; nullifiers: string[] }) => Promise<void>): Promise<string | null>;
  /** What became of a payment, by the vault's history. */
  fate(p: Inflight): Promise<"landed" | "never" | "open">;
  /** Why nothing was sent, when the relay refused; null for any other failure. */
  refusal(e: unknown): Refusal | null;
  message(e: unknown): string;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** Asked between payments: pause after the current one. */
  stopRequested(): boolean;
  onChange?(run: PayrollRun): void;
};

export const SAVE_FAILED = "This browser couldn't save the run, so the next payment wasn't sent. Free some space and resume.";
export const ELSEWHERE = "Your balance is being spent somewhere else too. Finish there, then resume.";
export const STILL_LANDING = "The last payment may still be landing. Resume in a few minutes to check it.";

/** Refusals that pass on their own: the notes had just moved, or the relay was busy for a moment. */
const PASSING = new Set(["stale", "busy", "relay_failed", "relay_unavailable"]);
const TRIES = 3;

/** To just past the next minute, when the relay's count for a minute starts again. */
export const toNextMinute = (now: number) => 60_000 - (now % 60_000) + 1_500;

/**
 * Pay a run's waiting rows, settling a payment left in flight first. Returns when everyone is
 * settled or the run paused itself (`run.error` says why, unless it was asked to stop).
 */
export async function runPayroll(run: PayrollRun, deps: PayrollDeps): Promise<PayrollRun> {
  const keep = async () => {
    deps.onChange?.(run);
    // Not fatal here: what has to be stored is stored before a payment is sent, below.
    await deps.save(run).catch(() => undefined);
  };
  const pause = async (error?: string) => {
    run.state = "paused";
    run.error = error;
    await keep();
    return run;
  };
  const set = (rows: readonly number[], patch: Partial<RunRow>) => {
    for (const i of rows) run.rows[i] = { ...run.rows[i]!, ...patch };
  };

  run.state = "running";
  run.error = undefined;
  await keep();
  let passing = 0, lost = 0, most = deps.most;

  for (;;) {
    // 1. Settle the payment in flight before anyone else is paid.
    if (run.inflight) {
      const f = run.inflight;
      set(f.rows, { status: "checking" });
      deps.onChange?.(run);
      const asked = deps.now();
      let is: Awaited<ReturnType<PayrollDeps["fate"]>>;
      try {
        is = await deps.fate(f);
      } catch (e) {
        return pause(deps.message(e));
      }
      // Asked after it could last land, and still not there: it never was sent, or never got in.
      if (is === "open" && asked - f.at < COULD_LAND_MS) {
        if (deps.stopRequested()) return pause(STILL_LANDING);
        await deps.sleep(LOOK_AGAIN_MS);
        continue;
      }
      run.inflight = null;
      set(f.rows, is === "landed" ? { status: "paid", reason: undefined } : { status: "queued" });
      if (is !== "landed" && ++lost >= TRIES) return pause(ELSEWHERE);
      await keep();
      continue;
    }

    // 2. The next people.
    if (deps.stopRequested()) return pause();
    const waiting = run.rows.flatMap((r, i) => (r.status === "queued" ? [i] : []));
    const next = waiting.slice(0, nextGroup(waiting.length, most));
    if (!next.length) {
      run.state = "done";
      run.error = undefined;
      await keep();
      return run;
    }
    set(next, { status: "sending", reason: undefined });
    deps.onChange?.(run);
    let unsaved = false;
    try {
      const hash = await deps.pay(next.map((i) => ({ address: run.rows[i]!.address, amount: BigInt(run.rows[i]!.amount) })), async (p) => {
        run.inflight = { rows: next, ...p, at: deps.now() };
        try {
          await deps.save(run);
        } catch (e) {
          run.inflight = null;
          unsaved = true;
          throw e;
        }
      });
      run.inflight = null;
      set(next, { status: "paid", ...(hash ? { hash } : {}) });
      passing = lost = 0;
      await keep();
    } catch (e) {
      const no = deps.refusal(e);
      // Its notes are spent already: the vault says by whom, so step 1 decides, not this answer.
      if (run.inflight && (!no || no.code === "already_spent")) continue;
      const refused = run.inflight;
      run.inflight = null;
      set(next, { status: "queued" });
      if (unsaved) return pause(SAVE_FAILED);
      // A large proof the network keeps turning down: the rest are paid one by one.
      if (no?.code === "relay_failed" && next.length > 1 && passing >= 1) most = 1;
      if (!no || (no.code !== "rate_limited" && !PASSING.has(no.code)) || ++passing > TRIES) return pause(no?.message ?? deps.message(e));
      await keep();
      if (deps.stopRequested()) return pause();
      await deps.sleep(no.code === "rate_limited" ? toNextMinute(deps.now()) : 6_000);
      // The relay had this one and says it couldn't send it. Nobody is paid again on its word alone.
      if (refused && no.code === "relay_failed") {
        try {
          if ((await deps.fate(refused)) === "landed") {
            set(next, { status: "paid", reason: undefined });
            passing = lost = 0;
            await keep();
          }
        } catch (e) {
          return pause(deps.message(e));
        }
      }
    }
  }
}

// ------------------------------------------------------------------ results and storage

/** A cell a spreadsheet would run as a formula gets an apostrophe in front, so it reads as text. */
function csvCell(v: string): string {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const CSV_STATUS: Record<RowStatus, string> = {
  queued: "waiting",
  sending: "checking",
  checking: "checking",
  paid: "paid",
  skipped: "skipped",
  not_paid: "not paid",
};

/** The run as a CSV: row, name, address, amount, asset, status, transaction, reason. */
export function resultsCsv(run: PayrollRun, token: { decimals: number; symbol: string }): string {
  const lines = run.rows.map((r) =>
    [
      String(r.line),
      r.name,
      r.address,
      r.status === "skipped" ? "" : formatUnits(BigInt(r.amount), token.decimals),
      token.symbol,
      CSV_STATUS[r.status],
      r.hash ?? "",
      r.status === "paid" ? "" : (r.reason ?? ""),
    ]
      .map(csvCell)
      .join(",")
  );
  return ["row,name,address,amount,asset,status,transaction,reason", ...lines].join("\n");
}

const digits = (v: unknown): v is string => typeof v === "string" && /^\d{1,78}$/.test(v);

/** Whether `v` is a run this version can resume: what storage hands back is checked before use. */
export function isRun(v: unknown): v is PayrollRun {
  const r = v as Partial<PayrollRun> | null;
  if (!r || r.v !== 1 || typeof r.id !== "string" || typeof r.vault !== "string" || typeof r.createdAt !== "number") return false;
  if ((r.network !== "mainnet" && r.network !== "testnet") || !Array.isArray(r.rows)) return false;
  if (!r.rows.every((x) => x && typeof x.name === "string" && typeof x.address === "string" && digits(x.amount) && x.status in CSV_STATUS)) return false;
  const f = r.inflight;
  return (
    f === null ||
    (typeof f === "object" && Array.isArray(f.rows) && f.rows.length > 0 && new Set(f.rows).size === f.rows.length && f.rows.every((i) => Number.isInteger(i) && i >= 0 && i < r.rows!.length) && digits(f.payment) && typeof f.at === "number" && Array.isArray(f.nullifiers) && f.nullifiers.length > 0 && f.nullifiers.every(digits))
  );
}
