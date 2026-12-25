/**
 * Put the deployed Stellar mainnet vault into the app: MAIN_VAULT (lib/stellarPrivate/deployment.ts)
 * and the exit factory (lib/stellarPrivate/cctp.ts), from gloam-stellar's deployment.json.
 *
 * Nothing is copied by hand, and nothing is written unless the network itself says the same: the
 * code every contract runs, the vault's owner, fee, verifiers and asset, and what the exit factory
 * burns through. Read-only on the network. It does not switch Stellar on (NEXT_PUBLIC_STELLAR_ENABLED).
 *
 * From app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/pin-stellar-vault.mts <deployment.json> [--rpc <url>]
 * A testnet deployment is checked the same way, and what would be written is printed instead.
 * Then: node ../packages/sdk/scripts/vendor-stellar.mjs
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Account, Address, Operation, StrKey, TransactionBuilder, scValToNative, xdr } from "@stellar/stellar-sdk/base";
import { Api, Server } from "@stellar/stellar-sdk/rpc";
import { stellarCctp } from "../src/lib/stellarPrivate/cctp";
import type { StellarVault } from "../src/lib/stellarPrivate/deployment";
import { stellarNet } from "../src/lib/stellarNet";

/** What gloam-stellar's deploy/mainnet/config.json pins, reviewed on 23 to 25 December 2026. */
const BUILD = {
  vault: "d1b81172980e5400e3826e7b2edda689f4363e5f42eb6e76d905656c32e6ae96",
  verifier: "c12f11088f5403b57df8c6f707c87608dfdd16fde8c5739f9943172f43b5f62a",
  exit: "c0a78951f7f27aed6e8fbedacf143e319792093478bc4c3624210fb2c3dba19a",
  factory: "fd1342dc4a0323e5416638024fac817d0301b63391a00f8c9fede37cca5fc638",
};
/** 0.5% of a cash out, as on every other network. */
const FEE_BPS = 50;
/** What the vault holds for "no limit" on deposits. */
const NO_LIMIT = 2n ** 127n - 1n;

const args = process.argv.slice(2);
if (!args[0] || !(args.length === 1 || (args.length === 3 && args[1] === "--rpc")))
  throw Error("Usage: scripts/pin-stellar-vault.mts <deployment.json> [--rpc <url>]");
const d = JSON.parse(readFileSync(args[0], "utf8"));
if (d.network !== "mainnet" && d.network !== "testnet") throw Error("deployment.json names an unknown network");
const network: "mainnet" | "testnet" = d.network;
const net = stellarNet(network), cctp = stellarCctp(network);
const server = new Server(args[2] ?? net.rpc);

const wrong: string[] = [];
const same = (what: string, got: unknown, want: unknown) => {
  const text = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));
  if (text(got) === text(want)) console.log("ok  " + what);
  else wrong.push(`${what}: is ${text(got)}, should be ${text(want)}`);
};
async function read(contract: string, method: string, params: xdr.ScVal[] = []): Promise<unknown> {
  const tx = new TransactionBuilder(new Account(d.owner, "0"), { networkPassphrase: net.passphrase, fee: "100" })
    .addOperation(Operation.invokeContractFunction({ contract, function: method, args: params })).setTimeout(120).build();
  const sim = await server.simulateTransaction(tx);
  if (!Api.isSimulationSuccess(sim) || !sim.result) throw Error(`could not read ${method} of ${contract}`);
  return scValToNative(sim.result.retval);
}
/** Every asset the vault lists, from its own storage: it takes deposits of each. */
async function listed(contract: string): Promise<unknown> {
  const { val } = await server.getContractData(contract, xdr.ScVal.scvLedgerKeyContractInstance());
  const held = val.type === "contractData" && val.value.val.type === "scvContractInstance" ? val.value.val.value.storage ?? [] : [];
  return held.filter((e) => String(scValToNative(e.key)) === "Assets").map((e) => scValToNative(e.val));
}
const code = async (contract: string) => createHash("sha256").update(await server.getContractWasmByContractId(contract)).digest("hex");

const ids = [d.contract, d.verifiers?.shield, d.verifiers?.transfer, d.verifiers?.unshield, d.combine, d.payroll, d.exit?.factory];
if (!ids.every((c) => typeof c === "string" && StrKey.isValidContract(c)) || new Set(ids).size !== ids.length)
  throw Error("deployment.json does not name seven different contracts");
if (!StrKey.isValidEd25519PublicKey(d.owner) && !StrKey.isValidContract(d.owner)) throw Error("deployment.json names no owner");
if (typeof d.tx !== "string" || !/^[0-9a-f]{64}$/.test(d.tx)) throw Error("deployment.json names no deploy transaction");

