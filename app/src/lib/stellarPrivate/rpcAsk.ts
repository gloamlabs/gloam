import { stellarUpstream } from "./relayServer";
import type { StellarVault } from "./deployment";
import type { RpcCall } from "./rpcPolicy";

/**
 * Asking a Stellar node for the app (api/stellar/rpc), with a second one behind it.
 *
 * Every balance is read through one node. If it is down, slow or turning callers away, people would
 * see no balance, so a read it doesn't answer goes to the spare. A signed deposit, and what became
 * of it, go to the first node alone: after a lost answer a second node can say "refused" or "not
 * found" about one the first already took, and someone would add their money twice.
 */

/** Read when the first node doesn't answer. Public, as the first is unless STELLAR_RPC_URL says otherwise. */
const SPARE = "https://rpc.lightsail.network";
/** The first try gives way sooner when there is a spare to ask; both fit the route's 45 seconds. */
const FIRST_MS = 12_000;
const LAST_MS = 30_000;

type Env = Record<string, string | undefined>;

const ONE_NODE = new Set<unknown>(["sendTransaction", "getTransaction"]);

/** The nodes to ask for this call, in order. */
export function nodesFor(call: RpcCall, vault: StellarVault, env: Env = process.env): string[] {
  const first = stellarUpstream(vault, env);
  if (vault.network !== "mainnet" || ONE_NODE.has(call.method)) return [first];
  const set = (env.STELLAR_RPC_SPARE_URL ?? "").trim();
  const spare = /^https:\/\/\S+$/.test(set) ? set : SPARE;
  return spare === first ? [first] : [first, spare];
}

/** The first answer, as the node wrote it, or null when none of them answers. */
export async function askNodes(urls: readonly string[], body: string, ask: typeof fetch = fetch): Promise<string | null> {
  for (const [i, url] of urls.entries()) {
    try {
      const res = await ask(url, {
        method: "POST", headers: { "content-type": "application/json" }, cache: "no-store",
        signal: AbortSignal.timeout(i < urls.length - 1 ? FIRST_MS : LAST_MS), body,
      });
      if (res.ok) return await res.text();
    } catch {
      /* the next one */
    }
  }
  return null;
}
