/**
 * Self-test: a post-quantum proof or a deposit's note save that never comes
 * back stops the flow instead of leaving it waiting (15 Dec 2026: a deposit on
 * Base sat on "Adding privately…" after its approval, with no deposit sent).
 *
 *  - lib/pq/client: a proof the worker never answers is refused after
 *    PQ_PROVE_TIMEOUT (PqProveTimeoutError, "nothing was sent"), the worker is
 *    stopped, and the next proof starts a fresh one that answers. The same for
 *    shield, transfer and unshield, through lib/proveClient as the app calls it.
 *  - lib/depositFlow: a note save that never settles is refused after
 *    NOTE_SAVE_TIMEOUT (NoteSaveTimeoutError), and the form's words for both.
 *
 * The worker is a stand-in that answers when told to; nothing is proved and no
 * request leaves the process.
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-pq-timeout.mts
 */
import assert from "node:assert/strict";
import { PQ_PUBLIC_INPUTS, type PqCircuit } from "@gloamtrade/sdk";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

// ------------------------------------------------------------- a worker that answers only when told

type Job = { id: number; circuit?: PqCircuit; input?: Record<string, string | string[]> };
let mode: "silent" | "answer" | "error" = "silent";
const made: FakeWorker[] = [];
class FakeWorker {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: { message: string }) => void) | null = null;
  terminated = false;
  posted: Job[] = [];
  constructor() {
    made.push(this);
  }
  postMessage(job: Job) {
    this.posted.push(job);
    if (mode === "silent" || !job.circuit) return;
    setTimeout(() => {
      if (this.terminated) return;
      if (mode === "error") return this.onmessage?.({ data: { id: job.id, error: "the prover said no" } });
      const publicInputs = PQ_PUBLIC_INPUTS[job.circuit!].map((k) => String(job.input![k]));
      this.onmessage?.({ data: { id: job.id, proof: `0x${"ab".repeat(64)}`, publicInputs, ms: 5 } });
    }, 5);
  }
  terminate() {
    this.terminated = true;
  }
}
const g = globalThis as Record<string, unknown>;
g.Worker = FakeWorker;
// Preserve built-ins used by the loader when it detects a browser-like global.
g.self = Object.assign(Object.create(globalThis), { location: { origin: "http://gloam.local" } });

const pq = await import("../src/lib/pq/client");
const prove = await import("../src/lib/proveClient");
const flow = await import("../src/lib/depositFlow");

const inputFor = (c: PqCircuit) => Object.fromEntries(PQ_PUBLIC_INPUTS[c].map((k, i) => [k, String(1000 + i)]));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isTimeout = (e: unknown) => e instanceof Error && e.name === "PqProveTimeoutError" && /nothing was sent/.test(e.message);

pq.PQ_PROVE_TIMEOUT.ms = 60;

await test("the default wait is 3 minutes, far past a proof's few seconds", async () => {
  // set above for speed; the module's own value is checked by reading the file
  assert.match((await import("node:fs")).readFileSync(new URL("../src/lib/pq/client.ts", import.meta.url), "utf8"), /PQ_PROVE_TIMEOUT = \{ ms: 180_000 \}/);
  assert.equal(flow.NOTE_SAVE_TIMEOUT.ms, 60_000);
});

await test("a proof the worker never answers is refused in time, as nothing sent", async () => {
  mode = "silent";
  const t0 = Date.now();
  await assert.rejects(pq.provePqInBrowser("shield", inputFor("shield")), isTimeout);
  assert.ok(Date.now() - t0 >= 55 && Date.now() - t0 < 2_000, `waited ${Date.now() - t0} ms`);
  assert.equal(made.length, 1);
  assert.equal(made[0]!.terminated, true, "the stuck worker is stopped");
  assert.equal(pq.provingPqNow(), false, "and no proof counts as running");
  assert.equal(flow.isDepositTimeout(await pq.provePqInBrowser("shield", inputFor("shield")).catch((e: unknown) => e)), true, "the deposit form reads it as a timeout");
});

