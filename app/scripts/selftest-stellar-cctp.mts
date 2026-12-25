/**
 * Self-test: USDC between Stellar and other networks (lib/stellarPrivate/cctp*), with the
 * networks and Circle faked. No request leaves the process.
 *
 *  - Circle's contracts: the bytes pinned beside each address are that address.
 *  - out: the exit's address is the one the live factory gave (testnet, 23 December 2026); every
 *    term changes it; the rules on its terms; the numbers; an account with only its keys finds it.
 *  - in: the burn a wallet signs, on EVM and on Solana, to the last byte: any other forwarder,
 *    wallet, amount, fee or network is refused before the wallet is asked. Circle's own signed
 *    message from the live run, and the one Solana mainnet wrote when it simulated the burn
 *    (nothing sent), pass; each changed field is refused.
 *  - the relay's side: a cash out goes only to the exit its terms make, and not while Circle
 *    couldn't send it on; the terms are kept first; the exit is sent once however often it is
 *    asked; a bring-in is delivered once and counted once; nothing is counted that wasn't sent.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-stellar-cctp.mts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { Address, Asset, Keypair, Networks, StrKey, scValToNative, xdr } from "@stellar/stellar-sdk/base";
import { PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction, ComputeBudgetProgram } from "@solana/web3.js";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};
const env = process.env as Record<string, string | undefined>;
for (const k of Object.keys(env)) if (/STELLAR|UPSTASH/.test(k)) delete env[k];
env.GLOAM_PARTNERS_STORE = "memory";
env.GLOAM_RATE_LIMIT_KEY = randomBytes(32).toString("hex");
globalThis.fetch = async (u) => { throw new Error("a request left the process: " + String(u)); };

const shared = await import("../src/lib/cctp");
const c = await import("../src/lib/stellarPrivate/cctp");
const out = await import("../src/lib/stellarPrivate/cctpOut");
const balance = await import("../src/lib/stellarPrivate/tokenBalance");
const cin = await import("../src/lib/stellarPrivate/cctpIn");
const solana = await import("../src/lib/starknetPrivacy/cctpSolanaServer");
const server = await import("../src/lib/stellarPrivate/cctpServer");
const relay = await import("../src/lib/stellarPrivate/relayServer");
const { MAIN_VAULT, TEST_VAULT, VAULTS } = await import("../src/lib/stellarPrivate/deployment");
const { STELLAR_NETS } = await import("../src/lib/stellarNet");
const { cashOutFee } = await import("../src/lib/stellarPrivate/flow");
type VaultOp = import("../src/lib/stellarPrivate/ops").VaultOp;

let pass = 0;
const step = async (name: string, f: () => unknown) => { await f(); pass++; console.log("ok", name); };
const hex = (b: Uint8Array) => "0x" + Buffer.from(b).toString("hex");
const G = () => Keypair.random().publicKey();
const word = () => hex(randomBytes(32));
const test = c.stellarCctp("testnet"), main = c.stellarCctp("mainnet");

await step("the bytes pinned beside each of Circle's contracts are that contract", () => {
  for (const n of [test, main]) {
    assert.equal(hex(StrKey.decodeContract(n.messenger)), n.messengerBytes);
    assert.equal(hex(StrKey.decodeContract(n.forwarder)), n.forwarderBytes);
    assert.equal(n.usdc, new Asset("USDC", STELLAR_NETS[n.network].usdcIssuer).contractId(STELLAR_NETS[n.network].passphrase));
  }
  assert.ok(StrKey.isValidContract(test.exitFactory!));
  assert.ok(!main.chains.some(x => test.chains.includes(x)), "no testnet in the mainnet list");
});

await step("mainnet has both its vault and its exit factory, or neither (scripts/pin-stellar-vault.mts puts them in)", () => {
  assert.equal(MAIN_VAULT === null, main.exitFactory === null);
  if (!MAIN_VAULT) return;
  const v = MAIN_VAULT;
  assert.equal(v.network, "mainnet");
  assert.deepEqual(v.assets, { USDC: main.usdc }, "USDC only, and it is Circle's");
  const contracts = [v.contract, v.verifiers.shield, v.verifiers.transfer, v.verifiers.unshield, v.combine, v.payroll!, main.exitFactory!];
  assert.ok(contracts.every((x) => StrKey.isValidContract(x)));
  assert.equal(new Set(contracts).size, contracts.length);
  assert.ok(!VAULTS.some((t) => contracts.includes(t.contract)), "no testnet vault");
  assert.ok(Number.isSafeInteger(v.ledger) && v.ledger > 60_000_000, "a mainnet ledger");
  assert.match(v.tx, /^[0-9a-f]{64}$/);
});

// ------------------------------------------------------------------ out

/** The exit of the live run: gloam-stellar experiments/exit/testnet/2026-12-23T18-55-41-242Z. */
const LIVE = {
  terms: { domain: 26, recipient: "0x000000000000000000000000283393c29ce2ab8d42d4269990ea7bd12807be41", maxFee: 2_077_500n, hook: "0x636374702d666f72776172640000000000000000000000000000000000000000", salt: "0xe279aaa427592dc40e51db2c58186ac3c0c4b4de55e913d517d3b3e52d1ba71b" },
  exit: "CDCLKNSSTHR5JWRGJIW3SOYGUMXC5EUYTZNDIMWK5XBVQXSNSAA4F7UB",
};
const FACTORY = test.exitFactory!;
const at = (t: typeof LIVE.terms) => out.exitAddress(FACTORY, Networks.TESTNET, t);

