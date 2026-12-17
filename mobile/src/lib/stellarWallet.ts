import {
  Account, Asset, Keypair, Networks, Operation, StrKey, Transaction, TransactionBuilder, xdr,
} from "@stellar/stellar-sdk/base";

const HORIZON = "https://horizon-testnet.stellar.org";
export const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
export const XLM_ACCOUNT = {
  curve: "CURVE_ED25519", pathFormat: "PATH_FORMAT_BIP32",
  path: "m/44'/148'/0'", addressFormat: "ADDRESS_FORMAT_XLM",
} as const;

type Wallet = { walletId: string; accounts: readonly {
  addressFormat?: string; address?: string; path?: string; curve?: string;
}[] };
type Client = {
  createWalletAccounts(input: {
    organizationId: string; walletId: string; accounts: (typeof XLM_ACCOUNT)[];
  }): Promise<unknown>;
  signRawPayload(input: {
    organizationId: string; signWith: string; payload: string;
    encoding: "PAYLOAD_ENCODING_HEXADECIMAL"; hashFunction: "HASH_FUNCTION_NOT_APPLICABLE";
  }): Promise<{ r?: string; s?: string }>;
};
export type StellarSession = {
  id: string;
  wallet: Wallet;
  client: Client;
  organizationId: string;
  refresh: () => Promise<readonly Wallet[]>;
};
export type Balances = { sequence: string; xlm: string; usdc: string | null };
export type SignTrust = (unsignedXdr: string, hash: string, signal: AbortSignal) => Promise<string>;

export class WalletError extends Error {}
function check(value: unknown, message: string): asserts value {
  if (!value) throw new WalletError(message);
}
function live(signal: AbortSignal) {
  check(!signal.aborted, "The wallet changed. Connect again.");
}
export function validateAddress(address: string) {
  check(/^G[A-Z2-7]{55}$/.test(address) && StrKey.isValidEd25519PublicKey(address),
    "Enter a valid Stellar public address starting with G.");
  return address;
}

function account(wallet: Wallet) {
  const a = wallet.accounts.find(a => a.addressFormat === XLM_ACCOUNT.addressFormat && a.path === XLM_ACCOUNT.path);
  if (!a) return null;
  check(a.curve === XLM_ACCOUNT.curve && a.address, "Check your Stellar account in Gloam.");
  return validateAddress(a.address);
}

export async function connectEmbedded(session: StellarSession, signal: AbortSignal) {
  live(signal);
  const { wallet, organizationId, client } = session;
  const existing = account(wallet);
  if (existing) return existing;
  try {
    await client.createWalletAccounts({ organizationId, walletId: wallet.walletId, accounts: [{ ...XLM_ACCOUNT }] });
  } catch {
    // Two tabs may provision the same path. Only the refreshed wallet is authoritative.
  }
  live(signal);
  const updated = (await session.refresh()).find(w => w.walletId === wallet.walletId);
  const address = updated && account(updated);
  check(address, "Couldn’t open the Stellar account in your Gloam wallet. Try signing in again.");
  return address;
}

async function request(url: string, signal: AbortSignal, init?: RequestInit) {
  live(signal);
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener("abort", stop);
  const timer = setTimeout(stop, 30000);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
    return { status: response.status, ok: response.ok, data: response.ok ? await response.json() : null };
  } catch {
    throw new WalletError("Stellar testnet didn’t respond. Refresh the account before trying again.");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

type Line = { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string };
function amount(line: Line | undefined) {
  check(line && typeof line.balance === "string" && /^\d+\.\d{7}$/.test(line.balance), "Invalid testnet balance.");
  return line.balance.replace(/\.?0+$/, "");
}
export async function balances(address: string, signal: AbortSignal): Promise<Balances | null> {
  const { ok, status, data } = await request(HORIZON + "/accounts/" + validateAddress(address), signal);
  if (status === 404) return null;
  check(ok && data?.account_id === address && typeof data.sequence === "string" &&
    /^\d+$/.test(data.sequence) && Array.isArray(data.balances), "Couldn’t verify your account on Stellar testnet.");
  const lines: Line[] = data.balances;
  const usdc = lines.find(l => l.asset_type === "credit_alphanum4" && l.asset_code === "USDC" && l.asset_issuer === ISSUER);
  return { sequence: data.sequence, xlm: amount(lines.find(l => l.asset_type === "native")), usdc: usdc ? amount(usdc) : null };
}

export async function activate(address: string, signal: AbortSignal) {
  const result = await request("https://friendbot.stellar.org?addr=" + validateAddress(address), signal);
  const next = await balances(address, signal);
  check(next, result.ok ? "Activation pending. Refresh in a moment." : "Friendbot couldn’t fund this account. Try refreshing later.");
  return next;
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, v => v.toString(16).padStart(2, "0")).join("");
}
function part(value?: string) {
  const raw = value?.replace(/^0x/i, "");
  check(raw && /^[a-fA-F0-9]{64}$/.test(raw), "Invalid wallet signature.");
  return Array.from({ length: 32 }, (_, i) => parseInt(raw.slice(i * 2, i * 2 + 2), 16));
}

