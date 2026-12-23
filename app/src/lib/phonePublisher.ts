import type { QueryClient } from "@tanstack/react-query";
import { savedWalletActivity, type ActivityRead } from "./walletActivity";
import { formatUnits } from "viem";
import { accountShown, boundAccount, scopedKey } from "./accountSlot";
import { readDemo } from "./demoFlag";
import { dataKeyLocked, onNotesSaved, openJsonStrict, sealJson, storedNotesOpen, unlockNoteVault } from "./noteVault";
import { networkName, shownNetworks } from "./networks";
import { loadWalletNotes } from "./shield";
import { knownTokens, nativeTokenFor } from "./tokens";
import { moneyInKind } from "./cashOutPlan";
import { loadSentLinks, subscribeSentLinks } from "./sentLinksStore";
import { holdingsAcross, scopesOf, type UnifiedTotals } from "./unifiedBalance";
import { digest, encryptView, type Entry, type Grant, type Line, type View } from "./phoneProtocol";

const slot = () => scopedKey("gloam.phone-view.v1");
type State = { grant: Grant; history: Entry[]; mark: string; at: number; prices: Record<string, number> };
type Receipt = { id: string; chainId: number; asset: string; amountWei: string; createdAt: number; kind: string };
const random = () => crypto.getRandomValues(new Uint8Array(12));
function allowed(owner: string) {
  return owner === boundAccount() && accountShown() && !readDemo() && !dataKeyLocked();
}
export function paired(owner: string) {
  try {
    const key = slot();
    return !!key && allowed(owner) && !!localStorage.getItem(key);
  } catch {
    return false;
  }
}
function check(owner: string, key: string | null): asserts key is string {
  if (!key || !allowed(owner) || key !== slot()) throw Error("Wallet unavailable");
}
async function send(g: Grant, op: "start" | "update" | "stop", view?: View) {
  const res = await fetch("/api/phone-view", {
    method: "POST",
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ op, id: digest(g.write), write: g.write, packet: view && encryptView(g, view, random()) }),
  });
  if ((await res.json())?.v !== 1) throw Error("Sync unavailable");
  if (res.status === 410) return false;
  if (!res.ok) throw Error("Sync unavailable");
  return true;
}

export function mergeHistory(archive: Entry[], now: Entry[]) {
  const entries = new Map(archive.map((row) => [row.id, row]));
  for (const row of now) {
    const old = entries.get(row.id);
    if (old && (row.kind === "Saved payment link" || old.kind === "Link reclaimed")) continue;
    entries.set(row.id, row);
  }
  return Array.from(entries.values()).sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
}

// Observe only the pages the web wallet already fetched. Do not trigger
// extra explorer requests or send addresses, hashes or counterparties.
let client: QueryClient | undefined;
export function observeActivity(source: QueryClient) {
  client = source;
  let timer = 0;
  const off = source.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success" || event.query.queryKey[0] !== "activity") return;
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      const a = boundAccount();
      if (a) refreshPhone(a);
    }, 1200);
  });
  return () => {
    off();
    clearTimeout(timer);
    if (client === source) client = undefined;
  };
}

async function collect(state: State, totals?: UnifiedTotals, receipt?: Receipt) {
  const owner = state.grant.owner;
  const group = shownNetworks().filter((n) => !n.testnet && n.status === "live" && n.pool);
  const rows: Entry[] = [];
  const lines: Line[] = [];
  const holdings = holdingsAcross(owner, group);
  for (const net of group) {
    const network = networkName(net);
    const tokens = [nativeTokenFor(net.chainId), ...knownTokens(net.chainId)];
    const add = (id: string, asset: string, raw: string, at: number, kind: string) => {
      const token = tokens.find((t) => t.address.toLowerCase() === asset.toLowerCase());
      if (!token || !/^\d+$/.test(raw) || !Number.isSafeInteger(at)) return;
      rows.push({
        id: digest(net.chainId + "/" + id),
        network,
        symbol: token.symbol,
        quantity: formatUnits(BigInt(raw), token.decimals),
        at,
        kind,
      });
    };
    const publicRows = [...savedWalletActivity(net, owner)];
    for (const [key, activity] of client?.getQueriesData<ActivityRead>({ queryKey: ["activity"] }) ?? []) {
      if (String(key[1]).toLowerCase() !== owner || key[2] !== net.chainId) continue;
      publicRows.push(...(activity?.txs ?? []));
    }
    for (const tx of publicRows) {
      if (!tx.ok || !tx.id || !tx.token || !/^\d+$/.test(tx.valueWei)) continue;
      const out = tx.from.toLowerCase() === owner;
      if (!out && tx.to.toLowerCase() !== owner) continue;
      const peer = (out ? tx.to : tx.from).toLowerCase();
      const vault = scopesOf(net).some((s) => s.pool.toLowerCase() === peer);
      const kind = vault
        ? out
          ? "Public · To vault"
          : "Public · From vault"
        : out
          ? "Public · Sent"
          : "Public · Received";
      rows.push({
        id: digest(net.chainId + "/public/" + tx.id),
        network,
        symbol: tx.token.symbol,
        quantity: formatUnits(BigInt(tx.valueWei), tx.token.decimals),
        at: tx.timestamp * 1000,
        kind,
      });
    }
    for (const scope of scopesOf(net)) {
      for (const n of loadWalletNotes(owner, scope)) {
        if (n.unfunded || n.sweepPending || n.source === "chain") continue;
        const kind = moneyInKind(n);
        if (kind) add(n.id, n.asset, n.amountWei, n.createdAt, kind === "deposit" ? "Deposit" : "Received");
        if (n.cashOut) add("cash/" + n.id, n.asset, n.amountWei, n.cashOut.at, "Cash out · " + n.cashOut.state);
      }
      for (const s of await loadSentLinks(scope.chainId, scope.pool as `0x${string}`)) {
        add(
          s.id,
          s.asset,
          s.amountWei,
          s.createdAt,
          s.takenBackAt ? "Link reclaimed" : s.usedAt ? "Link used" : "Saved payment link",
        );
      }
    }
    if (receipt?.chainId === net.chainId)
      add(receipt.id, receipt.asset, receipt.amountWei, receipt.createdAt, receipt.kind);
    for (const a of holdings.get(net.key) ?? []) {
      const quantity = formatUnits(a.amount, a.decimals);
      const key = net.chainId + "/" + a.asset.toLowerCase();
      const priced = totals?.lines
        .find((l) => l.chainId === net.chainId)
        ?.assets.find((t) => t.asset.toLowerCase() === a.asset.toLowerCase());
      if (priced && priced.amount === a.amount && priced.usd !== null)
        state.prices[key] = priced.usd / Number(quantity);
      const price = state.prices[key];
      lines.push({
        network,
        symbol: a.symbol,
        quantity,
        usd:
          priced && priced.amount === a.amount ? priced.usd : price !== undefined ? price * Number(quantity) : null,
      });
    }
  }
  if (
    totals &&
    (totals.pending ||
      totals.assetCount !== lines.length ||
      totals.lines.some((l) =>
        l.assets.some((a) => !holdings.get(l.key)?.some((h) => h.asset === a.asset && h.amount === a.amount)),
      ))
  )
    throw Error("Balances are updating");
  const history = mergeHistory(state.history, rows);
  return { owner, lines, history, at: Date.now() };
}