await step("the exit's address is the one the factory gave on testnet, and every term is in it", () => {
  assert.equal(at(LIVE.terms), LIVE.exit);
  const { terms } = LIVE;
  const others = [{ ...terms, domain: 6 }, { ...terms, recipient: terms.recipient.replace(/41$/, "42") }, { ...terms, maxFee: terms.maxFee + 1n }, { ...terms, hook: terms.hook.replace(/00$/, "01") }, { ...terms, salt: word() }];
  assert.equal(new Set([LIVE.exit, ...others.map(at), out.exitAddress(FACTORY, Networks.PUBLIC, terms), out.exitAddress(test.messenger, Networks.TESTNET, terms)]).size, 8);
});

const me = hex(randomBytes(20)), padded = "0x" + "0".repeat(24) + me.slice(2);
const HOOK = out.exitHook();
const terms = (over: Partial<typeof LIVE.terms> = {}) => ({ domain: 6, recipient: padded, maxFee: 1_000_000n, hook: HOOK, salt: word(), ...over });

await step("an exit's terms are a listed network, a recipient that can be paid, Circle's hook and a fee in range", () => {
  assert.equal(HOOK, LIVE.terms.hook);
  const ok = out.checkExit(terms(), test);
  assert.ok(ok.ok && ok.dest.chainId === 84532 && ok.setupOwner === null);
  const base = main.chains.find(x => x.domain === 6)!;
  for (const bad of [{ domain: 27 }, { domain: 5 }, { domain: 999 }, { recipient: "0x" + "0".repeat(64) }, { recipient: "0x01" + padded.slice(4) }, { hook: "0x" + "00".repeat(32) }, { hook: HOOK + "00" },
    { recipient: "0x" + "0".repeat(24) + shared.evmMessenger(test.chains[0]!).slice(2).toLowerCase() }, { maxFee: 0n }, { maxFee: 5_000n }, { maxFee: 1_000_001n }, { maxFee: c.MAX_EXIT_FEE + c.FEE_STEP }])
    assert.ok(!out.checkExit(terms(bad), test).ok, JSON.stringify(bad, (_, v) => typeof v === "bigint" ? String(v) : v));
  assert.ok(!out.checkExit(terms({ recipient: "0x" + "0".repeat(24) + base.usdc.slice(-40).toLowerCase() }), main).ok, "USDC's own contract");
  const owner = new Uint8Array(randomBytes(32));
  const sol = out.checkExit(terms({ domain: 5, recipient: word(), hook: out.exitHook(owner) }), main);
  assert.ok(sol.ok && sol.setupOwner === hex(owner));
  assert.ok(!out.checkExit(terms({ hook: out.exitHook(owner) }), main).ok, "opening a USDC account is only for Solana");
});

await step("terms read back exactly off the wire, and malformed ones don't", () => {
  const t = terms(), w = out.encodeExit(t);
  assert.deepEqual(out.parseExit(JSON.parse(JSON.stringify(w))), t);
  for (const bad of [null, [], "x", { ...w, domain: "6" }, { ...w, domain: 1.5 }, { ...w, recipient: me }, { ...w, recipient: w.recipient.toUpperCase() }, { ...w, maxFee: 5 }, { ...w, maxFee: "-1" }, { ...w, maxFee: "0" }, { ...w, hook: "0x" }, { ...w, hook: "0x0" }, { ...w, salt: "0x00" }])
    assert.equal(out.parseExit(bad), null);
});

await step("the numbers of a cash out come out whole, and Circle's fee is all of its price", () => {
  const fee = { low: 52_557n, med: 52_802n, high: 53_036n };
  assert.equal(c.exitMaxFee(fee), 590_000n, "a tenth more, rounded up to a step");
  // It stands from Circle's middle estimate up to three times the price now.
  for (const [most, now, ok] of [[590_000n, fee, true], [530_000n, fee, true], [520_000n, fee, false], [595_000n, fee, false], [1_770_000n, fee, true], [1_780_000n, fee, false],
    [590_000n, { low: 1n, med: 59_000n, high: 70_000n }, true], [590_000n, { low: 1n, med: 59_001n, high: 70_000n }, false], [0n, { low: 0n, med: 0n, high: 0n }, false]] as const)
    assert.equal(c.maxFeeStands(most, now), ok, `${most} at ${now.med}`);
  for (const bps of [0, 25, 50, 100]) for (let i = 0; i < 400; i++) {
    const value = 6_000_000n + BigInt("0x" + randomBytes(5).toString("hex"));
    const n = c.outCosts(value, bps, fee)!;
    assert.ok(n.gross <= value && value - n.gross <= 20n);
    assert.equal(n.vaultFee, cashOutFee(n.gross, bps));
    assert.equal(n.net, n.gross - n.vaultFee);
    assert.equal(n.net % 10n, 0n);
    assert.equal(n.arrives, n.net - 590_000n);
    assert.equal(out.exitGets(n.gross, bps, n.maxFee), n.net);
  }
  assert.equal(c.outCosts(590_000n, 0, fee), null);
  assert.equal(c.outCosts(0n, 0, fee), null);
  assert.equal(out.exitGets(10_000_001n, 0, 10_000n), null, "a 7th decimal would stay behind");
  assert.equal(c.exitMaxFee({ low: 1n, med: 1n, high: 9_090_910n }), null, "over 10 USDC");
});

