/**
 * The quiet look for a new payment while the app is open: the vault's history is read again now and
 * then, the same read for everyone, and nothing on screen moves unless something came.
 *
 * It starts at half a minute, waits longer each time nothing is new, stops while the tab is hidden
 * or offline, and looks at once when the person comes back to it. While an add is on its way it
 * looks every few seconds instead.
 *
 * Pure but for the page passed in. Checked by scripts/selftest-stellar-quiet.mts.
 */
export const FIRST_MS = 30_000;
export const MOST_MS = 5 * 60_000;
export const SOON_MS = 8_000;
const GROW = 1.5;

export type QuietPage = {
  now(): number;
  /** Seen by the person, and online. */
  awake(): boolean;
  /** Call `fn` when that may have changed. Returns how to stop. */
  onWake(fn: () => void): () => void;
  after(ms: number, fn: () => void): () => void;
};

const browser = (): QuietPage => ({
  now: () => Date.now(),
  awake: () => document.visibilityState === "visible" && navigator.onLine !== false,
  onWake: (fn) => {
    document.addEventListener("visibilitychange", fn);
    window.addEventListener("online", fn);
    window.addEventListener("offline", fn);
    return () => {
      document.removeEventListener("visibilitychange", fn);
      window.removeEventListener("online", fn);
      window.removeEventListener("offline", fn);
    };
  },
  after: (ms, fn) => {
    const t = window.setTimeout(fn, ms);
    return () => window.clearTimeout(t);
  },
});

/** Look again and again until stopped. `look`: whether anything was new; a throw counts as nothing. `soon`: something is on its way. */
export function quietCheck(o: { look(): Promise<boolean>; soon(): boolean }, page: QuietPage = browser()): () => void {
  let wait = FIRST_MS;
  let last = page.now();
  let looking = false;
  let stopped = false;
  let cancel = () => {};
  const plan = () => {
    cancel();
    if (stopped || looking || !page.awake()) return;
    const every = o.soon() ? SOON_MS : wait;
    cancel = page.after(Math.max(0, last + every - page.now()), () => void look());
  };
  const look = async () => {
    if (stopped || looking || !page.awake()) return;
    looking = true;
    const found = await o.look().catch(() => false);
    looking = false;
    last = page.now();
    wait = found ? FIRST_MS : Math.min(MOST_MS, wait * GROW);
    plan();
  };
  const off = page.onWake(() => {
    // Back after a while: at once. A quick glance away changes nothing.
    if (page.awake()) wait = FIRST_MS;
    plan();
  });
  plan();
  return () => {
    stopped = true;
    cancel();
    off();
  };
}
