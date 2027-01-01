/**
 * Tells the owner on Telegram when a relay account runs low on gas, and when it
 * runs out. The status page showed both already, but nobody was told: on 1 Jan
 * 2027 the relay on one network was out of gas for hours before anyone looked.
 *
 * Run by the status cron (every 5 minutes) with the checks it just made. Only
 * mainnets count. A balance that could not be read says nothing either way.
 *
 *  - low: once a day at most, since a moving gas price can cross the line often
 *  - out: at once, then every 6 hours until it is topped up
 *  - back on: once, after an "out"
 *
 * What was last said is kept per relay (`gloam:status:v1:gas-said`), and only
 * once Telegram took the message, so a failed one is tried again next run.
 */
import { kv } from "@/lib/partnersKv";
import { NETWORK_KEYS, getNetwork, networkName } from "@/lib/networks";
import { SOLANA_NAME, SOLANA_RINGS_NETWORK } from "@/lib/solanaRings/config";
import { STARKNET_NETWORK } from "@/lib/starknetPrivacy/config";
import type { PartCheck, RelayGas, StatusSnapshot } from "./model";

const SAID_KEY = "gloam:status:v1:gas-said";
const HOUR = 3_600_000;
export const LOW_EVERY_MS = 24 * HOUR;
export const OUT_EVERY_MS = 6 * HOUR;
/** After a top-up, a fall back under the line is said again this soon. */
export const LOW_AFTER_TOP_UP_MS = HOUR;

export type GasState = RelayGas["state"];
export type GasSaid = { state: GasState; at: number };

/** What to say now about one relay, given what was last said, or null for nothing. */
export function gasNews(state: GasState, last: GasSaid | null, now: number): "low" | "out" | "back" | null {
  const since = last ? now - last.at : Infinity;
  if (state === "out") return last?.state !== "out" || since >= OUT_EVERY_MS ? "out" : null;
  if (last?.state === "out") return "back";
  if (state === "ok") return null;
  return since >= (last?.state === "ok" ? LOW_AFTER_TOP_UP_MS : LOW_EVERY_MS) ? "low" : null;
}

export function gasText(news: "low" | "out" | "back", where: string, gas: RelayGas): string {
  const left = gas.left ? `${gas.left} left` : null;
  const sends = gas.sends !== null ? `about ${gas.sends} ${gas.sends === 1 ? "send" : "sends"}` : null;
  const amount = [left, news === "out" ? null : sends].filter(Boolean).join(", ");
  const to = gas.address ? `\n\nTop up the relay wallet on ${where}:\n${gas.address}` : `\n\nTop up the relay wallet on ${where}.`;
  const line = amount ? `\n\n${amount}.` : "";
  if (news === "back") return `The relay is back on for ${where}.${line}${gas.state === "low" ? `\n\nThat is still low.${to}` : ""}`;
  if (news === "out") return `The relay is out of gas on ${where}. Private payments and cash outs through it are off there until it is topped up.${line}${to}`;
  return `The relay is low on gas on ${where}. It stops when this runs out.${line}${to}`;
}

/** The network a relay part is for, by its name, or null when it isn't a mainnet. */
function mainnetOf(part: PartCheck): string | null {
  if (part.id === "relay:solana") return SOLANA_RINGS_NETWORK === "mainnet" ? SOLANA_NAME : null;
  if (part.id === "relay:starknet") return STARKNET_NETWORK === "mainnet" ? "Starknet" : null;
  const key = NETWORK_KEYS.find((k) => `relay:${getNetwork(k).chainId}` === part.id);
  return key && !getNetwork(key).testnet ? networkName(getNetwork(key)) : null;
}

export interface GasWarningDeps {
  /** True once at least one owner has the message. */
  send: (text: string) => Promise<boolean>;
  store?: typeof kv;
}

/** Says what is new about every mainnet relay's gas. Returns how many messages went out. */
export async function warnRelayGas(s: StatusSnapshot, { send, store = kv }: GasWarningDeps): Promise<number> {
  const relays = s.parts.flatMap((p) => {
    const where = p.gas ? mainnetOf(p) : null;
    return p.gas && where ? [{ id: p.id, gas: p.gas, where }] : [];
  });
  if (!relays.length) return 0;
  const said = await store(relays.map((r) => ["HGET", SAID_KEY, r.id]));
  let sent = 0;
  for (const [i, r] of relays.entries()) {
    const news = gasNews(r.gas.state, parseSaid(said[i]), s.checkedAt);
    if (!news || !(await send(gasText(news, r.where, r.gas)))) continue;
    sent++;
    await store([["HSET", SAID_KEY, r.id, `${r.gas.state}|${s.checkedAt}`]]);
  }
  return sent;
}

function parseSaid(v: unknown): GasSaid | null {
  const m = typeof v === "string" ? /^(ok|low|out)\|(\d{1,16})$/.exec(v) : null;
  return m ? { state: m[1] as GasState, at: Number(m[2]) } : null;
}
