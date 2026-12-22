/**
 * The chains engine's cash out from Starknet to another network
 * (src/money/chains/cashOutTo.ts says the whole transaction and what is
 * public), as gloam.trade makes it (app/src/lib/starknetPrivacy/cctpOutClient):
 * screen the address, price it, pick the next unused one-time account, prove a
 * cash out to it, sign that account's burn once the proof is made, and hand
 * both to Gloam's relay (/api/starknet/cctp/burn), which sends them as one
 * transaction.
 *
 * The private account's own steps (its relay check, its notes, its proof, the
 * wait for the transaction) are the SDK's, handed in by entry.mjs, so this file
 * can be run against stand-ins (scripts/selftest-starknet-out.mts).
 *
 * Money moves once at most. Everything that can stop it is asked before the
 * proof; after the relay has been handed the call, an answer that can't be read
 * is "it may still go through" and never sent again. The same body goes again
 * only on the two answers that say nothing was sent.
 */
import { starknetAccountAddress } from '@gloamtrade/sdk/starknet';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import { Account, OutsideExecutionVersion, constants, ec, num, outsideExecution, stark, type Call, type RpcProvider } from 'starknet';

import { outAddressProblem, outCalls, outChain, outCosts, outInfoFrom, outSlack, type OutInfo } from '../../src/money/chains/cashOutTo';

const CURVE_ORDER: bigint = ec.starkCurve.CURVE.n;
const enc = new TextEncoder();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export type OneTime = { index: number; key: bigint; publicKey: string; address: string };

/**
 * One-time account `index` of a private account: gloam.trade's own derivation
 * (cctpOut oneTimeKeys, HKDF-SHA256 of the account's key), so the phone and the
 * web walk the same list and neither uses one the other has used.
 */
export function oneTimeKeys(accountKey: bigint, index: number): OneTime {
  if (!Number.isSafeInteger(index) || index < 0 || index > 1_000_000) throw new Error('Invalid index.');
  const seed = Uint8Array.from(accountKey.toString(16).padStart(64, '0').match(/../g)!, (h) => parseInt(h, 16));
  const bits = hkdf(sha256, seed, enc.encode('gloam/starknet-cctp-out/v1'), enc.encode(`one-time/${index}`), 64);
  seed.fill(0);
  let k = BigInt(`0x${Array.from(bits, (x) => x.toString(16).padStart(2, '0')).join('')}`) % CURVE_ORDER;
  if (k === 0n) k = 1n;
  const publicKey = ec.starkCurve.getStarkKey(num.toHex(k));
  return { index, key: k, publicKey, address: starknetAccountAddress(publicKey) };
}

/** How many of a private account's one-time accounts were seen used, while this page is open (a used one stays used). */
const seenUsed = new Map<bigint, number>();
const AT_ONCE = 8;

/**
 * The first one-time account that isn't on chain yet. Each cash out opens the
 * one it uses in the same transaction, so a used one is never picked again and
 * a failed one is. A node that can't answer for one before it stops the look:
 * that is never taken as "not used".
 */
export async function nextOneTime(accountKey: bigint, provider: Pick<RpcProvider, 'getClassHashAt'>, limit = 256): Promise<OneTime> {
  for (let start = Math.min(seenUsed.get(accountKey) ?? 0, limit); start < limit; start += AT_ONCE) {
    const looks = await Promise.allSettled(
      Array.from({ length: Math.min(AT_ONCE, limit - start) }, async (_, j) => {
        const k = oneTimeKeys(accountKey, start + j);
        try {
          await provider.getClassHashAt(k.address);
          return null;
        } catch (e) {
          // Starknet's "contract not found"
          if ((e as { code?: unknown } | null)?.code === 20) return k;
          throw e;
        }
      }),
    );
    for (let j = 0; j < looks.length; j++) {
      const look = looks[j]!;
      if (look.status === 'rejected') throw look.reason;
      if (look.value) {
        seenUsed.set(accountKey, start + j);
        return look.value;
      }
    }
  }
  throw new Error('No one-time account is left for this private account.');
}