await step("an account with only its keys finds its exit again, and another account's keys don't", async () => {
  const key = randomBytes(32), nullifier = BigInt(word()) >> 8n;
  const salt = out.exitSalt(key, nullifier);
  assert.equal(out.exitSalt(key, nullifier), salt);
  assert.notEqual(out.exitSalt(key, nullifier + 1n), salt);
  assert.notEqual(out.exitSalt(randomBytes(32), nullifier), salt);
  const t = terms({ salt, maxFee: 870_000n }), address = at(t);
  const look = { factory: FACTORY, passphrase: Networks.TESTNET, address, salt, to: test.chains.map(x => ({ domain: x.domain, recipient: padded, hook: HOOK })), most: 1_000_000n };
  assert.deepEqual(await out.findExit(look), t);
  assert.equal(await out.findExit({ ...look, salt: out.exitSalt(randomBytes(32), nullifier) }), null);
});

await step("what an exit holds is read from USDC's own entry", () => {
  const key = balance.balanceKey(test.usdc, LIVE.exit);
  assert.equal(key.type, "contractData");
  const entry = (sym: string, amount: bigint) => ({ type: "contractData", value: { key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(sym), Address.fromString(LIVE.exit).toScVal()]), val: xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("amount"), val: xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: 0n, lo: amount })) })]) } }) as unknown as xdr.LedgerEntryData;
  assert.deepEqual(balance.readBalance(entry("Balance", 7n)), { holder: LIVE.exit, amount: 7n });
  assert.equal(balance.readBalance(entry("Allowance", 7n)), null);
  assert.equal(balance.readBalance({ type: "account" } as unknown as xdr.LedgerEntryData), null);
});

// ------------------------------------------------------------------ in

/** Circle's signed message for the live run's burn on Arc testnet, 0x6c1992b6…0ebca. */
const SIGNED = {
  tx: "0x6c1992b6955c5bd91b5e1dfd6e597cf4600a245e634310f134d70f260ae0ebca", to: "GB7LDYOHH6IHQWMKAISLRBH7QIFE6ROJBMVYZH2IJWT75FNFWSI5GZXU",
  message: "0x000000010000001a0000001bb7a6be3770ea7109b33514c5c872e79d7e9e239d0905e42c6ff4ae6fd54a9ae30000000000000000000000008fe6b999dc680ccfdd5bf7eb0974218be2542daada6f9ee0786c812344d82817ef19b648b4af120f8bd10bf658e6b99eacff24b83de86ac50b47eaf2840fe23e48179551660fd1072fba6f445d4a6bd7af4ab93e000007d0000007d00000000100000000000000000000000036000000000000000000000000000000000000003de86ac50b47eaf2840fe23e48179551660fd1072fba6f445d4a6bd7af4ab93e00000000000000000000000000000000000000000000000000000000001e8481000000000000000000000000283393c29ce2ab8d42d4269990ea7bd12807be4100000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000384742374c44594f484836494851574d4b4149534c524248375149464536524f4a424d56595a4832494a57543735464e4657534935475a5855",
  attestation: "0xc2d07dce7872bdbded214eed5ce2ae3d3893ceace397e55c77dbbeb2804a020f36f6adcb16c0e1ffbcfd26b7ddb08228d5e2272ca4e1b1e75b32b4d900ad451f1bdf4a4216226e7ef1edc48993e11a356ad6fca6e25dac77fd11d1d05f978dd23f30fd80e79b84b9f247d031b307ae51758825808e15352c6d0498d2a0cade8c241b",
};
/** What Circle's program wrote when Solana mainnet simulated a 10 USDC burn as cctpSolanaServer builds it, from a holder (23 December 2026, nothing signed or sent). */
const FROM_SOLANA = "0x00000001000000050000001b0000000000000000000000000000000000000000000000000000000000000000a65fc81d0fefa8860cb3b83f089b0224be8a6687b7ae49f594c0b9b4d7e9389309a3773ffd1ff361f8315d629adf17d3e4730fd00a6900715431ed4b142aded272bd20ff2f8281801bb05b7c29179026933256fabafeb13e94efd8ddbcfcf291000003e80000000000000001c6fa7af3bedbad3a3d65f36aabc97431b1bbe4c2d2f6e0e47ca60203452f5d6172bd20ff2f8281801bb05b7c29179026933256fabafeb13e94efd8ddbcfcf29100000000000000000000000000000000000000000000000000000000009896807e8c088760bfde1dddcf32c17f209b8242ee52aaf131facd88d0ea2c6d0b06f200000000000000000000000000000000000000000000000000000000000004b00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000384742374c44594f484836494851574d4b4149534c524248375149464536524f4a424d56595a4832494a57543735464e4657534935475a5855";