export async function enableEmbedded(session: StellarSession, address: string, signal: AbortSignal) {
  live(signal);
  const current = (await session.refresh()).find(w => w.walletId === session.wallet.walletId);
  check(current && account(current) === address, "Gloam wallet changed. Reconnect.");
  return enableUsdc(address, signal, async (envelope, hash) => {
    return signHash(session, address, envelope, hash);
  });
}

async function signHash(session: StellarSession, address: string, envelope: string, hash: string) {
  const signature = await session.client.signRawPayload({
    organizationId: session.organizationId, signWith: address, payload: hash,
    encoding: "PAYLOAD_ENCODING_HEXADECIMAL", hashFunction: "HASH_FUNCTION_NOT_APPLICABLE",
  });
  const tx = new Transaction(envelope, Networks.TESTNET);
  tx.signatures.push(new xdr.DecoratedSignature({
    hint: Keypair.fromPublicKey(address).signatureHint(),
    signature: new Uint8Array([...part(signature.r), ...part(signature.s)]),
  }));
  return tx.toXDR();
}

// Only locally constructed vault operations can request an embedded signature.
export async function privateEmbedded(session: StellarSession, request: import("./stellarPrivate/flow").Request) {
  const { execute } = await import("./stellarPrivate/flow");
  const { signal, keys: { address } } = request;
  return execute(request, async (envelope, hash) => {
    live(signal);
    const current = (await session.refresh()).find(w => w.walletId === session.wallet.walletId);
    check(current && account(current) === address, "Gloam wallet changed. Reconnect.");
    live(signal);
    return signHash(session, address, envelope, hash);
  });
}

export async function verifiedSignature(tx: Transaction, address: string, signal: AbortSignal, sign: SignTrust) {
  live(signal);
  const hash = hex(tx.hash());
  const signed = new Transaction(await sign(tx.toXDR(), hash, signal), Networks.TESTNET);
  const key = Keypair.fromPublicKey(address);
  check(hex(signed.hash()) === hash && signed.signatures.length === 1 &&
    hex(signed.signatures[0].hint.value) === hex(key.signatureHint()) &&
    key.verify(tx.hash(), signed.signatures[0].signature), "Wallet signature or transaction did not match. Reconnect.");
  live(signal);
  return { signed, hash };
}
export async function enableUsdc(address: string, signal: AbortSignal, sign: SignTrust) {
  const before = await balances(address, signal);
  check(before, "Activate this testnet account first.");
  if (before.usdc !== null) return before;
  const tx = new TransactionBuilder(new Account(address, before.sequence), {
    networkPassphrase: Networks.TESTNET, fee: "100",
  }).addOperation(Operation.changeTrust({ asset: new Asset("USDC", ISSUER) })).setTimeout(120).build();
  const { signed, hash } = await verifiedSignature(tx, address, signal, sign);
  const result = await request(HORIZON + "/transactions", signal, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "tx=" + encodeURIComponent(signed.toXDR()),
  });
  check(result.ok && result.data?.successful === true && result.data.hash === hash,
    "Couldn’t confirm the trustline. Refresh before retrying and check your available test XLM.");
  const next = await balances(address, signal);
  check(next && next.usdc !== null, "Transaction confirmed. Refresh to check your trustline.");
  return next;
}