type Proven = { call: Call; proof: { proofFacts: readonly string[]; data: string } };

/** The one-time account's burn, signed: only Gloam's relay may send it, for the next ten minutes. */
export async function signBurn(one: OneTime, relayer: string, calls: Call[], provider: RpcProvider, now = Math.floor(Date.now() / 1000)): Promise<Call> {
  const signer = new Account({ provider, address: one.address, signer: num.toHex(one.key), cairoVersion: '1' });
  // starknet.js reads the chain it signs for from the provider, and swaps one it doesn't know for a public node on
  // another chain: a signature for anything but Starknet mainnet is never made.
  if ((await signer.provider.getChainId()) !== constants.StarknetChainId.SN_MAIN) throw new Error("That isn't Starknet mainnet. Nothing was sent.");
  // It isn't on chain yet, so its nonce is a fresh random one rather than one asked of it.
  const signed = await signer.getOutsideTransaction({ caller: relayer, execute_after: now - 60, execute_before: now + 600 }, calls, OutsideExecutionVersion.V2, stark.randomAddress());
  const [call] = outsideExecution.buildExecuteFromOutsideCall(signed);
  return call!;
}

const felts = (c: Call) => ((c.calldata ?? []) as (string | number | bigint)[]).map((x) => num.toHex(x));

/** What the relay is handed: the proven cash out, its proof, the one-time account to open and its signed burn. */
export function burnBody(proven: Proven, one: OneTime, outside: Call): string {
  return JSON.stringify({
    apply: { contractAddress: proven.call.contractAddress, entrypoint: proven.call.entrypoint, calldata: felts(proven.call) },
    proof: { proofFacts: proven.proof.proofFacts.map((f) => num.toHex(f)), proof: proven.proof.data },
    deploy: one.publicKey,
    outside: { contractAddress: outside.contractAddress, entrypoint: outside.entrypoint, calldata: felts(outside) },
  });
}

/** An error after which the money may be on its way: the page says so and never offers a second slide. */
function mayBeSent(message: string): Error {
  return Object.assign(new Error(message), { maybeSent: true });
}

/** Relay answers that sent nothing and may pass in a moment: the same body goes again. */
const AGAIN = new Set(['relay_busy', 'upstream_unavailable']);
/** Relay answers after which a copy may be out: sent already, or Starknet's node failed or never answered while it was being handed over. */
const UNSURE = new Set(['already_sent', 'send_failed', 'relay_failed']);

