/**
 * Whether a hidden page (the prover's, the chains') is still there, so nothing
 * waits on one that is gone. iOS ends hidden pages while the app is in the
 * background and is meant to say so; a page can also stop loading, or stop
 * answering, without a word. A page that doesn't load, or doesn't answer a ping,
 * is `lost`, and its host starts a new one.
 *
 * A page answers nothing while it makes a proof (one thread), so one asked while
 * it has work gets far longer than an idle one. Time in the background counts for
 * nothing: page and app are both stopped then.
 */
export const LOAD_MS = 20_000;
/** A ping to a page with no work. */
export const IDLE_MS = 8_000;
/** A ping to a page that was given work first. */
export const BUSY_MS = 60_000;
/** How long a page with work may be silent before it is asked. */
const QUIET_MS = 10_000;

export type PageLife = {
  /** Its page said it is ready. */
  ready: () => void;
  /** It said anything at all. */
  heard: () => void;
  /** The app came to the front (`true`) or left it. */
  front: (on: boolean) => void;
  /** Called every second or two. */
  tick: () => void;
};

export function pageLife(o: { ping: () => void; busy: () => boolean; lost: () => void; now?: () => number }): PageLife {
  const now = o.now ?? Date.now;
  let up = false;
  let on = true;
  let over = false;
  /** When it started loading, or last said something. */
  let since = now();
  let asked: { at: number; limit: number } | null = null;

  const ask = () => {
    asked = { at: now(), limit: o.busy() ? BUSY_MS : IDLE_MS };
    o.ping();
  };
  return {
    ready() {
      up = true;
      since = now();
      asked = null;
    },
    heard() {
      since = now();
      asked = null;
    },
    front(active) {
      const back = active && !on;
      on = active;
      if (!back || over) return;
      since = now();
      if (up) ask();
    },
    tick() {
      if (!on || over) return;
      const gone = asked ? now() - asked.at > asked.limit : !up && now() - since > LOAD_MS;
      if (gone) {
        over = true;
        o.lost();
      } else if (up && !asked && o.busy() && now() - since > QUIET_MS) ask();
    },
  };
}
