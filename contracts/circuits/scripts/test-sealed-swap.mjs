#!/usr/bin/env node
/**
 * Witness tests for the retired sealed swap circuit (sealedSwap/sealedSwap.circom).
 * Compiles the source as it is now into build/sealedSwap-check (no keys, no
 * ceremony, nothing deployed) and checks, with real Poseidon commitments and a
 * depth-20 Merkle path, that an honest swap makes a witness that satisfies the
 * R1CS and that every cheating one is refused. Among them are the two witnesses
 * reported against the earlier source: a zero-rate mint (rateOut = 0, nothing
 * swapped, 10^18 out) and a field wrap (1 unit in, 2^127 out, the two rate
 * products differing by exactly the field size r). Both were accepted before.
 *
 *   cd contracts/circuits
 *   npm install            # circomlib, circomlibjs, snarkjs
 *   node scripts/test-sealed-swap.mjs
 *
 * Needs circom 2.1.6 or newer (~/.cargo/bin/circom, or circom on PATH).
 */
import { execFileSync } from "child_process";
import { existsSync, mkdirSync, rmSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { buildPoseidon } from "circomlibjs";
import * as snarkjs from "snarkjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const circuitsDir = join(__dirname, "..");
const out = join(circuitsDir, "build/sealedSwap-check");
const CIRCOM = existsSync(join(homedir(), ".cargo/bin/circom")) ? join(homedir(), ".cargo/bin/circom") : "circom";
const DEPTH = 20;
const R = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

mkdirSync(out, { recursive: true });
execFileSync(CIRCOM, [join(circuitsDir, "sealedSwap/sealedSwap.circom"), "--r1cs", "--wasm", "-o", out, "-l", join(circuitsDir, "node_modules")], {
  stdio: ["ignore", "ignore", "inherit"],
});
const wasm = join(out, "sealedSwap_js/sealedSwap.wasm");
const r1cs = join(out, "sealedSwap.r1cs");

const poseidon = await buildPoseidon();
const F = poseidon.F;
const H2 = (a, b) => F.toObject(poseidon([a, b]));
const H3 = (a, b, c) => F.toObject(poseidon([a, b, c]));

/** Root and path of the second leaf in a depth-20 tree holding [42, leaf], the rest zero. */
function pathTo(leaf) {
  const pathElements = [42n];
  const pathIndices = [1];
  let z = 0n;
  let h = H2(42n, leaf);
  for (let level = 1; level < DEPTH; level++) {
    z = level === 1 ? H2(0n, 0n) : H2(z, z);
    pathElements.push(z);
    pathIndices.push(0);
    h = H2(h, z);
  }
  return { root: h, pathElements, pathIndices };
}

const A_IN = 0x1111n;
const A_OUT = 0x2222n;

function input(c) {
  const secretIn = 1234567n;
  const secretOut = 7654321n;
  const secretChange = 99999n;
  const assetIn = c.assetIn ?? A_IN;
  const assetOut = c.assetOut ?? A_OUT;
  const cIn = H3(secretIn, c.amountIn, assetIn);
  const path = pathTo(cIn);
  const s = (x) => x.toString();
  return {
    root: s(path.root),
    nullifier: s(H2(secretIn, cIn)),
    newCommitmentOut: s(H3(secretOut, c.amountOut, assetOut)),
    newCommitmentChange: s(H3(secretChange, c.amountChange, assetIn)),
    assetIn: s(assetIn),
    assetOut: s(assetOut),
    amountOutMin: s(c.amountOutMin ?? 0n),
    rateIn: s(c.rateIn),
    rateOut: s(c.rateOut),
    secretIn: s(secretIn),
    amountIn: s(c.amountIn),
    pathElements: path.pathElements.map(s),
    pathIndices: path.pathIndices.map(String),
    secretOut: s(secretOut),
    amountOut: s(c.amountOut),
    secretChange: s(secretChange),
    amountChange: s(c.amountChange),
    amountSwap: s(c.amountSwap),
  };
}

/** "ok" when the witness is made and satisfies the R1CS, else "refused". */
async function run(c) {
  const wtns = join(out, "case.wtns");
  if (existsSync(wtns)) rmSync(wtns);
  try {
    await snarkjs.wtns.calculate(input(c), wasm, wtns);
  } catch {
    return "refused";
  }
  return (await snarkjs.wtns.check(r1cs, wtns)) ? "ok" : "refused";
}

const max128 = (1n << 128n) - 1n;
const max96 = (1n << 96n) - 1n;
// The reported wrap: rateOut = ceil(r / 2^127), rateIn = 2^127 * rateOut - r, both under 2^128.
const wrapOut = (R + (1n << 127n) - 1n) / (1n << 127n);
const wrapIn = (1n << 127n) * wrapOut - R;
if ((1n << 127n) * wrapOut - 1n * wrapIn !== R || wrapIn >= 1n << 128n || wrapOut >= 1n << 128n) throw new Error("the wrap tuple is not what the report describes");

const cases = [
  ["an honest swap (400 in at 3:2, 600 out, floor 500)", "ok", { amountIn: 1000n, amountSwap: 400n, amountChange: 600n, amountOut: 600n, rateIn: 3n, rateOut: 2n, amountOutMin: 500n }],
  ["the largest honest values (128-bit amounts, 96-bit rates)", "ok", { amountIn: max128, amountSwap: max128, amountChange: 0n, amountOut: max128, rateIn: max96, rateOut: max96 }],
  ["reported: zero-rate mint (rateOut 0, nothing swapped, 10^18 out)", "refused", { amountIn: 1000n, amountSwap: 0n, amountChange: 1000n, amountOut: 10n ** 18n, rateIn: 1n, rateOut: 0n }],
  ["reported: field wrap (1 in, 2^127 out, products differ by r)", "refused", { amountIn: 1n, amountSwap: 1n, amountChange: 0n, amountOut: 1n << 127n, rateIn: wrapIn, rateOut: wrapOut }],
  ["rateIn zero (something in, nothing out)", "refused", { amountIn: 1000n, amountSwap: 400n, amountChange: 600n, amountOut: 0n, rateIn: 0n, rateOut: 1n }],
  ["nothing swapped at a real rate", "refused", { amountIn: 1000n, amountSwap: 0n, amountChange: 1000n, amountOut: 0n, rateIn: 1n, rateOut: 1n }],
  ["the same asset in and out at 2:1", "refused", { amountIn: 1000n, amountSwap: 400n, amountChange: 600n, amountOut: 800n, rateIn: 2n, rateOut: 1n, assetOut: A_IN }],
  ["a 97-bit rate", "refused", { amountIn: 1000n, amountSwap: 1n, amountChange: 999n, amountOut: 1n, rateIn: 1n << 96n, rateOut: 1n << 96n }],
  ["out below the floor", "refused", { amountIn: 1000n, amountSwap: 400n, amountChange: 600n, amountOut: 600n, rateIn: 3n, rateOut: 2n, amountOutMin: 601n }],
  ["more out than the rate gives", "refused", { amountIn: 1000n, amountSwap: 400n, amountChange: 600n, amountOut: 601n, rateIn: 3n, rateOut: 2n }],
];

let failed = 0;
for (const [name, want, c] of cases) {
  const got = await run(c);
  const pass = got === want;
  if (!pass) failed++;
  console.log(`${pass ? "ok  " : "FAIL"} ${name}: ${got}${pass ? "" : ` (expected ${want})`}`);
}
globalThis.curve_bn128?.terminate?.();
if (failed) {
  console.error(`test-sealed-swap: ${failed} of ${cases.length} cases wrong`);
  process.exit(1);
}
console.log(`test-sealed-swap: ok (${cases.length} cases)`);
process.exit(0);
