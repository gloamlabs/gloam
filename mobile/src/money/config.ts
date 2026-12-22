/**
 * The EVM networks whose private balance the phone reads, with the same pools,
 * public RPCs and stablecoins as gloam.trade (app/src/lib/networks.ts, tokens.ts
 * and @gloamtrade/sdk mainnet/elysium/bnb). Names match the app's network list.
 *
 * On 9 December 2026 every one of these networks moved to a new vault that
 * checks post-quantum proofs (web lib/pqVaults, SDK PQ_VAULTS). `pool` is that
 * new vault: new deposits and new notes go there. The vault each network moved
 * from is `legacy`: notes made before the move stay in it and are spent with
 * Groth16 proofs, as before, or moved to the new vault (./move, as on gloam.trade).
 * oldVaultNetwork() is the old vault seen as a network of its own, so every
 * read and spend of an old note goes to the vault the note is in. Both vaults
 * use the same payment message board.
 *
 * Solana (Privacy Rings) and Starknet (STRK20) keep balances in other systems
 * and are read through their own SDK entry points later.
 */
export type MoneyToken = {
  symbol: string;
  address: `0x${string}`;
  decimals: number;
  /**
   * Listed before the vault takes it (web lib/tokens opensWithLimit): its deposit
   * limit is queued through the vault's 3-day notice. Add offers it only while the
   * vault's live limit is open; balances, sends and cash outs never depend on it.
   */
  opensWithLimit?: true;
};

/**
 * A token valued at its market price: `coingecko` is its price id, CoinGecko's
 * (the source gloam.trade uses: lib/tokens coingecko ids), or `mark:<address>` for
 * a token only gloam.trade's own marks price (lib/tokens dexOnly).
 */
export type PricedToken = MoneyToken & { coingecko: string };

/** A payment-message board: where payers post sealed payments for the payee to find (SDK incoming.ts). */
export type MemoBoard = { address: `0x${string}`; deployBlock: bigint };

/** The vault's native coin: address(0) on every chain that holds one. */
const NATIVE = '0x0000000000000000000000000000000000000000';
const nativeOf = (symbol: string, coingecko: string): PricedToken => ({ symbol, address: NATIVE, decimals: 18, coingecko });
const ETH = nativeOf('ETH', 'ethereum');

/** How a vault's proofs are made: Groth16 on BN254 (the old vaults) or the hash-based post-quantum system (the new ones). */
export type ProofSystem = 'groth16' | 'pq';

/** A vault and the block its deploy landed in (where reading its tree can start). */
export type VaultRef = { pool: `0x${string}`; deployBlock: bigint };

export type MoneyNetwork = {
  name: string;
  chainId: number;
  /** gloam.trade's key for this network (its public leaf list: /api/vault-leaves?network=). */
  key: string;
  /** The vault this view reads and spends from: the network's new vault, or the old one (oldVaultNetwork). */
  pool: `0x${string}`;
  /** The block that vault's deploy landed in. */
  deployBlock: bigint;
  /** How that vault's proofs are made. The phone makes both kinds (src/money/prover). */
  proofSystem: ProofSystem;
  /** Which of the network's vaults this view is. */
  vault: 'new' | 'old';
  /** The vault this network moved from, on the new vault's view; null on the old vault's own view. */
  legacy: VaultRef | null;
  /** The router a note moves from the old vault into the new one through (GloamVaultMigrate), here (./move) as on gloam.trade. */
  moveRouter: `0x${string}` | null;
  /** Gloam's swap routers on this network, newest first: the post-quantum router (SDK VAULT_SWAP_PQ_ADDRESS), then the earlier ones. Never a cash-out address. */
  routers: `0x${string}`[];
  rpc: string[];
  /** Stablecoins counted in the balance at a dollar each. */
  stables: MoneyToken[];
  /** Tokens counted at their market price; left out of the balance while no price can be read. */
  priced: PricedToken[];
  memo: MemoBoard | null;
  /** Blocks per log query on the memo board (a range the node refuses is split). */
  logSpan: bigint;
  /** How far back the first memo-board read goes, in seconds. */
  lookbackSec: number;
  /** Where the public RPCs drop old logs: ranges starting more than `recent` blocks back are read through gloam.trade's proxy (./logReads). */
  oldLogs?: { recent: bigint };
  /** The public RPCs in the order log reads try them, where `rpc`'s own order starts with one that drops old logs. */
  logRpc?: string[];
};

