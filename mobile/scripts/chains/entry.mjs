/**
 * The chains engine: Gloam's private accounts on Solana (Helius Privacy Rings)
 * and Starknet (StarkWare's privacy pool), run inside a hidden WebView
 * (src/money/chains) because both need what Hermes lacks: WebCrypto (HPKE to the
 * prover, OHTTP discovery) and streaming fetch. Bundled by scripts/vendor-chains.mjs into one script; never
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
  SolanaRelayError,
  SolanaTxError,
  cashOutSolana,
  closeSolanaAccount,
  isSolanaAddress,
  paySolanaPrivately,
  registerSolanaAccount,
  solanaEndpoints,
  solanaErrorMessage,
  // exported by scripts/vendor-chains.mjs
  solanaRelayedSend,
  solanaRingsClient,
  solanaTxStatus,
  syncSolanaAccount,
} from '@gloamtrade/sdk/solana';
import {
  STARKNET_ASSETS,
  STARKNET_MAINNET_POOL,
  addToStarknetPrivate,
  cashOutStarknet,
  claimStarknetLink,
  closeStarknetAccount,
  makeStarknetClaimLink,
  openStarknetAccount,
  payStarknetPrivately,
  readStarknetClaimBody,
  readStarknetLink,
  sameStarknetAddress,
  signStarknetOutsideCall,
  starknetBalances,
  starknetClaimLinkUrl,
  starknetEndpoints,
  starknetErrorMessage,
  starknetExplorerTx,
  starknetPayeeState,
  starknetRelayFee,
  starknetRelayStatus,
  // exported by scripts/vendor-chains.mjs
  starknetSteps,
} from '@gloamtrade/sdk/starknet';
import { IndexerDiscoveryProvider, classifyTransaction } from '@starkware-libs/starknet-privacy-sdk';
import { scryptAsync } from '@noble/hashes/scrypt';
import {
  MISTYPED_LINK,
  NEWER_LINK,
  WRONG_PHRASE,
  openLockedSolanaLink,
  openLockedStarknetLink,
  readLockedStarknetBody,
  readSolanaBody,
  solanaBody,
  solanaClaimSeed,
  solanaLinkBody,
  starknetLinkBody as linkBodyOf,
} from '../../src/money/chains/claimLinks.ts';
import { outDeliveryFrom } from '../../src/money/chains/cashOutTo.ts';
import { LEAST_SOL_PUT_BACK, readTokenAccount, tokensAt, waitingAt } from '../../src/money/chains/solanaPublic.ts';
import { SOLANA_TREASURY, solanaAddressProblem, solanaCashOutSplit, starknetAddressProblem } from '../../src/money/chains/rules.ts';
import { LocalKeys, ShieldedKeypair, SigningKey, Wallet, initializePoseidon, loadPersistedWallet, walletSnapshotCipher } from '@heliuslabs/spr';
import { buildDepositTransaction, buildTransferTransaction } from '@heliuslabs/spr/wallet';
import { getSplAssetRegistryAddress } from '@heliuslabs/spr/addresses';
import { decodeSplAssetRegistry } from '@heliuslabs/spr/interface';

import { bringIn } from './cctpIn.ts';
import { cashOutTo, readOutInfo } from './cctpOut.ts';
import { solanaTeam } from './solanaTeam.mjs';
import { starknetTeam } from './starknetTeam.mjs';
import { stellarOps } from './stellar.ts';
import { sureOrNot } from './unsure.ts';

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

/** The SPL Token and Token-2022 programs: what owns a token account or a mint. */
const TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];

/**
 * Whether a cash out can land at `to`, read from Solana (gloam.trade's
 * lib/solanaRecipient): a token account, a mint or a program can't be a
 * destination (no one could sign for the money there). A node that doesn't
 * answer stops the cash out (fail closed).
 */
async function solanaWalletCheck(to) {
  let value;
  try {
    const res = await fetch(solanaEndpoints(location.origin).rpc, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts', params: [[to], { encoding: 'base64', commitment: 'confirmed' }] }),
    });
    const json = await res.json();
    value = json?.result?.value;
  } catch {
    value = undefined;
  }
  if (!Array.isArray(value) || value.length !== 1) throw new Error('Solana is slow to answer. Try again.');
  const a = value[0];
  if (a && (a.executable === true || (typeof a.owner === 'string' && TOKEN_PROGRAMS.includes(a.owner)))) {
    throw new Error("That's a token account or a program, not a wallet. Enter the wallet's own address.");
  }
}

function solanaAssetOf(account, id) {
  const a = SOLANA_ASSETS[account.network].find((x) => x.id === id);
  if (!a) throw new Error('Gloam does not list that token on Solana.');
  return a;
}

function amountOf(v) {
  let n;
  try {
    n = BigInt(v);
  } catch {
    n = 0n;
  }
  if (n <= 0n) throw new Error('Enter an amount.');
  return n;
}

/** A relay refusal after the send may have gone out: say so, so the money isn't sent twice. */
function maybeSent(e) {
  if (e instanceof SolanaRelayError && e.maybeSent) {
    const err = new Error(`${e.message} It may still go through: check the balance before sending again.`);
    err.maybeSent = true;
    throw err;
  }
  throw e;
}

function sent(e, r) {
  return { signature: r.signature, blockhash: r.blockhash, state: r.state, explorer: r.explorer, snapshot: e.changed ? e.snapshot : null };
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,90}$/;

