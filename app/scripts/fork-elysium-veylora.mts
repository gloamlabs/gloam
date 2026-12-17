/**
 * VEYLORA into Elysium's post-quantum vault, on a local anvil fork of Elysium
 * mainnet, before anything is queued for real:
 *
 *  1. the token is a clone of the same Montra token contract as CLOAK (same
 *     runtime code), which fork-elysium-cloak proved untaxed on plain transfers;
 *  2. the exact queueChange the controller sends through the vault's owner guard
 *     (setDepositLimit(VEYLORA, 10,000,000, 100,000,000)); it can't run early;
 *  3. after the 3-day notice, executeChange with the same bytes sets the limit;
 *  4. the pull a deposit makes (transferFrom, holder to vault) lands whole, and
 *     VEYLORA leaving the vault (as a cash out pays) arrives whole.
 *
 * A deposit proof doesn't depend on the asset, and CLOAK's deposits into this
 * vault already run, so this checks only what is new: the limit and the token.
 * Nothing is broadcast to the real chain: anvil impersonates every account.
 *
 * Run from app/ (needs foundry's anvil): ../mcp/node_modules/.bin/tsx scripts/fork-elysium-veylora.mts
 */
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { createPublicClient, encodeFunctionData, formatUnits, http, parseAbi, parseUnits, toHex, type Address, type Hex, type PublicClient } from "viem";

const PORT = 8796;
const url = `http://127.0.0.1:${PORT}`;
/** The post-quantum vault, where new deposits go since 9 Dec 2026, and its guard. */
const VAULT: Address = "0x10c4B04c78C9d4713877f36F0dEd13ac61F487e1";
const GUARD: Address = "0xC476553eD6D41CeFf5C298AA70A66573077dDAc3";
const CONTROLLER: Address = "0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8";
const VEYLORA: Address = "0xDC81D7174281d124613b2F3ADd080077F776575D";
const CLOAK: Address = "0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877";
/** A holder with about 10,000,000 VEYLORA on 17 Dec 2026. */
const HOLDER: Address = "0xae4dc447bc28036f4464a6622a86ebe7dbe4de76";
const RECEIVER: Address = "0x00000000000000000000000000000000be110a00";
const PER = parseUnits("10000000", 18);
const TOTAL = parseUnits("100000000", 18);

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error("FAIL:", m);
    process.exit(1);
  }
  checks++;
  console.log(`ok  ${m}`);
};

const anvil = spawn(`${homedir()}/.foundry/bin/anvil`, ["--fork-url", "https://rpc.elysium.kinetiq.xyz", "--port", String(PORT), "--timeout", "90000", "--retries", "12", "--silent"], { stdio: "ignore" });
process.on("exit", () => anvil.kill("SIGTERM"));
const client = createPublicClient({ transport: http(url, { timeout: 180_000 }) }) as PublicClient;
const raw = (method: string, params: unknown[] = []) => client.request({ method: method as never, params: params as never }) as Promise<unknown>;
for (let i = 0; ; i++) {
  try {
    await client.getChainId();
    break;
  } catch (e) {
    if (i > 90) throw e;
    await new Promise((r) => setTimeout(r, 1000));
  }
}
await raw("evm_mine");
for (const a of [CONTROLLER, HOLDER, VAULT]) {
  await raw("anvil_impersonateAccount", [a]);
  await raw("anvil_setBalance", [a, toHex(parseUnits("10", 18))]);
}

const vaultAbi = parseAbi(["function setDepositLimit(address asset, uint128 perDeposit, uint128 total)", "function depositLimit(address) view returns (uint128, uint128)", "function owner() view returns (address)"]);
const guardAbi = parseAbi(["function queueChange(bytes call) returns (bytes32 id, uint256 eta)", "function executeChange(bytes call)", "function controller() view returns (address)"]);
const tokenAbi = parseAbi([
  "function approve(address,uint256) returns (bool)",
  "function transfer(address,uint256) returns (bool)",
  "function transferFrom(address,address,uint256) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
]);

async function tx(from: Address, to: Address, data: Hex) {
  const hash = (await raw("eth_sendTransaction", [{ from, to, data, gas: toHex(3_000_000n) }])) as Hex;
  await raw("evm_mine").catch(() => {});
  return client.waitForTransactionReceipt({ hash });
}
const read = <T,>(address: Address, abi: typeof tokenAbi | typeof vaultAbi | typeof guardAbi, functionName: string, args: unknown[] = []) =>
  client.readContract({ address, abi, functionName, args } as never) as Promise<T>;
