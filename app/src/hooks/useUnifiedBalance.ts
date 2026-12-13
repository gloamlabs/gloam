"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useNetwork } from "@/components/app/NetworkProvider";
import { useShownAccount } from "@/components/app/AccountScope";
import { DEMO_ADDRESS, useDemoLive } from "@/lib/demo";
import { demoVersion } from "@/lib/demo/store";
import { onNotesSaved, unlockNoteVault } from "@/lib/noteVault";
import { balanceChecksNow, boardReadHere, loadBalanceChecks, subscribeBalanceChecks } from "@/lib/balanceChecks";
import { loadWalletNotes } from "@/lib/shield";
import {
  checkStateOf,
  hasNotesOn,
  holdingsAcross,
  shownBalanceGroup,
  type AssetHolding,
  type CheckState,
} from "@/lib/unifiedBalance";
import type { GloamNetwork, NetworkKey } from "@/lib/networks";
import type { RunView } from "@/lib/balanceCheckRun";

// The checks load after the page paints: nothing in the first paint waits on them.
type RunModule = typeof import("@/lib/balanceCheckRun");
let runModule: Promise<RunModule> | null = null;
const loadRun = () => (runModule ??= import("@/lib/balanceCheckRun"));

/** How long after the page paints the quiet refresh of networks checked long ago starts, ms. */
const REFRESH_AFTER_MS = 4_000;
/** How often the states are worked out again while the page is open (a check goes stale, a board read lands), ms. */
const CLOCK_MS = 30_000;

const NO_HOLDINGS: ReadonlyMap<NetworkKey, AssetHolding[]> = new Map();

export type UnifiedBalance = {
  /** The networks that add up with the one shown; null where the hero stays that network's alone. */
  group: GloamNetwork[] | null;
  /** Each network's private holdings on this device (both vaults). */
  holdings: ReadonlyMap<NetworkKey, AssetHolding[]>;
  /** How current each network's figure is; null until this device's record has been read. */
  states: ReadonlyMap<NetworkKey, CheckState> | null;
  /** Never checked here and not being checked now: the page names them. */
  unchecked: GloamNetwork[];
  /** The network being checked now. */
  checking: GloamNetwork | null;
  /** A check is running or waiting. */
  busy: boolean;
  /** Check every network not current here (never checked, or checked long ago), reading its payment board too. */
  checkAll: () => void;
  /** Check again every network holding notes here: the refresh button. */
  refreshOthers: () => void;
};

/**
 * The signed-in account's private holdings on every network of the shown
 * network's group (lib/unifiedBalance), read from this browser's notes again
 * whenever one is saved (here or in another tab) and once the store opens.
 * Networks checked long ago are checked again quietly after the page paints;
 * one never checked waits for checkAll. Nothing while signed out, or while
 * `enabled` is false.
 */