/** Where a sent Solana transaction stands, read once: landed, failed, dropped (it never can land) or pending. */
async function solanaStatus(req) {
  const signature = String(req.signature ?? '');
  const blockhash = String(req.blockhash ?? '');
  if (!BASE58.test(signature) || !BASE58.test(blockhash)) throw new Error('That is not a Solana transaction.');
  const st = await solanaTxStatus({ signature, blockhash }, { network: 'mainnet', baseUrl: location.origin });
  return { state: st.state };
}

/** Pay another Gloam private account on Solana, by its address. Hidden: the token and the amount. */
async function solanaPay(req) {
  const e = solanaOf(req.id);
  const to = String(req.to ?? '').trim();
  const bad = solanaAddressProblem(to, e.account.address) ?? (isSolanaAddress(to) ? null : 'Not a Solana address');
  if (bad) throw new Error(`${bad}. Nothing was sent.`);
  const asset = solanaAssetOf(e.account, req.asset);
  const amount = amountOf(req.amount);
  e.changed = false;
  const r = await paySolanaPrivately(e.account, { to, asset, amount }).catch(maybeSent);
  return sent(e, r);
}

/**
 * Cash out to any Solana wallet, with Gloam's fee as gloam.trade takes it
 * (src/money/chains/rules.ts): the amount less the fee to `to` first, then the
 * fee to the treasury. Once the first lands the cash out is done; a fee that
 * fails to go out is let go, never taken from the balance later.
 */
async function solanaCashOut(req) {
  const e = solanaOf(req.id);
  const to = String(req.to ?? '').trim();
  const bad = solanaAddressProblem(to) ?? (isSolanaAddress(to) ? null : 'Not a Solana address');
  if (bad) throw new Error(`${bad}. Nothing was sent.`);
  const asset = solanaAssetOf(e.account, req.asset);
  const amount = amountOf(req.amount);
  await solanaWalletCheck(to);
  const { out, fee } = solanaCashOutSplit(amount, to);
  e.changed = false;
  const r = await cashOutSolana(e.account, { to, asset, amount: out }).catch(maybeSent);
  let feeSent = false;
  if (fee > 0n) {
    try {
      await cashOutSolana(e.account, { to: SOLANA_TREASURY, asset, amount: fee });
      feeSent = true;
    } catch {
      // let go, as gloam.trade does
    }
  }
  return { ...sent(e, r), out: big(out), fee: big(feeSent ? fee : 0n) };
}

/* ------------------------------------------------------------ public money at a Solana address */

/** One question to Solana, never longer than 15 seconds. Undefined when it didn't answer. */
async function solanaCall(method, params) {
  try {
    const res = await fetch(solanaEndpoints(location.origin).rpc, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(15_000),
    });
    return (await res.json())?.result;
  } catch {
    return undefined;
  }
}

/** The same for an answer that comes as a value. No answer is said, never read as nothing. */
async function solanaAsk(method, params, good) {
  const value = (await solanaCall(method, params))?.value;
  if (!good(value)) throw new Error('Solana is slow to answer. Try again.');
  return value;
}

/** The SOL at an address, in lamports. */
const solAt = async (owner) => BigInt(await solanaAsk('getBalance', [owner, { commitment: 'confirmed' }], Number.isSafeInteger));

