/**
 * Browser wallet picker (lib/browserWallets): EIP-6963 announcements are read
 * strictly, the first wallet to claim an id keeps it, a pick is remembered by
 * id only, and the one injected connector talks to the picked wallet, to
 * window.ethereum when nothing is picked, and to nothing when the picked
 * wallet is gone. The last check runs wagmi's real injected connector through
 * the wrapper and the Tempo-style outer wrapper. A stand-in window. No network.
 *
 *   ../mcp/node_modules/.bin/tsx scripts/selftest-browser-wallets.mts
 */
import assert from "node:assert/strict";

let failures = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}\n     ${(e as Error).message}`);
  }
}

// A stand-in window: events, localStorage and, for some checks, window.ethereum.
const store = new Map<string, string>();
const host = new EventTarget() as EventTarget & { ethereum?: unknown; localStorage: Storage; CustomEvent: typeof CustomEvent };
host.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: () => null,
  get length() {
    return store.size;
  },
} as Storage;
(globalThis as { window?: unknown }).window = host;

type Req = { method: string; params?: unknown };
function wallet(label: string) {
  const calls: string[] = [];
  return {
    label,
    calls,
    async request({ method }: Req) {
      calls.push(method);
      if (method === "eth_requestAccounts" || method === "eth_accounts") return ["0x00000000000000000000000000000000000000a1"];
      if (method === "eth_chainId") return "0x38";
      if (method === "wallet_requestPermissions") return [{ parentCapability: "eth_accounts" }];
      return null;
    },
    on() {},
    removeListener() {},
  };
}
const ICON = "data:image/svg+xml;base64,PHN2Zy8+";
function info(rdns: string, name: string, icon = ICON) {
  return { uuid: crypto.randomUUID(), rdns, name, icon };
}

const metamask = wallet("metamask");
const okx = wallet("okx");
const okxImpostor = wallet("okx-impostor");
const legacy = wallet("legacy");

// Two wallets answer the request at once, as extensions do.
host.addEventListener("eip6963:requestProvider", () => {
  host.dispatchEvent(Object.assign(new Event("eip6963:announceProvider"), { detail: { info: info("io.metamask", "MetaMask"), provider: metamask } }));
  host.dispatchEvent(Object.assign(new Event("eip6963:announceProvider"), { detail: { info: info("com.okex.wallet", "OKX Wallet"), provider: okx } }));
  // the same id from a second provider: ignored, the first keeps it
  host.dispatchEvent(Object.assign(new Event("eip6963:announceProvider"), { detail: { info: info("com.okex.wallet", "OKX Wallet"), provider: okxImpostor } }));
  // not EIP-6963 shaped: ignored
  host.dispatchEvent(Object.assign(new Event("eip6963:announceProvider"), { detail: { info: { name: "No id" }, provider: wallet("x") } }));
});

const bw = await import("../src/lib/browserWallets");

await check("announcements: strict shape, inline icons only, names trimmed", () => {
  assert.equal(bw.readAnnouncement(null), null);
  assert.equal(bw.readAnnouncement({ info: info("io.metamask", "MetaMask"), provider: {} }), null, "provider must answer requests");
  assert.equal(bw.readAnnouncement({ info: info("metamask", "MetaMask"), provider: metamask }), null, "rdns needs a dot");
  assert.equal(bw.readAnnouncement({ info: info("io.metamask", "  "), provider: metamask }), null, "a name is required");
  const w = bw.readAnnouncement({ info: info("IO.MetaMask", "  MetaMask  "), provider: metamask })!;
  assert.equal(w.id, "io.metamask");
  assert.equal(w.name, "MetaMask");
  assert.equal(w.icon, ICON);
  assert.equal(bw.readAnnouncement({ info: info("io.a", "A", "https://evil.example/i.png"), provider: metamask })!.icon, "", "remote icon dropped");
  assert.equal(bw.readAnnouncement({ info: info("io.a", "A", "javascript:alert(1)"), provider: metamask })!.icon, "", "script url dropped");
  assert.equal(bw.readAnnouncement({ info: info("io.a", "A", "data:text/html,<b>"), provider: metamask })!.icon, "", "non-image data dropped");
  assert.equal(bw.readAnnouncement({ info: info("io.a", "x".repeat(90)), provider: metamask })!.name.length, 40);
});

await check("discovery: both wallets, in order, first provider keeps an id", () => {
  const list = bw.browserWallets();
  assert.deepEqual(list.map((w) => w.id), ["io.metamask", "com.okex.wallet"]);
  assert.equal(list[1]!.provider, okx);
});

await check("a late announcement is added as a new snapshot", () => {
  const before = bw.browserWallets();
  assert.equal(bw.addAnnouncement({ info: info("io.rabby", "Rabby Wallet"), provider: wallet("rabby") }), true);
  assert.equal(bw.addAnnouncement({ info: info("io.rabby", "Rabby Wallet"), provider: wallet("rabby2") }), false);
  const after = bw.browserWallets();
  assert.notEqual(before, after, "a new snapshot, so React re-renders");
  assert.equal(after.length, 3);
});

await check("no pick: window.ethereum, as before the picker", () => {
  bw.chooseBrowserWallet(null);
  host.ethereum = legacy;
  assert.equal(bw.browserProvider(), legacy);
});

await check("a pick is remembered by id and wins over window.ethereum", () => {
  bw.chooseBrowserWallet("com.okex.wallet");
  assert.equal(store.get("gloam.evm.wallet.v1"), "com.okex.wallet");
  assert.equal(bw.chosenWalletId(), "com.okex.wallet");
  assert.equal(bw.browserProvider(), okx);
  assert.equal(bw.chosenBrowserWallet()?.name, "OKX Wallet");
});

await check("a picked wallet that is gone gives nothing, never another wallet", () => {
  bw.chooseBrowserWallet("io.uninstalled");
  assert.equal(bw.browserProvider(), undefined);
});

await check("a stored value that is not an id is ignored", () => {
  store.set("gloam.evm.wallet.v1", "<script>");
  assert.equal(bw.chosenWalletId(), null);
  assert.equal(bw.browserProvider(), legacy);
});

await check("settleBrowserPick: drops a pick whose wallet is gone, keeps one still here", () => {
  host.ethereum = legacy;
  bw.chooseBrowserWallet("io.uninstalled");
  bw.settleBrowserPick();
  assert.equal(bw.chosenWalletId(), null);
  assert.equal(bw.browserProvider(), legacy);
  bw.chooseBrowserWallet("io.metamask");
  bw.settleBrowserPick();
  assert.equal(bw.chosenWalletId(), "io.metamask");
});

await check("no window.ethereum and no pick: nothing while several announce", () => {
  bw.chooseBrowserWallet(null);
  delete host.ethereum;
  assert.equal(bw.browserProvider(), undefined);
});

await check("the wrapper routes the connector's own calls to the picked wallet", async () => {
  bw.chooseBrowserWallet("io.metamask");
  const inner = () => ({
    id: "injected",
    async getProvider() {
      return "window.ethereum";
    },
    async connect(this: { getProvider(): Promise<unknown> }) {
      return this.getProvider();
    },
  });
  // the same shape as lib/feeSponsor's tempoFeeAware: wraps whatever the inner getProvider gives
  const outer = <F extends (c: unknown) => { getProvider(): Promise<unknown> }>(f: F) =>
    ((c: unknown) => {
      const conn = f(c);
      return { ...conn, async getProvider() { return { wrapped: await conn.getProvider() }; } };
    }) as F;
  const make = outer(bw.pickedBrowserWallet(inner as never) as never) as unknown as (c: unknown) => {
    id: string;
    connect(): Promise<unknown>;
  };
  const c = make({});
  assert.equal(c.id, "injected");
  assert.deepEqual(await c.connect(), { wrapped: metamask });
});

await check("wagmi's injected connector connects through the picked wallet", async () => {
  const { injected, createStorage } = await import("wagmi");
  bw.chooseBrowserWallet("com.okex.wallet");
  okx.calls.length = 0;
  metamask.calls.length = 0;
  const mem = new Map<string, string>();
  const storage = createStorage({
    storage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v), removeItem: (k) => void mem.delete(k) },
  });
  const emitter = { uid: "t", emit() {}, on() {}, off() {}, once() {}, listenerCount: () => 0 };
  const bnb = { id: 56, name: "BNB", nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 }, rpcUrls: { default: { http: ["http://127.0.0.1:1"] } } };
  const connector = bw.pickedBrowserWallet(injected({ shimDisconnect: true }))({
    chains: [bnb],
    emitter,
    storage,
    transports: {},
  } as never);
  assert.equal(connector.id, "injected", "same id, so a saved session still matches");
  const result = await connector.connect();
  assert.deepEqual(result.accounts, ["0x00000000000000000000000000000000000000A1"]);
  assert.equal(result.chainId, 56);
  assert.ok(okx.calls.includes("eth_requestAccounts") || okx.calls.includes("wallet_requestPermissions"), `okx asked: ${okx.calls}`);
  assert.equal(metamask.calls.length, 0, "the other wallet is never asked");
  // after Disconnect the connector is not authorized to come back by itself
  await connector.disconnect();
  assert.equal(await connector.isAuthorized(), false);
});

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall browser wallet checks passed");
