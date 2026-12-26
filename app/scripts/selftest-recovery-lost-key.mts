/**
 * Self-test: a browser that kept its notes and lost the key that opens them
 * (Chrome clears IndexedDB under storage pressure and keeps localStorage).
 *
 *  - the page says so (recoveryState().unreadable), with recovery off or on
 *  - nothing is saved over a backup while the notes don't open
 *  - restoring from an earlier backup brings the balance back and saving works again
 *  - a backup with no balance in it changes nothing here, and never reads as a restore
 *  - the sealed notes that don't open are kept aside, never dropped
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-recovery-lost-key.mts
 */
import assert from "node:assert/strict";
import "./browser-shim.mjs";
import type { Address, Hex } from "viem";

type LocalNote = import("../src/lib/shield").LocalNote;
type Vault = typeof import("../src/lib/noteVault");
type Recovery = typeof import("../src/lib/recovery");

const win = globalThis.window as unknown as Record<string, unknown>;
win.setTimeout = setTimeout;
win.clearTimeout = clearTimeout;

const backups = new Map<string, { c: string; n: number; t: number }>();
let puts = 0;
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  if (method === "GET") {
    const b = backups.get(new URL(String(url), "https://gloam.trade").searchParams.get("id")!);
    return b ? Response.json({ data: b }) : Response.json({ error: { message: "none" } }, { status: 404 });
  }
  const body = JSON.parse(String(init!.body)) as { id: string; c?: string; n?: number };
  assert.equal(method, "PUT");
  puts++;
  backups.set(body.id, { c: body.c!, n: body.n!, t: Date.now() });
  return Response.json({ data: { n: body.n, t: Date.now() } });
}) as typeof fetch;

const ME = "0x1111111111111111111111111111111111111111" as Address;
const hex = (fill: string) => `0x${fill.repeat(64).slice(0, 64)}` as Hex;
const five: LocalNote = {
  id: "n-five",
  chainId: 46630,
  pool: "0x72406D9597807A46f730d8b4fDBC5aC45Dc1d740" as Address,
  asset: "0x00000000000000000000000000000000000000ee" as Address,
  amountWei: "5000000",
  commitment: hex("1c"),
  secret: hex("1a"),
  nullifier: hex("1b"),
  bound: true,
  scheme: "poseidon",
  from: ME,
  createdAt: 1_001,
  status: "open",
  source: "local",
};

async function sealBackup(keys: { id: string; key: string }, notes: LocalNote[]): Promise<void> {
  const iv = new Uint8Array(12);
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(keys.key), (ch) => ch.charCodeAt(0)), "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(keys.id) },
      key,
      new TextEncoder().encode(JSON.stringify({ v: 1, savedAt: 1, notes, receive: { current: null, previous: [] } })),
    ),
  );
  const out = new Uint8Array(12 + ct.length);
  out.set(ct, 12);
  backups.set(keys.id, { c: btoa(String.fromCharCode(...out)), n: 1, t: Date.now() });
}

/** What the browser did: the key goes, everything in localStorage stays. */
function loseKey(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("gloam-vault", 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction("keys", "readwrite");
      tx.objectStore("keys").delete("note-aes-256");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    };
  });
}

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}
async function until(ok: () => boolean, what: string) {
  for (let i = 0; i < 300; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out: ${what}`);
}

// Before: a balance saved under the first key, by a page that has since closed.
const before = (await import(`../src/lib/noteVault.ts?tab=${"before"}`)) as Vault;
await before.unlockNoteVault();
await before.setAllNotes([five]);
const sealed = localStorage.getItem(before.NOTES_KEY)!;
await loseKey();

// After: the page the person opens now.
const vault = (await import("../src/lib/noteVault")) as Vault;
const recovery = (await import("../src/lib/recovery")) as Recovery;
const earlier = await recovery.keysFromSecret("wallet", new Uint8Array(32).fill(1));
const empty = await recovery.keysFromSecret("passkey", new Uint8Array(32).fill(2));
const fresh = await recovery.keysFromSecret("passkey", new Uint8Array(32).fill(3));
await sealBackup(earlier, [five]);
await sealBackup(empty, []);

await test("a page load says the notes don't open, with recovery off", async () => {
  recovery.startRecoverySync();
  await until(() => recovery.recoveryState().unreadable, "unreadable");
  assert.equal(recovery.recoveryState().on, false);
  assert.equal(vault.getAllNotes().length, 0);
});

await test("turning recovery on now saves nothing, and still says so", async () => {
  await recovery.connectRecovery(fresh, ME);
  const s = recovery.recoveryState();
  assert.deepEqual([s.on, s.savedAt, s.unreadable], [true, null, true]);
  assert.match(s.error ?? "", /can't open its private balance/);
  assert.equal(puts, 0);
  assert.equal(backups.has(fresh.id), false);
});

await test("a backup with no balance in it brings nothing back and is not written over", async () => {
  const held = backups.get(empty.id)!.c;
  assert.equal(await recovery.connectRecovery(empty, ME, { mustExist: true }), 0);
  assert.equal(recovery.recoveryState().unreadable, true);
  assert.equal(backups.get(empty.id)!.c, held);
  assert.equal(puts, 0);
});

await test("no backup under a key leaves the page saying the same", async () => {
  const none = await recovery.keysFromSecret("wallet", new Uint8Array(32).fill(4));
  await assert.rejects(() => recovery.connectRecovery(none, ME, { mustExist: true }), /No backup found for this wallet/);
  assert.equal(recovery.recoveryState().unreadable, true);
});

await test("restoring from the earlier backup brings the balance back, and saves work again", async () => {
  assert.equal(await recovery.connectRecovery(earlier, ME, { mustExist: true }), 1);
  const s = recovery.recoveryState();
  assert.deepEqual([s.on, s.unreadable, s.error], [true, false, null]);
  assert.ok(s.savedAt);
  assert.deepEqual(vault.getAllNotes().map((x) => [x.id, x.amountWei]), [["n-five", "5000000"]]);
  assert.equal(await vault.storedNotesOpen(), true);
});

await test("the notes that didn't open are kept aside", async () => {
  const kept = Object.keys(Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => [localStorage.key(i)!, 1])))
    .filter((k) => k.startsWith("gloam.shield.notes.unreadable"))
    .map((k) => localStorage.getItem(k));
  assert.deepEqual(kept, [sealed]);
});

console.log(`selftest-recovery-lost-key: ${passed} passed`);
process.exit(0);