/** Every token account `owner` has under one token program, as Solana holds them now. Public, not private. */
async function tokenAccountsOf(owner, programId) {
  const value = await solanaAsk('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'base64', commitment: 'confirmed' }], Array.isArray);
  return value.map((v) => ({ account: v.pubkey, data: readTokenAccount(Uint8Array.from(atob(v.account.data[0]), (c) => c.charCodeAt(0))) }));
}

/** The ones for one listed token. */
const solanaTokensAt = async (owner, asset) => tokensAt(await tokenAccountsOf(owner, tokenProgramOf(asset)), { owner, mint: asset.mint });

const tokenProgramOf = (a) => TOKEN_PROGRAMS[a.tokenProgram === 'token-2022' ? 1 : 0];

/** How much SOL, or of a listed token, sits at an address, in the open. */
async function solanaAt(req) {
  const address = String(req.address ?? '').trim();
  if (!isSolanaAddress(address)) throw new Error('Not a Solana address');
  const asset = SOLANA_ASSETS.mainnet.find((x) => x.id === req.asset);
  if (!asset) throw new Error('Gloam does not list that token on Solana.');
  if (!asset.mint) return { amount: big(await solAt(address)) };
  return { amount: big((await solanaTokensAt(address, asset)).reduce((t, x) => t + x.amount, 0n)) };
}

/**
 * What sits at the account's own address, sent there from a wallet or an
 * exchange (or given back by a bridge), and isn't private yet: each listed
 * asset, by the relay's own minimums, as gloam.trade looks for it on every
 * visit (lib/solanaRings/arrivals readArrivals). Every sync already asks about
 * this account by its own key, so this tells the node nothing new.
 */
async function solanaWaiting(req) {
  const e = solanaOf(req.id);
  const assets = SOLANA_ASSETS[e.account.network];
  const owner = e.account.address;
  const programs = [...new Set(assets.filter((a) => a.mint).map(tokenProgramOf))];
  const [lamports, ...lists] = await Promise.all([solAt(owner), ...programs.map((x) => tokenAccountsOf(owner, x))]);
  const waiting = waitingAt(owner, lamports, lists.flat(), assets);
  return { waiting: Object.fromEntries(Object.entries(waiting).map(([id, u]) => [id, big(u)])) };
}

/**
 * Money at the account's own address made private,
 * as gloam.trade does it (lib/solanaRings/arrivals): the account deposits all of
 * it into its own private balance and Gloam's relay pays the fee. Safe to ask
 * for twice: a deposit that landed leaves nothing there to deposit again, so
 * `none` is what the second one says.
 */
async function solanaPutBack(req) {
  const e = solanaOf(req.id);
  const asset = solanaAssetOf(e.account, req.asset);
  e.changed = false;
  let amount = 0n;
  let nothing = false;
  const got = await solanaRelayedSend(e.account, {}, 'deposit', async (feePayer) => {
    const sol = asset.mint ? 0n : await solAt(e.account.address);
    const most = asset.mint ? (await solanaTokensAt(e.account.address, asset))[0] : sol >= LEAST_SOL_PUT_BACK ? { amount: sol } : undefined;
    if (!most) {
      nothing = true;
      throw new Error('Nothing is there.');
    }
    amount = most.amount;
    return buildDepositTransaction({
      client: e.account._.client,
      feePayer,
      depositor: e.account.address,
      recipient: e.account._.keypair.shieldedAddress(),
      amount,
      ...(asset.mint ? { asset: asset.mint, splTokenAccount: most.account, splTokenProgram: tokenProgramOf(asset), createSplInterface: false } : {}),
    });
  }).catch((err) => {
    if (nothing) return null;
    return maybeSent(err);
  });
  return got ? { ...sent(e, got), amount: big(amount) } : { state: 'none', snapshot: e.changed ? e.snapshot : null };
}

/* ------------------------------------------------------------ Solana claim links */

/**
 * Claim links on Solana, as gloam.trade makes and claims them
 * (lib/solanaRings/claimLink and claim there): gloam.trade/c#sol=<base58>, a
 * one-time private account whose key comes from the 16 bytes the link carries
 * (src/money/chains/claimLinks.ts reads, opens and derives). The claim is one
 * private payment per token the account holds, which that account signs and
 * Gloam's relay pays the fee for, to the claimer's own private account: the
 * proof and the signature fix where it goes. Solana spends each note once, so
 * a second claim can only fail. The one-time account is kept in this page by
 * its link (never stored) until it is claimed or the page closes.
 */
const solanaLinks = new Map();

function solanaLinkOf(link) {
  const body = solanaLinkBody(String(link ?? ''));
  if (!body) throw new Error("That isn't a Solana claim link.");
  const r = readSolanaBody(body);
  if (r.kind === 'damaged') throw new Error(MISTYPED_LINK);
  if (r.kind === 'newer') throw new Error(NEWER_LINK);
  if (r.network !== 'mainnet') throw new Error('This link is for a Solana test network. Open it on gloam.trade.');
  return { body, r };
}

/** The keys of a link's one-time account, from the secret the link carries. */
async function solanaLinkKeypair(secret, network) {
  const seed = await solanaClaimSeed(secret, network, crypto.subtle);
  try {
    return ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(seed));
  } finally {
    seed.fill(0);
  }
}

/** The link's one-time account, opened as gloam.trade opens it (lib/solanaRings/client openClaimAccount). */
async function solanaLinkAccount(body, r) {
  const kept = solanaLinks.get(body);
  if (kept) return kept;
  await initializePoseidon();
  const keypair = await solanaLinkKeypair(r.secret, r.network);
  const opts = { network: r.network, baseUrl: location.origin };
  const client = await solanaRingsClient(opts);
  const keys = LocalKeys.fromKeypair(keypair, client.proofService);
  const rings = new Wallet({ identity: keypair.shieldedAddress() });
  const address = keypair.toSolanaSigner().address;
  const wallet = { address, signMessage: noMainWallet, signTransaction: noMainWallet };
  const store = { load: async () => undefined, save: async () => {} };
  const account = { network: r.network, index: -1, mainAddress: address, address, _: { opts, wallet, keypair, keys, rings, client, store } };
  await knowAssets(account);
  solanaLinks.set(body, account);
  return account;
}

/** What the one-time account holds, read from Solana now: notes it ever held, and what is unspent by token. */
async function solanaLinkHolding(account) {
  await syncSolanaAccount(account);
  const utxos = account._.rings.utxos();
  const unspent = {};
  for (const a of SOLANA_ASSETS[account.network]) unspent[a.id] = 0n;
  for (const u of utxos) {
    if (u.spent) continue;
    const mint = String(u.utxo.asset);
    const a = SOLANA_ASSETS[account.network].find((x) => (x.mint ?? SOLANA_RINGS_SOL_MINT) === mint);
    if (a) unspent[a.id] += BigInt(u.utxo.amount);
  }
  return { notes: utxos.length, unspent };
}

/** What a link shows, and for an unlocked one what its account holds now. */
async function solanaReadLink(req) {
  const { body, r } = solanaLinkOf(req.link);
  const head = { network: r.network, asset: r.asset, amount: big(r.amount) };
  if (r.kind === 'locked') return { locked: true, ...head };
  const h = await solanaLinkHolding(await solanaLinkAccount(body, r));
  const unspent = {};
  for (const [k, v] of Object.entries(h.unspent)) unspent[k] = big(v);
  return { locked: false, ...head, notes: h.notes, unspent };
}

