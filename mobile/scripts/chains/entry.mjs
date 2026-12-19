/**
 * The chains engine: Gloam's private accounts on Solana (Helius Privacy Rings)
 * and Starknet (StarkWare's privacy pool), run inside a hidden WebView
 * (src/money/chains) because both need what Hermes lacks: WebAssembly (the
 * Poseidon hasher), WebCrypto (HPKE to the prover, OHTTP discovery) and
 * streaming fetch. Bundled by scripts/vendor-chains.mjs into one script; never
 * part of the app's own JavaScript bundle.
 *
 * The page lives under gloam.trade's origin, so the SDKs call Gloam's own routes
 * (/api/solana/*, /api/starknet/*) as gloam.trade does. Seeds come in from the
 * app per request and stay in this page's memory only while an account is open.
 *
 * Requests are high level ({ op, ... }); bigints travel as decimal strings and
 * bytes as hex.
 */
import {
  SOLANA_ASSETS,
  SOLANA_RINGS_SOL_MINT,
  closeSolanaAccount,
  solanaErrorMessage,
  solanaRingsClient,
  syncSolanaAccount,
} from '@gloamtrade/sdk/solana';
import { STARKNET_ASSETS, closeStarknetAccount, openStarknetAccount, starknetBalances, starknetErrorMessage } from '@gloamtrade/sdk/starknet';
import { LocalKeys, ShieldedKeypair, SigningKey, Wallet, initializePoseidon, loadPersistedWallet, walletSnapshotCipher } from '@heliuslabs/spr';
import { getSplAssetRegistryAddress } from '@heliuslabs/spr/addresses';
import { decodeSplAssetRegistry } from '@heliuslabs/spr/interface';

const HEX = /^[0-9a-f]{64}$/;

function seedBytes(hex) {
  if (typeof hex !== 'string' || !HEX.test(hex)) throw new Error('That private account key is malformed.');
  return Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
}

const big = (v) => (typeof v === 'bigint' ? v.toString() : v);

/* ------------------------------------------------------------------ Solana */

/** Open accounts by the app's id for them: { account, snapshot }. */
const solana = new Map();

function noMainWallet() {
  throw new Error('Adding from a public wallet is not on the phone yet.');
}

/** Tell the Rings wallet the asset ids of the listed tokens (as @gloamtrade/sdk/solana knowAssets does). */
async function knowAssets(account) {
  for (const a of SOLANA_ASSETS[account.network]) {
    if (!a.mint) continue;
    try {
      const acct = await account._.client.getAccount(await getSplAssetRegistryAddress(a.mint));
      if (!acct?.data?.length) continue;
      const reg = decodeSplAssetRegistry(acct.data);
      if (reg.mint === a.mint) account._.rings.ensureAsset(reg.assetId, reg.mint);
    } catch {
      // read again on the next open; the sync can still name it
    }
  }
}

/**
 * The same account @gloamtrade/sdk/solana openSolanaAccount makes, from the
 * account's 32-byte seed instead of a wallet's signature (a Gloam wallet's root
 * or a kept seed handed over by gloam.trade). `snapshot` is the sealed state the
 * app kept from the last sync, so this one only reads what is new.
 */
async function openSolana(req) {
  const network = req.network === 'devnet' ? 'devnet' : 'mainnet';
  const old = solana.get(req.id);
  if (old) return { address: old.account.address };
  await initializePoseidon();
  const bytes = seedBytes(req.seed);
  let keypair;
  try {
    keypair = ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(bytes));
  } finally {
    bytes.fill(0);
  }
  const opts = { network, baseUrl: location.origin };
  const client = await solanaRingsClient(opts);
  const keys = LocalKeys.fromKeypair(keypair, client.proofService);
  const entry = { account: null, snapshot: typeof req.snapshot === 'string' ? req.snapshot : undefined, changed: false };
  const store = {
    load: async () => entry.snapshot,
    save: async (s) => {
      entry.snapshot = s;
      entry.changed = true;
    },
  };
  let saved;
  try {
    saved = await loadPersistedWallet({ store, cipher: walletSnapshotCipher(keypair) });
  } catch {
    saved = undefined; // a snapshot this account can't open: start over
  }
  const rings = saved ?? new Wallet({ identity: keypair.shieldedAddress() });
  const address = keypair.toSolanaSigner().address;
  const wallet = { address, signMessage: noMainWallet, signTransaction: noMainWallet };
  entry.account = { network, index: 0, mainAddress: address, address, _: { opts, wallet, keypair, keys, rings, client, store } };
  await knowAssets(entry.account);
  solana.set(req.id, entry);
  return { address };
}