await step("the hook names one Stellar wallet, exactly as Circle's forwarder reads it", () => {
  const g = G(), h = cin.stellarHook(g);
  assert.equal(h.length, 88);
  assert.equal(cin.readStellarHook(h), g);
  for (const i of [0, 23, 24, 27, 28, 31, 32, 60, 87]) { const bad = h.slice(); bad[i]! ^= 1; assert.notEqual(cin.readStellarHook(bad), g); }
  assert.equal(cin.readStellarHook(h.slice(0, 87)), null);
  assert.equal(cin.readStellarHook(Uint8Array.from([...h, 0])), null);
  for (const no of [LIVE.exit, "", "GABC", me]) assert.throws(() => cin.stellarHook(no));
});

const bring = (over: Partial<import("../src/lib/stellarPrivate/cctpIn").BringIn> = {}) => ({ cctp: test, source: test.chains[0]!, to: SIGNED.to, amount: 5_000_000n, bps: 1.3, ...over });
const MINE = /isn’t the one Gloam made/;

await step("the burn an EVM wallet signs names the forwarder twice and the wallet once, and any other is refused", async () => {
  const { decodeFunctionData, encodeFunctionData, parseAbi } = await import("viem");
  const abi = parseAbi(shared.EVM_CCTP_ABI);
  for (const cctp of [test, main]) for (const source of cctp.chains.filter(x => x.kind === "evm")) {
    const b = bring({ cctp, source }), call = cin.evmBurn(b);
    const { functionName, args } = decodeFunctionData({ abi, data: call.data }) as { functionName: string; args: readonly unknown[] };
    assert.equal(functionName, "depositForBurnWithHook");
    const forwarder = hex(StrKey.decodeContract(cctp.forwarder));
    assert.deepEqual(args.slice(0, 5), [5_000_000n, 27, forwarder, args[3], forwarder]);
    assert.equal(String(args[3]).toLowerCase(), "0x" + source.usdc.slice(-40).toLowerCase());
    assert.equal(cin.readStellarHook(shared.hexToBytes(String(args[7]))), SIGNED.to);
    assert.equal(call.chainId, source.chainId);
    const swap = (i: number, v: unknown) => ({ ...call, data: encodeFunctionData({ abi, functionName: "depositForBurnWithHook", args: args.map((x, j) => j === i ? v : x) as never }) });
    for (const bad of [swap(0, 5_000_001n), swap(1, 26), swap(2, word()), swap(3, me), swap(4, "0x" + "0".repeat(64)), swap(4, word()), swap(5, 100_000n), swap(6, 1), swap(7, hex(cin.stellarHook(G()))), swap(7, "0x"),
      { ...call, to: me }, { ...call, value: "1" }, { ...call, chainId: 1337 }, { ...call, data: (call.data + "00") as `0x${string}` }])
      assert.throws(() => cin.checkEvmBurn(bad, b), MINE);
  }
  assert.throws(() => cin.evmBurn(bring({ amount: 999_999n })), /at least 1 USDC/);
  assert.throws(() => cin.evmBurn(bring({ source: main.chains[0]! })), /doesn’t bring money in/);
  assert.throws(() => cin.evmBurn(bring({ to: LIVE.exit })), /isn’t a Stellar wallet/);
  const lying = { ...test, forwarderBytes: word() };
  assert.throws(() => cin.evmBurn(bring({ cctp: lying })), MINE, "a wrong pin is caught against the address itself");
});

await step("the burn a Solana wallet signs is read from the transaction's own bytes", async () => {
  const source = main.chains.find(x => x.kind === "svm")!, owner = new PublicKey(randomBytes(32)), event = Keypair.random();
  const b = bring({ cctp: main, source, amount: 10_000_000n, bps: 1 });
  type Ix = InstanceType<typeof TransactionInstruction>;
  const build = (edit: (ix: Ix) => Ix[] = ix => [ix], payer = owner, terms = cin.bringInTerms(b)) => {
    const i = solana.solanaBurnInstruction(owner, new PublicKey(StrKey.decodeEd25519PublicKey(event.publicKey())), { amount: terms.amount, bps: 1, to: terms });
    const ix = new TransactionInstruction({ programId: new PublicKey(i.programId), keys: i.keys.map(k => ({ ...k, pubkey: new PublicKey(k.pubkey) })), data: Buffer.from(i.data, "hex") });
    return new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: new PublicKey(randomBytes(32)).toBase58(), instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1 }), ...edit(ix)] }).compileToV0Message()).serialize();
  };
  await cin.checkSolanaBurn(build(), owner.toBase58(), b);
  const data = (at: number) => (ix: Ix) => { const d = Buffer.from(ix.data); d[at]! ^= 1; ix.data = d; return [ix]; };
  // The discriminator, amount, domain, recipient, caller, fee, finality, hook length and the wallet's own letters.
  for (const i of [0, 8, 16, 20, 51, 52, 83, 89, 92, 96, 100, 131, 140, 187]) await assert.rejects(cin.checkSolanaBurn(build(data(i)), owner.toBase58(), b), MINE, "byte " + i);
  const other = new PublicKey(randomBytes(32));
  for (const bad of [
    build(ix => [ix, ix]), build(() => []), build(ix => { ix.programId = other; return [ix]; }), build(ix => { ix.keys[10]!.pubkey = other; return [ix]; }), build(ix => { ix.keys[0]!.pubkey = other; return [ix]; }),
    build(ix => [ix, new TransactionInstruction({ programId: new PublicKey("11111111111111111111111111111111"), keys: [], data: Buffer.alloc(12) })]), build(undefined, other),
  ]) await assert.rejects(cin.checkSolanaBurn(bad, owner.toBase58(), b), MINE);
  await assert.rejects(cin.checkSolanaBurn(build(), owner.toBase58(), { ...b, to: G() }), MINE);
  await assert.rejects(cin.checkSolanaBurn(build(), owner.toBase58(), { ...b, amount: 10_000_001n }), MINE);
});