/** A locked link opened with its phrase: the unlocked link. The phrase is used here only and never kept. */
async function solanaUnlockLink(req) {
  const { body } = solanaLinkOf(req.link);
  const open = await openLockedSolanaLink(body, String(req.phrase ?? ''), scryptAsync, crypto.subtle);
  if (!open) throw new Error(WRONG_PHRASE);
  return { link: `${location.origin}/c#sol=${open}` };
}

/**
 * Claim everything the link's account holds into account `id`. A payment that
 * fails is read back: when the money is gone from the link by then, it left
 * (this claim's payment landing after all, or someone else's claim first).
 */
async function solanaClaimLinkOp(req) {
  const e = solanaOf(req.id);
  const { body, r } = solanaLinkOf(req.link);
  if (r.kind === 'locked') throw new Error('Open the link with its phrase first.');
  if (r.network !== e.account.network) throw new Error('This link is for another Solana network.');
  const link = await solanaLinkAccount(body, r);
  const first = await solanaLinkHolding(link);
  const held = Object.entries(first.unspent).filter(([, v]) => v > 0n);
  if (!held.length) return { state: first.notes > 0 ? 'used' : 'empty' };
  // A payment finds this account through the registry. gloam.trade registers
  // every account the first time it opens it; one that never was is registered
  // here the same way (Gloam's relay pays the record), and nothing happens for
  // one that is.
  await registerSolanaAccount(e.account);
  const moved = [];
  for (const [assetId, amount] of held) {
    try {
      const res = await paySolanaPrivately(link, { to: e.account.address, asset: solanaAssetOf(link, assetId), amount });
      moved.push({ asset: assetId, amount: big(amount), signature: res.signature, explorer: res.explorer });
    } catch (err) {
      let after = null;
      try {
        after = await solanaLinkHolding(link);
      } catch {
        after = null;
      }
      if (after && after.notes > 0 && (after.unspent[assetId] ?? 0n) === 0n) {
        if (moved.length) continue;
        return { state: 'gone' };
      }
      maybeSent(err);
    }
  }
  solanaLinks.delete(body);
  closeSolanaAccount(link);
  return moved.length ? { state: 'claimed', from: link.address, moved } : { state: 'gone' };
}

/**
 * Making a Solana claim link, in two steps so the phone has the link written
 * down before any money moves for it (it is the only copy of the one-time
 * account's key). solana.linkStart makes the link and sends nothing;
 * solana.linkGo, once the phone has sealed it away, pays it.
 */
async function solanaLinkStart(req) {
  const e = solanaOf(req.id);
  const asset = solanaAssetOf(e.account, req.asset);
  const amount = amountOf(req.amount);
  if (amount >= 1n << 64n) throw new Error('That is more than a link can hold.');
  await initializePoseidon();
  const network = e.account.network;
  const secret = crypto.getRandomValues(new Uint8Array(16));
  let keypair;
  try {
    keypair = await solanaLinkKeypair(secret, network);
    return {
      url: `${location.origin}/c#sol=${solanaBody({ network, asset: asset.id, amount, secret })}`,
      address: keypair.toSolanaSigner().address,
      amount: big(amount),
    };
  } finally {
    secret.fill(0);
    keypair?.destroy();
  }
}

/** Links this page has paid, or may have: one is never paid twice. */
const solanaPaidLinks = new Set();

/**
 * Pay a link made here: what it says it holds, from account `id` to the link's
 * one-time account by its shielded address, as gloam.trade does
 * (lib/solanaRings/client fundClaim). Gloam's relay pays the network fee.
 * `not_sent` only when it surely went nowhere: it was never built, the relay
 * refused it before sending, or Solana failed or dropped it. Anything else
 * says it may still go through.
 */
async function solanaLinkGo(req) {
  const e = solanaOf(req.id);
  const { body, r } = solanaLinkOf(req.link);
  if (r.kind !== 'open') throw new Error('A locked link is not paid here.');
  if (r.network !== e.account.network) throw new Error('This link is for another Solana network.');
  if (solanaPaidLinks.has(body)) throw new Error('This link was paid already. Nothing more was sent.');
  solanaPaidLinks.add(body);
  let keypair;
  let built = false;
  e.changed = false;
  try {
    const asset = solanaAssetOf(e.account, r.asset);
    keypair = await solanaLinkKeypair(r.secret, r.network);
    const recipient = keypair.shieldedAddress();
    const got = await solanaRelayedSend(e.account, {}, 'payment', async (feePayer) => {
      built = false;
      const tx = await buildTransferTransaction({
        client: e.account._.client,
        wallet: e.account._.rings,
        keys: e.account._.keys,
        feePayer,
        recipient,
        amount: r.amount,
        ...(asset.mint ? { asset: asset.mint } : {}),
      });
      built = true;
      return tx;
    });
    return sent(e, got);
  } catch (err) {
    const nowhere = !built || (err instanceof SolanaRelayError && !err.maybeSent) || (err instanceof SolanaTxError && (err.state === 'failed' || err.state === 'dropped'));
    if (nowhere) {
      solanaPaidLinks.delete(body);
      return { state: 'not_sent', message: solanaErrorMessage(err), snapshot: e.changed ? e.snapshot : null };
    }
    const lost = new Error(`${solanaErrorMessage(err)} It may still go through: check the link in Activity before sending again.`);
    lost.maybeSent = true;
    throw lost;
  } finally {
    keypair?.destroy();
  }
}

