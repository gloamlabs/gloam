/**
 * src/stellar/: the Gloam app's Stellar engine, copied so an account, a proof and a sealed payment
 * are byte for byte the app's. Edit the app's files (app/src/lib) and run this again.
 *
 *   node scripts/vendor-stellar.mjs           write the copy
 *   node scripts/vendor-stellar.mjs --check   fail if the copy is not the app's (npm test, CI)
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../../../app/src/lib/", import.meta.url));
const out = fileURLToPath(new URL("../src/stellar/", import.meta.url));
/** Copied file name -> the app's file. Everything they import must be here too, or a package this one depends on. */
const PRIVATE = ["account", "confirmation", "deployment", "field", "flow", "history", "keys", "moves", "note", "ops", "payrollMessage", "pins", "poseidon", "poseidonParams", "proofEngine", "prover", "recordBatch", "relayClient", "rpcRead", "scanBudget", "selection", "tokenBalance", "tree"];
const files = new Map([
  ...["stellarNet", "stellarWallet", "evmSignature"].map((f) => [f, `${f}.ts`]),
  ...PRIVATE.map((f) => [f, `stellarPrivate/${f}.ts`]),
]);

function local(spec, from) {
  if (!spec.startsWith(".")) return spec;
  const name = spec.split("/").at(-1);
  if (spec.endsWith("packages/sdk/src/pqWasm")) return "../pqWasm.js";
  if (!files.has(name)) throw new Error(`${from} imports ${spec}, which is not copied. Add it to vendor-stellar.mjs.`);
  return `./${name}.js`;
}

const copies = new Map([...files].map(([name, path]) => {
  const source = readFileSync(app + path, "utf8")
    .replace(/(\bfrom\s+|\bimport\(\s*)"([^"]+)"/g, (_, lead, spec) => `${lead}"${local(spec, path)}"`);
  return [`${name}.ts`, `// Copied from app/src/lib/${path} by scripts/vendor-stellar.mjs. Edit it there.\n${source}`];
}));

if (process.argv.includes("--check")) {
  const have = existsSync(out) ? readdirSync(out) : [];
  const wrong = [...copies].filter(([name, text]) => !have.includes(name) || readFileSync(out + name, "utf8") !== text).map(([name]) => name);
  const extra = have.filter((name) => !copies.has(name));
  if (wrong.length || extra.length) {
    console.error(`src/stellar is not the app's Stellar engine (${[...wrong, ...extra].join(", ")}). Run: node scripts/vendor-stellar.mjs`);
    process.exit(1);
  }
  console.log(`vendor-stellar: ok (${copies.size} files match the app's)`);
} else {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const [name, text] of copies) writeFileSync(out + name, text);
  console.log(`vendor-stellar: wrote ${copies.size} files`);
}
