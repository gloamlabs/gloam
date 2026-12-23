import "server-only";

/**
 * Gloam's Stellar relay, server side (api/stellar/relay). It sends a private account's payments,
 * two-note payments, payrolls and cash outs and pays the network fee, so the person's own Stellar account
 * never appears in them and needs no XLM for them.
 *
 * What it can't do: the proof names the notes, the amounts, the encrypted message and who a cash
 * out pays, and the vault checks it, so the relay can only send a move as it was made or not at
 * all. It learns what the network learns, plus the IP the move came from, which is only counted.
 *
 * Environment (names only; values are set in the deployment, never in a file):
 *  - GLOAM_STELLAR_RELAYER_SECRET: the relay account's secret key (S...). It holds the XLM.
 *  - STELLAR_RPC_URL: the node mainnet is read and sent through (default: the public one in stellarNet).
 *  - STELLAR_RELAY_CHANNELS: how many payments it can send at the same moment (default 4, most 16).
 *  - STELLAR_RELAY_MOVES_PER_IP_PER_DAY, STELLAR_RELAY_MOVES_PER_DAY, STELLAR_RELAY_XLM_PER_DAY:
 *    its caps (relayPolicy relayCaps).
 *
 * Stellar takes one pending transaction per account, and a payment is two to five of them in a
 * row, so each payment is sent from its own sending account ("channel"), derived from the relay's
 * key and opened by the relay the first time with the 1 XLM every account must hold. The relay's
 * main account pays every fee, by a fee bump, so channels never need topping up.
 */
import { createHash, hkdfSync, randomBytes } from "crypto";
import { Account, Address, Keypair, Operation, TransactionBuilder, scValToNative, xdr, type FeeBumpTransaction, type Transaction } from "@stellar/stellar-sdk/base";
import * as rpc from "@stellar/stellar-sdk/rpc";
import { addRateCount, clientIp, SharedCountUnavailable } from "@/lib/mcpRemote/rateLimit";
import { kv1 } from "@/lib/partnersKv";
import { stellarNet } from "../stellarNet";
import type { StellarVault } from "./deployment";
import { toWord } from "./field";
import { feeKind, opStatement, outputs, vaultCalls, type VaultCall, type VaultOp } from "./ops";
import { ARTIFACTS } from "./pins";
import { checkOp, checkState, LOW_XLM, MIN_CASH_OUT, relayCaps, type OpState, type RelayRefusal } from "./relayPolicy";
import { stellarPqWasmBackend } from "../../../../packages/sdk/src/pqWasm";

type Env = Record<string, string | undefined>;
const DAY = 86_400;

// ------------------------------------------------------------------ keys

/** The relay's main account, or null when its key is missing or isn't one. */
export function relayMain(env: Env = process.env): Keypair | null {
  const secret = (env.GLOAM_STELLAR_RELAYER_SECRET ?? "").trim();
  try {
    return secret ? Keypair.fromSecret(secret) : null;
  } catch {
    return null;
  }
}

/** The relay's sending accounts, the same ones every time from its key. */
export function relayChannels(main: Keypair, env: Env = process.env): Keypair[] {
  const n = Number((env.STELLAR_RELAY_CHANNELS ?? "").trim() || 4);
  const count = Number.isInteger(n) && n >= 1 && n <= 16 ? n : 4;
  const seed = main.rawSecretKey();
  return Array.from({ length: count }, (_, i) =>
    Keypair.fromRawEd25519Seed(Buffer.from(hkdfSync("sha256", seed, "gloam/stellar-relay/channels/v1", `channel/${i}`, 32))));
}

/** The node the server reads and sends through. */
export function stellarUpstream(vault: StellarVault, env: Env = process.env): string {
  const u = (env.STELLAR_RPC_URL ?? "").trim();
  return vault.network === "mainnet" && /^https:\/\/\S+$/.test(u) ? u : stellarNet(vault.network).rpc;
}

// ------------------------------------------------------------------ the network

