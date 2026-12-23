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
  /** Every token Add takes there, with its balance; one whose own read failed is left out. */
  tokens: { address: Address; raw: bigint }[];
  /** The gas coin, where a wallet holds one (Tempo and Arc pay fees in a stablecoin); null when that read failed. */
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
    // Elysium has no Multicall3: a handful of small reads, one each
    const read = (p: Promise<unknown>): Promise<Read> => p.then((result) => ({ status: "success", result }), () => ({ status: "failure" }));
    const [each, bal] = await Promise.all([
      Promise.all(calls.map((c) => read(client.readContract(c as Parameters<typeof client.readContract>[0])))),
      readsCoin ? read(client.getBalance({ address: wallet })) : null,
    ]);
    res = each;
    coin = bal;
  }
  // allowFailure also swallows an RPC that never answered: that is a failed read, not an empty wallet
  if (res.length === 0 || res.every((r) => r.status === "failure")) throw new Error(`no answer from ${net.key}`);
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