/** A payday from a private account here (./solanaTeam.mjs). */
const team = solanaTeam({ accountOf: solanaOf, assetOf: solanaAssetOf, amountOf, linkOf: solanaLinkOf, linkKeypair: solanaLinkKeypair, ask: solanaCall });

function closeSolana(req) {
  team.forget(req.id);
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

function starknetAssetOf(account, id) {
  const a = STARKNET_ASSETS[account.network].find((x) => x.id === id);
  if (!a) throw new Error('Gloam does not list that token on Starknet.');
  return a;
}

/**
 * Where a Starknet payment or cash out may go (src/money/chains/rules.ts, as
 * gloam.trade checks it), plus the pool and tokens the SDK itself lists.
 */
function starknetTarget(account, raw) {
  const t = String(raw ?? '').trim();
  const contract = sameStarknetAddress(t, STARKNET_MAINNET_POOL) || STARKNET_ASSETS[account.network].some((x) => sameStarknetAddress(x.address, t));
  const bad = starknetAddressProblem(t, account.address) ?? (contract ? "That's a contract, not an account" : null);
  if (bad) throw new Error(`${bad}. Nothing was sent.`);
  return t;
}

/** Whether Gloam's relay sends moves now, its fee for one per listed token, and the most one add may move. */
async function starknetRelay(req) {
  const account = starknetOf(req.id);
  const info = await starknetRelayStatus({ network: account.network, baseUrl: location.origin });
  const fees = {};
  const maxAdd = {};
  for (const a of STARKNET_ASSETS[account.network]) {
    try {
      fees[a.id] = big(starknetRelayFee(info, a));
    } catch {
      fees[a.id] = null;
    }
    const cap = info.maxApprove?.[`0x${BigInt(a.address).toString(16)}`];
    maxAdd[a.id] = typeof cap === 'bigint' ? big(cap) : null;
  }
  return { on: Boolean(info.on && info.moves !== 'off'), funded: Boolean(info.funded), fees, maxAdd };
}

/**
 * Add `amount` of what sits at the account's own address to its private
 * balance (USDC sent there from any wallet or exchange): the account approves
 * the pool, Gloam's relay sends it, then one proof deposits it and pays
 * Gloam's fee from it. Public on chain: the account and the amount.
 */
async function starknetAdd(req) {
  const account = starknetOf(req.id);
  const asset = starknetAssetOf(account, req.asset);
  const amount = amountOf(req.amount);
  const maxFee = req.maxFee != null ? BigInt(req.maxFee) : undefined;
  // `approved`: the pool may already take it (starknet.receive had the account say so).
  const r = await addToStarknetPrivate(account, { amount, asset, ...(req.approved === true ? { approved: true } : {}), ...(maxFee !== undefined ? { maxFee } : {}) });
  starknetHistories.delete(req.id);
  return { txHash: r.txHash, explorer: r.explorer, fee: big(r.fee) };
}

/**
 * Money the Gloam wallet sent here from another network (./cctpIn.ts): Circle's
 * signed message and this account's say-so, handed to Gloam's relay together.
 * It lands on the account's own address; starknet.add then makes it private.
 */
async function starknetReceive(req) {
  const account = starknetOf(req.id);
  const token = starknetAssetOf(account, 'usdc');
  const { live, checkRelay, confirm } = starknetSteps;
  const r = await bringIn(
    {
      fetcher,
      origin: location.origin,
      account: account.address,
      pool: STARKNET_MAINNET_POOL,
      relay: async () => {
        await checkRelay(account, token);
        const { relay } = live(account);
        return { relayer: relay.relayer, maxAdd: relay.maxApprove[`0x${BigInt(token.address).toString(16)}`] ?? 0n };
      },
      sign: (calls) => signStarknetOutsideCall(account, calls),
      confirm: (tx) => confirm(account, tx),
    },
    { message: String(req.message ?? ''), attestation: String(req.attestation ?? ''), maxFee: BigInt(req.maxFee) },
  );
  if (r.state === 'landed') return { state: r.state, txHash: r.txHash, amount: big(r.amount) };
  if (r.state === 'already') return { state: r.state, minted: big(r.minted) };
  return r.state === 'fee' ? { state: r.state, fee: big(r.fee) } : { state: r.state };
}

/** Whether `to` can be paid privately yet: closed, a first payment (it shows their private account), or ready. */
async function starknetPayee(req) {
  const account = starknetOf(req.id);
  const to = starknetTarget(account, req.to);
  return { state: await starknetPayeeState(account, to, starknetAssetOf(account, req.asset)) };
}

async function starknetPay(req) {
  const account = starknetOf(req.id);
  const to = starknetTarget(account, req.to);
  const asset = starknetAssetOf(account, req.asset);
  const amount = amountOf(req.amount);
  const maxFee = req.maxFee != null ? BigInt(req.maxFee) : undefined;
  const r = await payStarknetPrivately(account, { to, amount, asset, ...(maxFee !== undefined ? { maxFee } : {}) });
  return { txHash: r.txHash, explorer: r.explorer, fee: big(r.fee), firstPayment: r.firstPayment };
}

async function starknetCashOut(req) {
  const account = starknetOf(req.id);
  const to = starknetTarget(account, req.to);
  const asset = starknetAssetOf(account, req.asset);
  const amount = amountOf(req.amount);
  const maxFee = req.maxFee != null ? BigInt(req.maxFee) : undefined;
  const r = await cashOutStarknet(account, { to, amount, asset, ...(maxFee !== undefined ? { maxFee } : {}) });
  return { txHash: r.txHash, explorer: r.explorer, fee: big(r.fee) };
}

const fetcher = (...a) => fetch(...a);

/** Which other networks a Starknet cash out can go to now, and what each costs (off when it can't be read). */
async function starknetOutFees() {
  const i = await readOutInfo(fetcher, location.origin);
  const prices = {};
  for (const [chainId, p] of Object.entries(i.prices)) prices[chainId] = { fastBps: p.fastBps, deliver: big(p.deliver) };
  return { on: i.on, burnFee: big(i.burnFee), prices };
}

/**
 * Cash out to an address on another network (./cctpOut.ts): the SDK's own
 * steps for the private account, with the proven call handed to the relay
 * together with the one-time account's burn. The proof is the SDK's cash out
 * (cashOutStarknet), paid to the one-time account.
 */
async function starknetCashOutTo(req) {
  const account = starknetOf(req.id);
  const token = starknetAssetOf(account, 'usdc');
  const { wired, live, checkRelay, needOpen, needPrivate, settleSpend, execOpts, confirm } = starknetSteps;
  const w = await wired(account);
  const maxFee = req.maxFee != null ? BigInt(req.maxFee) : undefined;
  const r = await cashOutTo(
    {
      fetcher,
      origin: location.origin,
      accountKey: live(account).keys.accountKey,
      provider: w.provider,
      relay: async () => ({ fee: await checkRelay(account, token, maxFee), relayer: live(account).relay.relayer }),
      holds: async (need) => {
        await needOpen(account, token);
        await needPrivate(account, token, need);
      },
      settle: () => settleSpend(account, token),
      prove: async ({ at, to, amount, relayer, fee }) => {
        const tb = w.transfers.build(execOpts(at, { autoSelectNotes: 'naive' })).with(token.address).withdraw({ recipient: to, amount });
        if (fee > 0n) tb.withdraw({ recipient: relayer, amount: fee });
        return (await tb.surplusTo(account.address).execute()).callAndProof;
      },
      confirm: (tx) => confirm(account, tx),
    },
    { chainId: Number(req.chainId), to: String(req.to ?? ''), amount: amountOf(req.amount), maxSpent: amountOf(req.maxSpent), arrives: amountOf(req.arrives) },
  );
  return { txHash: r.txHash, explorer: starknetExplorerTx(r.txHash, account.network), fee: big(r.fee), arrives: big(r.arrives) };
}

/** Whether a cash out to another network has arrived there. One look, while its sheet is open. */
async function starknetDelivery(req) {
  if (typeof req.tx !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(req.tx)) throw new Error('Not a Starknet transaction.');
  const res = await fetch(`${location.origin}/api/starknet/cctp/message?domain=25&tx=${encodeURIComponent(req.tx)}`, { cache: 'no-store', signal: AbortSignal.timeout(12_000) }).catch(() => null);
  return outDeliveryFrom(res && res.ok ? await res.json().catch(() => null) : null);
}

/**
 * Making a Starknet claim link, in two steps so the phone has the link written
 * down before any money moves for it (the SDK's makeStarknetClaimLink keeps it
 * first; it is the only copy of the link's key). starknet.linkStart answers
 * with the link once the SDK hands it over and waits there; starknet.linkGo,
 * sent once the phone has sealed it away, lets it open the link's account and
 * pay it; starknet.linkStop sends nothing. A link started and never let go
 * waits until this page closes, with nothing sent.
 */
const starknetMaking = new Map();
let starknetMakingNext = 1;

function starknetLinkStart(req) {
  const account = starknetOf(req.id);
  const amount = amountOf(req.amount);
  const maxFee = req.maxFee != null ? BigInt(req.maxFee) : undefined;
  const pending = `make-${starknetMakingNext++}`;
  return new Promise((resolve, reject) => {
    const m = { go: null, stop: null, done: null };
    let kept = false;
    m.done = makeStarknetClaimLink(account, {
      amount,
      ...(maxFee !== undefined ? { maxFee } : {}),
      keep: (l) =>
        new Promise((go, stop) => {
          kept = true;
          m.go = go;
          m.stop = stop;
          starknetMaking.set(pending, m);
          resolve({ pending, url: l.url, address: l.address, amount: big(l.amount) });
        }),
    });
    m.done.catch((e) => {
      if (!kept) reject(e);
    });
  });
}

async function starknetLinkGo(req) {
  const m = starknetMaking.get(String(req.pending));
  if (!m) throw new Error('That link was not started here. Nothing was sent for it.');
  starknetMaking.delete(String(req.pending));
  m.go();
  const r = await m.done;
  const account = starknetOf(req.id);
  return { url: r.url, address: r.address, amount: big(r.amount), txHash: r.txHash, explorer: starknetExplorerTx(r.txHash, account.network), fee: big(r.fee), cost: big(r.cost) };
}

function starknetLinkStop(req) {
  const m = starknetMaking.get(String(req.pending));
  if (m) {
    starknetMaking.delete(String(req.pending));
    m.done.catch(() => {});
    m.stop(new Error('Not sent.'));
  }
  return { stopped: true };
}

/** Rows asked for per page of the history, and pages read at most per call (newest first). */
const STARKNET_HISTORY_PAGE = 20;
const STARKNET_HISTORY_PAGES = 5;
/** A history this fresh is given again rather than read again (unless the app asks for a fresh one). */
const STARKNET_HISTORY_KEEP_MS = 120_000;
const starknetHistories = new Map();

const hex = (v) => `0x${BigInt(v).toString(16)}`;

/**
 * The account's history on mainnet, as gloam.trade reads it
 * (lib/starknetPrivacy/activityHistory there): Starknet's discovery service
 * lists the account's transactions with their blocks, sealed to the service
 * (OHTTP) and passed on by Gloam's relay, so Gloam sees that this phone asked,
 * never what; the SDK's classifier names what each one did, with the relay as a
 * fee recipient so its fee isn't read as a cash out. Newest first, up to
 * STARKNET_HISTORY_PAGES pages. No block's time is asked of anyone.
 */
async function starknetHistoryOp(req) {
  const account = starknetOf(req.id);
  if (account.network !== 'mainnet') return { txs: [], done: true };
  const kept = starknetHistories.get(req.id);
  if (kept && !req.fresh && Date.now() - kept.at < STARKNET_HISTORY_KEEP_MS) return kept.value;
  const keys = account._ && account._.keys;
  if (!keys || !keys.viewingKey) throw new Error('That Starknet account is not open.');
  const me = BigInt(account.address);
  const vk = keys.viewingKey;
  const source = new IndexerDiscoveryProvider(starknetEndpoints(location.origin).discovery, STARKNET_MAINNET_POOL, { ohttp: true });
  let relayer = null;
  try {
    relayer = (await starknetRelayStatus({ network: account.network, baseUrl: location.origin })).relayer;
  } catch {
    // Without the relay's address its fee reads as a move of its own; the app shows only listed moves.
  }
  const feeRecipients = relayer ? [BigInt(relayer)] : [];
  const [notes, channels] = await Promise.all([
    source.discoverNotes(me, vk, { blockIdentifier: 'latest' }),
    source.discoverChannels(me, vk, 'all', { blockIdentifier: 'latest' }),
  ]);
  const channelCursor = { channels: channels.channels };
  const assets = STARKNET_ASSETS[account.network];
  const assetOf = (token) => {
    const a = assets.find((x) => BigInt(x.address) === token);
    return a ? a.id : null;
  };
  const txs = [];
  const seen = new Set();
  let blockRef;
  let cursor;
  let done = false;
  for (let i = 0; i < STARKNET_HISTORY_PAGES && !done; i++) {
    const page = await source.fetchHistory(me, notes.cursor, channelCursor, {
      maxTransactions: STARKNET_HISTORY_PAGE,
      // The first page pins the block; later ones read at it, from where the last one stopped.
      blockIdentifier: blockRef ?? 'latest',
      ...(cursor ? { historyCursor: cursor } : {}),
    });
    const stuck = page.transactions.length === 0 && cursor !== undefined && JSON.stringify(cursor, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)) === JSON.stringify(page.cursor, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));
    blockRef = page.blockRef;
    cursor = page.cursor;
    for (const raw of page.transactions) {
      const t = classifyTransaction(raw, { feeRecipients });
      const tx = hex(t.transactionHash);
      if (seen.has(tx)) continue;
      seen.add(tx);
      txs.push({
        tx,
        block: t.blockNumber,
        actions: t.actions.map((a) => ({
          type: a.type,
          asset: 'token' in a ? assetOf(a.token) : null,
          amount: 'amount' in a ? a.amount.toString() : null,
          other: 'fromAddress' in a ? hex(a.fromAddress) : 'toAddress' in a ? hex(a.toAddress) : null,
        })),
      });
    }
    // A page that read nothing and moved the cursor nowhere would only repeat: the history ends there.
    done = Boolean(page.cursor && page.cursor.historyComplete) || stuck;
  }
  const value = { txs, done };
  starknetHistories.set(req.id, { at: Date.now(), value });
  return value;
}