await step("Circle's own messages pass, and a change to any field that matters doesn't", () => {
  const m = shared.decodeBurnMessage(SIGNED.message)!;
  const got = cin.checkReceive(m, test);
  assert.ok(got.ok);
  assert.deepEqual([got.to, got.amount, got.source.domain, got.expiration], [SIGNED.to, 20_000_010n, 26, 0n]);
  const sol = cin.checkReceive(shared.decodeBurnMessage(FROM_SOLANA)!, main);
  assert.ok(sol.ok && sol.to === SIGNED.to && sol.source.kind === "svm" && sol.amount === 100_000_000n);
  const body = (o: object) => ({ ...m, body: { ...m.body, ...o } });
  for (const bad of [{ ...m, version: 0 }, body({ version: 0 }), { ...m, destinationDomain: 26 }, { ...m, recipient: word() }, { ...m, sourceDomain: 6 }, { ...m, sourceDomain: 5 }, { ...m, sender: word() }, { ...m, destinationCaller: "0x" + "0".repeat(64) },
    { ...m, destinationCaller: word() }, body({ burnToken: word() }), body({ mintRecipient: word() }), body({ hookData: "0x" }), body({ hookData: LIVE.terms.hook }), body({ hookData: hex(cin.stellarHook(G())).slice(0, -2) }), body({ amount: 999_999n })])
    assert.ok(!cin.checkReceive(bad, test).ok);
  assert.ok(!cin.checkReceive(m, main).ok, "a testnet burn on mainnet");
});

// ------------------------------------------------------------------ the relay's side

const vault = TEST_VAULT, relayKey = Keypair.random();
const BPS = 50;
const high = 53_036n;
const no = (code: string) => ({ status: 429, code, message: "" });
type Chain = import("../src/lib/stellarPrivate/relayServer").RelayChain & import("../src/lib/stellarPrivate/relayServer").RelayNode;
type World = { balance: bigint; paused: boolean; least: bigint; most: bigint; remote: boolean; factory: string | null; land: "success" | "failed" | "unknown"; refuse: number | null; lost: boolean; quote: bigint; ledger: number; allowed: boolean; count: string | null };

