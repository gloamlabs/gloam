/**
 * Spare claim links on Starknet: the next link's one-time account made and
 * opened ahead, in the background, so Create link only pays into it.
 *
 * A claim link takes three steps (lib/starknetPrivacy/claimSession): the relay
 * deploys a new one-time account, its open (its viewing key and its own
 * channel) is its first proof, and the sender's payment into it is the
 * second. The first two need nothing from the sender, so a spare runs them
 * before anyone asks: Create takes the spare, keeps it under Sent links and
 * pays it. One proof then instead of two, and no deploy to wait for.
 *
 *  - At most one per private account in this browser, and only for an account
 *    that sent a claim link from here before (its Sent links aren't empty), with
 *    the relay sending moves: someone who never makes links never costs the
 *    relay a deploy, an open or a proof. A spare holds no money until it is paid,
 *    and it is paid only once it has been taken out of this list.
 *  - Kept as Sent links are: sealed with the account (payrollStore sealedList,
 *    a domain of its own), in this browser only, and kept before anything is
 *    sent for it. A tab closed while it was being made leaves it half made,
 *    never an account nobody holds: the next visit finishes it (its deploy and
 *    open are safe to run again), once what that tab may have sent had time
 *    to land (SPARE_IN_FLIGHT_MS).
 *  - Tabs (Web Locks): one tab makes it at a time, and taking it has a lock of
 *    its own, never held while it is made. A take checks the spare (its account
 *    still open, on this pool, at the address its secret gives), removes it from
 *    the list (the removal reads back before it returns), and only then is it
 *    kept under Sent links, so two tabs never pay into the same one. A tab that
 *    finds the take lock held gets none and makes its link in full. Without Web
 *    Locks no spare is made or used.
 *  - Quietly: making one never throws and nothing waits on it; Create with no
 *    ready spare makes its link as it always has. A spare that fails waits
 *    longer after each failure before it is tried again (retryAt), and is tried
 *    only when something asks for one (the account opening, the link form, a
 *    link made): never in a loop.
 */
import { sameStarknetAddress, type StarknetNetwork } from "./config";
import { sealedList, type RunCipher, type RunStorage } from "./payrollStore";

export const SPARE_LINK_DOMAIN = "gloam/starknet-spare-link/v1\n";

/** How long a spare left half made by a tab that closed is left alone: what it sent may still land (the session's CONFIRM_MS). */
export const SPARE_IN_FLIGHT_MS = 5 * 60_000;
/** The wait after each failure in a row before it is tried again; the last one repeats. */
export const SPARE_RETRY_MS = [5 * 60_000, 30 * 60_000, 3 * 3_600_000, 12 * 3_600_000] as const;
/** Longest Create waits on the check that its spare is still open; past it the spare stays and the link is made in full. */
export const SPARE_CHECK_MS = 8_000;

export type StarknetSpareLink = {
  v: 1;
  id: string;
  network: StarknetNetwork;
  /** The private account it is kept for. */
  owner: string;
  /** The pool its account is opened on. */
  pool: string;
  /** The link's secret, hex (16 bytes), as Sent links keep it. */
  secret: string;
  /** 2: its account's seed names its network (claimLink claimSeedV2). */
  seed?: 2;
  /** The one-time account's address. */
  address: string;
  createdAt: number;
  /** "new": kept, its account not open yet (it may be deployed). "ready": open, with `openBlock`. */
  state: "new" | "ready";
  /** The block its open landed in, or a later one (the head when it was found open already). */
  openBlock?: number;
  /** When a tab last started making it; cleared when that try ends. */
  startedAt?: number;
  /** Failures in a row, and when it may be tried again. */
  fails?: number;
  retryAt?: number;
};

const count = (x: unknown) => x === undefined || (typeof x === "number" && Number.isSafeInteger(x) && x >= 0);

export function isSpareLink(v: unknown): v is StarknetSpareLink {
  const l = v as Partial<StarknetSpareLink> | null;
  return (
    Boolean(l) &&
    l!.v === 1 &&
    typeof l!.id === "string" &&
    (l!.network === "mainnet" || l!.network === "sepolia" || l!.network === "devnet") &&
    typeof l!.owner === "string" &&
    typeof l!.pool === "string" &&
    /^0x[0-9a-fA-F]{1,64}$/.test(l!.pool) &&
    typeof l!.secret === "string" &&
    /^[0-9a-f]{32}$/.test(l!.secret) &&
    (l!.seed === undefined || l!.seed === 2) &&
    typeof l!.address === "string" &&
    /^0x[0-9a-f]{1,64}$/.test(l!.address) &&
    typeof l!.createdAt === "number" &&
    (l!.state === "new" || l!.state === "ready") &&
    count(l!.openBlock) &&
    count(l!.startedAt) &&
    count(l!.fails) &&
    count(l!.retryAt) &&
    // ready means its open block is known: the payment into it proves after it
    (l!.state !== "ready" || (l!.openBlock ?? 0) > 0)
  );
}

