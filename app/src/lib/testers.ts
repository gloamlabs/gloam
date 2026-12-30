/**
 * The testnet round of tester applications, closed when gloam.trade/testers
 * became the application for the phone app (lib/appTesters). Read only: these
 * records stay for the admin and for the rewards the round promised. Server only.
 *
 * They sit in the partner program's store (lib/partnersKv) under their own
 * prefix, one per EVM address: a name, Telegram and X handles, the network the
 * person wanted to test, their device and wallet, a short note, and the EVM
 * address rewards are paid to (privately, through Gloam).
 */
import { jsonOf, kv } from "./partnersKv";

const PREFIX = "gloam:testers:v1:";
const LIST = `${PREFIX}list`;
const MAX_APPLICATIONS = 5_000;
/** Paid tester spots, unless GLOAM_TESTERS_CAP says otherwise. Everyone after them was a volunteer. */
const DEFAULT_CAP = 31;

const recordKey = (id: string) => `${PREFIX}app:${id}`;

export type TesterNetwork = "both" | "tempo" | "robinhood";

export type TesterApplication = {
  id: string;
  name: string;
  telegram: string;
  x: string | null;
  address: `0x${string}`;
  network: TesterNetwork;
  setup: string | null;
  note: string | null;
  /** One of the paid spots, by the order people applied in. */
  paid?: boolean;
  createdAt: number;
};

/** How many paid tester spots there were. */
export function testersCap(): number {
  const raw = process.env.GLOAM_TESTERS_CAP?.trim();
  if (!raw) return DEFAULT_CAP;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_CAP;
}

/**
 * Applications, newest first. Who is paid comes from the order people applied
 * in: the oldest `testersCap()` are the paid spots, everyone after is a
 * volunteer. That also covers applications saved before the paid flag existed.
 */
export async function listTesterApplications(): Promise<TesterApplication[]> {
  const [ids] = await kv([["LRANGE", LIST, 0, MAX_APPLICATIONS - 1]]);
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const raws = await kv(ids.map((id) => ["GET", recordKey(String(id))]));
  const apps = raws.map((r) => jsonOf<TesterApplication>(r)).filter((a): a is TesterApplication => a !== null);
  const cap = testersCap();
  return apps.map((a, i) => ({ ...a, paid: apps.length - 1 - i < cap }));
}

const NETWORK_LABEL: Record<TesterNetwork, string> = {
  both: "Both",
  tempo: "Tempo",
  robinhood: "Robinhood Chain",
};

/** Rows as a spreadsheet file. Cells that start like a formula are quoted as text. */
export function csvRows(rows: (string | null)[][]): string {
  const cell = (v: string | null) => {
    let s = v ?? "";
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

/** A spreadsheet of the testnet round. */
export function testersCsv(apps: TesterApplication[]): string {
  return csvRows([
    ["Applied (UTC)", "Spot", "Name", "Telegram username", "X handle", "EVM address", "Network", "Device and wallet", "Note"],
    ...apps.map((a) => [
      new Date(a.createdAt).toISOString().replace("T", " ").slice(0, 16),
      a.paid !== false ? "Paid" : "Volunteer",
      a.name,
      a.telegram,
      a.x,
      a.address,
      NETWORK_LABEL[a.network] ?? a.network,
      a.setup,
      a.note,
    ]),
  ]);
}