const bal = (who: Address) => read<bigint>(VEYLORA, tokenAbi, "balanceOf", [who]);
const fmt = (v: bigint) => Number(formatUnits(v, 18)).toLocaleString("en-US");

console.log(`Elysium fork at block ${(await client.getBlock()).number}, vault ${VAULT}`);

// 1. the token
ok((await read<string>(VEYLORA, tokenAbi, "symbol")) === "VEYLORA" && (await read<number>(VEYLORA, tokenAbi, "decimals")) === 18, "VEYLORA, 18 decimals");
ok((await read<bigint>(VEYLORA, tokenAbi, "totalSupply")) <= parseUnits("1000000000", 18), "supply at most 1,000,000,000");
const [code, cloakCode] = await Promise.all([client.getCode({ address: VEYLORA }), client.getCode({ address: CLOAK })]);
ok(code !== undefined && code === cloakCode, "the same runtime code as CLOAK: a clone of the same Montra token contract");
ok((await read<Address>(VAULT, vaultAbi, "owner")).toLowerCase() === GUARD.toLowerCase(), "the vault is owned by the guard");
ok((await read<Address>(GUARD, guardAbi, "controller")).toLowerCase() === CONTROLLER.toLowerCase(), "the guard's controller is the one that queues");
const [per0, total0] = await read<readonly [bigint, bigint]>(VAULT, vaultAbi, "depositLimit", [VEYLORA]);
ok(per0 === 0n && total0 === 0n, "VEYLORA's limit is 0 / 0 today: the vault refuses it until the change runs");

// 2-3. queue through the guard, the notice, execute
const call = encodeFunctionData({ abi: vaultAbi, functionName: "setDepositLimit", args: [VEYLORA, PER, TOTAL] });
const queueData = encodeFunctionData({ abi: guardAbi, functionName: "queueChange", args: [call] });
const executeData = encodeFunctionData({ abi: guardAbi, functionName: "executeChange", args: [call] });
console.log(`to the guard ${GUARD}, from the controller:\n  queue   ${queueData}\n  execute ${executeData}`);
ok((await tx(CONTROLLER, GUARD, queueData)).status === "success", "the controller queues setDepositLimit(VEYLORA, 10,000,000, 100,000,000) through the guard");
ok((await tx(CONTROLLER, GUARD, executeData)).status === "reverted", "it can't run before the 3-day notice is over");
await raw("evm_increaseTime", [3 * 24 * 3600 + 60]);
await raw("evm_mine");
const ran = await tx(CONTROLLER, GUARD, executeData);
const [per, total] = await read<readonly [bigint, bigint]>(VAULT, vaultAbi, "depositLimit", [VEYLORA]);
ok(ran.status === "success" && per === PER && total === TOTAL, `after 3 days executeChange runs: ${fmt(per)} per deposit, ${fmt(total)} in total`);

// 4. the deposit's pull, and a cash out's push, land whole
const amount = parseUnits("100000", 18);
const vaultBefore = await bal(VAULT);
ok((await tx(HOLDER, VEYLORA, encodeFunctionData({ abi: tokenAbi, functionName: "approve", args: [VAULT, amount] }))).status === "success", "a real holder approves the vault for exactly the deposit");
ok((await tx(VAULT, VEYLORA, encodeFunctionData({ abi: tokenAbi, functionName: "transferFrom", args: [HOLDER, VAULT, amount] }))).status === "success", "the vault pulls it, as a deposit does");
ok((await bal(VAULT)) - vaultBefore === amount, "the vault received exactly 100,000 VEYLORA: no tax on the pull");
const out = parseUnits("1234.5", 18);
const sent = await tx(VAULT, VEYLORA, encodeFunctionData({ abi: tokenAbi, functionName: "transfer", args: [RECEIVER, out] }));
ok(sent.status === "success" && (await bal(RECEIVER)) === out, "VEYLORA sent out of the vault (as a cash out pays) arrives whole");

console.log(`fork-elysium-veylora: ${checks} checks passed`);
process.exit(0);
