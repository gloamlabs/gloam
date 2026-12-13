/**
 * Short Gloam addresses (gloamr3.…) end to end on a local anvil fork of Base mainnet,
 * against the REAL GloamProofStage (0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2) and the
 * LIVE post-quantum vault, with REAL post-quantum proofs (the files the app serves,
 * checked against their pins).
 *
 *  1. a real gloamr2 address's keys are written by the relay's own code (lib/relay/server
 *     relayShortAddress, the "address" action) with a throwaway key: what it costs in L2 gas,
 *     the L1 data fee Base's GasPriceOracle charges for it, and in dollars at Chainlink's
 *     ETH/USD on Base and Base's gas price now; asked again, it sends nothing
 *  2. a wallet writes another one itself from the SDK's call (shortReceiveTagStageCall)
 *  3. the short address resolves from the fork through the SDK (resolveReceiveTag) and the
 *     app (resolvePayAddress); one whose part holds another key's bytes is refused
 *  4. a payment to it: a real USDC deposit into the post-quantum vault, then an x402 payment
 *     built by the SDK (buildGloamPayment) to the short payTo, a real post-quantum transfer
 *     proof, sent by the relay's own code (in parts through GloamProofStage when too large
 *     for one transaction); the payee opens the sealed note with the key behind the short
 *     address and finds its commitment in the vault
 *
 * Nothing is broadcast: anvil impersonates the accounts it needs, the relay key is a
 * throwaway made here, and the only reads off the fork are Base's gas price.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/fork-short-address.mts
 * FORK_URL picks the RPC the fork is made from (default Base's publicnode RPC).
 */
