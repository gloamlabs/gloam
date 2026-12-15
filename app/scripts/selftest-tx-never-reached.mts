/**
 * Self-test: a transaction the wallet handed back a hash for, but the network
 * never got (15 Dec 2026, Base: the deposit sat on "Submitted" and "Adding
 * privately…" for good, the account's nonce unmoved, the money still in the
 * wallet). lib/depositFlow:
 *
 *  - txNeverReachedChain: only past UNSEEN_TX_TIMEOUT, with the hash unknown to
 *    the RPC and the account's pending nonce unmoved, from a plain wallet, is it
 *    "never reached". A known hash (pending or mined), a nonce that moved on, a
 *    contract wallet (a Safe's id runs later), or a failed read keeps the wait going.
 *  - readSentTx: what the RPC says, read through viem as the page reads it (a
 *    hash the node doesn't know is "unknown"; a failed read is null).
 *  - the form's words, and ShieldView's watch: it stops the spinner and keeps
 *    the deposit's note.
 *
 * A stand-in RPC; nothing leaves the process.
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-tx-never-reached.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPublicClient, custom, type Hex } from "viem";
import { base } from "viem/chains";

const flow = await import("../src/lib/depositFlow");
const { txNeverReachedChain: never, readSentTx, txNeverReachedMessage, UNSEEN_TX_TIMEOUT, UNSEEN_TX_POLL_MS } = flow;

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const MIN = 60_000;
const HASH = `0x${"ab".repeat(32)}` as Hex;
const ME = "0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8" as const;

await test("waits 3 minutes, and looks every 15 seconds meanwhile", () => {
  assert.equal(UNSEEN_TX_TIMEOUT.ms, 3 * MIN);
  assert.equal(UNSEEN_TX_POLL_MS, 15_000);
});

await test("unknown hash and the nonce unmoved, past the wait: never reached the chain", () => {
  const base = { sentAt: 0, known: false, nonceAtSend: 101, pendingNonce: 101, contract: false } as const;
  assert.equal(never({ ...base, now: 3 * MIN - 1 }), false, "not before the wait is over");
  assert.equal(never({ ...base, now: 3 * MIN }), true);
  assert.equal(never({ ...base, now: 20 * MIN }), true);
  assert.equal(never({ ...base, now: 3 * MIN, pendingNonce: 100 }), true, "a nonce lower than at the send (a dropped transaction) is unmoved too");
  assert.equal(never({ ...base, now: 10_000, timeoutMs: 5_000 }), true, "the wait can be set");
});

await test("a known hash keeps waiting: pending or mined", () => {
  assert.equal(never({ sentAt: 0, now: 30 * MIN, known: true, nonceAtSend: 101, pendingNonce: 101, contract: false }), false, "pending (the node has it, nonce not moved yet)");
  assert.equal(never({ sentAt: 0, now: 30 * MIN, known: true, nonceAtSend: 101, pendingNonce: 102, contract: false }), false, "mined");
});

await test("a nonce that moved on keeps waiting: something from the wallet is in the queue", () => {
  assert.equal(never({ sentAt: 0, now: 30 * MIN, known: false, nonceAtSend: 101, pendingNonce: 102, contract: false }), false);
});

await test("a contract wallet keeps waiting: a Safe hands back its own id and runs it once its owners sign", () => {
  assert.equal(never({ sentAt: 0, now: 30 * MIN, known: false, nonceAtSend: 1, pendingNonce: 1, contract: true }), false);
});

await test("a failed read is never evidence", () => {
  const at = { sentAt: 0, now: 30 * MIN, known: false, nonceAtSend: 101, pendingNonce: 101, contract: false } as const;
  assert.equal(never({ ...at, known: null }), false, "the hash couldn't be read");
  assert.equal(never({ ...at, nonceAtSend: null }), false, "no nonce from the send");
  assert.equal(never({ ...at, pendingNonce: null }), false, "the nonce couldn't be read now");
  assert.equal(never({ ...at, contract: null }), false, "the account's code couldn't be read");
});

// ------------------------------------------------------------- the reads, through viem

type Node = { tx: "unknown" | "pending" | "mined" | "down"; nonce: number | "down"; code?: Hex | "down" };
function rpc(node: Node) {
  const asked: string[] = [];
  const client = createPublicClient({
    chain: base,
    transport: custom({
      async request({ method }: { method: string; params?: unknown }) {
        asked.push(method);
        if (method === "eth_getTransactionByHash") {
          if (node.tx === "down") throw new Error("upstream 503");
          if (node.tx === "unknown") return null;
          return {
            hash: HASH,
            from: ME,
            to: "0xecba273cbece6b3b26d8f5c95c52a9685fab45c6",
            nonce: "0x65",
            blockHash: node.tx === "mined" ? `0x${"11".repeat(32)}` : null,
            blockNumber: node.tx === "mined" ? "0x10" : null,
            transactionIndex: node.tx === "mined" ? "0x0" : null,
            input: "0x",
            value: "0x0",
            gas: "0x570000",
            gasPrice: "0x1",
            maxFeePerGas: "0x1",
            maxPriorityFeePerGas: "0x1",
            type: "0x2",
            chainId: "0x2105",
            v: "0x0",
            r: "0x1",
            s: "0x1",
            yParity: "0x0",
            accessList: [],
          };
        }
        if (method === "eth_getTransactionCount") {
          if (node.nonce === "down") throw new Error("upstream 503");
          return `0x${node.nonce.toString(16)}`;
        }
        if (method === "eth_getCode") {
          if (node.code === "down") throw new Error("upstream 503");
          return node.code ?? "0x";
        }
        throw new Error(`not stood in: ${method}`);
      },
    }, { retryCount: 0 }),
  });
  return { client, asked };
}

await test("readSentTx: a hash the node doesn't know reads as unknown, with the pending nonce", async () => {
  const { client, asked } = rpc({ tx: "unknown", nonce: 101 });
  assert.deepEqual(await readSentTx(client, HASH, ME), { known: false, pendingNonce: 101, contract: false });
  assert.ok(asked.includes("eth_getTransactionByHash") && asked.includes("eth_getTransactionCount"));
});

await test("readSentTx: pending and mined read as known", async () => {
  assert.deepEqual(await readSentTx(rpc({ tx: "pending", nonce: 102 }).client, HASH, ME), { known: true, pendingNonce: 102, contract: false });
  assert.deepEqual(await readSentTx(rpc({ tx: "mined", nonce: 102 }).client, HASH, ME), { known: true, pendingNonce: 102, contract: false });
});

await test("readSentTx: a contract wallet is one, an EIP-7702 delegation is not", async () => {
  assert.equal((await readSentTx(rpc({ tx: "unknown", nonce: 1, code: "0x6080604052" }).client, HASH, ME)).contract, true);
  assert.equal((await readSentTx(rpc({ tx: "unknown", nonce: 1, code: `0xef0100${"12".repeat(20)}` }).client, HASH, ME)).contract, false);
  assert.equal((await readSentTx(rpc({ tx: "unknown", nonce: 1, code: "down" }).client, HASH, ME)).contract, null);
});

await test("readSentTx: a node that fails reads as null, never as unknown", async () => {
  assert.deepEqual(await readSentTx(rpc({ tx: "down", nonce: "down", code: "down" }).client, HASH, ME), { known: null, pendingNonce: null, contract: null });
  assert.deepEqual(await readSentTx(rpc({ tx: "unknown", nonce: "down" }).client, HASH, ME), { known: false, pendingNonce: null, contract: false });
});

await test("a whole wait, as the form runs it: polls until 3 minutes, then stops", async () => {
  // the first read that answers is the nonce at the send, as ShieldView keeps it
  const run = async (timeline: (t: number) => Node) => {
    let nonceAtSend: number | null = null;
    for (let t = 0; t <= 10 * MIN; t += UNSEEN_TX_POLL_MS) {
      const seen = await readSentTx(rpc(timeline(t)).client, HASH, ME);
      if (nonceAtSend === null) nonceAtSend = seen.pendingNonce;
      if (never({ sentAt: 0, now: t, known: seen.known, nonceAtSend, pendingNonce: seen.pendingNonce, contract: seen.contract })) return t;
    }
    return null;
  };
  assert.equal(await run(() => ({ tx: "unknown", nonce: 101 })), 3 * MIN, "the Base case: stopped at 3 minutes");
  assert.equal(await run((t) => (t < MIN ? { tx: "down", nonce: "down" } : { tx: "unknown", nonce: 101 })), 3 * MIN, "a node down at first: still 3 minutes from the send");
  assert.equal(await run((t) => (t < 2 * MIN ? { tx: "unknown", nonce: 101 } : { tx: "pending", nonce: 102 })), null, "turns up pending at 2 minutes: keeps waiting");
  assert.equal(await run((t) => (t < 4 * MIN ? { tx: "unknown", nonce: 101 } : { tx: "mined", nonce: 102 })), 3 * MIN, "nothing for 3 minutes is enough (a late landing still counts: the note is kept)");
  assert.equal(await run(() => ({ tx: "unknown", nonce: 102 })), 3 * MIN, "the nonce read first is the one compared");
  assert.equal(await run((t) => ({ tx: "unknown", nonce: t < MIN ? 101 : 102 })), null, "the nonce moved after the send: keeps waiting");
});

await test("the form's words: nothing moved, check the wallet, Add again", () => {
  const net = { label: "Base", testnet: false, family: "base" } as const;
  const deposit = txNeverReachedMessage("shield", net, true);
  assert.equal(
    deposit,
    "Your wallet gave a transaction id, but the deposit never reached Base. Nothing moved. Check your wallet's activity for a stuck or failed transaction, then press Add again. If your approval is still there, Add skips it."
  );
  assert.equal(
    txNeverReachedMessage("shield", net, false),
    "Your wallet gave a transaction id, but the deposit never reached Base. Nothing moved. Check your wallet's activity for a stuck or failed transaction, then press Add again."
  );
  assert.equal(
    txNeverReachedMessage("approve", { label: "Robinhood Chain", testnet: true, family: "robinhood" }, true),
    "Your wallet gave a transaction id, but the approval never reached Robinhood Chain testnet. Nothing moved. Check your wallet's activity for a stuck or failed transaction, then press Add again."
  );
  for (const m of [deposit, txNeverReachedMessage("approve", net, true)]) assert.ok(!m.includes("—"), m);
});

await test("ShieldView watches a handed-back hash, stops the spinner, and keeps the note", () => {
  const src = readFileSync(new URL("../src/components/app/ShieldView.tsx", import.meta.url), "utf8");
  const start = src.indexOf("const sentWatch = useRef");
  const end = src.indexOf("}, [demo, hash, address, isSuccess, receiptLost, pendingKind, network]);", start);
  assert.ok(start > 0 && end > start, "the watch is there");
  const watch = src.slice(start, end);
  assert.match(watch, /readSentTx\(client, hash, address\)/);
  assert.match(watch, /txNeverReachedChain\(\{ sentAt: watch\.at, now: Date\.now\(\), known: seen\.known, nonceAtSend: watch\.nonce, pendingNonce: seen\.pendingNonce, contract: seen\.contract \}\)/);
  assert.match(watch, /window\.setInterval\(\(\) => void look\(\), UNSEEN_TX_POLL_MS\)/);
  assert.match(watch, /pendingKind !== "shield" && pendingKind !== "approve"/, "a deposit's and an approval's hash");
  assert.match(watch, /reset\(\);\s*\n\s*setFormError\(txNeverReachedMessage\(kind, network, token\)\)/, "the hash is dropped (no more \"Submitted\"), and the form says so");
  assert.ok(!/dropUnsentNote|stopDeposit/.test(watch), "the deposit's note is never dropped here: a late broadcast still lands and counts");
  assert.match(src, /\{hash && !isSuccess && \(/, '"Submitted" shows only while a hash is held');
});

console.log(`\nselftest-tx-never-reached: ${passed} passed`);