export type Sent = { hash: string; fee: bigint };
/** What the relay reads and sends. A self-test swaps in a fake one. */
export type RelayChain = {
  /** The main account's XLM, in stroops, or null when it isn't open. */
  balance(): Promise<bigint | null>;
  state(op: VaultOp): Promise<OpState>;
  /** Open `channel` if it isn't yet. */
  open(channel: Keypair): Promise<void>;
  /** Simulate, sign and submit one vault call from `channel`. Throws NotSent when nothing went out. */
  send(channel: Keypair, call: VaultCall): Promise<Sent>;
  /** Wait for a sent transaction. "unknown": it hadn't landed or lapsed in time. */
  wait(hash: string, ms: number): Promise<"success" | "failed" | "unknown">;
};

/** Nothing was submitted. */
export class NotSent extends Error {}

/** How long a transaction the relay signs may still land. */
const VALID_S = 60;
/** The most it bids to be included when the network is busy: 0.01 XLM. */
const MAX_INCLUSION = 100_000;

/** The most a transaction may declare on Stellar, and run (mainnet and testnet, December 2026). */
const MAX_INSTRUCTIONS = 400_000_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function relayChain(vault: StellarVault, main: Keypair, upstream = stellarUpstream(vault)): RelayChain {
  const net = stellarNet(vault.network);
  const server = new rpc.Server(upstream, { timeout: 20_000 });
  const bytes = (n: bigint) => xdr.ScVal.scvBytes(toWord(n));

  async function read(contract: string, method: string, args: xdr.ScVal[]): Promise<unknown> {
    const tx = new TransactionBuilder(new Account(vault.owner, "0"), { networkPassphrase: net.passphrase, fee: "100" })
      .addOperation(Operation.invokeContractFunction({ contract, function: method, args })).setTimeout(VALID_S).build();
    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new NotSent(`could not read ${method}`);
    return scValToNative(sim.result.retval);
  }

  async function inclusionFee(): Promise<string> {
    const p = Number((await server.getFeeStats().catch(() => null))?.sorobanInclusionFee.p90 ?? 100);
    return String(Math.min(MAX_INCLUSION, Math.max(100, Number.isFinite(p) ? Math.ceil(p) : 100)));
  }

  async function submit(tx: Transaction | FeeBumpTransaction): Promise<string> {
    const hash = Buffer.from(tx.hash()).toString("hex");
    for (let i = 0; ; i++) {
      // The same signed transaction again can only land once. With no answer at all it may have
      // been taken, so its hash is what to follow.
      const reply = await server.sendTransaction(tx).catch(() => null);
      if (!reply) {
        if (i < 3) { await sleep(1_000); continue; }
        return hash;
      }
      if (reply.status === "PENDING" || reply.status === "DUPLICATE") return hash;
      // The node's queue is full or this account's last one isn't in a ledger yet: it took nothing.
      if (reply.status === "TRY_AGAIN_LATER" && i < 4) { await sleep(2_000); continue; }
      const why = reply.errorResult?.result?.type ?? reply.status;
      throw new NotSent(`refused by the network: ${why}`);
    }
  }

  const wait: RelayChain["wait"] = async (hash, ms) => {
    for (const until = Date.now() + ms; Date.now() < until;) {
      await sleep(1_000);
      const r = await server.getTransaction(hash).catch(() => null);
      if (r?.status === "SUCCESS") return "success";
      if (r?.status === "FAILED") return "failed";
    }
    return "unknown";
  };

  async function funds(address: string): Promise<bigint | null> {
    const key = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrAccountId() }));
    const { entries } = await server.getLedgerEntries(key);
    const data = entries[0]?.val;
    return data?.type === "account" ? BigInt(data.value.balance.toString()) : null;
  }

  /** Whether any of these notes is in the vault already: its own `Seen` markers, in one read. */
  async function anySeen(notes: readonly bigint[]): Promise<boolean> {
    if (!notes.length) return false;
    const contract = Address.fromString(vault.contract).toScAddress();
    const { entries } = await server.getLedgerEntries(...notes.map((n) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
      contract, durability: xdr.ContractDataDurability.persistent, key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Seen"), bytes(n)]) }))));
    return entries.length > 0;
  }

  return {
    wait,
    balance: () => funds(main.publicKey()),
    async state(op) {
      const [knownRoot, spent, seen, canReceive] = await Promise.all([
        read(vault.contract, "is_known_root", [bytes(op.root)]),
        Promise.all(op.nullifiers.map((n) => read(vault.contract, "is_spent", [bytes(n)]))),
        // Any output there already would fail at the last step, after its proof was paid for.
        anySeen(outputs(op)),
        // The token answers for an account that holds it, and fails for one with no trustline.
        op.kind !== "unshield" ? true : op.asset === vault.assets.XLM ? funds(op.to).then((b) => b !== null)
          : read(op.asset, "authorized", [Address.fromString(op.to).toScVal()]).then((v) => v === true, () => false),
      ]);
      return { knownRoot: knownRoot === true, spent: spent.some((s) => s === true), seen, canReceive };
    },
    async open(channel) {
      if ((await funds(channel.publicKey())) !== null) return;
      // One at a time: the main account signs these itself.
      const opened = await withLock("main", 60, 30_000, async () => {
        if ((await funds(channel.publicKey())) !== null) return true;
        const tx = new TransactionBuilder(await server.getAccount(main.publicKey()), { networkPassphrase: net.passphrase, fee: "10000" })
          .addOperation(Operation.createAccount({ destination: channel.publicKey(), startingBalance: "1" })).setTimeout(VALID_S).build();
        tx.sign(main);
        return (await wait(await submit(tx), 45_000)) === "success";
      });
      if (opened !== true) throw new NotSent("could not open a sending account");
    },
    async send(channel, call) {
      let bump: FeeBumpTransaction;
      let fee: bigint;
      try {
        ({ bump, fee } = await prepare(channel, call));
      } catch (e) {
        throw e instanceof NotSent ? e : new NotSent(e instanceof Error ? e.message : "could not prepare");
      }
      return { hash: await submit(bump), fee };
    },
  };

  async function prepare(channel: Keypair, call: VaultCall): Promise<{ bump: FeeBumpTransaction; fee: bigint }> {
    const tx = new TransactionBuilder(await server.getAccount(channel.publicKey()), { networkPassphrase: net.passphrase, fee: "100" })
      .addOperation(Operation.invokeContractFunction({ contract: vault.contract, function: call.method, args: call.args })).setTimeout(VALID_S).build();
    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || rpc.Api.isSimulationRestore(sim)) throw new NotSent(`${call.method} would not run`);
    // The node declares a little more than it measured. A payroll's check is within a few percent of
    // the most a transaction may declare, so that margin alone would have the network refuse it.
    const { resources } = sim.transactionData.build();
    if (resources.instructions > MAX_INSTRUCTIONS) sim.transactionData.setResources(MAX_INSTRUCTIONS, resources.diskReadBytes, resources.writeBytes);
    const inner = rpc.assembleTransaction(tx, sim).build() as Transaction;
    inner.sign(channel);
    const bump = TransactionBuilder.buildFeeBumpTransaction(main, await inclusionFee(), inner, net.passphrase);
    const fee = BigInt(bump.fee);
    const most = net.maxFee[feeKind(call.method)];
    if (fee > most) throw new NotSent(`${call.method} asks ${fee} stroops, over the relay's ${most}`);
    bump.sign(main);
    return { bump, fee };
  }
}

