// Copied from app/src/lib/stellarPrivate/deployment.ts by scripts/vendor-stellar.mjs. Edit it there.
import type { StellarNetwork } from "./stellarNet.js";

export const LEGACY_VAULT = {
  "network": "testnet",
  "contract": "CCWABGPSFMBHPMX2NM6IYGHMCNETJF6DCBNXLNGECCMCF5JMP3Y4QCPX",
  "ledger": 6297647,
  "tx": "c135f09a9f31a5bcfc1f322781ac71248f48d2b3d707cee2a98c2a2ed922f78a",
  "assets": {
    "XLM": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    "USDC": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
  },
  "verifiers": {
    "shield": "CBOGOFKXQBURSPNLBACTZF574DZAYPNARHBGO3ELTG3SRJ6AF32MBDEH",
    "transfer": "CCSQD2FCI7L4NGYRWWW6KCOWRG3LY6JFM6UXAFCB7GENR47NDLMGRXCC",
    "unshield": "CBAFEO2BFYLELHBOIM6JS4LYNDVBAPN74GTOTIDO4E6FHONVGM5VTDZL"
  },
  "combine": "CBOELV5HW3IT7DG7S3XUU6SKM7ZGFWKWA72VWPKWW6IDPRQ6HEZZURXX",
  "code_hash": "68487ef49106096ef6d48f8972b8daebb7c590974405e5c5b5d1f9336b738b50",
  "owner": "GACQCKTYW7D5TYVICQ5MFH3SD64HCSO4AFNBVGQ2D3LY2MJBOSQPGD26"
} as const;

/** The 17 December app vault: withdrawal only since 20 December. */
export const PREVIOUS_VAULT = {
  "network": "testnet",
  "contract": "CD4FDXTNLNC3RPNFW4V2EWZCKWM3MJTHQPI6Z77OW7OHTLNG6465XJN3",
  "ledger": 6300168,
  "tx": "bc3a4a5868a785030b03b7dc7c35cb7f9361ea8b2846c709b5612d110c04e858",
  "assets": {
    "XLM": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    "USDC": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
  },
  "verifiers": {
    "shield": "CBOGOFKXQBURSPNLBACTZF574DZAYPNARHBGO3ELTG3SRJ6AF32MBDEH",
    "transfer": "CCDVQVRCZA3LNAOCKIDIRHFPLNNW5U3OW3WJQRKOWMKES7ZTGAHZ77D6",
    "unshield": "CBAFEO2BFYLELHBOIM6JS4LYNDVBAPN74GTOTIDO4E6FHONVGM5VTDZL"
  },
  "combine": "CDD4NZG7NEOKSTW35MUVI5O4ZQ6DTZ47MOBGU74CJCVXARMBYUYN62D6",
  "code_hash": "2740d0797200b5ba8403f3f2f90a8fed0c1d564ed549a7fd5daeaa25102800c9",
  "verifier_code_hash": "230bce31aaa2b9e973ac30ebbc0e3b34d9908eea602a9c7dc360634c9a500c87",
  "owner": "GDUEMWCCBMARZJHNFGSU6CR5PJTGV474GQFVX4JSZBQGABCIHUYBC245"
} as const;

/** The app vault of 20 to 23 December, before payrolls: withdrawal only since. */
export const DECEMBER_VAULT = {
  "network": "testnet",
  "contract": "CA27TNJSGLLOL2BJ2DAS3HLTLB4Z6TGZS2AIRZMECC2UHN6CVXXUYRXS",
  "ledger": 6339826,
  "tx": "8ab8f5801282885c873a633cb1d7457db59e5935be3f98607982c6944cf57207",
  "assets": {
    "XLM": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    "USDC": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
  },
  "verifiers": {
    "shield": "CCCACTBLIY5IF5PG6FZRYLERNJKLLX4KBZZY2QA7PXIWPHGBRM2CML4M",
    "transfer": "CBNH74U3OUAIP2TB5XWOV6FJSPRBE5BNARENQDUZTR2KIWCTTAPY7QJQ",
    "unshield": "CD7SJQSF5ONKRU67KYBB7NHTVFTZSZW4WIA2JMPFUWJ2RWTSEDJSYTJZ"
  },
  "combine": "CCHQFP22GXPSEKDX6O67JB3MWSHFA66KXLC2AXALX3CVXVDZQIRVSCON",
  "code_hash": "a063ff2b4508ad607da636bcbd7f9d4db68d4d138cf71e3caae970b66f08da05",
  "verifier_code_hash": "e4f30cfcb6cf14f8ed95596644efce4551c196281f0500cbe89e6ae089642bad",
  "owner": "GCV4YYLLWXBL4KT5HHQQE5CST2TJ7NA5KYO7CPLGDBX4NX2MRLHPJ63O"
} as const;