export function spareLinksKey(network: StarknetNetwork, owner: string): string {
  return `gloam:starknet-spare-link:v1:${network}:${BigInt(owner).toString(16)}`;
}

/** This account's spare (a list that holds one), sealed in this browser. Every record is kept: none holds money. */
export function spareStore(opts: { key: string; cipher: RunCipher; storage?: RunStorage }) {
  return sealedList<StarknetSpareLink>({ ...opts, domain: SPARE_LINK_DOMAIN, isItem: isSpareLink, keep: () => true, keepOthers: 0 });
}

export type SpareStore = ReturnType<typeof spareStore>;

/** Web Locks, as a spare uses them: exclusive, and never waited for (`ifAvailable`). */
export type SpareLocks = {
  request<T>(name: string, options: { ifAvailable: true }, fn: (lock: unknown) => Promise<T>): Promise<T>;
};

/** The browser's Web Locks, or null where there are none (then no spare is made or used). */
export function webLocks(): SpareLocks | null {
  const l = (globalThis.navigator as { locks?: SpareLocks } | undefined)?.locks;
  return l && typeof l.request === "function" ? l : null;
}

/** The spare's secret no longer gives its address (another account class): it can't be used, so it is dropped. */
export class SpareGone extends Error {
  override readonly name = "SpareGone";
  constructor() {
    super("This spare link's account isn't the one its secret gives here.");
  }
}

export type SpareDeps = {
  store: Pick<SpareStore, "load" | "save" | "remove" | "edit">;
  network: StarknetNetwork;
  owner: string;
  pool: string;
  locks: SpareLocks | null;
  /** Whether a spare is wanted now: this account sent a claim link from this browser before, and the relay sends moves. */
  wanted(): Promise<boolean>;
  /** A new link's secret (hex), its seed tag and its one-time account's address. Nothing is sent. */
  newKey(): Promise<{ secret: string; seed?: 2; address: string }>;
  /**
   * Deploy the spare's account (when it isn't) and open it: the block its open
   * landed in, or 0 when it was open already. Throws SpareGone when its secret
   * no longer gives its address.
   */
  open(spare: StarknetSpareLink): Promise<number>;
  /** The chain's head block. */
  head(): Promise<number>;
  /** Whether the spare's account is open on the pool, at the address its secret gives. Throws when the node can't say. */
  check(spare: StarknetSpareLink): Promise<boolean>;
  now(): number;
  /** Longest a take waits on `check` (SPARE_CHECK_MS). Tests pass a short one. */
  checkMs?: number;
};

export type SpareOutcome =
  /** No Web Locks here: spares are off. */
  | "off"
  /** Not wanted (no link sent from here before, or the relay sends no moves). */
  | "not_needed"
  /** Another tab (or this one) is making it now. */
  | "busy"
  /** One is ready already. */
  | "ready"
  /** Made (or finished) now. */
  | "made"
  /** Waiting: after a failure, or for what a closed tab sent to land. */
  | "waiting"
  /** It can't be used here (another account class): dropped. The next ask makes a new one. */
  | "dropped"
  | "failed";

/** Relay and prover answers that last the day: tried again only after the longest wait. */
function dayLimit(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === "rate_limited" || code === "relay_day_used" || code === "moves_off") return true;
  const m = e instanceof Error ? e.message : String(e);
  return /Starknet is busy|too many requests|rate.?limit/i.test(m);
}

/** When a spare that failed `fails` times in a row (this one included, after `e`) may be tried again. */
export function spareRetryAt(now: number, fails: number, e?: unknown): number {
  const at = dayLimit(e) ? SPARE_RETRY_MS.length : Math.max(1, Math.min(fails, SPARE_RETRY_MS.length));
  return now + SPARE_RETRY_MS[at - 1]!;
}

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

const hex8 = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");

