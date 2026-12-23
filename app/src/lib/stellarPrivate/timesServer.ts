/**
 * The list behind api/stellar/history-times: every record in the vault with its transaction and the
 * time it closed, read from the vault's own public events. Server only. It takes nothing from the
 * caller: no wallet, address, record or cursor.
 *
 * Nodes keep events for about a week, so what was read is kept (the route stores it) and each run
 * reads on from where the last one stopped. After a gap longer than that, the records in it stay
 * without a time.
 */
import { scValToNative } from "@stellar/stellar-sdk/base";
import type { Api, Server } from "@stellar/stellar-sdk/rpc";
import { stellarNet } from "../stellarNet";
import type { StellarVault } from "./deployment";
import { recordId } from "./recordBatch";
import { SHORT_ID, type TimeRow } from "./recordTimes";

/** `through`: the last ledger whose events are all in `rows`. Oldest first. */
export type TimesState = { vault: string; through: number; cursor: string | null; rows: TimeRow[] };

/** A node reads about 10,000 ledgers for one page, and keeps about 121,000. */
const PAGES = 16;
const LIMIT = 1000;

export const emptyTimes = (vault: StellarVault): TimesState => ({ vault: vault.contract, through: vault.ledger - 1, cursor: null, rows: [] });

export function timesValid(s: TimesState | null | undefined, vault: StellarVault): s is TimesState {
  return s?.vault === vault.contract && Number.isSafeInteger(s.through) && Array.isArray(s.rows) && (s.cursor === null || typeof s.cursor === "string") &&
    s.rows.every((r) => Array.isArray(r) && /^[0-9a-f]{24}$/.test(r[0]) && /^[0-9a-f]{64}$/.test(r[1]) && Number.isSafeInteger(r[2]));
}

/** Two servers may each have read a part: every row of both, and the further place to read on from. */
export function mergeTimes(a: TimesState, b: TimesState): TimesState {
  const have = new Set(a.rows.map((r) => r[0]));
  const rows = [...a.rows, ...b.rows.filter((r) => !have.has(r[0]))].sort((x, y) => x[2] - y[2]);
  const far = b.through > a.through ? b : a;
  return { vault: a.vault, through: far.through, cursor: far.cursor, rows };
}

/** The record an event is about, or null for one that is about none (a limit changed, a kind added later). */
function eventRecord(e: Pick<Api.EventResponse, "topic" | "value">): string | null {
  const name = scValToNative(e.topic[0]!);
  if (name === "shielded" || name === "unshielded") return recordId(name === "shielded" ? 0 : 2, scValToNative(e.topic[1]!));
  if (name === "combined" || name === "transferred") return recordId(1, scValToNative(e.value).payment);
  if (name === "paid_many") return recordId(3, scValToNative(e.value).payments[0]);
  return null;
}

/** The ledger an event cursor stands at. */
const cursorLedger = (cursor: string) => Number(BigInt(cursor.split("-")[0]!) >> 32n);

export async function advanceTimes(server: Pick<Server, "getNetwork" | "getHealth" | "getEvents">, state: TimesState, vault: StellarVault): Promise<TimesState> {
  const [network, health] = await Promise.all([server.getNetwork(), server.getHealth()]);
  if (network.passphrase !== stellarNet(vault.network).passphrase || health.status !== "healthy" || health.latestLedger < vault.ledger)
    throw Error("Wrong network, or one that was reset");
  const rows = state.rows.slice();
  const have = new Set(rows.map((r) => r[0]));
  let { through } = state;
  // A cursor older than the node keeps can't be read on from: start at the oldest ledger it has.
  let cursor = through >= health.oldestLedger ? state.cursor : null;
  const filters = [{ type: "contract" as const, contractIds: [vault.contract] }];
  for (let i = 0; i < PAGES && through < health.latestLedger; i++) {
    const page: Api.GetEventsResponse = await server.getEvents({ filters, limit: LIMIT,
      ...(cursor ? { cursor } : { startLedger: Math.max(through + 1, vault.ledger, health.oldestLedger) }) });
    for (const e of page.events) {
      if (e.inSuccessfulContractCall === false) continue;
      if (e.contractId?.contractId() !== vault.contract || e.ledger < vault.ledger) throw Error("Unexpected event scope");
      const id = eventRecord(e)?.slice(0, SHORT_ID);
      const at = Math.floor(Date.parse(e.ledgerClosedAt) / 1000);
      if (!id || have.has(id) || !/^[0-9a-f]{64}$/.test(e.txHash) || !(at > 0)) continue;
      have.add(id);
      rows.push([id, e.txHash, at]);
    }
    if (!page.cursor || page.cursor === cursor) break;
    cursor = page.cursor;
    // A full page may stop inside a ledger: that ledger isn't done yet.
    const at = cursorLedger(cursor) - (page.events.length === LIMIT ? 1 : 0);
    through = Math.max(through, Math.min(at, page.latestLedger));
  }
  return { vault: vault.contract, through, cursor, rows };
}
