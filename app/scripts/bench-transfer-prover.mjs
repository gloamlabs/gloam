// Test only. Compare two builds on the same public transfer fixture, with
// identical per-pair randomness to avoid timing different amounts of work.
// Run from app with node scripts/bench-transfer-prover.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { chromium, webkit } from "@playwright/test";

const read = path => readFileSync(new URL(path, import.meta.url));
const resources = new Map([
  ["/", Buffer.from("<!doctype html>")],
  ["/module.js", read("../../packages/pq-prover/js/index.mjs")],
  ["/before", read("../public/circuits/pq/pq_prover.wasm")],
  ["/after", read("../../packages/pq-prover/js/pq_prover.wasm")],
  ["/blob", read("../../packages/pq-prover/artifacts/transfer.pqc")],
  ["/fixture", read("../../packages/pq-prover/fixtures/transfer.wtns")],
]);
const server = createServer((req, res) => {
  const file = req.url.split("?")[0];
  if (!resources.has(file)) return res.writeHead(404).end();
  res.setHeader("Content-Type", file === "/" ? "text/html" : file === "/module.js" ? "text/javascript" : "application/octet-stream");
  res.end(resources.get(file));
});
const median = values => [...values].sort((a,b) => a-b)[Math.floor(values.length / 2)];
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  for (const type of [chromium, webkit]) {
    const browser = await type.launch({ headless: true });
    try {
      const page = await browser.newPage({ isMobile: type === webkit });
      await page.goto("http://127.0.0.1:" + server.address().port);
      const rows = await page.evaluate(async () => {
        const bytes = async url => new Uint8Array(await (await fetch(url)).arrayBuffer());
        const blob = await bytes("/blob");
        const modules = [];
        for (const label of ["before", "after"]) {
          const mod = await import("/module.js?" + label);
          await mod.init(await bytes("/" + label));
          await mod.loadCircuit("transfer", blob);
          modules.push(mod);
        }
        // The committed Circom v2 fixture contains 32-byte little-endian words.
        const fixture = await bytes("/fixture");
        const view = new DataView(fixture.buffer);
        const word = offset => view.getUint32(offset, true);
        const start = 24 + Number(view.getBigUint64(16, true)) + 12;
        if (word(4) !== 2 || word(24) !== 32 || word(start - 12) !== 2 || start + 32 * word(start - 16) !== fixture.length) {
          throw new Error("Unexpected witness fixture");
        }
        const witness = [];
        for (let i = start; i < fixture.length; i += 32) {
          let x = 0n;
          for (let j = 28; j >= 0; j -= 4) x = (x << 32n) | BigInt(word(i + j));
          witness.push(x);
        }
        const times = [];
        for (let i = 0; i <= 11; i++) {
          const pair = [];
          const results = [];
          // Test fixture only. Both builds must return identical bytes.
          const seed = crypto.getRandomValues(new Uint8Array(32));
          for (const j of i % 2 ? [0, 1] : [1, 0]) {
            const t = performance.now();
            results[j] = await modules[j].proveWitnessWithSeed("transfer", blob, witness, seed.slice());
            pair[j] = Math.round(performance.now() - t);
          }
          if (modules[0].toHex(results[0].proof) !== modules[1].toHex(results[1].proof)) throw new Error("Proof mismatch");
          for (const j of [0, 1]) {
            const r = results[j];
            if (!await modules[1-j].verify("transfer", r.proof, r.publicInputs)) throw new Error("Verification failed");
          }
          if (i) times.push(pair); // exclude compilation
        }
        return times;
      });
      assert.equal(rows.length, 11);
      console.log(type.name(), JSON.stringify(rows), "medians (ms)", median(rows.map(r=>r[0])), median(rows.map(r=>r[1])));
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
}
