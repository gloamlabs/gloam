/**
 * The relay's move through the router with an exit (lib/relay/server relayMove with an
 * exitKey) and its exit (relayMoveExit), against a fake chain, with a post-quantum vault,
 * its first move router and a move router with an exit set for Robinhood testnet through
 * the development table (NEXT_PUBLIC_PQ_VAULTS_DEV):
 *  - a move that names an exit key goes to the router with an exit (migrate with the key);
 *    one that names none still goes to the first router, as before
 *  - refused: an exit key on a network with no router with an exit, a move naming another
 *    router, a zero exit key
 *  - an exit goes out as the router's exit, key, address and signature unchanged, signed by
 *    the SDK's exit key for this escrow and address (moveExitAccount, moveExitDigest)
 *  - refused before anything is sent: another router, an address the router refuses (the
 *    escrow, either router, either vault, the asset, GloamProofStage, the zero address), a
 *    signature in the wrong shape, by another key or for another address, a note not spent,
 *    an escrow opened or empty, no unshield transaction or one that did not pay this escrow,
 *    a second copy in flight
 *  - the router's own reverts read as a move's; the relay pays an exit's gas as a swap exit's
 * fetch is stubbed: nothing reaches any host.
 * Run: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-relay-move-exit.mts
 */
import assert from "node:assert/strict";
import { decodeFunctionData, encodeErrorResult, encodeEventTopics, pad, parseTransaction, toFunctionSelector, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.CHAINALYSIS_API_KEY;
process.env.SCREENING_CHAINALYSIS_ORACLE = "0"; // no live Ethereum read: selftest-screening-oracle covers the oracle
process.env.GLOAM_RELAYER_PRIVATE_KEY = generatePrivateKey();
const NEW = "0x7777777777777777777777777777777777777777" as Address;
const ROUTER = "0x8888888888888888888888888888888888888888" as Address;
const ROUTER2 = "0x8888888888888888888888888888888888888882" as Address;
/** A move's escrow, one per note (the fake router derives it from the nullifier), so each exit takes its own lock. */
const escrowOf = (nullifier: string) => ("0x99" + nullifier.slice(-38)) as Address;
const isEscrow = (a: string) => a.toLowerCase().startsWith("0x99");
const USDG = "0x4444444444444444444444444444444444444444" as Address;
const WALLET = "0x1234567890123456789012345678901234567890" as Address;
process.env.NEXT_PUBLIC_PQ_VAULTS = "1";
process.env.NEXT_PUBLIC_PQ_VAULTS_DEV = JSON.stringify({ "46630": { pool: NEW, deployBlock: 5, router: ROUTER, router2: ROUTER2 } });

const { PROOF_STAGE_ADDRESS, UNSHIELDED_EVENT, VAULT_MOVE_ROUTER_ABI, VAULT_MOVE_ROUTER2_ABI, moveExitAccount, moveExitDigest } = await import("@gloamtrade/sdk");
const { getNetwork } = await import("../src/lib/networks");
const { MOVE_EXIT_OFF_MESSAGE, RelayError, relayMove, relayMoveExit, sendGasMost } = await import("../src/lib/relay/server");

let n = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  n++;
  console.log(`ok  ${name}`);
}
const isRelayError = (code: string, message?: string) => (e: unknown) => {
  assert.ok(e instanceof RelayError, `expected a RelayError, got ${String(e)}`);
  assert.equal(e.code, code, `code ${e.code}: ${e.message}`);
  if (message) assert.equal(e.message, message);
  return true;
};

const net = getNetwork("robinhood");
assert.equal(net.chainId, 46630);
assert.ok(net.legacyVault && net.moveRouter === ROUTER && net.moveRouter2 === ROUTER2, "the development table sets both move routers");
const OLD = net.legacyVault!.pool;

// ---------------------------------------------------------------- fake chain
const UNSHIELD_TX = ("0x" + "cd".repeat(32)) as Hex;
const chain = {
  spent: false,
  known: true,
  seen: false,
  arrival: 995_000n,
  escrowHeld: 0n,
  escrowCode: "0x",
  /** What the unshield transaction's Unshielded paid: nullifier, escrow and amount. */
  paid: null as null | { nullifier: Hex; escrow: Address; amount: bigint },
  revert: null as Hex | null,
  gas: 300_000n,
};
const sent: Hex[] = [];
const SEL = {
  spent: toFunctionSelector("spent(bytes32)"),
  isKnownRoot: toFunctionSelector("isKnownRoot(bytes32)"),
  commitmentSeen: toFunctionSelector("commitmentSeen(bytes32)"),
  arrivalFor: toFunctionSelector("arrivalFor(uint256)"),
  escrowFor: toFunctionSelector("escrowFor(bytes32,address,uint256,bytes32,uint256)"),
  escrowFor2: toFunctionSelector("escrowFor(bytes32,address,uint256,bytes32,uint256,address)"),
  balanceOf: toFunctionSelector("balanceOf(address)"),
};
const reads: string[] = [];
const word = (v: bigint | boolean | string) =>
  "0x" + (typeof v === "string" ? v.slice(2).toLowerCase() : (typeof v === "boolean" ? (v ? 1n : 0n) : v).toString(16)).padStart(64, "0");