/** The spare of one private account: make it, say whether it is ready, take it. */
export function spareLinks(d: SpareDeps) {
  const who = `${d.network}:${BigInt(d.owner).toString(16)}`;
  const makeLock = `gloam-starknet-spare-make:${who}`;
  const takeLock = `gloam-starknet-spare-take:${who}`;
  const mine = (x: StarknetSpareLink) => x.network === d.network && sameStarknetAddress(x.owner, d.owner);
  const usable = (x: StarknetSpareLink) => mine(x) && x.state === "ready" && (x.openBlock ?? 0) > 0 && sameStarknetAddress(x.pool, d.pool);

  /** Open `s` (deployed when it isn't), then mark it ready with its open block. Never throws. */
  async function make(s: StarknetSpareLink): Promise<SpareOutcome> {
    try {
      // Before anything is sent: a tab closed from here on leaves this mark, and the next visit waits for what it sent.
      await d.store.edit(s.id, (x) => ({ ...x, startedAt: d.now() }));
    } catch {
      return "failed";
    }
    try {
      const landed = await d.open(s);
      const openBlock = landed > 0 ? landed : await d.head();
      await d.store.edit(s.id, (x) => ({ ...x, state: "ready", openBlock, startedAt: undefined, fails: undefined, retryAt: undefined }));
      return "made";
    } catch (e) {
      if (e instanceof SpareGone) {
        await d.store.remove(s.id).catch(() => undefined);
        return "dropped";
      }
      const fails = (s.fails ?? 0) + 1;
      await d.store.edit(s.id, (x) => ({ ...x, startedAt: undefined, fails, retryAt: spareRetryAt(d.now(), fails, e) })).catch(() => undefined);
      return "failed";
    }
  }

  /**
   * Make the spare when it is wanted and there is none, or finish one left half
   * made. One tab at a time; never throws, never retried here.
   */
  async function prepare(): Promise<SpareOutcome> {
    if (!d.locks) return "off";
    try {
      return await d.locks.request(makeLock, { ifAvailable: true }, async (lock) => {
        if (!lock) return "busy";
        const all = (await d.store.load()).filter(mine);
        let s = all.find(usable) ?? all[0] ?? null;
        if (s && usable(s)) return "ready";
        if (!(await d.wanted())) return "not_needed";
        const now = d.now();
        if (s) {
          if (s.retryAt !== undefined && now < s.retryAt) return "waiting";
          // Half made by a tab that closed: what it sent may still land. Finished once that had time.
          if (s.startedAt !== undefined && now - s.startedAt < SPARE_IN_FLIGHT_MS) return "waiting";
          if (!sameStarknetAddress(s.pool, d.pool)) {
            // Opened on a pool that isn't this network's now: the same account is opened on this one.
            const pool = d.pool;
            await d.store.edit(s.id, (x) => ({ ...x, pool, state: "new", openBlock: undefined }));
            s = { ...s, pool, state: "new", openBlock: undefined };
          }
          return make(s);
        }
        const k = await d.newKey();
        const fresh: StarknetSpareLink = {
          v: 1,
          id: `sns-${hex8()}`,
          network: d.network,
          owner: d.owner,
          pool: d.pool,
          secret: k.secret,
          ...(k.seed === 2 ? { seed: 2 as const } : {}),
          address: k.address,
          createdAt: now,
          state: "new",
        };
        // Kept before anything is sent for it, so a closed tab never leaves an account nobody holds.
        await d.store.save(fresh);
        return make(fresh);
      });
    } catch {
      return "failed";
    }
  }

  /** Whether a spare is ready for the next link (read in this browser only). */
  async function ready(): Promise<boolean> {
    if (!d.locks) return false;
    try {
      return (await d.store.load()).some(usable);
    } catch {
      return false;
    }
  }

  /**
   * Take the ready spare for one link, or null (the link is then made in full).
   * Checked, then removed from the list under the take lock: once this returns
   * it, no other tab can have it. A check that can't answer in time leaves it
   * for later; one that says it isn't open drops it. Never throws.
   */
  async function take(): Promise<StarknetSpareLink | null> {
    if (!d.locks) return null;
    try {
      return await d.locks.request(takeLock, { ifAvailable: true }, async (lock) => {
        if (!lock) return null;
        const s = (await d.store.load()).find(usable);
        if (!s) return null;
        let open: boolean;
        try {
          open = await within(d.check(s), d.checkMs ?? SPARE_CHECK_MS);
        } catch {
          return null;
        }
        await d.store.remove(s.id);
        return open ? s : null;
      });
    } catch {
      return null;
    }
  }

  return { prepare, ready, take };
}

export type SpareLinks = ReturnType<typeof spareLinks>;
