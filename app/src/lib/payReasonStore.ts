/**
 * Running totals for "What was this for?" (lib/payReason). Server only.
 * One small hash per side: an answer and how many times it was picked. No
 * dates, so a total can't be matched to a payment.
 */
import { kv } from "./partnersKv";
import { PAY_REASONS, isPayReason, type PayReason, type PayReasonEnv } from "./payReason";

const key = (env: PayReasonEnv) => `gloam:payreason:v1:${env}`;

export type PayReasonCounts = Record<PayReason, number>;
export type PayReasonSummary = Record<PayReasonEnv, PayReasonCounts>;

const zero = () => Object.fromEntries(PAY_REASONS.map(([id]) => [id, 0])) as PayReasonCounts;

export async function addPayReason(a: PayReason, env: PayReasonEnv): Promise<void> {
  await kv([["HINCRBY", key(env), a, 1]]);
}

export async function readPayReasons(): Promise<PayReasonSummary> {
  const res = await kv([
    ["HGETALL", key("mainnet")],
    ["HGETALL", key("testnet")],
  ]);
  const side = (raw: unknown) => {
    const out = zero();
    const flat = Array.isArray(raw) ? raw : [];
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const a = String(flat[i]);
      if (isPayReason(a)) out[a] = Number(flat[i + 1]) || 0;
    }
    return out;
  };
  return { mainnet: side(res[0]), testnet: side(res[1]) };
}