export function useUnifiedBalance(address: string | null | undefined, enabled: boolean): UnifiedBalance {
  const { network, settled } = useNetwork();
  const demo = useDemoLive();
  const wallet = demo ? address || DEMO_ADDRESS : address;
  // the store reads nothing before the account binds: read again once it lands
  const shownAccount = useShownAccount();
  const [tick, setTick] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [run, setRun] = useState<RunView | null>(null);

  useEffect(() => {
    let live = true;
    const bump = () => {
      if (live) setTick((t) => t + 1);
    };
    void unlockNoteVault()
      .catch(() => undefined)
      .then(bump);
    void loadBalanceChecks().catch(() => undefined);
    const offSaved = onNotesSaved(bump);
    const offChecks = subscribeBalanceChecks(bump);
    window.addEventListener("storage", bump);
    const clock = window.setInterval(() => {
      if (live) setNow(Date.now());
    }, CLOCK_MS);
    return () => {
      live = false;
      offSaved();
      offChecks();
      window.removeEventListener("storage", bump);
      window.clearInterval(clock);
    };
  }, [shownAccount]);

  const group = useMemo(() => (settled ? shownBalanceGroup(network) : null), [settled, network]);
  const on = Boolean(enabled && settled && wallet && group);
  // the recording demo's notes change under it: read again with each change
  const demoTick = demo ? demoVersion() : 0;

  const holdings = useMemo(
    () => (on && group ? holdingsAcross(wallet, group) : NO_HOLDINGS),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tick and demoTick: the store changed under the same keys
    [on, group, wallet, shownAccount, tick, demoTick]
  );

  const states = useMemo(() => {
    if (!on || !group || !wallet) return null;
    const out = new Map<NetworkKey, CheckState>();
    // the demo has no chain to check: every figure is as current as it gets
    if (demo) {
      for (const net of group) out.set(net.key, "fresh");
      return out;
    }
    const record = balanceChecksNow();
    if (!record) return null;
    const notesOf = (scope: { chainId: number; pool: string }) => loadWalletNotes(wallet, scope);
    for (const net of group) {
      out.set(
        net.key,
        checkStateOf({
          shown: net.key === network.key,
          hasNotes: hasNotesOn(net, notesOf),
          checkedAt: record[net.key] ?? null,
          boardRead: boardReadHere(net),
          now,
        })
      );
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tick: the record or the store changed
  }, [on, group, wallet, demo, network.key, now, tick, shownAccount]);

  // The run's state, once its code has loaded (after the page paints).
  useEffect(() => {
    if (!on || demo) return;
    let live = true;
    let off = () => {};
    const t = window.setTimeout(() => {
      void loadRun().then((m) => {
        if (!live) return;
        setRun(m.balanceRunNow());
        off = m.subscribeBalanceRun(() => {
          if (live) setRun(m.balanceRunNow());
        });
      });
    }, REFRESH_AFTER_MS);
    return () => {
      live = false;
      window.clearTimeout(t);
      off();
    };
  }, [on, demo]);

  // Networks checked long ago: checked again quietly, once the run's code is in (after the page paints).
  const stale = useMemo(
    () => (states && group ? group.filter((n) => states.get(n.key) === "stale") : []),
    [states, group]
  );
  const staleKeys = stale.map((n) => n.key).join(",");
  const runReady = run !== null;
  useEffect(() => {
    if (!runReady || !wallet || demo || !stale.length) return;
    void loadRun().then((m) => m.requestBalanceChecks(stale, wallet, { receive: false, auto: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- staleKeys: the same networks, not a new array
  }, [runReady, wallet, demo, staleKeys]);

  const active = run?.active ?? null;
  const unchecked = useMemo(
    () => (states && group ? group.filter((n) => n.key !== active && states.get(n.key) === "unchecked") : []),
    [states, group, active]
  );
  const checking = useMemo(() => (active && group ? (group.find((n) => n.key === active) ?? null) : null), [active, group]);

  const checkAll = useCallback(() => {
    if (!wallet || demo || !group || !states) return;
    const todo = group.filter((n) => n.key !== network.key && states.get(n.key) !== "fresh");
    if (!todo.length) return;
    void loadRun().then((m) => {
      setRun(m.balanceRunNow());
      return m.requestBalanceChecks(todo, wallet, { receive: true });
    });
  }, [wallet, demo, group, states, network.key]);

  const refreshOthers = useCallback(() => {
    if (!wallet || demo || !group) return;
    const notesOf = (scope: { chainId: number; pool: string }) => loadWalletNotes(wallet, scope);
    const todo = group.filter((n) => n.key !== network.key && hasNotesOn(n, notesOf));
    if (!todo.length) return;
    void loadRun().then((m) => m.requestBalanceChecks(todo, wallet, { receive: false }));
  }, [wallet, demo, group, network.key]);

  return {
    group: on ? group : null,
    holdings,
    states,
    unchecked,
    checking,
    busy: Boolean(run && (run.active || run.waiting > 0)),
    checkAll,
    refreshOthers,
  };
}
