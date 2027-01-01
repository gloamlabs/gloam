/**
 * Checking other networks' private balances from Home, in the background
 * (lib/unifiedBalance has the total; lib/balanceChecks the record of when).
 *
 * A check is light on purpose. It looks up whether this browser's notes in
 * each vault of the network (and its old vault, once it moved) are spent, so
 * money paid from another device leaves the total. The lookup is made here,
 * against the vault's spends kept in this browser (lib/vaultState, through the
 * read client's isSpent): what goes to the chain is a read of the vault's
 * recent logs, the same for anyone, never a note's nullifier. Asked for by a tap on "Check all networks", it also reads the
 * network's payment board once if this device never has (lib/autoReceive), so
 * what was sent to your Gloam address there lands. It never walks the chain for
 * deposits or rebuilds a tree: that is the network's own sync, when you open it.
 *
 * One network at a time, a pause between them, and a failed check tried again
 * twice with a growing wait, then left for the next time: the reads go to the
 * networks' public RPCs, and gloam.trade's proxy only when those fail
 * (lib/rhClient), so a page never sends a burst. Nothing runs signed out,
 * while the private balance is locked, or in the recording demo. The RPCs see
 * this IP read a vault's logs and its board, as any visitor's sync does; they
 * are never told which notes are in the balance.
 */
import { zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { accountShown } from "./accountSlot";
import { receiveWaitingPayments } from "./autoReceive";
import { boardReadHere, markBalanceChecked } from "./balanceChecks";
import { readDemo } from "./demoFlag";
import { dataKeyLocked } from "./noteVault";
import { publicClientFor } from "./rhClient";
import { loadLocalNotes, markNoteRecovered, shieldPoolAbi, type LocalNote } from "./shield";
import { spentCheckCandidates } from "./spentCheck";
import { scopesOf, type BalanceNetwork, type NoteScope } from "./unifiedBalance";
import type { GloamNetwork } from "./networks";

/** The pause between two networks, ms. */
export const CHECK_GAP_MS = 2_000;
/** The waits before trying a failed check again, ms. */
export const CHECK_RETRY_MS: readonly number[] = [5_000, 20_000];
/** A network checked on its own (the refresh after the page paints) is not tried again sooner than this, ms. */
export const AUTO_AGAIN_MS = 10 * 60_000;

/** What a check reads and writes: the app's own, or the self-test's. */
export type CheckDeps = {
  clientFor: (net: BalanceNetwork) => Pick<PublicClient, "readContract">;
  notesOf: (address: string, scope: NoteScope) => LocalNote[];
  markSpent: (id: string) => void;
  /** Whether a note the old vault shows spent may have its money at its own move's escrow (lib/vaultMove moveMayHoldMoney). */
  moveHolds?: (net: BalanceNetwork, note: LocalNote) => Promise<boolean>;
  receive: (net: BalanceNetwork, address: Address) => Promise<unknown>;
  boardRead: (net: BalanceNetwork) => boolean;
  markChecked: (key: string) => void;
  sleep: (ms: number) => Promise<void>;
  /** Whether checks may run now: signed in, unlocked, not the demo. */
  canRun: () => boolean;
};

const appDeps: CheckDeps = {
  clientFor: (net) => publicClientFor(net as GloamNetwork),
  notesOf: (address, scope) => loadLocalNotes(address, scope),
  markSpent: (id) => markNoteRecovered(id),
  moveHolds: async (net, note) => {
    const [{ appMoveEnv }, { moveMayHoldMoney }] = await Promise.all([import("./vaultMoveApp"), import("./vaultMove")]);
    return moveMayHoldMoney(appMoveEnv(net as GloamNetwork, zeroAddress), note);
  },
  receive: (net, address) => receiveWaitingPayments(net as GloamNetwork, address),
  boardRead: (net) => boardReadHere(net),
  markChecked: (key) => void markBalanceChecked(key),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  canRun: () => typeof window !== "undefined" && !readDemo() && accountShown() && !dataKeyLocked(),
};

/**
 * Asks each vault of `net` about `address`'s notes there at once and marks the
 * spent ones. False when any answer failed to come back (nothing is marked
 * from a failed read). An old vault's note whose own move has its money at an
 * escrow is not marked: the move card needs it to finish that move.
 */
export async function checkSpentOn(net: BalanceNetwork, address: string, deps: CheckDeps = appDeps): Promise<boolean> {
  const client = deps.clientFor(net);
  let ok = true;
  for (const scope of scopesOf(net)) {
    const candidates = spentCheckCandidates(deps.notesOf(address, scope), { chainId: scope.chainId, pool: scope.pool as Address });
    if (!candidates.length) continue;
    const answers = await Promise.allSettled(
      candidates.map(
        (n) =>
          client.readContract({
            address: scope.pool as Address,
            abi: shieldPoolAbi,
            functionName: "isSpent",
            args: [n.nullifier as Hex],
          }) as Promise<boolean>
      )
    );
    const moved = scope.pool.toLowerCase() !== net.pool?.toLowerCase();
    for (const [i, a] of answers.entries()) {
      const note = candidates[i]!;
      if (a.status === "rejected") ok = false;
      else if (a.value !== true) continue;
      // spent by a move whose money waits at its escrow: kept, for the move card to finish
      else if (moved && deps.moveHolds && (await deps.moveHolds(net, note).catch(() => true))) continue;
      else deps.markSpent(note.id);
    }
  }
  return ok;
}

/** One network's check: true, and recorded, once every read it needed came back. */
export async function checkNetwork(
  net: BalanceNetwork,
  address: string,
  opts: { receive: boolean },
  deps: CheckDeps = appDeps
): Promise<boolean> {
  const spentOk = await checkSpentOn(net, address, deps).catch(() => false);
  let boardOk = true;
  if (opts.receive && !deps.boardRead(net)) {
    await deps.receive(net, address as Address).catch(() => undefined);
    boardOk = deps.boardRead(net);
  }
  const ok = spentOk && boardOk;
  if (ok) deps.markChecked(net.key);
  return ok;
}

type Job = { net: BalanceNetwork; address: string; receive: boolean };

/** The run in this page: what waits, what is being checked, what failed. */
const state = {
  queue: [] as Job[],
  active: null as BalanceNetwork | null,
  failed: new Set<string>(),
  autoAt: new Map<string, number>(),
  running: null as Promise<void> | null,
  version: 0,
};
const listeners = new Set<() => void>();

function emit() {
  state.version++;
  for (const fn of listeners) fn();
}

export function subscribeBalanceRun(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** What the page shows of the run: the network being checked, how many wait, which failed this time. */
export type RunView = { active: string | null; waiting: number; failed: ReadonlySet<string>; version: number };

export function balanceRunNow(): RunView {
  return { active: state.active?.key ?? null, waiting: state.queue.length, failed: state.failed, version: state.version };
}

async function drain(deps: CheckDeps) {
  while (state.queue.length) {
    if (!deps.canRun()) {
      state.queue = [];
      break;
    }
    const job = state.queue.shift()!;
    state.active = job.net;
    emit();
    let ok = false;
    for (let attempt = 0; ; attempt++) {
      ok = await checkNetwork(job.net, job.address, { receive: job.receive }, deps).catch(() => false);
      if (ok || attempt >= CHECK_RETRY_MS.length || !deps.canRun()) break;
      await deps.sleep(CHECK_RETRY_MS[attempt]!);
    }
    if (ok) state.failed.delete(job.net.key);
    else state.failed.add(job.net.key);
    state.active = null;
    emit();
    if (state.queue.length) await deps.sleep(CHECK_GAP_MS);
  }
}

/**
 * Queues checks of `nets` for `address`, one at a time. A network already
 * waiting or being checked is not queued twice (a tap asking for its payment
 * board too upgrades the waiting one). `auto`: the quiet refresh after the
 * page paints, which skips a network it tried within AUTO_AGAIN_MS.
 * Resolves when the queue is empty.
 */
export function requestBalanceChecks(
  nets: readonly BalanceNetwork[],
  address: string,
  opts: { receive: boolean; auto?: boolean; now?: number },
  deps: CheckDeps = appDeps
): Promise<void> {
  if (!deps.canRun()) return Promise.resolve();
  const now = opts.now ?? Date.now();
  let added = false;
  for (const net of nets) {
    if (opts.auto) {
      if (now - (state.autoAt.get(net.key) ?? -Infinity) < AUTO_AGAIN_MS) continue;
      state.autoAt.set(net.key, now);
    }
    if (state.active?.key === net.key) continue;
    const waiting = state.queue.find((j) => j.net.key === net.key);
    if (waiting) {
      waiting.receive ||= opts.receive;
      continue;
    }
    state.queue.push({ net, address, receive: opts.receive });
    added = true;
  }
  if (added) emit();
  if (!state.running) {
    state.running = drain(deps).finally(() => {
      state.running = null;
      emit();
    });
  }
  return state.running;
}

/** For the self-test: a fresh page. */
export function resetBalanceRunForTest(): void {
  state.queue = [];
  state.active = null;
  state.failed = new Set();
  state.autoAt = new Map();
  state.running = null;
  emit();
}
