// Public Starknet wallet connections. A provider's address is never an
// authentication secret, a viewing key or a source of private account keys.
import { STARKNET_CHAIN_IDS } from "./config";

type Listener = (...args: unknown[]) => void;
type Api = {
  request: (call: { type: string; params?: unknown }) => Promise<unknown>;
  on?: (type: string, fn: Listener) => void;
  off?: (type: string, fn: Listener) => void;
};
type Standard = {
  name: string;
  features: {
    "starknet:walletApi"?: Api & { id?: string };
    "standard:connect"?: { connect(): Promise<{ accounts: { address: string }[] }> };
    "standard:events"?: { on(type: "change", fn: Listener): () => void };
    "standard:disconnect"?: { disconnect(): Promise<void> };
  };
};
export type Extension = { id: string; name: string; api: Api; standard?: Standard };
export type NativeSession = { wallet: Extension; address: string; valid: () => boolean; close: () => void };

const bound = (1n << 251n) - 256n;
function address(value: unknown) {
  if (typeof value !== "string" || !/^0x[0-9a-f]{1,64}$/i.test(value) || BigInt(value) < 1n || BigInt(value) >= bound)
    throw Error("Invalid Starknet address.");
  return "0x" + BigInt(value).toString(16).padStart(64, "0");
}

export function discoverProviders(host: object, standards: Iterable<unknown>): Extension[] {
  const result = new Map<string, Extension>();
  function add(id: string, name: string, api: Api, standard?: Standard) {
    if (!api || typeof api.request !== "function" || typeof id !== "string" || !/^[\w.-]{1,80}$/.test(id)) return;
    const key = id.toLowerCase();
    if (result.has(key) || typeof name !== "string" || !name.trim()) return;
    result.set(key, { id: key, name: name.trim().slice(0, 52), api, standard });
  }
  for (const candidate of standards) {
    try {
      const w = candidate as Standard;
      const api = w.features?.["starknet:walletApi"];
      // Wallet Standard requires a name, but not a provider id.
      if (api) add(api.id ?? w.name.replace(/[^a-z0-9_.-]/gi, ""), w.name, api, w);
    } catch { /* one broken extension must not mask the others */ }
  }
  for (const key of Object.getOwnPropertyNames(host)) {
    if (!/^starknet(?:_[\w.-]+)?$/.test(key)) continue;
    try {
      const api = Reflect.get(host, key);
      if (api) add(api.id ?? key.slice(9), api.name, api);
    } catch { /* an extension may be locked */ }
  }
  return [...result.values()];
}

export function observeProviders(host: Window, update: (items: Extension[]) => void) {
  const registered = new Set<unknown>();
  let live = true;
  const refresh = () => { if (live) update(discoverProviders(host, registered)); };
  const api = { register(...wallets: unknown[]) {
    for (const wallet of wallets) registered.add(wallet);
    refresh();
    return () => { for (const wallet of wallets) registered.delete(wallet); refresh(); };
  }};
  function register(event: Event) {
    const fn = (event as CustomEvent).detail;
    if (typeof fn === "function") fn(api);
  }
  host.addEventListener("wallet-standard:register-wallet", register);
  host.addEventListener("focus", refresh);
  host.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
  refresh();
  const late = host.setTimeout(refresh, 1500);
  return () => {
    live = false;
    host.clearTimeout(late);
    host.removeEventListener("focus", refresh);
    host.removeEventListener("wallet-standard:register-wallet", register);
  };
}

async function checkChain(api: Api) {
  const id = await api.request({ type: "wallet_requestChainId" });
  if (id === "SN_SEPOLIA") return;
  if (typeof id !== "string" || !/^0x[0-9a-f]{1,64}$/i.test(id) || BigInt(id) !== BigInt(STARKNET_CHAIN_IDS.sepolia))
    throw Error("Switch your Starknet wallet to Sepolia and reconnect.");
}

export async function connectExtension(wallet: Extension, changed: () => void): Promise<NativeSession> {
  const { api, standard } = wallet;
  const connect = standard?.features["standard:connect"];
  const accounts = connect ? (await connect.connect()).accounts.map(a => a.address) :
    await api.request({ type: "wallet_requestAccounts", params: { silent_mode: false } });
  if (!Array.isArray(accounts) || !accounts.length) throw Error("Wallet did not share an account.");
  const owner = address(accounts[0]);
  let active = true;
  const cleanup: (() => void)[] = [];
  function close() {
    if (!active) return;
    active = false;
    for (const off of cleanup) { try { off(); } catch { /* already disconnected */ } }
  }
  function invalidate() { if (active) { close(); changed(); } }
  try {
    const events = standard?.features["standard:events"];
    if (events) cleanup.push(events.on("change", invalidate));
    else if (api.on && api.off) {
      for (const name of ["accountsChanged", "networkChanged"]) {
        api.on(name, invalidate);
        cleanup.push(() => api.off?.(name, invalidate));
      }
    } else throw Error("Wallet cannot report account changes.");
    await checkChain(api);
    if (!active) throw Error("Wallet changed. Reconnect.");
    return { wallet, address: owner, valid: () => active, close };
  } catch (error) { close(); throw error; }
}

// Only the selected test token can be transferred to the user's Gloam
// account. A returned hash means submitted. Balance reads establish arrival.
export async function fundFromExtension(session: NativeSession, token: string, recipient: string, amount: bigint, route: "public" | "private") {
  if (route !== "public" && route !== "private") throw Error("Choose a transfer type.");
  if (route === "private" && amount >= bound) throw Error("Private amount out of range.");
  if (amount <= 0n || amount >= 1n << 256n || !session.valid()) throw Error("Check amount and wallet.");
  const api = session.wallet.api;
  const accounts = await api.request({ type: "wallet_requestAccounts", params: { silent_mode: true } });
  if (!Array.isArray(accounts) || address(accounts[0]) !== session.address) throw Error("Wallet changed. Reconnect.");
  await checkChain(api);
  if (!session.valid()) throw Error("Wallet changed. Reconnect.");
  const hex = (n: bigint) => "0x" + n.toString(16);
  // Never downgrade a private request if the extension declines or lacks STRK20.
  const result = await api.request(route === "private" ? {
    type: "wallet_strk20InvokeTransaction",
    params: { actions: [{ type: "transfer", token: address(token), recipient: address(recipient), amount: hex(amount) }] },
  } : { type: "wallet_addInvokeTransaction", params: { calls: [{
    contract_address: address(token), entry_point: "transfer",
    calldata: [address(recipient), hex(amount & ((1n << 128n) - 1n)), hex(amount >> 128n)],
  }] } }) as { transaction_hash?: string };
  const hash = result?.transaction_hash;
  if (!hash || !/^0x[\da-f]{1,64}$/i.test(hash) || !BigInt(hash)) throw Error("No transaction hash. Check the wallet before retrying.");
  return hash;
}