import "./browser-shim.mts";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { concatHex, createPublicClient, encodeFunctionData, formatEther, formatGwei, formatUnits, http, parseAbi, parseUnits, size, toHex, type Address, type Hex, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import * as sdk from "@gloamtrade/sdk";

const FORK = process.env.FORK_URL ?? "https://base-rpc.publicnode.com";
const PORT = 8791;
const URL_ = `http://127.0.0.1:${PORT}`;
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const POOL_MANAGER: Address = "0x498581fF718922c3f8e6A244956aF099B2652b2b";
const DEPOSITOR: Address = "0x00000000000000000000000000000000de90517e";
const WALLET: Address = "0x0000000000000000000000000000000000057a6e";
const ORACLE: Address = "0x420000000000000000000000000000000000000F";
const ETH_USD: Address = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70";

process.env.NEXT_PUBLIC_PQ_VAULTS = "1";
process.env.GLOAM_RPC_URL_8453 = URL_;
const relayKey = generatePrivateKey();
process.env.GLOAM_RELAYER_PRIVATE_KEY = relayKey;
process.env.SCREENING_CHAINALYSIS_ORACLE = "0";
// anvil suggests a 1 gwei tip, about 170 times Base's gas price: the relay's hourly cap is
// raised for this process so its own estimate of a send's cost fits (costs below use Base's price)
process.env.GLOAM_RELAY_HOURLY_SPEND_8453 = "1";
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;

const anvil = spawn(`${homedir()}/.foundry/bin/anvil`, ["--fork-url", FORK, "--port", String(PORT), "--silent"], { stdio: "ignore" });
process.on("exit", () => anvil.kill("SIGTERM"));
const client = createPublicClient({ transport: http(URL_, { timeout: 180_000 }) }) as PublicClient;
const raw = (method: string, params: unknown[] = []) => client.request({ method: method as never, params: params as never }) as Promise<unknown>;
for (let i = 0; ; i++) {
  try {
    if ((await client.getChainId()) !== 8453) throw new Error("not Base");
    break;
  } catch (e) {
    if (i > 90) throw e;
    await new Promise((r) => setTimeout(r, 1000));
  }
}
const forkBlock = await client.getBlockNumber();
const upstream = createPublicClient({ transport: http(FORK, { timeout: 30_000 }) });
const liveGasPrice = await upstream.getGasPrice();

const failures: string[] = [];
const check = (ok: boolean, what: string) => {
  if (!ok) failures.push(what);
  return ok ? "ok" : "FAILED";
};
async function tx(from: Address, to: Address, data: Hex) {
  const hash = (await raw("eth_sendTransaction", [{ from, to, data, gas: toHex(12_000_000n) }])) as Hex;
  await raw("evm_mine").catch(() => {});
  return client.waitForTransactionReceipt({ hash });
}

const rt = await import("../src/lib/receiveTag");
const sa = await import("../src/lib/shortAddress");
const relay = await import("../src/lib/relay/server");
const { getNetwork } = await import("../src/lib/networks");
const net = getNetwork("base-mainnet");
const VAULT = net.pool as Address;
const reader = { getCode: (a: { address: Address }) => client.getCode(a) };
sa.setShortAddressReader(reader);
const viaFork = { client: reader };

console.log(`Base fork at block ${forkBlock}; GloamProofStage ${sdk.PROOF_STAGE_ADDRESS}; post-quantum vault ${VAULT}`);
const stageCode = await client.getCode({ address: sdk.PROOF_STAGE_ADDRESS });
console.log(`GloamProofStage is deployed here: ${check(!!stageCode && stageCode.length > 4, "GloamProofStage on Base")} (${(stageCode!.length - 2) / 2} bytes)`);
console.log(`vault: ${check(net.proofSystem === "pq" && VAULT.toLowerCase() === sdk.PQ_VAULTS[8453]!.pool!.toLowerCase(), "Base on its post-quantum vault")}`);

// the price of a write in dollars: Chainlink's ETH/USD on Base, read on the fork
const [, answer] = (await client.readContract({
  address: ETH_USD,
  abi: parseAbi(["function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)"]),
  functionName: "latestRoundData",
})) as readonly [bigint, bigint, bigint, bigint, bigint];
const ethUsd = Number(answer) / 1e8;
const usd = (wei: bigint) => `$${((Number(wei) / 1e18) * ethUsd).toFixed(4)}`;
const oracleAbi = parseAbi(["function getL1Fee(bytes) view returns (uint256)"]);

// ---------------------------------------------------------------- 1. the relay writes an address's keys
await raw("anvil_setBalance", [privateKeyToAccount(relayKey).address, toHex(parseUnits("1", 18))]);
const payee = await sdk.generateReceiveKey();
const short = sdk.shortReceiveTag(payee.tag)!;
const keys = sdk.shortAddressKeyBytes(payee.tag)!;
const part = sdk.parseShortReceiveTag(short)!.part;
console.log(`\n1. the relay writes a gloamr2 address (${payee.tag.length} characters) as ${short} (${short.length})`);
await sdk.resolveReceiveTag(short, viaFork).then(
  () => check(false, "a short address resolves before it is written"),
  (e) => console.log(`  before: ${check(e instanceof sdk.ShortAddressError && e.code === "not_found", "not found before it is written")} (${(e as Error).message})`)
);
const wrote = await relay.relayShortAddress(net, { tag: payee.tag }, "fork|1");
await raw("evm_mine").catch(() => {});
const r1 = await client.waitForTransactionReceipt({ hash: wrote.hash! });
const rawTx = (await raw("eth_getRawTransactionByHash", [wrote.hash])) as Hex;
const l1Fee = (await client.readContract({ address: ORACLE, abi: oracleAbi, functionName: "getL1Fee", args: [rawTx] })) as bigint;
const l2AtLive = r1.gasUsed * liveGasPrice;
console.log(`  sent: ${check(r1.status === "success", "the write lands")}, to ${r1.to} ${check(r1.to?.toLowerCase() === sdk.PROOF_STAGE_ADDRESS.toLowerCase(), "the write goes to GloamProofStage")}`);
console.log(`  gas used: ${r1.gasUsed} (calldata ${size(rawTx)} bytes signed)`);
console.log(`  at Base's gas price now (${formatGwei(liveGasPrice)} gwei): L2 ${formatEther(l2AtLive)} ETH, L1 data fee ${formatEther(l1Fee)} ETH, total ${formatEther(l2AtLive + l1Fee)} ETH = ${usd(l2AtLive + l1Fee)} at ETH ${ethUsd.toFixed(0)}`);
console.log(`  at 0.05 gwei (a busy hour): ${usd(r1.gasUsed * 50_000_000n + l1Fee)}`);
const code = await client.getCode({ address: part });
console.log(`  part ${part}: ${check(code === concatHex(["0x00", keys]), "the part holds 0x00 then exactly the key bytes")} (${(code!.length - 2) / 2} bytes of code)`);
console.log(`  the relay's answer: ${check(wrote.part.toLowerCase() === part.toLowerCase() && wrote.short === short, "the relay answers the part and short form the SDK works out")}`);
const again = await relay.relayShortAddress(net, { tag: payee.tag }, "fork|1");
console.log(`  asked again: ${check(again.hash === null, "keys already written: nothing sent")}`);

// ---------------------------------------------------------------- 2. a wallet writes its own
const own = await sdk.generateReceiveKey();
const call = sdk.shortReceiveTagStageCall(own.tag);
console.log(`\n2. a wallet writes its own from the SDK's call (chain ${call.chainId})`);
await raw("anvil_impersonateAccount", [WALLET]);
await raw("anvil_setBalance", [WALLET, toHex(parseUnits("1", 18))]);
const r2 = await tx(WALLET, call.to, call.data);
console.log(`  sent: ${check(r2.status === "success", "a wallet's write lands")}, gas ${r2.gasUsed}`);
console.log(`  written: ${check(await sdk.shortReceiveTagWritten(call.short, { ...viaFork, tag: own.tag }), "shortReceiveTagWritten sees it")}`);

// ---------------------------------------------------------------- 3. resolving from the chain
console.log(`\n3. resolving from the fork`);
console.log(`  SDK: ${check((await sdk.resolveReceiveTag(short, viaFork)) === payee.tag, "the SDK resolves the full address")}`);
console.log(`  app: ${check((await rt.resolvePayAddress(short)) === payee.tag, "the app resolves the full address")}`);
console.log(`  own: ${check(sdk.isOwnReceiveTag(short, payee) && !sdk.isOwnReceiveTag(call.short, payee), "isOwnReceiveTag knows its own short form and no other")}`);
// another key's bytes at a part's address (anvil_setCode): the CREATE2 check refuses them
const victim = await sdk.generateReceiveKey();
const victimShort = sdk.shortReceiveTag(victim.tag)!;
await raw("anvil_setCode", [sdk.parseShortReceiveTag(victimShort)!.part, concatHex(["0x00", keys])]);
await sdk.resolveReceiveTag(victimShort, viaFork).then(
  () => check(false, "swapped content resolves"),
  (e) => console.log(`  swapped content: ${check(e instanceof sdk.ShortAddressError && e.code === "bad_keys", "another key's bytes at the address are refused")}`)
);
const ghost = sdk.shortReceiveTag((await sdk.generateReceiveKey()).tag)!;
await rt.resolvePayAddress(ghost).then(
  () => check(false, "a ghost resolves"),
  (e) => console.log(`  not written: ${check(/not on chain/.test((e as Error).message), "the app refuses one not written")}`)
);

// ---------------------------------------------------------------- 4. paying it
console.log(`\n4. a private payment to ${short}`);
const PUBLIC = new URL("../public/", import.meta.url);
const localFetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  return new Response(readFileSync(new URL(`.${url.pathname}`, PUBLIC)), { status: 200 });
}) as typeof fetch;
const { fetchPinned, pqFilesFor } = await import("../src/lib/pq/artifacts");
const { loadPqBackend } = await import("../src/lib/pq/backend");
async function pqProve(circuit: "shield" | "transfer"): Promise<sdk.Prover> {
  const f = pqFilesFor(circuit, "http://gloam.local/circuits");
  const [blob, wasm, prover] = await Promise.all([
    fetchPinned(f.blob.url, f.blob.sha256, localFetch),
    fetchPinned(f.wasm.url, f.wasm.sha256, localFetch),
    fetchPinned(f.prover.url, f.prover.sha256, localFetch),
  ]);
  return sdk.pqProver({ backend: await loadPqBackend(prover), circuit, load: async () => ({ blob, wasm }) });
}
const vaultAbi = parseAbi([
  "function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes proof) payable",
  "function nextIndex() view returns (uint256)",
  "function currentRoot() view returns (bytes32)",
  "function commitmentSeen(bytes32) view returns (bool)",
]);
const tokenAbi = parseAbi(["function approve(address,uint256)", "function transfer(address,uint256)"]);

