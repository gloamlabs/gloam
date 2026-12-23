/**
 * Network calls that always end. On Android the app's network client has no time
 * limit of its own, so a call whose connection dies quietly waits for good, and
 * the screen with it. A limit here covers the whole answer, not only its first
 * byte, and holds even where stopping the call does nothing.
 */

/** Reads and quotes: slow phone networks included. */
export const READ_MS = 30_000;
/** Saving the backup (up to a megabyte on its way up), and anything a wallet signs. */
export const SAVE_MS = 60_000;
/** The relay's own limit is 60 s: past this it has finished, whatever it did. */
export const RELAY_MS = 75_000;

export class TookTooLong extends Error {
  constructor(message = 'That took too long. Check your connection and try again.') {
    super(message);
    this.name = 'TookTooLong';
  }
}

/** Runs `job` for at most `ms`. Past that it is told to stop, and whatever it does, the wait is over: TookTooLong. */
export async function withLimit<T>(ms: number, job: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => {
    timer = setTimeout(() => {
      no(new TookTooLong());
      stop.abort();
    }, ms);
  });
  try {
    return await Promise.race([job(stop.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** What came back. `json` is null when the answer wasn't JSON, or was cut short. */
export type TimedReply = { ok: boolean; status: number; json: unknown };

/** A JSON call to gloam.trade, answer and all, inside `ms`. */
export const timedFetch = (url: string, init: RequestInit = {}, ms: number = READ_MS): Promise<TimedReply> =>
  withLimit(ms, async (signal) => {
    const res = await fetch(url, { ...init, signal });
    return { ok: res.ok, status: res.status, json: await res.json().catch(() => null) };
  });