/** One exit's world: USDC there, Circle's contract and the relay's own sends. */
function rig(t = terms({ maxFee: c.exitMaxFee({ low: 0n, med: 0n, high })! }), over: Partial<World> = {}) {
  const exit = at(t);
  const w: World = { balance: 0n, paused: false, least: 0n, most: 10n ** 14n, remote: true, factory: null, land: "success", refuse: null, lost: false, quote: 52_802n, ledger: 100, allowed: true, count: null, ...over };
  const sent: { contract: string; method: string; most?: bigint; args: unknown[] }[] = [];
  const screened: string[] = [];
  const counts = { move: 0, cctp: 0, back: 0 };
  let n = 0;
  const hash = () => (++n).toString(16).padStart(64, "0");
  const chain: Chain = {
    balance: async () => 1_000_000_000n,
    state: async () => ({ knownRoot: true, spent: false, seen: false, canReceive: true, needsMemo: false }),
    open: async () => {},
    ledger: async () => w.ledger,
    wait: async () => w.land,
    send: async (_, call) => { sent.push({ contract: vault.contract, method: call.method, args: [] }); return { hash: hash(), fee: 100n }; },
    invoke: async (_, call) => {
      if (w.refuse !== null) throw new relay.NotSent("would not run", w.refuse);
      sent.push({ contract: call.contract, method: call.method, most: call.most, args: call.args.map(a => scValToNative(a)) });
      if (w.lost) throw new Error("socket hang up");
      if (call.method === "send" && w.land === "success") w.balance %= 10n;
      return { hash: hash(), fee: 100n };
    },
    read: async (contract, method, args) => {
      if (contract === FACTORY && method === "address") return w.factory ?? exit;
      if (contract === vault.contract && method === "fee") return { bps: BPS };
      if (contract === test.usdc && method === "balance") { assert.equal(scValToNative(args[0]!), exit); return w.balance; }
      assert.equal(contract, test.messenger);
      if (method === "get_remote_token_messenger") { if (!w.remote) throw new Error("#7106"); return Buffer.alloc(32); }
      return ({ paused: w.paused, get_min_fee_amount: w.least, get_max_burn_amount_per_message: w.most } as Record<string, unknown>)[method];
    },
  };
  const iris: { status: number; json: unknown } = { status: 200, json: null };
  const asked: string[] = [];
  const fetcher = (async (u: string | URL | Request, init?: RequestInit) => {
    asked.push((init?.method ?? "GET") + " " + String(u));
    if (String(u).includes("/fees/")) return Response.json([{ finalityThreshold: 2000, minimumFee: 0, forwardFee: { low: 52_557, med: Number(w.quote), high: Math.max(Number(high), Number(w.quote)) } }]);
    return Response.json(iris.json, { status: iris.status });
  }) as typeof fetch;
  const deps = {
    vault, cctp: test, main: relayKey, channels: relay.relayChannels(Keypair.random(), { STELLAR_RELAY_CHANNELS: "2" }), chain, fetcher, waitMs: 3_000,
    screens: {
      evm: async (a: string) => { screened.push(a); return w.allowed; }, solana: async () => w.allowed, stellar: async (a: string) => { screened.push(a); return w.allowed; },
      solanaAccount: async () => "unavailable" as const,
    },
  };
  const count = async () => { if (w.count) return no(w.count); counts.cctp++; return null; };
  const uncount = async () => { counts.back++; };
  const op = (amount: bigint, to = exit): VaultOp => ({ kind: "unshield", proof: new Uint8Array(randomBytes(1000)), root: BigInt(word()) >> 8n, nullifiers: [BigInt(word()) >> 8n], asset: test.usdc, to, amount });
  return {
    w, t, exit, sent, screened, counts, iris, asked, deps, op,
    cashOut: (o: VaultOp, x = t) => server.cashOutAcross({ ...deps, op: o, terms: x, verify: async () => true, count: async () => { if (w.count) return no(w.count); counts.move++; return null; } }),
    send: (x = t) => server.sendExit({ ...deps, terms: x, count, uncount }),
    receive: (domain = 26, tx = SIGNED.tx) => server.receiveIn({ ...deps, domain, tx, count, uncount }),
  };
}
const FEE = { low: 0n, med: 0n, high };
const AMOUNT = c.outCosts(50_000_000n, BPS, FEE)!;
const codeOf = (r: { ok: boolean; code?: string }) => { assert.ok(!r.ok); return r.code; };

await step("a cash out goes to the exit its terms make, and the terms are kept before it goes", async () => {
  const r = rig();
  const o = await r.cashOut(r.op(AMOUNT.gross));
  assert.ok(o.ok, JSON.stringify(o));
  assert.equal(r.sent.at(-1)!.method, "unshield");
  assert.deepEqual(r.screened, [me]);
  assert.equal(r.counts.move, 1);
  assert.deepEqual(await server.keptExit("testnet", r.exit), { terms: r.t, burn: null });
  assert.equal(await server.keptExit("mainnet", r.exit), null);
  await o.finish();
});

await step("nothing is sent to any other address, for other terms, or while Circle couldn't send it on", async () => {
  const tries: [string, (r: ReturnType<typeof rig>) => Promise<{ ok: boolean; code?: string }>, Partial<World>?][] = [
    ["not_relayable", r => r.cashOut(r.op(AMOUNT.gross, at(terms())))],
    ["not_relayable", r => r.cashOut(r.op(AMOUNT.gross, G()))],
    ["not_relayable", r => r.cashOut(r.op(AMOUNT.gross), { ...r.t, salt: word() })],
    ["not_relayable", r => r.cashOut({ ...r.op(AMOUNT.gross), asset: vault.assets.XLM } as VaultOp)],
    ["not_relayable", r => r.cashOut({ kind: "transfer", proof: new Uint8Array(9), root: 1n, nullifiers: [1n], payment: 1n, change: 2n, memo: new Uint8Array(9) })],
    ["too_small", r => r.cashOut(r.op(AMOUNT.gross + 1n))],
    ["too_small", r => r.cashOut(r.op(590_000n))],
    ["screened", r => r.cashOut(r.op(AMOUNT.gross)), { allowed: false }],
    ["cctp_off", r => r.cashOut(r.op(AMOUNT.gross)), { factory: LIVE.exit }],
    ["fee_changed", r => r.cashOut(r.op(AMOUNT.gross)), { quote: 59_001n }],
    ["circle_closed", r => r.cashOut(r.op(AMOUNT.gross)), { paused: true }],
    ["circle_closed", r => r.cashOut(r.op(AMOUNT.gross)), { remote: false }],
    ["circle_closed", r => r.cashOut(r.op(AMOUNT.gross)), { least: 590_001n }],
    ["circle_closed", r => r.cashOut(r.op(AMOUNT.gross)), { most: 10n }],
    ["rate_limited", r => r.cashOut(r.op(AMOUNT.gross)), { count: "rate_limited" }],
  ];
  for (const [want, go, over] of tries) {
    const r = rig(undefined, over);
    assert.equal(codeOf(await go(r)), want);
    assert.equal(r.sent.length, 0, want);
  }
  const off = rig();
  assert.equal(codeOf(await server.sendExit({ ...off.deps, cctp: { ...test, exitFactory: null }, terms: off.t, count: async () => null, uncount: async () => {} })), "cctp_off");
});

