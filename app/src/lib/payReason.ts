/**
 * "What was this for?": one optional tap after a private payment, so Gloam can
 * learn what people use privacy for without learning who, how much or when.
 *
 * The answer is one of a fixed list. It leaves this browser as that answer and
 * mainnet or testnet, nothing else: no wallet, amount, network, recipient,
 * transaction, id or time. The server adds 1 to one running total
 * (lib/payReasonStore).
 *
 * Timing: an answer waits here for a few minutes, picked at random, and goes
 * out then (or on the next visit), so it never lines up with the relay call
 * that made the payment. The same way lib/people sends its counts.
 *
 * Asked rarely: not again for 30 days after an answer or a "no thanks", or for
 * 7 days after it was left alone. That memory stays in this browser.
 */
import { readDemo } from "./demoFlag";

export const PAY_REASONS = [
  ["person", "Paying someone"],
  ["work", "Work or payroll"],
  ["own", "Moving my own money"],
  ["trade", "Trading"],
  ["test", "Just testing"],
] as const;

export type PayReason = (typeof PAY_REASONS)[number][0];
export type PayReasonEnv = "mainnet" | "testnet";

export function isPayReason(v: unknown): v is PayReason {
  return typeof v === "string" && PAY_REASONS.some(([id]) => id === v);
}

const KEY = "gloam.payReason.v1";
/** After an answer or a "no thanks". */
export const ASK_AGAIN_MS = 30 * 86_400_000;
/** After it showed and was left alone. */
export const IGNORED_MS = 7 * 86_400_000;
const DELAY_MIN_MS = 2 * 60_000;
const DELAY_MAX_MS = 10 * 60_000;

/** `next` is when to ask again; `held` is an answer still waiting to go out. */
type Local = { next: number; held: { a: PayReason; env: PayReasonEnv; due: number } | null };

function load(): Local {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Local | null;
    if (v && typeof v.next === "number") {
      const h = v.held;
      const ok = h && isPayReason(h.a) && (h.env === "mainnet" || h.env === "testnet") && typeof h.due === "number";
      return { next: v.next, held: ok ? h : null };
    }
  } catch {
    /* fall through */
  }
  return { next: 0, held: null };
}

function save(v: Local): boolean {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(v));
    return true;
  } catch {
    return false;
  }
}

/** Whether to show the question now. Never where it couldn't remember being asked. */
export function shouldAskPayReason(now = Date.now()): boolean {
  // a recording demo is filmed: no question in the shot
  if (typeof window === "undefined" || readDemo()) return false;
  const v = load();
  // a clock set back would otherwise silence it for good
  if (v.next > now && v.next - now <= ASK_AGAIN_MS) return false;
  return save(v);
}

/** It is on screen: left alone, it waits a week. */
export function sawPayReason(now = Date.now()) {
  if (typeof window === "undefined") return;
  save({ ...load(), next: now + IGNORED_MS });
}

function post(a: PayReason, env: PayReasonEnv) {
  try {
    const body = JSON.stringify({ a, env });
    if (navigator.sendBeacon?.("/api/pay-reason", new Blob([body], { type: "application/json" }))) return;
    void fetch("/api/pay-reason", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
  } catch {
    /* counting never gets in the way */
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;

function flush() {
  timer = null;
  const v = load();
  if (!v.held) return;
  if (v.held.due > Date.now()) return schedule();
  const { a, env } = v.held;
  // forgotten first: if that fails it isn't sent, so an answer never counts twice
  if (save({ ...v, held: null })) post(a, env);
}

function schedule() {
  const { held } = load();
  if (timer || !held) return;
  // one left from an earlier visit goes out a little after the page opens, not on load
  timer = setTimeout(flush, Math.max(held.due - Date.now(), 5_000 + Math.floor(Math.random() * 25_000)));
}

/** They picked an answer. */
export function answerPayReason(a: PayReason, testnet: boolean) {
  if (typeof window === "undefined") return;
  const now = Date.now();
  const due = now + DELAY_MIN_MS + Math.floor(Math.random() * (DELAY_MAX_MS - DELAY_MIN_MS));
  save({ next: now + ASK_AGAIN_MS, held: { a, env: testnet ? "testnet" : "mainnet", due } });
  schedule();
}

/** They closed the question. Nothing is sent. */
export function skipPayReason() {
  if (typeof window === "undefined") return;
  save({ ...load(), next: Date.now() + ASK_AGAIN_MS });
}

/** Picks up an answer still waiting from an earlier visit. Call once when the app opens. */
export function resumePayReason() {
  if (typeof window === "undefined" || readDemo()) return;
  schedule();
}
