/**
 * "What was this for?": one optional tap after a private payment, by
 * gloam.trade's rules (web lib/payReason). The answer is one of a fixed list
 * and leaves the phone as that answer and "mainnet", nothing else: no wallet,
 * amount, network, recipient, transaction, id or time. The server adds 1 to
 * one running total.
 *
 * An answer waits here a few minutes, picked at random, so it never lines up
 * with the relay call that made the payment. If the app closes first it goes
 * out some seconds after the app next opens.
 *
 * Asked rarely: not again for 30 days after an answer or a "No thanks", or for
 * 7 days after it was left alone. Only this phone remembers that.
 *
 * Storage, clock and network are handed in, so the self-test runs the real thing.
 */
export const PAY_REASONS = [
  ['person', 'Paying someone'],
  ['work', 'Work or payroll'],
  ['own', 'Moving my own money'],
  ['trade', 'Trading'],
  ['test', 'Just testing'],
] as const;

export type PayReason = (typeof PAY_REASONS)[number][0];

/** After an answer or a "No thanks". */
export const ASK_AGAIN_MS = 30 * 86_400_000;
/** After it showed and was left alone. */
export const IGNORED_MS = 7 * 86_400_000;
export const DELAY_MIN_MS = 2 * 60_000;
export const DELAY_MAX_MS = 10 * 60_000;

/** `next` is when to ask again; `held` is an answer still waiting to go out. */
type Kept = { next: number; held: { a: PayReason; due: number } | null };

export type PayReasonDeps = {
  /** What was kept, or null when there is nothing. Throws when it can't be read. */
  read: () => Promise<string | null>;
  /** Throws when it wasn't kept. */
  write: (v: string) => Promise<void>;
  post: (body: string) => void;
  now?: () => number;
  random?: () => number;
  later?: (run: () => void, ms: number) => void;
};

function parse(raw: string | null): Kept {
  try {
    const v = JSON.parse(raw ?? 'null') as Kept | null;
    if (v && typeof v.next === 'number') {
      const h = v.held;
      return { next: v.next, held: h && PAY_REASONS.some(([id]) => id === h.a) && typeof h.due === 'number' ? { a: h.a, due: h.due } : null };
    }
  } catch {
    /* unreadable: as if never asked */
  }
  return { next: 0, held: null };
}

export function createPayReason({ read, write, post, now = Date.now, random = Math.random, later = (run, ms) => void setTimeout(run, ms) }: PayReasonDeps) {
  // Null until this phone's memory is read: until then it never asks.
  let kept: Kept | null = null;
  let waiting = false;

  const keep = (v: Kept) => {
    kept = v;
    return write(JSON.stringify(v));
  };

  function schedule() {
    if (waiting || !kept?.held) return;
    waiting = true;
    // One left from an earlier visit goes out a little after the app opens, not as it opens.
    later(() => void flush(), Math.max(kept.held.due - now(), 5_000 + Math.floor(random() * 25_000)));
  }

  async function flush() {
    waiting = false;
    const held = kept?.held;
    if (!kept || !held) return;
    if (held.due > now()) return schedule();
    try {
      // Forgotten first: if that fails it isn't sent, so an answer never counts twice.
      await keep({ ...kept, held: null });
    } catch {
      return;
    }
    post(JSON.stringify({ a: held.a, env: 'mainnet' }));
  }

  return {
    /** Once, when the app opens: reads what was kept and picks up an answer still waiting. */
    async start() {
      if (kept) return;
      try {
        kept = parse(await read());
      } catch {
        return;
      }
      schedule();
    },
    /** Whether to show the question now. */
    due(): boolean {
      if (!kept) return false;
      // A clock set back would otherwise silence it for good.
      return !(kept.next > now() && kept.next - now() <= ASK_AGAIN_MS);
    },
    /** It is on screen: left alone, it waits a week. */
    saw() {
      if (kept) keep({ ...kept, next: now() + IGNORED_MS }).catch(() => {});
    },
    answer(a: PayReason) {
      if (!kept) return;
      const due = now() + DELAY_MIN_MS + Math.floor(random() * (DELAY_MAX_MS - DELAY_MIN_MS));
      keep({ next: now() + ASK_AGAIN_MS, held: { a, due } }).catch(() => {});
      schedule();
    },
    /** Nothing is sent. */
    skip() {
      if (kept) keep({ ...kept, next: now() + ASK_AGAIN_MS }).catch(() => {});
    },
  };
}