await step("an exit is sent once however often it is asked, and after that the answer is the same burn", async () => {
  const r = rig();
  const o = await r.cashOut(r.op(AMOUNT.gross));
  assert.ok(o.ok); await o.finish();
  assert.equal(codeOf(await r.send()), "nothing_there", "before the cash out is in a ledger");
  r.w.balance = AMOUNT.net;
  const all = await Promise.all([r.send(), r.send(), r.send()]);
  const sends = r.sent.filter(x => x.method === "send");
  assert.equal(sends.length, 1);
  assert.equal(sends[0]!.contract, FACTORY);
  assert.equal(sends[0]!.most, STELLAR_NETS.testnet.maxFee.move);
  assert.deepEqual([sends[0]!.args[0], hex(sends[0]!.args[1] as Uint8Array), sends[0]!.args[2]], [6, padded, 590_000n]);
  assert.ok(all.every(x => x.ok && x.burn === (all[0] as { burn: string }).burn));
  assert.deepEqual(await r.send(), all[0]);
  assert.equal(r.counts.cctp, 0, "it was counted as the cash out it is");
  r.w.balance = 20_000_000n; // someone pays the exit again: it can only go the same way, and is counted
  assert.ok((await r.send()).ok);
  assert.equal(r.counts.cctp, 1);
});

await step("a send that fails, or whose answer is lost, is tried again and never called sent", async () => {
  const r = rig();
  const o = await r.cashOut(r.op(AMOUNT.gross));
  assert.ok(o.ok); await o.finish();
  r.w.balance = AMOUNT.net;
  r.w.refuse = 1000;
  assert.equal(codeOf(await r.send()), "circle_closed", "Circle is paused: it waits");
  r.w.refuse = null; r.w.land = "failed";
  assert.equal(codeOf(await r.send()), "relay_failed");
  assert.equal((await server.keptExit("testnet", r.exit))!.burn, null, "a burn that failed isn't one");
  r.w.land = "success";
  assert.ok((await r.send()).ok);
  const q = rig(undefined, { balance: 50_000_000n, lost: true });
  assert.equal(codeOf(await q.send()), "maybe_sent");
  q.deps.waitMs = 0; q.w.lost = false;
  assert.equal(codeOf(await server.sendExit({ ...q.deps, waitMs: 0, terms: q.t, count: async () => null, uncount: async () => {} })), "in_flight", "held until the lost one lapses");
});

await step("an exit Gloam didn't send to is sent on too, within the day's count", async () => {
  const r = rig(undefined, { balance: 9_999_999n });
  assert.equal(codeOf(await r.send()), "too_small");
  r.w.balance = 30_000_000n; r.w.count = "rate_limited";
  assert.equal(codeOf(await r.send()), "rate_limited");
  r.w.count = null; r.w.refuse = 6100;
  assert.equal(codeOf(await r.send()), "circle_closed");
  assert.deepEqual([r.counts.cctp, r.counts.back], [1, 1], "nothing went out, so the count was given back");
  r.w.refuse = null; r.w.allowed = false;
  assert.equal(codeOf(await r.send()), "screened");
});

const signed = () => ({ messages: [{ message: SIGNED.message, attestation: SIGNED.attestation, status: "complete" }] });

await step("a bring-in is read from Circle, delivered through the forwarder, and counted once", async () => {
  const r = rig();
  r.iris.status = 404;
  assert.equal(codeOf(await r.receive()), "pending");
  r.iris.status = 200; r.iris.json = signed();
  const got = await r.receive();
  assert.ok(got.ok);
  assert.deepEqual([got.amount, got.to], ["20000010", SIGNED.to]);
  const [call] = r.sent;
  assert.deepEqual([r.sent.length, call!.contract, call!.method, hex(call!.args[0] as Uint8Array), hex(call!.args[1] as Uint8Array)], [1, test.forwarder, "mint_and_forward", SIGNED.message, SIGNED.attestation]);
  assert.deepEqual(r.screened, [SIGNED.to, "0x283393c29ce2ab8d42d4269990ea7bd12807be41"], "the wallet it goes to and the one it came from");
  assert.equal(r.counts.cctp, 1);
  r.w.refuse = 6908; // Circle's contract: used
  const again = await r.receive();
  assert.ok(again.ok);
  assert.equal(again.hash, got.hash, "asked again, it says the same");
  assert.deepEqual([r.sent.length, r.counts.cctp - r.counts.back], [1, 1]);
});