await test("two proofs waiting on the stuck worker both stop", async () => {
  mode = "silent";
  const before = made.length;
  const both = await Promise.allSettled([pq.provePqInBrowser("transfer", inputFor("transfer")), pq.provePqInBrowser("unshield", inputFor("unshield"))]);
  assert.ok(both.every((r) => r.status === "rejected" && isTimeout(r.reason)));
  assert.equal(made.length, before + 1, "they shared one worker");
  assert.equal(made.at(-1)!.terminated, true);
});

await test("the next proof starts a fresh worker, and it answers", async () => {
  mode = "answer";
  const before = made.length;
  const out = await pq.provePqInBrowser("shield", inputFor("shield"));
  assert.equal(made.length, before + 1, "a new worker");
  assert.equal(made.at(-1)!.terminated, false);
  assert.deepEqual(out.publicSignals, PQ_PUBLIC_INPUTS.shield.map((_, i) => String(1000 + i)));
  // its timer was cleared: the worker isn't stopped later
  await sleep(100);
  assert.equal(made.at(-1)!.terminated, false, "an answered proof leaves the worker running");
  mode = "error";
  await assert.rejects(pq.provePqInBrowser("transfer", inputFor("transfer")), /the prover said no/);
  await sleep(100);
  assert.equal(made.at(-1)!.terminated, false, "a refused proof doesn't stop it either");
});

await test("shield, transfer and unshield all stop in time, as the app proves them", async () => {
  mode = "silent";
  for (const [c, run] of [
    ["shield", () => prove.proveShieldInBrowser(inputFor("shield"), { system: "pq" })],
    ["transfer", () => prove.proveTransferInBrowser(inputFor("transfer"), { system: "pq" })],
    ["unshield", () => prove.proveUnshieldInBrowser(inputFor("unshield"), { system: "pq" })],
  ] as const) {
    const before = made.length;
    await assert.rejects(run(), isTimeout, c);
    assert.equal(made.at(-1)!.terminated, true, `${c}: the worker is stopped`);
    assert.ok(made.length <= before + 1);
  }
  assert.equal(prove.provingNow(), false);
});

// ------------------------------------------------------------- the deposit's note save

await test("a note save that never settles is refused in time", async () => {
  const t0 = Date.now();
  await assert.rejects(flow.saveWithin(new Promise<void>(() => {}), 40), (e: unknown) => e instanceof flow.NoteSaveTimeoutError && flow.isDepositTimeout(e));
  assert.ok(Date.now() - t0 >= 35);
  await flow.saveWithin(sleep(5).then(() => undefined), 40);
  await assert.rejects(flow.saveWithin(Promise.reject(new Error("disk full")), 40), /disk full/, "a save's own error comes through as it was");
  assert.equal(flow.isDepositTimeout(new Error("other")), false);
});

await test("the form says nothing moved, and Add again skips a done approval", () => {
  const token = flow.depositTimedOutMessage(true);
  const native = flow.depositTimedOutMessage(false);
  assert.equal(token, "Preparing your private deposit took too long. It was not sent and nothing moved. Press Add again. Your approval is already done, so it is skipped.");
  assert.equal(native, "Preparing your private deposit took too long. It was not sent and nothing moved. Press Add again.");
  for (const m of [token, native, new pq.PqProveTimeoutError().message, new flow.NoteSaveTimeoutError().message]) assert.ok(!m.includes("—"), m);
});

await test("the deposit button says it is preparing until the deposit itself is sent", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../src/components/app/ShieldView.tsx", import.meta.url), "utf8");
  assert.match(src, /: proving\s*\?\s*"Preparing"\s*: isPending && pendingKind === "shield"/);
  // "Sent" only once the deposit's own transaction is with the network (a hash, confirming), never for an approval
  assert.match(src, /const shieldSent = confirming && pendingKind === "shield" && Boolean\(hash\);/);
  assert.equal((src.match(/\?\s*`Sent \$\{sentLabel\}`/g) ?? []).length, 1, '"Sent" only while the deposit confirms');
  assert.match(src, /: shieldSent\s*\?\s*`Sent \$\{sentLabel\}`/);
});

console.log(`\nselftest-pq-timeout: ${passed} passed`);
process.exit(0);