// ------------------------------------------------------------------ the proof, checked before anything is paid for

const pinned = new Map<string, Promise<Uint8Array>>();
function artifact(pin: { file: string; sha256: string }, base: string): Promise<Uint8Array> {
  const have = pinned.get(pin.file);
  if (have) return have;
  const load = (async () => {
    const res = await fetch(`${base}/${pin.file}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error("proof files unavailable");
    const b = new Uint8Array(await res.arrayBuffer());
    if (createHash("sha256").update(b).digest("hex") !== pin.sha256) throw new Error("wrong proof files");
    return b;
  })();
  pinned.set(pin.file, load);
  load.catch(() => pinned.delete(pin.file));
  return load;
}

/** Checks a proof the way the vault will, with the same pinned files the app proves with. `base`: where /circuits is served. */
export async function verifyOp(op: VaultOp, base: string): Promise<boolean> {
  const { circuit, publicInputs } = opStatement(op);
  const [wasm, blob] = await Promise.all([artifact(ARTIFACTS.prover, base), artifact(ARTIFACTS.blob[circuit], base)]);
  const pq = await stellarPqWasmBackend(wasm);
  await pq.loadCircuit(circuit, blob);
  return pq.verify(circuit, op.proof, publicInputs);
}

// ------------------------------------------------------------------ locks and counts

const key = (...parts: string[]) => `gloam:stellar:v1:${parts.join(":")}`;

/** Take `name` for `ttl` seconds: how to give it back, or null when it is taken. Throws when the store is down. */
async function take(name: string, ttl: number): Promise<(() => Promise<void>) | null> {
  const k = key("lock", name);
  const token = randomBytes(12).toString("hex");
  if ((await kv1(["SET", k, token, "NX", "EX", ttl])) !== "OK") return null;
  return async () => {
    if ((await kv1(["GET", k]).catch(() => null)) === token) await kv1(["DEL", k]).catch(() => {});
  };
}

async function withLock<T>(name: string, ttl: number, waitMs: number, fn: () => Promise<T>): Promise<T | null> {
  for (const until = Date.now() + waitMs; ;) {
    const release = await take(name, ttl);
    if (release) try { return await fn(); } finally { await release(); }
    if (Date.now() >= until) return null;
    await sleep(500);
  }
}

/** A payment holds its sending account, and its notes, at most this long if the server dies holding them. */
const HOLD_S = 200;
const CHANNEL_WAIT_MS = 25_000;

async function takeChannel(channels: readonly Keypair[]): Promise<{ channel: Keypair; release: () => Promise<void> } | null> {
  const start = Math.floor(Math.random() * channels.length);
  for (const until = Date.now() + CHANNEL_WAIT_MS; ;) {
    for (let i = 0; i < channels.length; i++) {
      const channel = channels[(start + i) % channels.length]!;
      const release = await take(channel.publicKey(), HOLD_S);
      if (release) return { channel, release };
    }
    if (Date.now() >= until) return null;
    await sleep(750);
  }
}

const refuse = (status: number, code: string, message: string): RelayRefusal => ({ status, code, message });
const PAUSED = refuse(503, "relay_unavailable", "Gloam’s Stellar relay is paused for a moment. Nothing was sent. Try again shortly.");
const BUSY = refuse(429, "rate_limited", "Too many requests. Nothing was sent. Try again in a little while.");

/** Count one try from this IP, before anything is read or checked. */
export async function relayAttempt(req: Request, vault: StellarVault, now = Date.now()): Promise<RelayRefusal | null> {
  const caps = relayCaps(vault.network === "mainnet", process.env);
  return (await addRateCount(clientIp(req), "stellar-relay-try", 1, now)) > caps.attemptsPerIpPerMin ? BUSY : null;
}

/** Count one move that passed every check, `weight` of the day's (relayPolicy moveWeight). On mainnet, without the shared count, nothing is sent. */
export async function relayCount(req: Request, vault: StellarVault, env: Env = process.env, now = Date.now(), weight = 1): Promise<RelayRefusal | null> {
  const mainnet = vault.network === "mainnet";
  const strict = { failClosed: mainnet };
  const caps = relayCaps(mainnet, env);
  const ip = clientIp(req);
  try {
    if ((await addRateCount("all", "stellar-relay-spend", 0, now, DAY, strict)) >= Number(caps.spendPerDay))
      return refuse(503, "relay_day_used", "Gloam’s Stellar relay has sent all it can today. Nothing was sent. Try again after 00:00 UTC.");
    if ((await addRateCount(ip, "stellar-relay-move", 1, now)) > caps.movesPerIpPerMin) return BUSY;
    if ((await addRateCount(ip, "stellar-relay-move-day", weight, now, DAY, strict)) > caps.movesPerIpPerDay)
      return refuse(429, "rate_limited", "That’s all the private moves that can be sent from here today. Try again after 00:00 UTC.");
    if ((await addRateCount("all", "stellar-relay-move-all", weight, now, DAY, strict)) > caps.movesPerDay)
      return refuse(503, "relay_day_used", "Gloam’s Stellar relay has sent all it can today. Nothing was sent. Try again after 00:00 UTC.");
    return null;
  } catch (e) {
    if (e instanceof SharedCountUnavailable) return PAUSED;
    throw e;
  }
}

// ------------------------------------------------------------------ one move

export type RelayResult =
  | { ok: true; hash: string; /** Waits for the last transaction and gives the sending account back: run it after the answer. */ finish: () => Promise<void> }
  | ({ ok: false } & RelayRefusal);

/**
 * Check a move and send it: the rules, the proof, the vault's state, the caps, then the proof's
 * parts one transaction after another, and last the one that moves the money. Until that last one
 * is submitted every failure is "nothing was sent". Once it may have been, the answer says so
 * ("maybe_sent") and the app looks for it in the vault's history instead of paying again.
 */
export async function relaySend(input: {
  op: VaultOp;
  vault: StellarVault;
  main: Keypair;
  channels: readonly Keypair[];
  chain: RelayChain;
  verify: (op: VaultOp) => Promise<boolean>;
  /** False when a cash out's address is on a sanctions list. */
  screen: (address: string) => Promise<boolean>;
  count: () => Promise<RelayRefusal | null>;
  now?: () => number;
}): Promise<RelayResult> {
  const { op, vault, chain, channels } = input;
  const now = input.now ?? Date.now;
  const stop = (r: RelayRefusal): RelayResult => ({ ok: false, ...r });
  const bad = checkOp(op, { vault, minCashOut: MIN_CASH_OUT[vault.network], relays: [input.main.publicKey(), ...channels.map((c) => c.publicKey())] });
  if (bad) return stop(bad);
  if (op.kind === "unshield" && !(await input.screen(op.to))) return stop(refuse(403, "screened", "Gloam can’t send to that address."));

  let balance: bigint | null, state: OpState;
  try {
    if (!(await input.verify(op))) return stop(refuse(422, "bad_proof", "That proof doesn’t check out. Nothing was sent. Try again."));
    [balance, state] = await Promise.all([chain.balance(), chain.state(op)]);
  } catch {
    return stop(PAUSED);
  }
  const unfit = checkState(state);
  if (unfit) return stop(unfit);
  if (balance === null || balance < LOW_XLM[vault.network]) return stop(refuse(503, "relay_low", "Gloam’s Stellar relay is paused. Nothing was sent. Try again later."));

  // The same notes twice (a second tap, a retry while the first is on its way) would pay for one that can't land.
  const held: (() => Promise<void>)[] = [];
  const letGo = async () => { await Promise.all(held.splice(0).map((f) => f())); };
  try {
    for (const n of op.nullifiers) {
      const release = await take(`note:${vault.contract}:${createHash("sha256").update(toWord(n)).digest("hex").slice(0, 32)}`, HOLD_S);
      if (!release) { await letGo(); return stop(refuse(409, "in_flight", "This is already on its way.")); }
      held.push(release);
    }
    const counted = await input.count();
    if (counted) { await letGo(); return stop(counted); }
    const got = await takeChannel(channels);
    if (!got) { await letGo(); return stop(refuse(503, "busy", "Gloam’s Stellar relay is busy. Nothing was sent. Try again in a minute.")); }
    held.push(got.release);

    await chain.open(got.channel);
    for (const call of vaultCalls(op, got.channel.publicKey())) {
      let sent: Sent;
      try {
        sent = await chain.send(got.channel, call);
      } catch (e) {
        if (!call.final || e instanceof NotSent) throw e;
        // Submitted, and the node's answer was lost. Keep the notes and the account held until that lapses.
        console.warn("gloam_stellar_relay", JSON.stringify({ at: call.method, why: "no answer" }));
        return stop(refuse(502, "maybe_sent", "Stellar didn’t answer Gloam’s relay. It may still go through, so refresh before you try again."));
      }
      await addRateCount("all", "stellar-relay-spend", Number(sent.fee), now(), DAY).catch(() => 0);
      if (call.final) {
        return { ok: true, hash: sent.hash, finish: async () => {
          // Still not in a ledger when its time is up: the hold lapses on its own, a while after that.
          if ((await chain.wait(sent.hash, (VALID_S + 15) * 1000)) !== "unknown") await letGo();
        } };
      }
      const landed = await chain.wait(sent.hash, 45_000);
      if (landed !== "success") throw new NotSent(`${call.method} ${landed}`);
    }
    throw new NotSent("nothing to send");
  } catch (e) {
    await letGo();
    // Never the op: its nullifiers and outputs say which payment it was.
    console.warn("gloam_stellar_relay", JSON.stringify({ why: e instanceof Error ? e.message.slice(0, 160) : "failed" }));
    return stop(refuse(502, "relay_failed", "Gloam’s Stellar relay couldn’t send this. Nothing was sent. Try again in a minute."));
  }
}