let queue = Promise.resolve();
function serial(work: () => Promise<void>) {
  // Serialize this browser's tabs without sharing the wallet's write lock.
  const done = queue.then(async () => {
    if (typeof navigator !== "undefined" && navigator.locks) await navigator.locks.request("gloam.phone.publish.v1", work);
    else await work();
  });
  queue = done.catch(() => {});
  return done;
}
async function publish(owner: string, totals?: UnifiedTotals, receipt?: Receipt, start?: Grant) {
  const key = slot();
  check(owner, key);
  const before = localStorage.getItem(key);
  if (start ? !!before : !before) throw Error("Device changed");
  const state: State = start
    ? { grant: start, history: [], mark: "", prices: {}, at: 0 }
    : await openJsonStrict<State>(before!);
  if (state.grant.owner !== owner) throw Error("Wallet changed");
  await unlockNoteVault();
  if (!(await storedNotesOpen())) throw Error("Notes locked");
  check(owner, key);
  const view = await collect(state, totals, receipt);
  const mark = digest(JSON.stringify([view.lines, view.history]));
  if (mark === state.mark && view.at - state.at < 300000) return;
  const encrypted = await sealJson({ ...state, mark, at: view.at, history: view.history });
  check(owner, key);
  if (localStorage.getItem(key) !== before) throw Error("Device changed");
  // Persist confirmed activity before a network attempt so an offline
  // payment can be retried after its temporary link has disappeared.
  if (receipt && before) {
    const pending = await sealJson({ ...state, history: view.history, mark: "" });
    check(owner, key);
    if (localStorage.getItem(key) !== before) return;
    localStorage.setItem(key, pending);
  }
  const current = localStorage.getItem(key);
  if (!(await send(state.grant, start ? "start" : "update", view))) {
    if (current === localStorage.getItem(key)) localStorage.removeItem(key);
    throw Error("Pairing expired");
  }
  try {
    check(owner, key);
    if (current !== localStorage.getItem(key)) throw Error("Pairing changed");
    localStorage.setItem(key, encrypted);
  } catch (error) {
    if (start) await send(state.grant, "stop").catch(() => {});
    throw error;
  }
}
export const startPhone = (grant: Grant, totals: UnifiedTotals) =>
  serial(() => publish(grant.owner, totals, undefined, grant));
export const stopPhone = (owner: string) =>
  serial(async () => {
    const key = slot();
    check(owner, key);
    const old = localStorage.getItem(key);
    if (!old) return;
    const { grant } = await openJsonStrict<State>(old);
    check(owner, key);
    if (grant.owner !== owner) throw Error("Wallet changed");
    await send(grant, "stop");
    if (localStorage.getItem(key) === old) localStorage.removeItem(key);
  });
export function refreshPhone(owner: string, totals?: UnifiedTotals, receipt?: Receipt) {
  if (!paired(owner)) return;
  const report = (ok: boolean) => {
    if (owner === boundAccount()) window.dispatchEvent(new CustomEvent("gloam:phone-status", { detail: ok }));
  };
  void serial(() => publish(owner, totals, receipt)).then(
    () => report(true),
    () => report(false),
  );
}

export function followPhone() {
  let t = 0;
  const schedule = () => {
    clearTimeout(t);
    t = window.setTimeout(() => {
      const owner = boundAccount();
      if (owner && document.visibilityState === "visible") refreshPhone(owner);
    }, 1500);
  };
  const visibility = () => {
    if (document.visibilityState === "visible") schedule();
    else {
      const owner = boundAccount();
      if (owner) refreshPhone(owner);
    }
  };
  const notes = onNotesSaved(schedule);
  const links = subscribeSentLinks(schedule);
  document.addEventListener("visibilitychange", visibility);
  const timer = setInterval(schedule, 60000);
  schedule();
  return () => {
    clearTimeout(t);
    clearInterval(timer);
    notes();
    links();
    document.removeEventListener("visibilitychange", visibility);
  };
}