/* ---------------------------------------------------------- Starknet claim links */

/**
 * Claim links on Starknet, as gloam.trade makes them (lib/starknetPrivacy/
 * claimLink there): gloam.trade/c#sn=<base58>, a one-time private account
 * whose key comes from the 16 bytes the link carries. Versions 1 and 3 carry
 * them as they are (the SDK reads those); 2 and 4 carry them sealed with a
 * phrase (lib/claimLock there: scrypt N 2^17, r 8, p 1 over the phrase, salted
 * with the lock's context and the link's salt, giving an AES-256-GCM key and
 * nonce; a 96-bit tag; the link's head bound as associated data). Opening one
 * with its phrase gives the unlocked link, which is claimed as any other.
 * Claiming moves everything the link's account holds into an account open on
 * this phone, less Gloam's fee for the move; the relay sends it.
 */
const linkAsset = (network, token) => (STARKNET_ASSETS[network] && STARKNET_ASSETS[network][token] ? STARKNET_ASSETS[network][token].id : null);

function mainnetOnly(network) {
  if (network !== 'mainnet') throw new Error('This link is for a Starknet test network. Open it on gloam.trade.');
}

function starknetLinkBody(link) {
  const body = linkBodyOf(String(link ?? ''));
  if (!body) throw new Error("That isn't a Starknet claim link.");
  return body;
}

