/**
 * Self-test: a send whose answer from the relay was lost (lib/relay/landed).
 *
 * The relay can put a payment or cash out on chain and its reply still never
 * reach the browser. The app used to stop there: the payee got no heads-up, and
 * a cash out read "didn't go through". Now it looks in the vault's logs first:
 *  - an answer that arrives is returned as it is, with no log read at all
 *  - a clear refusal is thrown on at once, never looked up
 *  - a lost answer with the send on chain gives that transaction's hash
 *  - one that lands a little later is still found
 *  - another spend of the same balance (another payee, another address, another
 *    vault) is never taken for this one
 *  - nothing on chain, or a chain that can't be read: the relay's own error, and
 *    relayMaybeSent says it may still land
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-relay-landed.mts
 */
import assert from "node:assert/strict";
import "./browser-shim.mjs";
import { encodeAbiParameters, encodeEventTopics, keccak256, toHex, type Address, type Hex, type Log } from "viem";

globalThis.fetch = (async (url: string | URL) => {
  throw new Error(`selftest-relay-landed: no network calls allowed (${String(url)})`);
}) as typeof fetch;

const { sentOrLanded, sendInLogs, relayMaybeSent } = await import("../src/lib/relay/landed");
const { RelaySubmitError } = await import("../src/lib/relay/client");
const { shieldPoolAbi } = await import("../src/lib/shield");

const h = (s: string) => keccak256(toHex(s));
const POOL = "0x10c4b04c78c9d4713877f36f0ded13ac61f487e1" as Address;
const OTHER_POOL = "0x89d3042390204f57b8b4f8949d3c2203e4002164" as Address;
const PAYEE = "0x1111111111111111111111111111111111111111" as Address;
const ELSE = "0x2222222222222222222222222222222222222222" as Address;
const NATIVE = "0x0000000000000000000000000000000000000000" as Address;

function log(address: Address, topics: unknown, data: Hex, tx: Hex, removed = false): Log {
  return { address, topics, data, transactionHash: tx, blockNumber: 100n, logIndex: 0, transactionIndex: 0, blockHash: h("b"), removed } as unknown as Log;
}
const transferred = (n: Hex, c: readonly [Hex, Hex], tx: Hex, pool = POOL, removed = false) =>
  log(
    pool,
    encodeEventTopics({ abi: shieldPoolAbi, eventName: "Transferred", args: { nullifier: n } }),
    encodeAbiParameters([{ type: "bytes32[2]" }], [c as [Hex, Hex]]),
    tx,
    removed
  );
const unshielded = (n: Hex, to: Address, tx: Hex, pool = POOL) =>
  log(
    pool,
    encodeEventTopics({ abi: shieldPoolAbi, eventName: "Unshielded", args: { nullifier: n, asset: NATIVE, to } }),
    encodeAbiParameters([{ type: "uint256" }], [5n]),
    tx
  );

const N = h("note");
const PAY = h("payment");
const CHANGE = h("change");
const TX = h("tx");
const payment = { nullifier: N, commitment: PAY };
const cashOut = { nullifier: N, to: PAYEE };

/** A chain whose logs come from `at(look)`, counting how often it was read. */
function chain(at: (look: number) => Log[], opts: { block?: bigint | null } = {}) {
  const seen = { logs: 0, from: [] as bigint[] };
  return {
    seen,
    client: {
      getBlockNumber: async () => {
        if (opts.block === null) throw new Error("no node");
        return opts.block ?? 100n;
      },
      getLogs: async (a: { fromBlock: bigint }) => {
        seen.from.push(a.fromBlock);
        return at(seen.logs++);
      },
    },
  };
}
const lost = (code = "network") => async (): Promise<Hex> => {
  throw new RelaySubmitError("Could not reach the relay. Check your connection.", code);
};
const quick = { sleep: async () => undefined, looks: 4 };
const run = (send: () => Promise<Hex>, c: ReturnType<typeof chain>, mark: { nullifier: Hex; commitment?: Hex; to?: Address }, onLooking?: () => void) =>
  sentOrLanded(send, { client: c.client as never, pool: POOL, mark }, { ...quick, onLooking });

let n = 0;
async function test(name: string, fn: () => unknown) {
  await fn();
  n++;
  console.log(`ok ${name}`);
}

