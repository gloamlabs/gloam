/**
 * Every new deposit paused from the app (lib/depositsPause DEPOSIT_PAUSE), 1 Jan 2027:
 *  - every mainnet is paused, the post-quantum vaults too, and no setting reopens it; testnets stay open
 *  - each route that starts a bring-in refuses (409) before it reads or orders anything
 *  - what is already on its way isn't refused: the routes that follow or finish one answer as before
 *  - the Solana and Starknet accounts refuse a new add or bring-in and still finish one already sent
 *
 * And the older pause underneath it, on the EVM vaults alone, 7 Dec 2026:
 *  - every EVM mainnet is paused, testnets stay open, NEXT_PUBLIC_DEPOSITS_OPEN=1 reopens
 *  - the hosted MCP gives no deposit plan on a paused mainnet, and still plans on a testnet
 *  - Add (ShieldView) stops before a deposit and hides the bring-in card; the private
 *    bring-in API refuses (its live check is in selftest-screening-routes)
 * Run: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-deposits-pause.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { fileURLToPath } from "node:url";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};
Object.assign(process.env, {
  NEXT_PUBLIC_SOLANA_RINGS_ENABLED: "1",
  NEXT_PUBLIC_SOLANA_RINGS_NETWORK: "mainnet",
  NEXT_PUBLIC_SOLANA_BRIDGE_IN: "1",
  NEXT_PUBLIC_SOLANA_ZCASH_IN: "1",
  NEXT_PUBLIC_STARKNET_ENABLED: "1",
  NEXT_PUBLIC_STARKNET_NETWORK: "mainnet",
  RELAY_API_KEY: "selftest-relay-key",
});
delete process.env.NEXT_PUBLIC_DEPOSITS_OPEN;
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;

const nets = await import("../src/lib/networks");
const { DEPOSIT_PAUSE, allDepositsPaused, depositsPaused, DEPOSITS_PAUSED_MESSAGE } = await import("../src/lib/depositsPause");
const { callTool } = await import("../src/lib/mcpRemote/tools");
let n = 0;

const all = nets.NETWORK_KEYS.map((k) => nets.getNetwork(k));
const mainnets = all.filter((x) => !x.testnet);
const testnets = all.filter((x) => x.testnet);
assert.ok(mainnets.length >= 4, "the EVM mainnets are listed");

// ------------------------------------------------------------------ every new deposit
const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
{
  DEPOSIT_PAUSE.all = true;
  process.env.NEXT_PUBLIC_DEPOSITS_OPEN = "1";
  for (const net of mainnets) { assert.equal(depositsPaused(net), true, `${net.key}: paused, whatever the setting`); n++; }
  assert.equal(depositsPaused({ testnet: false, proofSystem: "pq" }), true, "a post-quantum vault is paused too");
  assert.deepEqual([allDepositsPaused(false), allDepositsPaused(true)], [true, false], "Solana and Starknet mainnet are paused, a testnet isn't");
  for (const net of testnets) { assert.equal(depositsPaused(net), false, `${net.key}: testnet stays open`); n++; }
  n += 2;

  // the routes that start a bring-in: refused before anything leaves this server
  const real = globalThis.fetch;
  const out: string[] = [];
  globalThis.fetch = (async (i: string | URL | Request) => {
    out.push(i instanceof Request ? i.url : String(i));
    throw new Error("no network in this part");
  }) as typeof fetch;
  try {
    const wallet = "0x1111111111111111111111111111111111111111";
    const solana = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
    const starknet = "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcde";
    const starts: [string, { POST: (r: Request) => Promise<Response> }, unknown][] = [
      ["bridge/quote", await import("../src/app/api/bridge/quote/route"), { network: "base-mainnet", chainId: 42161, symbol: "USDC", amount: "10", recipient: wallet }],
      ["bridge/private", await import("../src/app/api/bridge/private/route"), { network: "base-mainnet", chainId: 42161, symbol: "USDC", amount: "10", recipient: wallet, sender: wallet }],
      ["bridge/solana", await import("../src/app/api/bridge/solana/route"), { chainId: 8453, symbol: "USDC", amount: "10", recipient: solana, asset: "usdc", refundTo: wallet }],
      ["bridge/solana-zcash", await import("../src/app/api/bridge/solana-zcash/route"), { amount: "0.1", recipient: solana, preview: true }],
      ["starknet/cctp/solana", await import("../src/app/api/starknet/cctp/solana/route"), { owner: solana, amount: "10", account: starknet }],
      ["starknet/cctp/relay", await import("../src/app/api/starknet/cctp/relay/route"), { chainId: 4663, symbol: "USDG", amount: "20", account: starknet, sender: wallet }],
    ];
    const ask = (path: string, init: RequestInit = {}) =>
      new Request(`https://www.gloam.trade/api/${path}`, { ...init, headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": "198.51.100.9" } });
    for (const [path, route, body] of starts) {
      const r = await route.POST(ask(path, { method: "POST", body: JSON.stringify(body) }));
      const j = (await r.json()) as { error?: { message?: string } };
      assert.deepEqual([r.status, j.error?.message], [409, DEPOSITS_PAUSED_MESSAGE], `${path}: refused, and says why`);
      n++;
    }
    assert.deepEqual(out, [], "and nothing was asked of a bridge, a network or a screen");

    // one already on its way is still followed: each of these goes out to ask where it stands
    const zcash = await import("../src/app/api/bridge/solana-zcash/route");
    const status = await import("../src/app/api/bridge/status/route");
    const message = await import("../src/app/api/starknet/cctp/message/route");
    const burn = await import("../src/app/api/starknet/cctp/solana/route");
    const follow: [string, Promise<Response>][] = [
      ["Zcash transfer", zcash.GET(ask("bridge/solana-zcash?depositAddress=t1KzZ5n2TPEGYXTZ3WYGL1AYEumEQaRoHaL"))],
      ["Relay order", status.GET(ask(`bridge/status?requestId=0x${"ab".repeat(32)}`))],
      ["Circle transfer", message.GET(ask(`starknet/cctp/message?domain=6&tx=0x${"cd".repeat(32)}`))],
      ["Solana burn", burn.GET(ask("starknet/cctp/solana?signature=abc&lastValid=1"))],
    ];
    for (const [what, answer] of follow) {
      assert.notEqual((await answer).status, 409, `${what}: followed as before`);
      n++;
    }
    n++;
  } finally {
    globalThis.fetch = real;
  }

  // the accounts: a new one is refused where it starts, one already sent is finished
  const starkAccount = src("components/app/StarknetAccount.tsx");
  assert.match(starkAccount, /const starts = "burn" in plan && allDepositsPaused\(STARKNET_NETWORK !== "mainnet"\);/, "Starknet: only a new bring-in counts as a start");
  assert.match(starkAccount, /if \(starts\) throw new Error\(DEPOSITS_PAUSED_MESSAGE\);\n\s*if \("burn" in plan\)/, "and it stops before the wallet is asked");
  assert.match(starkAccount, /if \(allDepositsPaused\(STARKNET_NETWORK !== "mainnet"\)\) throw new Error\(DEPOSITS_PAUSED_MESSAGE\);\n\s*return s\.add\(/, "Starknet: no new add");
  const starkVault = src("components/app/StarknetVault.tsx");
  assert.match(starkVault, /\{sn\.pendingBringIns\.length > 0 && \(/, "a bring-in on its way keeps its Finish button");
  assert.match(starkVault, /const stop = paused \? "Deposits are paused"/, "Starknet: the button says so");
  assert.match(starkVault, /\{!paused && \(\n\s*<aside/, "Starknet: no address to fund");
  const solAccount = src("components/app/SolanaAccount.tsx");
  assert.match(solAccount, /if \(allDepositsPaused\(network !== "mainnet"\)\) throw new Error\(DEPOSITS_PAUSED_MESSAGE\);/, "Solana: no new add");
  const solVault = src("components/app/SolanaVault.tsx");
  assert.match(solVault, /const paused = !sol\.demo && allDepositsPaused\(sol\.network !== "mainnet"\);\n\s*const stop = paused\n\s*\? "Deposits are paused"/, "Solana: the button says so, and a demo runs as before");
  assert.match(starkVault, /id === "shield" && allDepositsPaused\(STARKNET_NETWORK !== "mainnet"\) \? <DepositsPausedLead \/>/, "Starknet: said before an account is opened too");
  assert.match(solVault, /id === "shield" && !sol\.demo && allDepositsPaused\(sol\.network !== "mainnet"\) \? <DepositsPausedLead \/>/, "Solana: the same");
  const solBridge = src("components/app/SolanaBridgeIn.tsx");
  assert.match(solBridge, /const closed = paused && flow\.kind === "form";/, "Solana: a transfer on its way keeps its card");
  assert.match(solBridge, /const showAddress = unpaid && !paused && !retired;/, "Solana: an address nobody may have paid is no longer offered");
  assert.match(src("components/app/BridgeIn.tsx"), /if \(!swap \|\| !recipient \|\| depositsPaused\(network\)\) return null;/, "the swap into the stablecoin, which goes through the bridge, is hidden");
  assert.match(src("components/app/EmbeddedWalletFlow.tsx"), /\{bridge && !paused && \(/, "a new wallet isn't sent to the bridge");
  n += 14;
  delete process.env.NEXT_PUBLIC_DEPOSITS_OPEN;
}

// ------------------------------------------------------------------ the older pause, on the EVM vaults alone
DEPOSIT_PAUSE.all = false;
// Reopened while Relay still has a network off (it brings them back one at a time): the bring-in names
// the route, and never says to try the same one again.
{
  const real = globalThis.fetch;
  const warn = console.warn;
  console.warn = () => {};
  globalThis.fetch = (async (i: string | URL | Request) => {
    const url = i instanceof Request ? i.url : String(i);
    if (!url.startsWith("https://api.relay.link/quote")) throw new Error("no network in this part");
    return Response.json({ message: "Chain Disabled", errorCode: "CHAIN_DISABLED" }, { status: 400 });
  }) as typeof fetch;
  const was = process.env.NEXT_PUBLIC_DEPOSITS_OPEN;
  process.env.NEXT_PUBLIC_DEPOSITS_OPEN = "1";
  try {
    const { POST } = await import("../src/app/api/bridge/quote/route");
    const wallet = "0x1111111111111111111111111111111111111111";
    const r = await POST(
      new Request("https://www.gloam.trade/api/bridge/quote", {
        method: "POST",
        headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": "198.51.100.10" },
        body: JSON.stringify({ network: "base-mainnet", chainId: 42161, symbol: "USDC", amount: "10", recipient: wallet, refundTo: wallet }),
      })
    );
    const j = (await r.json()) as { error?: { message?: string } };
    assert.deepEqual(
      [r.status, j.error?.message],
      [503, "The bridge from Arbitrum to Base is paused right now. Pay from another network, or try again later."],
      "a network Relay still has off is named"
    );
    n++;
  } finally {
    globalThis.fetch = real;
    console.warn = warn;
    if (was === undefined) delete process.env.NEXT_PUBLIC_DEPOSITS_OPEN;
    else process.env.NEXT_PUBLIC_DEPOSITS_OPEN = was;
  }
}
for (const net of mainnets) { assert.equal(depositsPaused(net), true, `${net.key}: paused`); n++; }
for (const net of testnets) { assert.equal(depositsPaused(net), false, `${net.key}: testnet stays open`); n++; }
process.env.NEXT_PUBLIC_DEPOSITS_OPEN = "1";
for (const net of mainnets) { assert.equal(depositsPaused(net), false, `${net.key}: reopened by the switch`); n++; }
delete process.env.NEXT_PUBLIC_DEPOSITS_OPEN;

const ctx = { origin: "https://www.gloam.trade", ip: "127.0.0.1" };
const tool = async (args: Record<string, unknown>) => {
  const r = await callTool("gloam_plan_deposit", args, ctx);
  return { isError: Boolean(r.isError), text: (r.content[0] as { text: string }).text };
};
const paused = await tool({ network: mainnets[0]!.key });
assert.equal(paused.isError, true, "no deposit plan on a paused mainnet");
assert.ok(paused.text.includes(DEPOSITS_PAUSED_MESSAGE), "and it says why");
n += 2;
if (testnets[0]) {
  const open = await tool({ network: testnets[0].key });
  assert.equal(open.isError, false, "a testnet still gets a plan");
  n++;
}

assert.ok(!/—/.test(DEPOSITS_PAUSED_MESSAGE), "no em dash in the copy");
const shield = readFileSync(new URL("../src/components/app/ShieldView.tsx", import.meta.url), "utf8");
assert.match(shield, /const paused = !demo && depositsPaused\(network\);/, "Add reads the pause (a demo runs as before)");
assert.match(shield, /function validate\(\): string \| null \{\n\s*if \(paused\) return DEPOSITS_PAUSED_MESSAGE;/, "no deposit goes out while paused");
assert.match(shield, /: paused\n\s*\? "Deposits are paused"/, "the button says so");
assert.match(shield, /\{!paused && bridgeVisible\(network\)/, "the bring-in card is hidden");
const bridge = readFileSync(new URL("../src/app/api/bridge/private/route.ts", import.meta.url), "utf8");
assert.match(bridge, /if \(depositsPaused\(network\)\) return fail\(409, DEPOSITS_PAUSED_MESSAGE\);/, "the private bring-in API refuses");
n += 6;

console.log(`${n} deposits-pause checks passed`);
