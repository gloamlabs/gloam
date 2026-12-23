/**
 * What a wallet holds of what Add takes, on one network: each token's balance,
 * the gas coin's, and the live deposit limits of the assets that open with one
 * (lib/tokens limitGatedAssetsFor), so nothing is offered that the vault would
 * refuse. One call where the chain has Multicall3. Read-only, and it never asks
 * the wallet anything.
 */
import { erc20Abi, parseAbi, type Address } from "viem";
import type { GloamNetwork } from "./networks";
import { publicClientFor } from "./rhClient";
import { nativeGasReserve, shieldPoolAbi } from "./shield";
import { addableTokensFor, isNativeAddable, limitGatedAssetsFor, openGatedFromReads, shieldTokensFor } from "./tokens";

const ETH_BALANCE_ABI = parseAbi(["function getEthBalance(address) view returns (uint256)"]);

export type WalletOnNetwork = {
  /** Every token Add takes there, with its balance. */
  tokens: { address: Address; raw: bigint }[];
  /** The gas coin; null on Tempo and Arc, where the fee is paid in a stablecoin and there is no coin to read. */
  native: bigint | null;
  /** What Add would take of the gas coin: the balance over what a deposit keeps back, 0 where Add doesn't take it. */
  nativeAddable: bigint;
};

/** Tempo and Arc: the network fee is paid in a stablecoin, so there is no coin to read. */
export const feeInStablecoin = (net: Pick<GloamNetwork, "family">): boolean => net.family === "tempo" || net.family === "arc";

export async function readWalletOn(net: GloamNetwork, wallet: Address): Promise<WalletOnNetwork> {
  const listed = shieldTokensFor(net.chainId).filter((t) => !t.delisted);
  const gated = limitGatedAssetsFor(net.chainId);
  const pool = gated.length ? net.pool : null;
  const client = publicClientFor(net);
  const calls = [
    ...listed.map((t) => ({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [wallet] }) as const),
    ...(pool
      ? [
          { address: pool, abi: shieldPoolAbi, functionName: "depositLimitsOn" } as const,
          ...gated.map((t) => ({ address: pool, abi: shieldPoolAbi, functionName: "depositLimit", args: [t.address as Address] }) as const),
        ]
      : []),
  ];
  const multicall3 = net.chain.contracts?.multicall3?.address;
  const readsCoin = !feeInStablecoin(net);
  type Read = { status: "success"; result: unknown } | { status: "failure" };
  let res: Read[];
  let coin: Read | null = null;
  if (multicall3) {
    const all: Read[] = await client.multicall({
      allowFailure: true,
      // everything in one call, not one per kilobyte
      batchSize: 16_384,
      contracts: [...calls, ...(readsCoin ? [{ address: multicall3, abi: ETH_BALANCE_ABI, functionName: "getEthBalance", args: [wallet] } as const] : [])],
    });
    res = all.slice(0, calls.length);
    coin = readsCoin ? (all[calls.length] ?? null) : null;
  } else {
    // Elysium has no Multicall3, and its RPC refuses part of a burst (seven at once lost one to three): three at a time, each tried twice
    const read = async (ask: () => Promise<unknown>): Promise<Read> => {
      for (let tries = 0; ; tries++) {
        try {
          return { status: "success", result: await ask() };
        } catch {
          if (tries === 1) return { status: "failure" };
          await new Promise((r) => setTimeout(r, 400));
        }
      }
    };
    const asks: (() => Promise<unknown>)[] = calls.map((c) => () => client.readContract(c as Parameters<typeof client.readContract>[0]));
    if (readsCoin) asks.push(() => client.getBalance({ address: wallet }));
    const all: Read[] = [];
    for (let i = 0; i < asks.length; i += 3) all.push(...(await Promise.all(asks.slice(i, i + 3).map(read))));
    res = all.slice(0, calls.length);
    coin = readsCoin ? (all[calls.length] ?? null) : null;
  }
  // Part of an answer is not an answer: a balance or a limit that didn't come back would read as money that isn't
  // there, so the whole network counts as failed (never as empty, and never as only what did come back).
  if (res.length < calls.length || res.some((r) => r.status === "failure") || (readsCoin && coin?.status !== "success")) throw new Error(`no full answer from ${net.key}`);
  const value = <T,>(i: number): T | undefined => {
    const r = res[i];
    return r?.status === "success" ? (r.result as T) : undefined;
  };

  const native = coin?.status === "success" ? (coin.result as bigint) : null;
  const limitsOn = pool ? value<boolean>(listed.length) : undefined;
  const open = openGatedFromReads(gated, limitsOn, gated.map((_, i) => (pool ? value<readonly [bigint, bigint]>(listed.length + 1 + i) : undefined)));

  const takes = new Set(addableTokensFor(net.chainId, open).map((t) => t.address.toLowerCase()));
  const tokens = listed.flatMap((t, i) => {
    const raw = value<bigint>(i);
    return raw !== undefined && takes.has(t.address.toLowerCase()) ? [{ address: t.address, raw }] : [];
  });
  const reserve = nativeGasReserve(net.chainId);
  const nativeAddable = native !== null && isNativeAddable(net.chainId, open) && native > reserve ? native - reserve : 0n;
  return { tokens, native, nativeAddable };
}