// the tree's storage: nextIndex then currentRoot, then 20 filledSubtrees and 20 zeros (IncrementalMerkleTreePoseidon2)
const slot = (i: bigint) => client.getStorageAt({ address: VAULT, slot: toHex(i, { size: 32 }) }).then((v) => BigInt(v ?? 0));
const nextIndex = (await client.readContract({ address: VAULT, abi: vaultAbi, functionName: "nextIndex" })) as bigint;
const rootNow = BigInt((await client.readContract({ address: VAULT, abi: vaultAbi, functionName: "currentRoot" })) as Hex);
let TREE = -1n;
for (let i = 0n; i < 200n; i++) {
  if ((await slot(i)) === nextIndex && (await slot(i + 1n)) === rootNow) {
    TREE = i;
    break;
  }
}
if (TREE < 0n) throw new Error("the vault's tree was not found in its storage");
async function nextLeafPath() {
  const index = await slot(TREE);
  const elements: bigint[] = [];
  const indices: number[] = [];
  let at = index;
  for (let i = 0n; i < 20n; i++) {
    const odd = at % 2n === 1n;
    indices.push(odd ? 1 : 0);
    elements.push(await slot(odd ? TREE + 2n + i : TREE + 22n + i));
    at /= 2n;
  }
  return { index, elements, indices };
}