await test("an answer that arrives is returned, and no logs are read", async () => {
  const c = chain(() => []);
  assert.equal(await run(async () => TX, c, payment), TX);
  assert.equal(c.seen.logs, 0);
});

await test("a clear refusal is thrown on at once", async () => {
  for (const code of ["AlreadySpent", "gas_high", "blocked", "spend_cap", "relay_off", "rate_limit"]) {
    const c = chain(() => [transferred(N, [PAY, CHANGE], TX)]);
    let looking = 0;
    await assert.rejects(run(lost(code), c, payment, () => looking++), (e) => e instanceof RelaySubmitError && e.code === code && !relayMaybeSent(e));
    assert.equal(c.seen.logs, 0);
    assert.equal(looking, 0);
  }
  // an error that is no answer of the relay's (a proof that failed) is never looked up either
  await assert.rejects(run(async () => Promise.reject(new Error("proof")), chain(() => []), payment), /proof/);
});

await test("a payment that went out is found by its lost answer", async () => {
  for (const code of ["network", "maybe_sent", "rpc", "internal", "error", "in_flight"]) {
    const c = chain(() => [transferred(h("x"), [h("y"), h("z")], h("t")), transferred(N, [PAY, CHANGE], TX)]);
    let looking = 0;
    assert.equal(await run(lost(code), c, payment, () => looking++), TX);
    assert.equal(looking, 1);
    assert.deepEqual(c.seen.from, [95n]);
  }
});

await test("a cash out that went out is found by its lost answer", async () => {
  assert.equal(await run(lost(), chain(() => [unshielded(N, PAYEE, TX)]), cashOut), TX);
});

await test("one that lands a little later is still found", async () => {
  const c = chain((i) => (i < 2 ? [] : [transferred(N, [PAY, CHANGE], TX)]));
  assert.equal(await run(lost(), c, payment), TX);
  assert.equal(c.seen.logs, 3);
});

await test("a node that fails once is asked again", async () => {
  const c = chain((i) => {
    if (i === 0) throw new Error("busy");
    return [unshielded(N, PAYEE, TX)];
  });
  assert.equal(await run(lost(), c, cashOut), TX);
});

await test("another spend of the same balance is never taken for this one", async () => {
  assert.equal(sendInLogs([transferred(N, [h("a"), h("b")], TX)], POOL, payment), "elsewhere");
  assert.equal(sendInLogs([unshielded(N, ELSE, TX)], POOL, cashOut), "elsewhere");
  // a cash out of the note is not the payment, and the other way round
  assert.equal(sendInLogs([unshielded(N, PAYEE, TX)], POOL, payment), "elsewhere");
  assert.equal(sendInLogs([transferred(N, [PAY, CHANGE], TX)], POOL, cashOut), "elsewhere");
  // another vault's log, and one a reorg took back, say nothing
  assert.equal(sendInLogs([transferred(N, [PAY, CHANGE], TX, OTHER_POOL)], POOL, payment), null);
  assert.equal(sendInLogs([transferred(N, [PAY, CHANGE], TX, POOL, true)], POOL, payment), null);
  const c = chain(() => [unshielded(N, ELSE, TX)]);
  await assert.rejects(run(lost(), c, cashOut), (e) => relayMaybeSent(e));
  assert.equal(c.seen.logs, 1, "no use looking again: that balance is gone");
});

await test("nothing on chain: the relay's own error, and it may still land", async () => {
  const c = chain(() => []);
  await assert.rejects(run(lost("maybe_sent"), c, payment), (e) => e instanceof RelaySubmitError && e.code === "maybe_sent" && relayMaybeSent(e));
  assert.equal(c.seen.logs, 4);
});

await test("a chain that can't be read: the relay's own error, never a guess", async () => {
  await assert.rejects(run(lost(), chain(() => [transferred(N, [PAY, CHANGE], TX)], { block: null }), payment), (e) => relayMaybeSent(e));
  const down = chain(() => {
    throw new Error("down");
  });
  await assert.rejects(run(lost(), down, payment), (e) => relayMaybeSent(e));
  assert.equal(down.seen.logs, 4);
});

console.log(`\n${n} tests passed`);