/** Hand `body` to the relay: the transaction's hash. An answer that isn't the relay's own word that nothing went out is unsure. */
export async function postBurn(fetcher: typeof fetch, origin: string, body: string, pauseMs = 1_000): Promise<string> {
  for (let tries = 0; ; tries++) {
    let res: Response;
    try {
      res = await fetcher(`${origin}/api/starknet/cctp/burn`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    } catch {
      throw mayBeSent("Gloam's relay didn't answer.");
    }
    const out = (await res.json().catch(() => null)) as { ok?: boolean; txHash?: string; error?: { code?: string; message?: string } } | null;
    if (res.ok && out?.ok && typeof out.txHash === 'string') return out.txHash;
    const code = out?.error?.code;
    if (!code) {
      // Not the relay's own answer (a gateway in between). Below 500 it was turned away before the relay.
      if (res.status >= 500 || res.ok) throw mayBeSent("Gloam's relay didn't answer.");
      throw new Error("Gloam's relay didn't take it. Nothing was sent. Try again.");
    }
    if (AGAIN.has(code) && tries < 3) {
      await sleep(pauseMs * 2 ** (tries + 1));
      continue;
    }
    if (UNSURE.has(code)) throw mayBeSent("Gloam's relay couldn't tell whether it went out.");
    throw new Error(out?.error?.message ?? "Gloam's relay didn't take it. Nothing was sent. Try again.");
  }
}

/** Gloam's prices and fee for it, read now. Off when it can't be read. */
export async function readOutInfo(fetcher: typeof fetch, origin: string): Promise<OutInfo> {
  const res = await fetcher(`${origin}/api/starknet/cctp`, { cache: 'no-store' }).catch(() => null);
  return outInfoFrom(res?.ok ? await res.json().catch(() => null) : null);
}

/** The private account's own steps, from the SDK. */
export type OutDeps = {
  fetcher: typeof fetch;
  origin: string;
  accountKey: bigint;
  provider: RpcProvider;
  /** Gloam's fee on the cash out, checked now (at most `maxFee`), and the relay that sends it. */
  relay: () => Promise<{ fee: bigint; relayer: string }>;
  /** The account is open and holds `need` privately, or it throws. */
  holds: (need: bigint) => Promise<void>;
  /** The block to prove at. */
  settle: () => Promise<number>;
  /** The proof that pays `amount` to `to` and `fee` to `relayer`, nothing else. */
  prove: (p: { at: number; to: string; amount: bigint; relayer: string; fee: bigint }) => Promise<Proven>;
  /** The transaction landed: its block. Throws when it reverted or can't be told in time. */
  confirm: (txHash: string) => Promise<number>;
  pauseMs?: number;
};

export type OutAsk = { chainId: number; to: string; amount: bigint; /** What the review said leaves the balance, at most. */ maxSpent: bigint; /** What the review said arrives. */ arrives: bigint };
export type OutDone = { txHash: string; arrives: bigint; fee: bigint };

/** gloam.trade's neutral line for an address it can't pay (lib/screening SCREEN_BLOCKED_MESSAGE). */
const BLOCKED = "This wallet can't use Gloam.";

export async function cashOutTo(d: OutDeps, ask: OutAsk): Promise<OutDone> {
  const chain = outChain(ask.chainId);
  if (!chain) throw new Error("Gloam doesn't cash out to that network. Nothing was sent.");
  const to = ask.to.trim();
  const bad = outAddressProblem(chain, to);
  if (bad) throw new Error(`${bad}. Nothing was sent.`);

  // Screened before anything is proved or signed, as every cash out is; the relay screens it again.
  const screened = await d
    .fetcher(`${d.origin}/api/screen`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ addresses: [to] }), cache: 'no-store' })
    .then((r) => r.json() as Promise<{ allowed?: boolean; message?: string }>)
    .catch(() => null);
  if (screened?.allowed === false) throw new Error(BLOCKED);

  const [info, relay] = await Promise.all([readOutInfo(d.fetcher, d.origin), d.relay()]);
  const price = info.prices[chain.chainId];
  if (!info.on || !price) throw new Error(`Cashing out to ${chain.name} is paused for a moment. Nothing was sent.`);
  // The relay that is paid in the proof is the one the burn names and pays.
  if (BigInt(info.relayer!) !== BigInt(relay.relayer)) throw new Error("Gloam's relay just changed. Nothing was sent. Try again.");
  const costs = outCosts(ask.amount, price, relay.fee, info.burnFee);
  if (!costs) throw new Error('That is less than the transfer fee. Nothing was sent.');
  if (costs.spent > ask.maxSpent || costs.arrives + outSlack(costs.circle) < ask.arrives) throw new Error('The transfer fee just went up. Nothing was sent. Check the new amounts and slide again.');

  await d.holds(costs.spent);
  const [at, one] = await Promise.all([d.settle(), nextOneTime(d.accountKey, d.provider)]);
  const proven = await d.prove({ at, to: one.address, amount: ask.amount + info.burnFee, relayer: relay.relayer, fee: relay.fee });
  // Signed once the proof is made, so its ten minutes start when it is sent.
  const calls = outCalls({ amount: ask.amount, chain, to, circle: costs.circle, relayer: relay.relayer, burnFee: info.burnFee });
  const body = burnBody(proven, one, await signBurn(one, relay.relayer, calls, d.provider));
  const txHash = await postBurn(d.fetcher, d.origin, body, d.pauseMs);
  await d.confirm(txHash);
  return { txHash, arrives: costs.arrives, fee: costs.circle + costs.gloam };
}