same("the network", [(await server.getNetwork()).passphrase, d.passphrase], [net.passphrase, net.passphrase]);
const [vaultCode, factoryCode, ...verifierCode] = await Promise.all([d.contract, d.exit.factory, ...ids.slice(1, 6)].map(code));
same("the vault's code", vaultCode, BUILD.vault);
same("the verifiers' code", verifierCode, Array(5).fill(BUILD.verifier));
same("the exit factory's code", factoryCode, BUILD.factory);
const circuits = await Promise.all(ids.slice(1, 6).map(async (id) => [await read(id, "circuit"), await read(id, "ready")]));
same("each verifier's circuit, loaded", circuits, [[1, true], [5, true], [3, true], [6, true], [7, true]]);
const [owner, fee, verifiers, prepared, asset, factory] = await Promise.all([
  read(d.contract, "owner"), read(d.contract, "fee") as Promise<{ bps: number; recipient: string }>, read(d.contract, "verifiers"),
  read(d.contract, "prepared_verifiers"), read(d.contract, "asset", [Address.fromString(cctp.usdc).toScVal()]) as Promise<{ per_deposit: bigint; total: bigint }>,
  read(d.exit.factory, "config") as Promise<{ messenger: string; usdc: string; exit_code: Uint8Array }>,
]);
same("the owner", owner, d.owner);
same("the fee", fee, { bps: FEE_BPS, recipient: d.fee.recipient });
same("the vault's verifiers", verifiers, d.verifiers);
same("its two-note and payroll verifiers", prepared, [d.combine, d.payroll]);
same("it lists Circle's USDC, with no deposit limit", [asset.per_deposit, asset.total], [NO_LIMIT, NO_LIMIT]);
same("and nothing else", await listed(d.contract), [[cctp.usdc]]);
same("the factory burns through Circle, with our exit", [factory.messenger, factory.usdc, Buffer.from(factory.exit_code).toString("hex")], [cctp.messenger, cctp.usdc, BUILD.exit]);

// History starts at the ledger the vault was deployed in, so it comes from the deploy itself.
const res = await fetch(`${net.horizon}/transactions/${d.tx}`);
const tx = (await res.json()) as { successful?: boolean; ledger?: number };
if (!res.ok || tx.successful !== true || !Number.isSafeInteger(tx.ledger)) throw Error("could not find the vault's deploy transaction");
const created = await fetch(`${net.horizon}/transactions/${d.tx}/operations`).then((r) => r.json()) as { _embedded?: { records?: { type?: string; function?: string }[] } };
same("that transaction created a contract", created._embedded?.records?.map((o) => [o.type, o.function]), [["invoke_host_function", "HostFunctionTypeHostFunctionTypeCreateContractV2"]]);

if (wrong.length) {
  console.error(`\nNothing written. ${wrong.length} thing(s) are not as they should be:\n  ${wrong.join("\n  ")}`);
  process.exit(1);
}

const vault: StellarVault = {
  network, contract: d.contract, ledger: tx.ledger!, tx: d.tx, assets: { USDC: cctp.usdc },
  verifiers: { shield: d.verifiers.shield, transfer: d.verifiers.transfer, unshield: d.verifiers.unshield },
  combine: d.combine, payroll: d.payroll, code_hash: vaultCode!, verifier_code_hash: BUILD.verifier, owner: d.owner,
};
const block = `export const MAIN_VAULT: StellarVault | null = ${JSON.stringify(vault, null, 2)};`;
if (network === "testnet") {
  console.log(`\nA testnet deployment, so nothing is written. On mainnet this would be:\n\n${block}\n\nexitFactory: "${d.exit.factory}"`);
} else {
  const put = (file: string, from: RegExp, to: string) => {
    const path = fileURLToPath(new URL("../src/lib/stellarPrivate/" + file, import.meta.url));
    const text = readFileSync(path, "utf8");
    if (text.match(new RegExp(from.source, from.flags + "g"))?.length !== 1) throw Error(`${file}: already pinned, or not where it should be`);
    return () => writeFileSync(path, text.replace(from, () => to));
  };
  // Find both places before writing either.
  const writes = [
    put("deployment.ts", /export const MAIN_VAULT: StellarVault \| null = null;/, block),
    put("cctp.ts", /exitFactory: null,/, `exitFactory: "${d.exit.factory}",`),
  ];
  for (const write of writes) write();
  console.log("\nPinned. Next: node ../packages/sdk/scripts/vendor-stellar.mjs, then the self-tests.");
}
