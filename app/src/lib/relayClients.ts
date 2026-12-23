/**
 * Who sends private moves through Gloam's relays: people in the Gloam app,
 * partner apps, or agents and scripts. Server only, and only totals: one hash
 * per UTC month and side, "agent|pay" → how many. No address, IP, amount,
 * transaction or day is kept, so a total can't be matched to a payment.
 *
 * How a request is told apart, from what it already carries:
 *   app      a page on this site, or the phone app (x-gloam-client: phone)
 *   partner  a partner's API key or link code, or a page on another site
 *   agent    no page behind it: the MCP server, the SDK in a script, an agent
 *
 * The names are what a client says about itself, so they are a guide, not
 * proof. An agent paying from its own wallet never reaches a relay, so it isn't
 * here. Counting runs after the answer and never holds up or fails a send.
 */
import { after } from "next/server";
import { kv } from "./partnersKv";

export const RELAY_CLIENTS = ["app", "partner", "agent"] as const;
export type RelayClient = (typeof RELAY_CLIENTS)[number];

/** Solana's and Starknet's relays can't always tell a payment from a cash out, so each is one row. Stellar's is one row too. */
export const RELAY_MOVES = ["pay", "cashout", "swap", "solana", "starknet", "stellar"] as const;
export type RelayMove = (typeof RELAY_MOVES)[number];

export type RelayClientEnv = "mainnet" | "testnet";

const PREFIX = "gloam:relayclients:v1:";
/** About 25 months. */
const TTL_SEC = 760 * 86_400;
/** Months the admin adds up. */
const MONTHS = 12;

export function relayClientOf(req: Request, partner = false): RelayClient {
  if (partner) return "partner";
  if (req.headers.get("x-gloam-client") === "phone") return "app";
  const origin = req.headers.get("origin");
  if (origin && origin !== "null") {
    try {
      const from = new URL(origin).host;
      const here = req.headers.get("host") ?? new URL(req.url).host;
      return from === here || from === "gloam.trade" || from === "www.gloam.trade" ? "app" : "partner";
    } catch {
      return "partner";
    }
  }
  const site = req.headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "same-site" ? "app" : "partner";
  return "agent";
}

const utcMonth = (ms: number) => new Date(ms).toISOString().slice(0, 7);

function lastMonths(now: number): string[] {
  const d = new Date(now);
  return Array.from({ length: MONTHS }, (_, i) => utcMonth(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)));
}

/** Adds one move to this month's total. Never throws. */
export async function countRelayMove(client: RelayClient, move: RelayMove, testnet: boolean, now = Date.now()): Promise<void> {
  const key = `${PREFIX}${testnet ? "testnet" : "mainnet"}:${utcMonth(now)}`;
  try {
    await kv([
      ["HINCRBY", key, `${client}|${move}`, 1],
      ["EXPIRE", key, TTL_SEC],
    ]);
  } catch {
    // counting is best effort
  }
}

/**
 * What a relay calls once a move is sent: counts it after the answer goes out.
 * The money has left by now, so nothing here may throw.
 */
export function countSentMove(client: RelayClient, move: RelayMove, testnet: boolean) {
  try {
    after(() => countRelayMove(client, move, testnet));
  } catch {
    // no request to run after: not counted
  }
}

export type RelayClientCounts = Record<RelayClient, Record<RelayMove, number>>;
export type RelayClientSide = {
  /** This UTC month so far. */
  month: RelayClientCounts;
  /** The last 12 UTC months, this one included. */
  year: RelayClientCounts;
};
export type RelayClientSummary = Record<RelayClientEnv, RelayClientSide>;

const zero = () =>
  Object.fromEntries(RELAY_CLIENTS.map((c) => [c, Object.fromEntries(RELAY_MOVES.map((m) => [m, 0]))])) as RelayClientCounts;

export async function readRelayClients(now = Date.now()): Promise<RelayClientSummary> {
  const months = lastMonths(now);
  const envs = ["mainnet", "testnet"] as const;
  const res = await kv(envs.flatMap((env) => months.map((m) => ["HGETALL", `${PREFIX}${env}:${m}`])));
  const side = (from: number): RelayClientSide => {
    const month = zero();
    const year = zero();
    for (let i = 0; i < months.length; i++) {
      const raw = res[from + i];
      const flat = Array.isArray(raw) ? raw : [];
      for (let j = 0; j + 1 < flat.length; j += 2) {
        const [c, m] = String(flat[j]).split("|") as [RelayClient, RelayMove];
        if (!RELAY_CLIENTS.includes(c) || !RELAY_MOVES.includes(m)) continue;
        const v = Number(flat[j + 1]) || 0;
        year[c][m] += v;
        if (i === 0) month[c][m] += v;
      }
    }
    return { month, year };
  };
  return { mainnet: side(0), testnet: side(months.length) };
}