const WEEK = 7 * 24 * 3600;

/** The vaults every network used until 9 December 2026 (Groth16): one address on four chains, another on Elysium and BNB Chain. */
const VAULT = '0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194';
const VAULT_2 = '0x89d3042390204f57b8b4F8949D3c2203E4002164';

/**
 * Each network's new vault (post-quantum proofs), the block it landed in, the
 * old vault it moved from with that vault's deploy block, and the move router:
 * @gloamtrade/sdk PQ_VAULTS and AGENTS.md on main. scripts/selftest-pq-vaults
 * checks these against the SDK's table and against each vault on chain.
 */
const MOVED = (p: { pool: `0x${string}`; deployBlock: bigint; router: `0x${string}`; legacy: VaultRef }) => ({
  pool: p.pool,
  deployBlock: p.deployBlock,
  proofSystem: 'pq' as const,
  vault: 'new' as const,
  legacy: p.legacy,
  moveRouter: p.router,
});

export const MONEY_NETWORKS: MoneyNetwork[] = [
  {
    name: 'Robinhood Chain',
    chainId: 4663,
    key: 'robinhood-mainnet',
    ...MOVED({
      pool: '0xc62c2485f9cd4485f506be5f8a897645e7cf387e',
      deployBlock: 133_321_069n,
      router: '0xd484ecdc10d972684cdace683f5312daebaa7b8d',
      legacy: { pool: VAULT, deployBlock: 94_194_599n },
    }),
    routers: ['0x48d21225443146A7614978B24fbf29325c6d99A7', '0xfB347F6Fc7f9069E8B1463E5543beCF0c61A7f3a', '0xfCa1887e77f738ef9C5751974b3f3873d029F2DC', '0x34AB06208586A737Bf1607fa996Bc9162271c52d'],
    rpc: ['https://rpc.mainnet.chain.robinhood.com'],
    stables: [{ symbol: 'USDG', address: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', decimals: 6 }],
    priced: [ETH, { symbol: 'GLOAM', address: '0xDcD885F5c60b3aD49F6D58718696417314e8724d', decimals: 18, coingecko: 'gloam' }],
    memo: { address: '0x01B3172d9900Cb26d57E986429b9b23854c74598', deployBlock: 95_494_392n },
    logSpan: 5_000_000n,
    lookbackSec: WEEK,
  },
  {
    name: 'Tempo',
    chainId: 4217,
    key: 'tempo-mainnet',
    ...MOVED({
      pool: '0x9d32c9412d7766d303f33f8188b786d0ab2d1a09',
      deployBlock: 52_937_341n,
      router: '0xf74f82aaabef64bef8b528eeaff32d88195c76a1',
      legacy: { pool: VAULT, deployBlock: 45_172_561n },
    }),
    routers: ['0x743396D7961c58a142cCC8454F2e00423338c1c3', '0x7D5F25A78757F15E86CEF14D7b244c8d9C4d87f7', '0xfCa1887e77f738ef9C5751974b3f3873d029F2DC'],
    rpc: ['https://rpc.tempo.xyz'],
    stables: [
      { symbol: 'USDC.e', address: '0x20c000000000000000000000b9537d11c60e8b50', decimals: 6 },
      { symbol: 'pathUSD', address: '0x20c0000000000000000000000000000000000000', decimals: 6 },
      { symbol: 'USDT0', address: '0x20c00000000000000000000014f22ca97301eb73', decimals: 6 },
      { symbol: 'OUSD', address: '0x20c0000000000000000000006a37da5c996874be', decimals: 6 },
    ],
    priced: [],
    memo: { address: '0x342E3745967FDB4223902E196Ceb792c15d8C1c4', deployBlock: 45_417_629n },
    logSpan: 100_000n,
    lookbackSec: WEEK,
  },
  {
    name: 'Base',
    chainId: 8453,
    key: 'base-mainnet',
    ...MOVED({
      pool: '0xecba273cbece6b3b26d8f5c95c52a9685fab45c6',
      deployBlock: 67_978_015n,
      router: '0x1600413156a35989233cdfd22a5cf31444f3ad46',
      legacy: { pool: VAULT, deployBlock: 53_109_632n },
    }),
    routers: ['0x5a247cA472021d3C1DB876795072C71F459053f0', '0xFb899A696cc4B82D6fDCE2387e0C8B98A864BA42'],
    rpc: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org'],
    stables: [
      { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 },
      { symbol: 'USDT', address: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', decimals: 6 },
    ],
    priced: [ETH, { symbol: 'EURC', address: '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42', decimals: 6, coingecko: 'euro-coin' }],
    memo: { address: '0xfCa1887e77f738ef9C5751974b3f3873d029F2DC', deployBlock: 53_109_729n },
    // Base makes a block every 0.2 s and its public RPCs answer 50,000 blocks a query: three days back.
    logSpan: 50_000n,
    lookbackSec: 3 * 24 * 3600,
  },
  {
    name: 'Ethereum',
    chainId: 1,
    key: 'ethereum-mainnet',
    ...MOVED({
      pool: '0x0754b84232f18f6718cf4b7fc6463863a7dae51d',
      deployBlock: 26_589_843n,
      router: '0xbb7ff785e5250b8df98d26ec6d6de687eb8bc2e3',
      legacy: { pool: VAULT, deployBlock: 26_276_183n },
    }),
    routers: ['0x14508a97617Fd9b0ac8909F5d09cB98A12911935', '0xe2d8A6f4A64B8Bd204DBDeD1887671686a63D634'],
    rpc: ['https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io'],
    stables: [
      { symbol: 'USDC', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 },
      { symbol: 'USDT', address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', decimals: 6 },
      { symbol: 'USDG', address: '0xe343167631d89B6Ffc58B88d6b7fB0228795491D', decimals: 6 },
      { symbol: 'PYUSD', address: '0x6c3ea9036406852006290770BEdFcAbA0e23A0e8', decimals: 6 },
    ],
    priced: [ETH, { symbol: 'EURC', address: '0x1aBaEA1f7C830bD89Acc67eC4af516284b1bC33c', decimals: 6, coingecko: 'euro-coin' }],
    memo: { address: '0x8699D015087dE6D25d55d5ceB63b34b9d773f135', deployBlock: 26_276_234n },
    // mevblocker answers 10,000 blocks of logs a query, however old; publicnode keeps about that many and refuses the rest.
    logSpan: 10_000n,
    logRpc: ['https://rpc.mevblocker.io', 'https://ethereum-rpc.publicnode.com'],
    lookbackSec: WEEK,
  },
  {
    name: 'Elysium',
    chainId: 99901,
    key: 'elysium-mainnet',
    ...MOVED({
      pool: '0x10c4b04c78c9d4713877f36f0ded13ac61f487e1',
      deployBlock: 20_559_329n,
      router: '0xf693e718f0a5608b435a1de9f9935b728cdf7611',
      legacy: { pool: VAULT_2, deployBlock: 3_248_495n },
    }),
    routers: ['0x1983Ae1eF9310C0E75E75f6cDcaEd68AC286189c', '0x48a5bc3A0B8195Fc5495642A636cb410999AeBD1'],
    rpc: ['https://rpc.elysium.kinetiq.xyz'],
    stables: [{ symbol: 'USDC', address: '0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65', decimals: 6 }],
    priced: [
      nativeOf('HYPE', 'hyperliquid'),
      { symbol: 'KNTQ', address: '0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0', decimals: 18, coingecko: 'kinetiq', opensWithLimit: true },
      // Cloak: no CoinGecko listing yet, so gloam.trade's own marks price it (web lib/tokens dexOnly).
      { symbol: 'CLOAK', address: '0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877', decimals: 18, coingecko: 'mark:0x5ded55d1b995088658fd9cd7c4df7d7005a8d877', opensWithLimit: true },
    ],
    memo: { address: '0xB99DB19CdEAF3779013a75F2Cb7a13d0eecd075a', deployBlock: 6_033_047n },
    logSpan: 5_000_000n,
    lookbackSec: WEEK,
  },
  {
    name: 'BNB Chain',
    chainId: 56,
    key: 'bnb-mainnet',
    ...MOVED({
      pool: '0x0fc0f7748907300c7f518ae6d5da4d501b5888a2',
      deployBlock: 138_264_905n,
      router: '0xd1ac09f16c4a09c6048f4d9cee1322880a868507',
      legacy: { pool: VAULT_2, deployBlock: 134_431_196n },
    }),
    routers: ['0x1Fb7C01bbB88CCd0A6574fA8517B219eE6c081BC'],
    rpc: ['https://bsc-rpc.publicnode.com', 'https://bsc.drpc.org', 'https://1rpc.io/bnb'],
    // Both have 18 decimals on BNB Chain.
    stables: [
      { symbol: 'USDT', address: '0x55d398326f99059fF775485246999027B3197955', decimals: 18 },
      { symbol: 'USDC', address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', decimals: 18 },
    ],
    priced: [nativeOf('BNB', 'binancecoin')],
    memo: { address: '0xb692c86B13f65a123f45cF9A21580b2dDC7B8a79', deployBlock: 134_431_743n },
    // gloam.trade's proxy answers 5,000 blocks of logs a query; publicnode keeps about 9,000 blocks of them.
    logSpan: 5_000n,
    lookbackSec: 3 * 24 * 3600,
    oldLogs: { recent: 8_000n },
  },
];

/** Where gloam.trade lives: the recovery backups, the circuit files and the relay. */
export const GLOAM_ORIGIN = 'https://www.gloam.trade';

/**
 * GloamProofStage (SDK proofStage.ts on main): where the relay writes a
 * post-quantum proof too large for one transaction. The same address on every
 * chain. It passes on any call for anyone, so it is never a cash-out address.
 */
export const PROOF_STAGE = '0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2';

/** The network's new vault (the one new deposits and notes go to), by chain id. */
export function moneyNetwork(chainId: number): MoneyNetwork | undefined {
  return MONEY_NETWORKS.find((n) => n.chainId === chainId);
}

const same = (a: string | null | undefined, b: string | null | undefined) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

/** The old vault of a network that moved, as a network of its own (web lib/pqVaults oldVaultNetwork). Null when there is none. */
export function oldVaultNetwork(net: MoneyNetwork): MoneyNetwork | null {
  if (!net.legacy) return null;
  return { ...net, pool: net.legacy.pool, deployBlock: net.legacy.deployBlock, proofSystem: 'groth16', vault: 'old', legacy: null };
}

/** The network's new vault, from either view. */
export function newVaultNetwork(net: MoneyNetwork): MoneyNetwork {
  return net.vault === 'new' ? net : (moneyNetwork(net.chainId) ?? net);
}

/** Every vault the phone reads, the new ones first then the old ones: each as its own view. */
export function allVaults(nets: MoneyNetwork[] = MONEY_NETWORKS): MoneyNetwork[] {
  return [...nets, ...nets.map(oldVaultNetwork).filter((n): n is MoneyNetwork => n !== null)];
}

/**
 * The vault a note is in, as a network (web lib/cashOutSplit networkOfNote): the
 * new vault's view, or the old vault's for a note made before the move. Undefined
 * for a vault the app doesn't know.
 */
export function networkOfNote(n: { chainId: number; pool: string }, nets: MoneyNetwork[] = MONEY_NETWORKS): MoneyNetwork | undefined {
  const net = nets.find((x) => x.chainId === n.chainId);
  if (!net) return undefined;
  if (same(net.pool, n.pool)) return net;
  if (same(net.legacy?.pool, n.pool)) return oldVaultNetwork(net) ?? undefined;
  return undefined;
}

/** Whether a note is in the vault its network moved from. */
export function inOldVault(n: { chainId: number; pool: string }, nets: MoneyNetwork[] = MONEY_NETWORKS): boolean {
  return networkOfNote(n, nets)?.vault === 'old';
}

/**
 * True when the phone can make this vault's proofs: Groth16 for an old vault,
 * post-quantum for a new one, both in the money engine (src/money/prover).
 */
export const provesOnPhone = (net: Pick<MoneyNetwork, 'proofSystem'>) => net.proofSystem === 'groth16' || net.proofSystem === 'pq';

/** Addresses of this network that are Gloam's own contracts, never a wallet: both vaults, the move router, the swap routers and GloamProofStage. */
export function gloamContractsOn(net: MoneyNetwork): { vaults: string[]; routers: string[]; stage: string } {
  // The chain's own entry, whichever view (or a copy of one) is passed in, so both vaults are always named.
  const home = moneyNetwork(net.chainId) ?? newVaultNetwork(net);
  return {
    vaults: [...new Set([net.pool, home.pool, ...(home.legacy ? [home.legacy.pool] : [])].map((a) => a.toLowerCase()))],
    routers: [...home.routers, ...(home.moveRouter ? [home.moveRouter] : [])],
    stage: PROOF_STAGE,
  };
}