/** The current app vault: the mainnet build of the Stellar vault and verifiers, on testnet. */
export const TEST_VAULT = {
  "network": "testnet",
  "contract": "CDFAOUIUALKTSGAS67YK67QQIEIMRRGRMC7RMBMW3QQPLJD4656CNJ5X",
  "ledger": 6405575,
  "tx": "3dd708a945d9457305687b2a9586671417802df47cc23b0efa9edf6964ef589b",
  "assets": {
    "XLM": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    "USDC": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
  },
  "verifiers": {
    "shield": "CBZ67WABQRT4Q3IWB5IZSZEMGR6B6YSSJQUU6KBH57TJCNZ3643NEJY2",
    "transfer": "CBPAHRMLLEBKSPJKCUEW5YFXDOQLG7JS2W44A5XJMMOWCGQ673CUD57H",
    "unshield": "CDNK6VMXBMSHQBRGDTZYNNCMZCZ4ISL2SQCYKTWQD2VAOKS6W6KMRK3A"
  },
  "combine": "CB372RLVT2TAOIYYGWWIRZLRQG357FBXOTDTDLSC7NSVNQO42Q7JHD2R",
  "payroll": "CCZOURUDARZZGI4ZYQZ34TDJMP6Y3LJ4VJ5QCIXNQUOWAT7FPLVWTJUN",
  "code_hash": "efa140babe33271bd4340588d0ce50a543d6bf28b8af87ceac354396145a2f04",
  "verifier_code_hash": "c12f11088f5403b57df8c6f707c87608dfdd16fde8c5739f9943172f43b5f62a",
  "owner": "GBCKH55KYX52TNEETBZQ7Z4X35KQOSRXASJZTMU35VVT6HGSFFW72ZYE"
} as const;

/**
 * The mainnet vault, once it is deployed: gloam-stellar's deploy/mainnet/deployment.json, put here
 * by scripts/pin-stellar-vault.mts, which checks it against the network first. While this is null
 * nothing in the app can reach Stellar mainnet, whatever the environment says.
 */
export const MAIN_VAULT: StellarVault | null = null;

export type StellarSymbol = "XLM" | "USDC";
export type StellarVault = {
  readonly network: StellarNetwork;
  readonly contract: string;
  /** The ledger it was deployed in: history starts here. */
  readonly ledger: number;
  readonly tx: string;
  /** What it lists. Mainnet lists USDC only. */
  readonly assets: Readonly<Partial<Record<StellarSymbol, string>>>;
  readonly verifiers: { readonly shield: string; readonly transfer: string; readonly unshield: string };
  readonly combine: string;
  /** The verifier of payroll proofs, on a vault that takes them. */
  readonly payroll?: string;
  readonly code_hash: string;
  readonly verifier_code_hash?: string;
  readonly owner: string;
};
/**
 * Every pinned testnet vault, the current one first. Only TEST_VAULT takes deposits and payments;
 * a backup for an earlier one opens withdrawal only. Backup checksums select one of these
 * contracts. Never take a contract address from the backup, a URL or a signing request.
 */
export const VAULTS: readonly StellarVault[] = [TEST_VAULT, DECEMBER_VAULT, PREVIOUS_VAULT, LEGACY_VAULT];

/** The vault that takes deposits and payments on `network`, or null while there is none. */
export function currentVault(network: StellarNetwork): StellarVault | null {
  return network === "mainnet" ? MAIN_VAULT : TEST_VAULT;
}

/** The pinned vault at `contract`, whichever network it is on. */
export function pinnedVault(contract: string): StellarVault | null {
  return [...VAULTS, ...(MAIN_VAULT ? [MAIN_VAULT] : [])].find(v => v.contract === contract) ?? null;
}

/**
 * Whether Stellar is on here. Testnet has its own switch and its own screen, apart from the
 * app's real balances. Mainnet needs both its switch and a pinned vault.
 */
export function stellarOn(network: StellarNetwork): boolean {
  return network === "mainnet"
    ? process.env.NEXT_PUBLIC_STELLAR_ENABLED === "1" && MAIN_VAULT !== null
    : process.env.NEXT_PUBLIC_STELLAR_TESTNET === "1";
}

/**
 * The Stellar network in the app's own network list, or null while there is none there. Mainnet
 * once it is on. For trying the real screens before that, NEXT_PUBLIC_STELLAR_APP_TESTNET=1 (with
 * the testnet switch) lists the testnet vault instead, named as testnet: never on gloam.trade.
 */
export const STELLAR_APP: StellarNetwork | null = stellarOn("mainnet")
  ? "mainnet"
  : stellarOn("testnet") && process.env.NEXT_PUBLIC_STELLAR_APP_TESTNET === "1"
    ? "testnet"
    : null;
/** What the app calls it. */
export const STELLAR_NAME = STELLAR_APP === "testnet" ? "Stellar testnet" : "Stellar";