function solanaOf(id) {
  const e = solana.get(id);
  if (!e) throw new Error('That Solana account is not open.');
  return e;
}

/** Sync, then each listed asset's private balance, and the sealed snapshot if it changed. */
async function solanaBalances(req) {
  const e = solanaOf(req.id);
  e.changed = false;
  await syncSolanaAccount(e.account);
  const byMint = new Map(e.account._.rings.balances(true).map((b) => [b.mint, b.amount]));
  const balances = {};
  for (const a of SOLANA_ASSETS[e.account.network]) balances[a.id] = big(byMint.get(a.mint ?? SOLANA_RINGS_SOL_MINT) ?? 0n);
  return { balances, snapshot: e.changed ? e.snapshot : null };
}

/** The synced private history, newest first: what the Rings wallet keeps offline. */
function solanaHistory(req) {
  const e = solanaOf(req.id);
  const assets = SOLANA_ASSETS[e.account.network];
  const rows = e.account._.rings.privateTransactions().map((t) => {
    const asset = assets.find((a) => (a.mint ?? SOLANA_RINGS_SOL_MINT) === t.asset);
    return {
      signature: t.id.signature,
      slot: big(t.id.slot),
      index: t.id.index,
      kind: t.kind,
      direction: t.direction,
      asset: asset?.id ?? null,
      mint: t.asset,
      amount: big(t.amount),
    };
  });
  rows.sort((a, b) => (BigInt(b.slot) > BigInt(a.slot) ? 1 : BigInt(b.slot) < BigInt(a.slot) ? -1 : b.index - a.index));
  return { rows };
}

function closeSolana(req) {
  const e = solana.get(req.id);
  if (e) closeSolanaAccount(e.account);
  solana.delete(req.id);
  return { closed: true };
}

/* ------------------------------------------------------------------ Starknet */

const starknet = new Map();

async function openStarknet(req) {
  const old = starknet.get(req.id);
  if (old) return { address: old.address };
  const seed = seedBytes(req.seed);
  try {
    const account = await openStarknetAccount({ seed, network: 'mainnet', baseUrl: location.origin });
    starknet.set(req.id, account);
    return { address: account.address };
  } finally {
    seed.fill(0);
  }
}

function starknetOf(id) {
  const a = starknet.get(id);
  if (!a) throw new Error('That Starknet account is not open.');
  return a;
}

async function starknetBalancesOp(req) {
  const account = starknetOf(req.id);
  const got = await starknetBalances(account);
  const balances = {};
  for (const a of STARKNET_ASSETS[account.network]) {
    const b = got[a.id];
    balances[a.id] = { private: big(b?.private ?? 0n), public: big(b?.public ?? 0n) };
  }
  return { balances };
}

function closeStarknet(req) {
  const a = starknet.get(req.id);
  if (a) closeStarknetAccount(a);
  starknet.delete(req.id);
  return { closed: true };
}

/* ------------------------------------------------------------------ bridge */

const ops = {
  ping: async () => ({ ok: true, wasm: typeof WebAssembly === 'object', subtle: Boolean(globalThis.crypto?.subtle) }),
  'solana.open': openSolana,
  'solana.balances': solanaBalances,
  'solana.history': solanaHistory,
  'solana.close': closeSolana,
  'starknet.open': openStarknet,
  'starknet.balances': starknetBalancesOp,
  'starknet.close': closeStarknet,
};

window.gloamChains = {
  handle(req) {
    const op = ops[req?.op];
    if (!op) return Promise.reject(new Error(`Unknown chains request: ${req?.op}`));
    const chain = String(req.op).split('.')[0];
    return Promise.resolve()
      .then(() => op(req))
      .catch((e) => {
        throw new Error(chain === 'solana' ? solanaErrorMessage(e) : chain === 'starknet' ? starknetErrorMessage(e) : String(e?.message ?? e));
      });
  },
};
