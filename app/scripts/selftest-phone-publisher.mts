// No network, user data, browser profile or signing required.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { localStorage } from "./browser-shim.mjs";
import { QueryClient } from "@tanstack/react-query";
import type { LocalNote } from "../src/lib/shield";
import type { Envelope } from "../src/lib/phoneProtocol";

Object.assign(window, { setTimeout, clearTimeout });
const slot = await import("../src/lib/accountSlot");
const vault = await import("../src/lib/noteVault");
const { shownNetworks } = await import("../src/lib/networks");
const { knownTokens } = await import("../src/lib/tokens");
const { holdingsAcross, unifiedTotals } = await import("../src/lib/unifiedBalance");
const { decryptView } = await import("../src/lib/phoneProtocol");
const publisher = await import("../src/lib/phonePublisher");
const owner = "0x" + "ab".repeat(20);
const word = () => randomBytes(32).toString("hex");
const grant = { owner, write: word(), key: word(), pub: word() };
const group = shownNetworks().filter((n) => !n.testnet && n.pool);
const base = group.find((n) => n.chainId === 8453)!;
const coin = knownTokens(8453).find((t) => t.symbol === "USDC")!;
const note = (id: string) =>
  ({
    id,
    asset: coin.address,
    chainId: 8453,
    pool: base.pool,
    amountWei: "12000000",
    commitment: "0x" + word(),
    secret: "0x" + word(),
    nullifier: "0x" + word(),
    leafIndex: 0,
    txHash: "0x" + word(),
    from: owner,
    createdAt: Date.now(),
    status: "open",
    source: "local",
  }) as LocalNote;
const packets: Envelope[] = [];
globalThis.fetch = async (url, init) => {
  assert.equal(url, "/api/phone-view");
  assert.ok(!String(init?.body).includes(owner));
  const body = JSON.parse(String(init?.body));
  if (body.packet) packets.push(body.packet);
  return Response.json({ v: 1 });
};
slot.enforceAccountScope();
await slot.bindSlot(owner, "");
await vault.unlockNoteVault();
const first = note("imp-1");
await vault.setAllNotes([first]);
const totals = () => unifiedTotals(group, holdingsAcross(owner, group), () => ({ usd: 1, pending: false }));
assert.equal(totals().totalUsd, 12);
publisher.refreshPhone(owner);
assert.equal(packets.length, 0);
const query = new QueryClient();
query.setQueryData(["activity", owner, 8453], {
  txs: [
    {
      id: "fixture:1",
      hash: "fixture",
      from: owner,
      to: "0xother",
      valueWei: "1000000",
      ok: true,
      timestamp: 0,
      token: { symbol: "USDC", decimals: 6 },
    },
  ],
});
const unobserve = publisher.observeActivity(query);
await publisher.startPhone(grant, totals());
const latest = () => decryptView(grant, packets.at(-1)!, 0);
assert.equal(latest().lines[0].usd, 12);
assert.deepEqual(
  latest().history.map((e) => e.kind),
  ["Received", "Public · Sent"],
);
assert.ok(!JSON.stringify(latest()).includes(first.secret!));
assert.ok(!localStorage.getItem("gloam.phone-view.v1")?.includes(grant.key));
assert.ok(publisher.paired(owner));
const events = new EventTarget();
Object.assign(globalThis, {
  document: {
    visibilityState: "visible",
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  },
});
const stop = publisher.followPhone();
try {
  await vault.setAllNotes([note("imp-2"), first]);
  const wait = async (n: number) => {
    for (let i = 0; i < 80 && packets.length < n; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(packets.length, n);
  };
  await wait(2);
  assert.equal(latest().lines[0].usd, 24);
  assert.equal(latest().history.length, 3);
  await vault.setAllNotes([]);
  await wait(3);
  assert.equal(latest().lines.length, 0);
  assert.equal(latest().history.length, 3);
  slot.setAccountSignedIn(false);
  assert.equal(publisher.paired(owner), false);
  await assert.rejects(publisher.stopPhone(owner));
  slot.setAccountSignedIn(true);
  await publisher.stopPhone(owner);
  assert.equal(publisher.paired(owner), false);
  assert.equal(vault.getAllNotes().length, 0);
} finally {
  stop();
  unobserve();
  query.clear();
}
console.log("Verified automatic Base updates, public and private history, account isolation and disconnect.");