/** What a link holds: its amount, and for an unlocked one its account, whether it is open and its private balance. */
async function starknetReadLink(req) {
  const body = starknetLinkBody(req.link);
  const claim = readStarknetClaimBody(body);
  if (claim) {
    mainnetOnly(claim.network);
    const r = await readStarknetLink(req.link, { baseUrl: location.origin });
    return { locked: false, network: r.network, asset: linkAsset(r.network, claim.token), amount: big(claim.amount), address: r.address, open: r.open, balance: big(r.balance) };
  }
  const locked = readLockedStarknetBody(body);
  if (!locked) throw new Error(MISTYPED_LINK);
  mainnetOnly(locked.network);
  return { locked: true, network: locked.network, asset: linkAsset(locked.network, locked.token), amount: big(locked.amount) };
}

/** A locked link opened with its phrase: the unlocked link. The phrase is used here only and never kept. */
async function starknetUnlockLink(req) {
  const opened = await openLockedStarknetLink(starknetLinkBody(req.link), String(req.phrase ?? ''), scryptAsync, crypto.subtle);
  if (!opened) throw new Error(WRONG_PHRASE);
  return { link: starknetClaimLinkUrl(opened, location.origin) };
}

/** Claim an unlocked link into account `id` (open on this phone). */
async function starknetClaimLinkOp(req) {
  const account = starknetOf(req.id);
  const claim = readStarknetClaimBody(starknetLinkBody(req.link));
  if (!claim) throw new Error(readLockedStarknetBody(starknetLinkBody(req.link)) ? 'Open the link with its phrase first.' : MISTYPED_LINK);
  mainnetOnly(claim.network);
  if (claim.network !== account.network) throw new Error('This link is for another Starknet network.');
  const r = await claimStarknetLink({ network: account.network, baseUrl: location.origin, link: req.link, to: account.address });
  starknetHistories.delete(req.id);
  if (r.state === 'claimed') return { state: 'claimed', amount: big(r.amount), fee: big(r.fee), txHash: r.txHash, explorer: starknetExplorerTx(r.txHash, account.network) };
  if (r.state === 'too_small') return { state: 'too_small', balance: big(r.balance), fee: big(r.fee) };
  return { state: 'empty', open: Boolean(r.open) };
}

