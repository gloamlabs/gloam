/**
 * The recording demo's activity (lib/demoFlag, local only): sample rows, then
 * the moves made in the demo itself. A row's slot is its time in ms, so
 * nothing is asked of anyone.
 */
import type { SolanaActivityEngine, SolanaHistoryRow } from "./activity";
import { cashOutSplit } from "./cashOutFee";
import { RINGS_SOL_MINT, ringsAssets, type RingsAsset, type RingsNetwork } from "./config";
import type { SolanaSentLinksStore } from "./sentLinks";

/** A move made in the demo. `to`: a cash out's address; `linkId`: the claim link it paid. */
export type DemoMove = { kind: "add" | "pay" | "cashout" | "link" | "claim"; asset: RingsAsset; amount: bigint; signature: string; at: number; to?: string; linkId?: string };

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A made-up signature, one letter over and over: no real transaction has it. */
const sig = (c: string) => c.repeat(88);
const SAMPLE_LINK = "sample";

function samples(network: RingsNetwork, now: number): DemoMove[] {
  const all: (Omit<DemoMove, "asset"> & { id: string })[] = [
    { kind: "claim", id: "usdc", amount: 250_000_000n, at: now - 2 * HOUR, signature: sig("G") },
    { kind: "pay", id: "usdc", amount: 40_000_000n, at: now - DAY, signature: sig("F") },
    { kind: "link", id: "usdc", amount: 25_000_000n, at: now - 2 * DAY, signature: sig("E"), linkId: SAMPLE_LINK },
    { kind: "cashout", id: "usdc", amount: 100_000_000n, at: now - 4 * DAY, signature: sig("D"), to: "7Gh4nW2pKqYd5cRtLm9sVbXeJ8uFzA3iToPqN6kDx9Qa" },
    { kind: "pay", id: "usdc", amount: 450_000_000n, at: now - 6 * DAY, signature: sig("C") },
    { kind: "add", id: "sol", amount: 4_250_000_000n, at: now - 8 * DAY, signature: sig("B") },
    { kind: "add", id: "usdc", amount: 1_500_000_000n, at: now - 9 * DAY, signature: sig("A") },
  ];
  return all.flatMap(({ id, ...m }) => {
    const asset = ringsAssets(network).find((a) => a.id === id);
    return asset ? [{ ...m, asset }] : [];
  });
}

function rowsOf(m: DemoMove): SolanaHistoryRow[] {
  const row = { signature: m.signature, slot: BigInt(m.at), index: 0n, mint: m.asset.mint ?? RINGS_SOL_MINT, amount: m.amount };
  if (m.kind === "add") return [{ ...row, kind: "deposit", direction: "inbound" }];
  if (m.kind === "claim") return [{ ...row, kind: "privateTransfer", direction: "inbound" }];
  if (m.kind !== "cashout") return [{ ...row, kind: "privateTransfer", direction: "outbound", ...(m.linkId ? { to: `demo:${m.linkId}` } : {}) }];
  const { out, fee } = cashOutSplit(m.amount, m.to);
  const paid: SolanaHistoryRow = { ...row, kind: "publicWithdrawal", direction: "outbound", amount: out };
  // The fee is a transaction of its own, as it is on Solana.
  return fee > 0n ? [paid, { ...paid, amount: fee, slot: row.slot + 1n, signature: `${m.signature[0] === "2" ? "3" : "2"}${m.signature.slice(1)}` }] : [paid];
}

/** `moves` and the links are read each time, so what the demo does next shows too. */
export function demoActivity(network: RingsNetwork, links: () => Promise<Pick<SolanaSentLinksStore, "load">>, moves: readonly DemoMove[], now = Date.now()): SolanaActivityEngine {
  const before = samples(network, now);
  const all = () => [...before, ...moves];
  return {
    network,
    rows: () => all().flatMap(rowsOf),
    when: (slot) => ({ at: Number(slot), exact: true }),
    tick: async () => false,
    records: async () => ({
      links: [
        { id: SAMPLE_LINK, key: `demo:${SAMPLE_LINK}`, used: true, takenBack: false, backTx: [] },
        ...(await (await links()).load()).map((k) => ({ id: k.id, key: `demo:${k.id}`, used: Boolean(k.usedAt), takenBack: Boolean(k.takenBackAt), backTx: k.takenBackTx ?? [] })),
      ],
      payroll: [{ signature: sig("C"), people: 3 }],
      cashOuts: all().flatMap((m) => (m.kind === "cashout" && m.to ? [{ signature: m.signature, to: m.to }] : [])),
    }),
  };
}