const amount = parseUnits("20", 6);
const t0 = Date.now();
const shieldProver = await pqProve("shield");
const funding = await sdk.makeBoundNotePoseidon(amount, USDC);
const { proofBytes: shieldProof } = await shieldProver({ commitment: funding.commitmentField.toString(), amount: amount.toString(), asset: BigInt(USDC).toString(), secret: funding.secretField.toString() });
console.log(`  shield proof: ${size(shieldProof)} bytes in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
const at = await nextLeafPath();
await raw("anvil_impersonateAccount", [POOL_MANAGER]);
await raw("anvil_impersonateAccount", [DEPOSITOR]);
await raw("anvil_setBalance", [POOL_MANAGER, toHex(parseUnits("1", 18))]);
await raw("anvil_setBalance", [DEPOSITOR, toHex(parseUnits("1", 18))]);
await tx(POOL_MANAGER, USDC, encodeFunctionData({ abi: tokenAbi, functionName: "transfer", args: [DEPOSITOR, amount] }));
await tx(DEPOSITOR, USDC, encodeFunctionData({ abi: tokenAbi, functionName: "approve", args: [VAULT, amount] }));
const dep = await tx(DEPOSITOR, VAULT, encodeFunctionData({ abi: vaultAbi, functionName: "shieldBound", args: [USDC, amount, funding.commitment, shieldProof] }));
console.log(`  deposit of 20 USDC: ${check(dep.status === "success", "the deposit lands in the post-quantum vault")}, gas ${dep.gasUsed}`);
const root = BigInt((await client.readContract({ address: VAULT, abi: vaultAbi, functionName: "currentRoot" })) as Hex);
const path: sdk.PoseidonMerklePath = { leafIndex: Number(at.index), leaf: funding.commitmentField, pathElements: at.elements, pathIndices: at.indices, root };

const req = sdk.buildGloamPaymentRequirements({ amountWei: parseUnits("7", 6), asset: USDC, assetSymbol: "USDC", payTo: short, resource: "https://api.example/answer", network: 8453, poolAddress: VAULT });
const transferProver = await pqProve("transfer");
let proved = 0;
const counting: sdk.Prover = async (input) => {
  proved++;
  return transferProver(input);
};
// one not written is refused before anything is proved
const ghostReq = { ...req, payTo: ghost };
await sdk
  .buildGloamPayment({ requirements: ghostReq, resolve: viaFork, senderSecretHex: funding.secret, senderNoteAmountWei: amount, path, prove: counting })
  .then(
    () => check(false, "paying a ghost"),
    (e) => console.log(`  to a short address not written: ${check(e instanceof sdk.ShortAddressError && e.code === "not_found" && proved === 0, "refused before anything is proved")}`)
  );
const t1 = Date.now();
const payment = await sdk.buildGloamPayment({ requirements: req, resolve: viaFork, senderSecretHex: funding.secret, senderNoteAmountWei: amount, path, prove: counting });
const [proof, pRoot, nullifier, commitments] = payment.intent.exec!.args as readonly [Hex, Hex, Hex, readonly [Hex, Hex]];
console.log(`  transfer proof: ${size(proof)} bytes in ${((Date.now() - t1) / 1000).toFixed(1)} s (proved ${proved} time)`);
const sent = await relay.relayTransfer(net, { proof, root: pRoot, nullifier, commitments: [...commitments] });
await raw("evm_mine").catch(() => {});
const r4 = await client.waitForTransactionReceipt({ hash: sent });
console.log(`  sent by the relay: ${check(r4.status === "success", "the payment lands")}, to ${r4.to === null ? "?" : r4.to.toLowerCase() === sdk.PROOF_STAGE_ADDRESS.toLowerCase() ? "GloamProofStage forward() (sent in parts)" : r4.to}, gas ${r4.gasUsed}`);
const opened = sdk.decodeNotePackage(await sdk.openSealedTicket(payment.payload.payload.paymentNote, payee));
console.log(`  the payee opens it: ${check(opened.amountWei === "7000000" && opened.commitment === payment.paymentNote.commitment, "the payee opens the note with the key behind the short address")} (${formatUnits(BigInt(opened.amountWei), 6)} USDC)`);
const seen = (await client.readContract({ address: VAULT, abi: vaultAbi, functionName: "commitmentSeen", args: [opened.commitment as Hex] })) as boolean;
console.log(`  in the vault: ${check(seen, "the payment's commitment is in the vault")}`);
const binding = await sdk.checkGloamPaymentBinding({ requirements: req, payload: payment.payload, note: payment.paymentNote });
console.log(`  binding: ${check(binding === null, "the x402 binding holds for the short payTo")}${binding ? ` (${binding})` : ""}`);

console.log(failures.length ? `\nFAILED:\n - ${failures.join("\n - ")}` : "\nall checks passed");
anvil.kill("SIGTERM");
process.exit(failures.length ? 1 : 0);