const Z32 = "0x" + "00".repeat(32);
const TX_HASH = ("0x" + "ab".repeat(32)) as Hex;
const BLOCK = {
  number: "0x1", hash: "0x" + "12".repeat(32), parentHash: Z32, nonce: "0x0000000000000000", sha3Uncles: Z32,
  logsBloom: "0x" + "00".repeat(256), transactionsRoot: Z32, stateRoot: Z32, receiptsRoot: Z32, miner: "0x" + "00".repeat(20),
  difficulty: "0x0", totalDifficulty: "0x0", extraData: "0x", size: "0x1", gasLimit: "0x1c9c380", gasUsed: "0x0", timestamp: "0x1",
  baseFeePerGas: "0x1", transactions: [], uncles: [],
};
function unshieldReceipt() {
  const p = chain.paid;
  const logs = p
    ? [
        {
          address: OLD,
          topics: encodeEventTopics({ abi: [UNSHIELDED_EVENT], eventName: "Unshielded", args: { nullifier: p.nullifier, asset: USDG, to: p.escrow } }),
          data: pad(toHex(p.amount), { size: 32 }),
          blockNumber: "0x1", transactionHash: UNSHIELD_TX, transactionIndex: "0x0", blockHash: BLOCK.hash, logIndex: "0x0", removed: false,
        },
      ]
    : [];
  return {
    transactionHash: UNSHIELD_TX, transactionIndex: "0x0", blockHash: BLOCK.hash, blockNumber: "0x1", from: WALLET, to: OLD,
    cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", contractAddress: null, logs, logsBloom: BLOCK.logsBloom,
    status: "0x1", type: "0x2",
  };
}
type RpcReq = { id: number; method: string; params?: unknown[] };
function answer(r: RpcReq): { result?: unknown; error?: { code: number; message: string; data?: string } } {
  switch (r.method) {
    case "eth_chainId":
      return { result: toHex(net.chainId) };
    case "eth_blockNumber":
      return { result: "0x1" };
    case "eth_getBlockByNumber":
      return { result: BLOCK };
    case "eth_getTransactionCount":
      return { result: "0x0" };
    case "eth_maxPriorityFeePerGas":
    case "eth_gasPrice":
      return { result: "0x1" };
    case "eth_estimateGas":
      return chain.revert ? { error: { code: 3, message: "execution reverted", data: chain.revert } } : { result: toHex(chain.gas) };
    case "eth_getBalance":
      return { result: toHex(10n ** 20n) };
    case "eth_getCode":
      return { result: isEscrow(String(r.params?.[0])) ? chain.escrowCode : "0x" };
    case "eth_call": {
      const p = r.params?.[0] as { to?: string; data?: string; input?: string };
      const data = String(p?.data ?? p?.input);
      const to = String(p?.to).toLowerCase();
      const sel = data.slice(0, 10);
      reads.push(`${sel}@${to}`);
      if (sel === SEL.spent && to === OLD.toLowerCase()) return { result: word(chain.spent) };
      if (sel === SEL.isKnownRoot && to === OLD.toLowerCase()) return { result: word(chain.known) };
      if (sel === SEL.commitmentSeen && to === NEW.toLowerCase()) return { result: word(chain.seen) };
      if (sel === SEL.arrivalFor && (to === ROUTER.toLowerCase() || to === ROUTER2.toLowerCase())) return { result: word(chain.arrival) };
      // the first router's escrowFor takes five fields, the second's six: each answers only its own
      if (sel === SEL.escrowFor && to === ROUTER.toLowerCase()) return { result: word(escrowOf(data.slice(10, 74))) };
      if (sel === SEL.escrowFor2 && to === ROUTER2.toLowerCase()) return { result: word(escrowOf(data.slice(10, 74))) };
      if (sel === SEL.balanceOf && to === USDG.toLowerCase()) return { result: word(chain.escrowHeld) };
      return { error: { code: -32000, message: `fake chain: unknown call ${sel} to ${to}` } };
    }
    case "eth_getTransactionByHash":
      return { result: null };
    case "eth_getTransactionReceipt":
      return { result: String(r.params?.[0]).toLowerCase() === UNSHIELD_TX ? unshieldReceipt() : null };
    case "eth_sendRawTransaction":
      sent.push(String(r.params?.[0]) as Hex);
      return { result: TX_HASH };
    default:
      return { error: { code: -32601, message: `fake chain: ${r.method} not handled` } };
  }
}
globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body)) as RpcReq | RpcReq[];
  const out = Array.isArray(body) ? body.map((r) => ({ jsonrpc: "2.0", id: r.id, ...answer(r) })) : { jsonrpc: "2.0", id: body.id, ...answer(body) };
  return new Response(JSON.stringify(out), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

let k = 0;
const h32 = () => `0x${(++k).toString(16).padStart(64, "0")}` as Hex;
const GROTH = ("0x" + "22".repeat(256)) as Hex;
const PQ = ("0x" + "33".repeat(160 * 1024)) as Hex;
function reset() {
  Object.assign(chain, { spent: false, known: true, seen: false, arrival: 995_000n, escrowHeld: 0n, escrowCode: "0x", paid: null, revert: null, gas: 300_000n });
}

// ---------------------------------------------------------------- moves
function moveBody(over: Record<string, unknown> = {}) {
  return {
    unshieldProof: GROTH,
    root: h32(),
    nullifier: h32(),
    asset: USDG,
    amount: "1000000",
    newCommitment: h32(),
    newAmount: "995000",
    shieldProof: PQ,
    ...over,
  };
}
const EXIT_KEY = moveExitAccount(h32()).address;

await test("a move that names an exit key goes to the router with an exit, the key in its migrate", async () => {
  reset();
  const b = moveBody({ router: ROUTER2, exitKey: EXIT_KEY });
  assert.equal(await relayMove(net, b), TX_HASH);
  const tx = parseTransaction(sent[sent.length - 1]!);
  assert.equal(tx.to?.toLowerCase(), ROUTER2.toLowerCase(), "sent to the router with an exit");
  const call = decodeFunctionData({ abi: VAULT_MOVE_ROUTER2_ABI, data: tx.data! });
  assert.equal(call.functionName, "migrate");
  const [s, d, key] = call.args as readonly [{ nullifier: Hex; amount: bigint }, { commitment: Hex; amount: bigint }, Address];
  assert.deepEqual([s.nullifier, s.amount, d.commitment, d.amount, key.toLowerCase()], [b.nullifier, 1_000_000n, b.newCommitment, 995_000n, EXIT_KEY.toLowerCase()]);
  assert.ok(reads.includes(`${SEL.arrivalFor}@${ROUTER2.toLowerCase()}`), "the fee is read from the router the move goes through");
});
await test("a move with no exit key still goes to the first router, as before", async () => {
  reset();
  const b = moveBody();
  assert.equal(await relayMove(net, b), TX_HASH);
  const tx = parseTransaction(sent[sent.length - 1]!);
  assert.equal(tx.to?.toLowerCase(), ROUTER.toLowerCase());
  const call = decodeFunctionData({ abi: VAULT_MOVE_ROUTER_ABI, data: tx.data! });
  assert.equal(call.functionName, "migrate");
  assert.equal(call.args.length, 2);
});
await test("a finish through the router with an exit reads the escrow with the key", async () => {
  reset();
  chain.spent = true;
  chain.escrowHeld = 995_000n;
  const before = reads.length;
  assert.equal(await relayMove(net, moveBody({ unshieldProof: "0x", exitKey: EXIT_KEY })), TX_HASH);
  assert.ok(reads.slice(before).includes(`${SEL.escrowFor2}@${ROUTER2.toLowerCase()}`), "escrowFor with six fields");
  assert.ok(!reads.slice(before).includes(`${SEL.escrowFor}@${ROUTER.toLowerCase()}`), "never the first router's escrow");
});
await test("refused: an exit key on a network with no router with an exit", async () => {
  await assert.rejects(relayMove(getNetwork("tempo"), moveBody({ exitKey: EXIT_KEY })), isRelayError("move_off", MOVE_EXIT_OFF_MESSAGE));
  await assert.rejects(relayMove({ ...net, moveRouter2: null }, moveBody({ exitKey: EXIT_KEY })), isRelayError("move_off", MOVE_EXIT_OFF_MESSAGE));
});
await test("refused: a move with an exit naming another router, or a zero exit key", async () => {
  reset();
  await assert.rejects(relayMove(net, moveBody({ router: ROUTER, exitKey: EXIT_KEY })), isRelayError("move_router"));
  await assert.rejects(relayMove(net, moveBody({ exitKey: "0x" + "00".repeat(20) })), isRelayError("bad_request", "Invalid exit key."));
  await assert.rejects(relayMove(net, moveBody({ exitKey: "0x12" })), isRelayError("bad_request"));
});
await test("an opened escrow ends a move with an exit plainly (it landed or was taken out)", async () => {
  reset();
  chain.revert = encodeErrorResult({ abi: [{ type: "error", name: "EscrowUsed", inputs: [] }], errorName: "EscrowUsed" });
  await assert.rejects(relayMove(net, moveBody({ exitKey: EXIT_KEY })), isRelayError("EscrowUsed", "This move is over: it landed in the new vault, or its money was taken out."));
});

// ---------------------------------------------------------------- exits
const SECRET = h32();
const exitAccount = moveExitAccount(SECRET);
type Wire = Record<string, unknown>;
/** An exit body as the app and the SDK send it (relayVaultMoveExit), bigints as strings. */
async function exitBody(over: { to?: Address | "escrow"; signFor?: Address; signer?: ReturnType<typeof moveExitAccount>; key?: Wire; [k: string]: unknown } = {}): Promise<Wire> {
  const nullifier = h32();
  const escrow = escrowOf(nullifier);
  const key = {
    nullifier,
    asset: USDG,
    amountIn: "1000000",
    commitment: h32(),
    amountOut: "995000",
    exitKey: exitAccount.address,
    ...(over.key ?? {}),
  };
  const to = over.to === "escrow" ? escrow : (over.to ?? WALLET);
  const signer = over.signer ?? exitAccount;
  const signature = await signer.sign({ hash: moveExitDigest(net.chainId, ROUTER2, escrow, over.signFor ?? to) });
  const { to: _t, signFor: _s, signer: _g, key: _k, ...rest } = over;
  return { chainId: net.chainId, router: ROUTER2, key, to, signature, unshieldTx: UNSHIELD_TX, ...rest };
}
/** The chain as a stuck move leaves it: the note spent, its money at an unopened escrow, paid by UNSHIELD_TX. */
function stuck(b: Wire) {
  reset();
  const key = b.key as { nullifier: Hex };
  chain.spent = true;
  chain.escrowHeld = 995_000n;
  chain.paid = { nullifier: key.nullifier, escrow: escrowOf(key.nullifier), amount: 1_000_000n };
}

await test("an exit goes out as the router's exit: key, address and signature unchanged", async () => {
  const b = await exitBody();
  stuck(b);
  assert.equal(await relayMoveExit(net, b), TX_HASH);
  const tx = parseTransaction(sent[sent.length - 1]!);
  assert.equal(tx.to?.toLowerCase(), ROUTER2.toLowerCase(), "sent to the router with an exit");
  const call = decodeFunctionData({ abi: VAULT_MOVE_ROUTER2_ABI, data: tx.data! });
  assert.equal(call.functionName, "exit");
  const [key, to, sig] = call.args as readonly [{ nullifier: Hex; asset: Address; amountIn: bigint; commitment: Hex; amountOut: bigint; exitKey: Address }, Address, Hex];
  const want = b.key as Record<string, string>;
  assert.deepEqual(
    [key.nullifier, key.asset.toLowerCase(), key.amountIn, key.commitment, key.amountOut, key.exitKey.toLowerCase()],
    [want.nullifier, USDG.toLowerCase(), 1_000_000n, want.commitment, 995_000n, exitAccount.address.toLowerCase()]
  );
  assert.equal(to.toLowerCase(), WALLET.toLowerCase());
  assert.equal(sig, b.signature);
});
await test("refused: no router with an exit on this network, or another router named", async () => {
  const b = await exitBody();
  stuck(b);
  await assert.rejects(relayMoveExit({ ...net, moveRouter2: null }, b), isRelayError("no_exit", MOVE_EXIT_OFF_MESSAGE));
  await assert.rejects(relayMoveExit(getNetwork("tempo"), b), isRelayError("no_exit"));
  await assert.rejects(relayMoveExit(net, { ...b, router: ROUTER }), isRelayError("move_router"));
});
await test("refused before anything is sent: every address the router refuses, and the zero address", async () => {
  const before = sent.length;
  for (const to of ["escrow" as const, ROUTER, ROUTER2, OLD, NEW, USDG, PROOF_STAGE_ADDRESS as Address, ("0x" + "00".repeat(20)) as Address]) {
    const b = await exitBody({ to });
    stuck(b);
    await assert.rejects(relayMoveExit(net, b), isRelayError("vault_recipient"), `refused: ${to}`);
  }
  assert.equal(sent.length, before, "nothing sent");
});
await test("refused: a signature in the wrong shape, by another key, or for another address", async () => {
  const before = sent.length;
  let b = await exitBody();
  stuck(b);
  await assert.rejects(relayMoveExit(net, { ...b, signature: "0x1234" }), isRelayError("bad_request", "Invalid exit signature."));
  await assert.rejects(relayMoveExit(net, { ...b, signature: undefined }), isRelayError("bad_request", "Invalid exit signature."));
  b = await exitBody({ signer: moveExitAccount(h32()) });
  stuck(b);
  await assert.rejects(relayMoveExit(net, b), isRelayError("bad_request", "Invalid exit signature."), "another key");
  b = await exitBody({ signFor: "0x2222222222222222222222222222222222222222" });
  stuck(b);
  await assert.rejects(relayMoveExit(net, b), isRelayError("bad_request", "Invalid exit signature."), "signed for another address");
  assert.equal(sent.length, before, "nothing sent");
});
await test("refused: a key whose new amount is above the old one", async () => {
  const b = await exitBody({ key: { amountOut: "1000001" } });
  stuck(b);
  await assert.rejects(relayMoveExit(net, b), isRelayError("bad_request", "Invalid amount."));
});
await test("refused: nothing waiting (the note not spent, the escrow opened, or empty)", async () => {
  const before = sent.length;
  let b = await exitBody();
  stuck(b);
  chain.spent = false;
  await assert.rejects(relayMoveExit(net, b), isRelayError("nothing_waiting"));
  b = await exitBody();
  stuck(b);
  chain.escrowCode = "0xfe";
  await assert.rejects(relayMoveExit(net, b), isRelayError("nothing_waiting"));
  b = await exitBody();
  stuck(b);
  chain.escrowHeld = 0n;
  await assert.rejects(relayMoveExit(net, b), isRelayError("nothing_waiting"));
  assert.equal(sent.length, before, "nothing sent");
});
await test("refused: no unshield transaction, or one that did not pay this escrow", async () => {
  const before = sent.length;
  let b = await exitBody({ unshieldTx: undefined });
  stuck(b);
  await assert.rejects(relayMoveExit(net, b), isRelayError("unshield_tx"));
  b = await exitBody();
  stuck(b);
  chain.paid = { ...chain.paid!, amount: 999_999n };
  await assert.rejects(relayMoveExit(net, b), isRelayError("unshield_tx", "The vault's payment to this move's escrow could not be found. Try again shortly."));
  b = await exitBody();
  stuck(b);
  chain.paid = { ...chain.paid!, escrow: "0x3333333333333333333333333333333333333333" };
  await assert.rejects(relayMoveExit(net, b), isRelayError("unshield_tx"));
  b = await exitBody();
  stuck(b);
  chain.paid = null;
  await assert.rejects(relayMoveExit(net, b), isRelayError("unshield_tx"));
  assert.equal(sent.length, before, "nothing sent");
});
await test("a second copy of an exit in flight is refused", async () => {
  const b = await exitBody();
  stuck(b);
  await relayMoveExit(net, b);
  await assert.rejects(relayMoveExit(net, b), isRelayError("in_flight"));
});
await test("the router's own reverts read as a move's, in plain words; nothing is sent", async () => {
  const before = sent.length;
  let b = await exitBody();
  stuck(b);
  chain.revert = encodeErrorResult({ abi: [{ type: "error", name: "BadExit", inputs: [] }], errorName: "BadExit" });
  await assert.rejects(relayMoveExit(net, b), isRelayError("BadExit", "This exit can't go to that address, its signature doesn't match the move, or its money has already left."));
  b = await exitBody();
  stuck(b);
  chain.revert = encodeErrorResult({ abi: [{ type: "error", name: "EscrowUsed", inputs: [] }], errorName: "EscrowUsed" });
  await assert.rejects(relayMoveExit(net, b), isRelayError("EscrowUsed", "This move is over: it landed in the new vault, or its money was taken out."));
  assert.equal(sent.length, before, "nothing sent");
});
await test("the relay pays for an exit what it pays for a swap's exit", () => {
  assert.equal(sendGasMost(46630, "moveExit"), sendGasMost(46630, "swapExit"));
  assert.equal(sendGasMost(46630, "move2"), sendGasMost(46630, "move"));
});

console.log(`relay move exit: ${n} passed`);
process.exit(0);