/** A payday from a private account here (./starknetTeam.mjs). */
const payday = starknetTeam({
  accountOf: starknetOf,
  assetOf: starknetAssetOf,
  target: starknetTarget,
  amountOf,
  history: (id) => starknetHistoryOp({ id, fresh: true }),
  moved: (id) => starknetHistories.delete(id),
});

function closeStarknet(req) {
  payday.forget(req.id);
  const a = starknet.get(req.id);
  if (a) closeStarknetAccount(a);
  starknet.delete(req.id);
  starknetHistories.delete(req.id);
  return { closed: true };
}

/* ------------------------------------------------------------------ bridge */

const ops = {
  ping: async () => ({ ok: true, wasm: typeof WebAssembly === 'object', subtle: Boolean(globalThis.crypto?.subtle) }),
  'solana.open': openSolana,
  'solana.balances': solanaBalances,
  'solana.history': solanaHistory,
  'solana.pay': solanaPay,
  'solana.cashOut': solanaCashOut,
  'solana.at': solanaAt,
  'solana.waiting': solanaWaiting,
  'solana.putBack': solanaPutBack,
  'solana.status': solanaStatus,
  ...team.ops,
  'solana.close': closeSolana,
  'starknet.open': openStarknet,
  'starknet.balances': starknetBalancesOp,
  'starknet.relay': starknetRelay,
  'starknet.payee': starknetPayee,
  'starknet.history': starknetHistoryOp,
  'starknet.readLink': starknetReadLink,
  'solana.readLink': solanaReadLink,
  'solana.unlockLink': solanaUnlockLink,
  'solana.claimLink': solanaClaimLinkOp,
  'solana.linkStart': solanaLinkStart,
  'solana.linkGo': solanaLinkGo,
  'starknet.unlockLink': starknetUnlockLink,
  'starknet.claimLink': starknetClaimLinkOp,
  'starknet.pay': starknetPay,
  'starknet.add': starknetAdd,
  'starknet.receive': starknetReceive,
  'starknet.linkStart': starknetLinkStart,
  'starknet.linkGo': starknetLinkGo,
  'starknet.linkStop': starknetLinkStop,
  'starknet.cashOut': starknetCashOut,
  'starknet.outFees': starknetOutFees,
  'starknet.cashOutTo': starknetCashOutTo,
  'starknet.delivery': starknetDelivery,
  ...payday.ops,
  'starknet.close': closeStarknet,
  ...stellarOps,
};

/**
 * One request at a time per account: a balance read's sync and a payment's
 * sync on the same account would otherwise run over each other's notes.
 */
const lanes = new Map();
function inLane(id, run) {
  if (typeof id !== 'string') return run();
  const before = lanes.get(id) ?? Promise.resolve();
  const next = before.catch(() => undefined).then(run);
  const tail = next.catch(() => undefined);
  lanes.set(id, tail);
  tail.then(() => {
    if (lanes.get(id) === tail) lanes.delete(id);
  });
  return next;
}

window.gloamChains = {
  handle(req) {
    const op = ops[req?.op];
    if (!op) return Promise.reject(new Error(`Unknown chains request: ${req?.op}`));
    const chain = String(req.op).split('.')[0];
    return inLane(req.id, async () => op(req)).catch((e) => {
      // a lost answer after a send always says it may still go through: the app offers no second slide on it
      if (e?.maybeSent) throw sureOrNot(e);
      throw new Error(chain === 'solana' ? solanaErrorMessage(e) : chain === 'starknet' ? starknetErrorMessage(e) : String(e?.message ?? e));
    });
  },
};