await step("a bring-in waits for the wallet's USDC, for Circle's signature, and is never someone else's message", async () => {
  const r = rig();
  r.iris.json = signed();
  r.w.refuse = 13;
  assert.equal(codeOf(await r.receive()), "no_trustline");
  r.w.refuse = null; r.w.land = "unknown";
  assert.equal(codeOf(await r.receive()), "in_flight");
  assert.equal(codeOf(await r.receive()), "in_flight", "held until the first lapses");
  assert.equal(r.sent.length, 1);

  const edit = (from: string, to: string) => ({ messages: [{ ...signed().messages[0], message: SIGNED.message.replace(from, to) }] });
  const q = rig();
  q.iris.json = edit("3de86ac50b47eaf2840fe23e48179551660fd1072fba6f445d4a6bd7af4ab93e", word().slice(2)); // another caller
  assert.equal(codeOf(await q.receive()), "not_relayable");
  q.iris.json = edit("0000001a", "00000006"); // not the network it was asked for
  assert.equal(codeOf(await q.receive()), "not_relayable");
  q.iris.json = { messages: [] };
  assert.equal(codeOf(await q.receive()), "not_to_stellar");
  q.iris.status = 500;
  assert.equal(codeOf(await q.receive()), "circle_unavailable");
  q.iris.status = 200; q.iris.json = signed(); q.w.allowed = false;
  assert.equal(codeOf(await q.receive()), "screened");
  assert.equal(q.sent.length, 0);
});

await step("a fast transfer that is about to lapse is signed again first", async () => {
  // expirationBlock is the last word of the body before the hook.
  const end = SIGNED.message.length - 88 * 2;
  const message = SIGNED.message.slice(0, end - 64) + (111).toString(16).padStart(64, "0") + SIGNED.message.slice(end);
  assert.equal(shared.decodeBurnMessage(message)!.body.expirationBlock, 111n);
  const r = rig();
  r.iris.json = { messages: [{ message, attestation: SIGNED.attestation, status: "complete" }] };
  assert.equal(codeOf(await r.receive()), "cctp_expired");
  assert.match(r.asked.at(-1)!, /^POST .*\/v2\/reattest\/0xb7a6be37/);
  assert.equal(r.sent.length, 0);
  const q = rig(undefined, { ledger: 50 });
  q.iris.json = r.iris.json;
  // Past the expiry check: the last step's delivery of this same message is still held.
  assert.equal(codeOf(await q.receive()), "in_flight");
});

await step("the day's counts hold per IP and for everyone, stop at the relay's XLM, and give back", async () => {
  const from = (ip: string) => new Request("https://gloam.test/", { headers: { "x-forwarded-for": ip } });
  const now = 1_900_000_000_000, e = { STELLAR_CCTP_PER_IP_PER_DAY: "2", STELLAR_CCTP_PER_DAY: "3" };
  const a = server.cctpCount(from("1.1.1.1"), vault, 1_000n, e, now), b = server.cctpCount(from("2.2.2.2"), vault, 1_000n, e, now);
  assert.equal(await a.count(), null); assert.equal(await a.count(), null);
  assert.equal((await a.count())?.code, "rate_limited");
  await a.uncount(); await a.uncount();
  assert.equal(await b.count(), null); assert.equal(await b.count(), null);
  assert.equal((await server.cctpCount(from("3.3.3.3"), vault, 1_000n, e, now).count())?.code, "relay_day_used");
  assert.equal((await server.cctpCount(from("4.4.4.4"), vault, 0n, e, now + 9e8).count())?.code, "relay_day_used");
  assert.deepEqual([server.cctpCaps(true, {}), server.cctpCaps(false, { STELLAR_CCTP_PER_DAY: "lots" })], [{ perIp: 10, perDay: 200 }, { perIp: 50, perDay: 5_000 }]);
});

await step("the page is told Circle's fees, and no destinations while there is no factory", async () => {
  const r = rig();
  const info = await server.cctpInfo(test, r.deps.fetcher, 1);
  assert.deepEqual(info.destinations.map(x => [x.domain, x.forward?.high]), test.chains.map(x => [x.domain, String(high)]));
  assert.deepEqual(c.forwardFeeOf(info, 6), { low: 52_557n, med: 52_802n, high });
  assert.equal(c.forwardFeeOf(info, 6, true), null);
  // Circle not answering for one network leaves it out for a few seconds, not a minute.
  let down = true, asked = 0;
  const shaky = (async (u: string, init?: RequestInit) => {
    if (down && String(u).includes("/fees/27/6")) { asked++; throw new Error("timeout"); }
    return r.deps.fetcher!(u, init);
  }) as typeof fetch;
  assert.equal(c.forwardFeeOf(await server.cctpInfo(test, shaky, 100_000), 6), null);
  assert.equal(asked, 2, "asked twice");
  down = false;
  assert.equal(c.forwardFeeOf(await server.cctpInfo(test, shaky, 104_000), 6), null, "held");
  assert.equal(c.forwardFeeOf(await server.cctpInfo(test, shaky, 105_001), 6)?.high, high, "and asked again");
  down = true;
  assert.equal(c.forwardFeeOf(await server.cctpInfo(test, shaky, 125_000), 6)?.high, high, "held 20 seconds");
  assert.equal(c.forwardFeeOf(await server.cctpInfo(test, shaky, 125_001), 6), null);
  const live = await server.cctpInfo({ ...main, exitFactory: null }, r.deps.fetcher, 2);
  assert.deepEqual(live.destinations, []);
  assert.equal(live.sources.length, main.chains.length);
  assert.equal(c.CCTP_INFO_OFF.on, false);
});

console.log(pass + " passed");
