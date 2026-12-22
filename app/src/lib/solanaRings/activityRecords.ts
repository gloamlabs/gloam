/**
 * What the activity list reads for one open Solana account: the history the
 * session's wallet already holds, the times from the slot clock, and this
 * browser's sealed records. Nothing here asks Solana, the indexer or Gloam
 * about a transaction; the clock's one read is the network's current slot.
 */
import { historyRows, viewingKeyHex, type SolanaActivityEngine, type SolanaActivityRecords } from "./activity";
import { slotClock } from "./slotClock";
import type { RingsSession } from "./client";

const none = () => [];

export function ringsActivity(s: RingsSession): SolanaActivityEngine {
  const clock = s.network === "mainnet" ? slotClock() : null;
  // A link's one-time account comes from the link alone: worked out here, once per link.
  const keys = new Map<string, string>();
  return {
    network: s.network,
    rows: () => historyRows(s.wallet),
    when: (slot) => clock?.when(slot) ?? null,
    tick: async () => (await clock?.tick()) ?? false,
    records: async (): Promise<SolanaActivityRecords> => {
      const l = await import("./client");
      // A list that can't be read only costs its rows their label.
      const [links, runs, cashOuts] = await Promise.all([
        l.ringsSentLinksStore(s).then((store) => store.load()).catch(none),
        l.ringsPayrollStore(s).then((store) => store.load()).catch(none),
        l.solanaRecipients(s).then((store) => store.load()).catch(none),
      ]);
      const mine = links.filter((k) => k.network === s.network);
      for (const k of mine) {
        if (keys.has(k.id)) continue;
        const to = await l.claimDestination(k.body, s.network).catch(() => null);
        if (to) keys.set(k.id, viewingKeyHex(to.shielded.viewingPublicKey));
      }
      const people = new Map<string, number>();
      for (const r of runs.flatMap((run) => run.rows)) if (r.signature) people.set(r.signature, (people.get(r.signature) ?? 0) + 1);
      return {
        links: mine.flatMap((k) => {
          const key = keys.get(k.id);
          return key ? [{ id: k.id, key, used: Boolean(k.usedAt), takenBack: Boolean(k.takenBackAt), backTx: k.takenBackTx ?? [] }] : [];
        }),
        payroll: [...people].map(([signature, n]) => ({ signature, people: n })),
        cashOuts: cashOuts.map((c) => ({ signature: c.id, to: c.to })),
      };
    },
  };
}
