/**
 * Payroll's engine (payroll.ts) wired to one open private account, each transaction made the way
 * Pay privately makes one: any joins its amount needs first (moves.ts), proven on this device, sent
 * by Gloam's relay.
 */
import type { StellarSymbol } from "./deployment";
import { execute, fate, statement, type Request } from "./flow";
import type { Keys } from "./keys";
import { makeMove, type MoveEngine } from "./moves";
import { PEOPLE_TOGETHER, type PayrollDeps } from "./payroll";
import { RelayRefused } from "./relayClient";

type Wired = Pick<PayrollDeps, "most" | "pay" | "fate" | "refusal">;

/** Reads after a payment, 2 seconds apart, for a node that hasn't caught up with it. */
const LOOKS = 8;

export function stellarPayrollDeps(a: {
  keys: Keys;
  symbol: StellarSymbol;
  signal: AbortSignal;
  /** A move's request, with the page's prover and relay. */
  request(intent: Request["intent"]): Promise<Request>;
}): Wired {
  const { keys, symbol, signal } = a;
  const asset = keys.vault.assets[symbol]!;
  /** What the last payment spent: a balance that still shows it is from before that payment. */
  let spent: readonly string[] = [];
  const read: MoveEngine["read"] = async () => {
    for (let i = 0; ; i++) {
      const { notes } = await statement(keys, signal);
      if (i >= LOOKS || !notes.some((n) => spent.includes(n.nullifier.toString()))) return notes;
      await new Promise((r) => setTimeout(r, 2_000));
    }
  };
  return {
    most: keys.vault.payroll ? PEOPLE_TOGETHER : 1,
    pay: (to, proved) =>
      makeMove(
        {
          symbol,
          asset,
          read,
          run: async (intent) =>
            execute(
              {
                ...(await a.request(intent)),
                // Only the payment is kept: a join before it pays nobody.
                proved:
                  intent.kind !== "send" && intent.kind !== "payroll"
                    ? undefined
                    : async ({ payment, nullifiers }) => {
                        spent = nullifiers.map(String);
                        await proved({ payment: String(payment), nullifiers: [...spent] });
                      },
              },
              null
            ),
        },
        to.length === 1
          ? { kind: "pay", tag: to[0]!.address, amount: to[0]!.amount }
          : { kind: "payroll", amount: to.reduce((sum, p) => sum + p.amount, 0n), people: to.map((p) => ({ tag: p.address, amount: p.amount })) }
      ),
    fate: (f) => fate(keys, { payment: BigInt(f.payment), nullifiers: f.nullifiers.map(BigInt) }, signal),
    refusal: (e) => (e instanceof RelayRefused ? { code: e.code, message: e.message } : null),
  };
}
