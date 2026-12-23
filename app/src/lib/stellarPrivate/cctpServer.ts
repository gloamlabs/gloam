import "server-only";

/**
 * USDC between Stellar and other networks, server side (api/stellar/cctp;
 * cctp.ts says the whole flow). Three things Gloam's relay sends, and what
 * stops it sending anything else:
 *
 *  - A cash out to another network (cashOutAcross): the same proven move the
 *    relay always sends, but paid to an exit. The page sends the exit's terms
 *    with it. They are checked (cctpOut checkExit), the address is worked out
 *    from them here and by the factory itself, and it must be the one the proof
 *    pays. The address on the other network is screened. Circle must be taking
 *    transfers to that network at that fee, since money at an exit can go
 *    nowhere else: nothing is sent into one that couldn't be sent on.
 *  - The exit's send (sendExit): burns what an exit holds. The page asks for it,
 *    the cash out asks for it itself, and anybody else could too: the terms fix
 *    where the money goes. Asking twice sends once.
 *  - A bring-in's delivery (receiveIn): Circle's message, read from Circle here
 *    and never taken from the page, only when it is a burn as Gloam makes them
 *    (cctpIn checkReceive).
 *
 * An exit's terms aren't on chain until it is sent, so they are kept under its
 * address before the cash out goes, for an account that comes back on another
 * device (keptExit). They hold what the burn makes public minutes later, and
 * nothing of the account.
 *
 * Environment (names only):
 *  - STELLAR_CCTP_PER_IP_PER_DAY, STELLAR_CCTP_PER_DAY: bring-ins delivered a
 *    day, per IP and for everyone (defaults 10 and 200 on mainnet, 50 and 5,000
 *    on testnet). Exits sent that aren't one of ours are held to the same two.
 *  - The relay's own (relayServer.ts): its key, its caps, its XLM a day.
 */
import { Address, nativeToScVal, xdr, type Keypair } from "@stellar/stellar-sdk/base";
import { CCTP_STANDARD, feeBpsFrom, forwardFeeFrom, hexToBytes, type ForwardFee } from "@/lib/cctp";
import { irisBurnTo, irisGet, irisReattest } from "@/lib/cctpIris";
import { addRateCount, clientIp, SharedCountUnavailable } from "@/lib/mcpRemote/rateLimit";
import { kv1 } from "@/lib/partnersKv";
import { SCREEN_BLOCKED_MESSAGE } from "@/lib/screening";
import { stellarNet } from "../stellarNet";
import { CCTP_STELLAR_DOMAIN, UNIT, exitMaxFee, type StellarCctp, type StellarCctpInfo } from "./cctp";
import { checkReceive } from "./cctpIn";
import { checkExit, encodeExit, exitAddress, exitArgs, exitGets, parseExit, type ExitTerms } from "./cctpOut";
import type { StellarVault } from "./deployment";
import type { VaultOp } from "./ops";
import type { RelayRefusal } from "./relayPolicy";
import { relayInvoke, relaySend, type RelayChain, type RelayNode, type RelayResult } from "./relayServer";

type Env = Record<string, string | undefined>;
const DAY = 86_400;
const no = (status: number, code: string, message: string): RelayRefusal => ({ status, code, message });
const CIRCLE_CLOSED = no(503, "circle_closed", "Circle isn’t taking transfers to that network from Stellar right now. Nothing was sent. Try again later.");
const SLOW = no(502, "upstream_unavailable", "Stellar is slow to answer. Try again.");

/** Who a cash out or a bring-in is screened by: swapped in a self-test. */
export type Screens = {
  evm(address: string): Promise<boolean>;
  solana(addresses: readonly string[]): Promise<boolean>;
  stellar(address: string): Promise<boolean>;
  /** The USDC account a burn to Solana names and its owner, read from Solana, or why it can't be paid. */
  solanaAccount(burn: { recipient: string; setupOwner: string | null }): Promise<"unavailable" | { refused: string } | { recipient: string; owner: string }>;
};

export type CctpDeps = {
  vault: StellarVault;
  cctp: StellarCctp;
  main: Keypair;
  channels: readonly Keypair[];
  chain: RelayChain & RelayNode;
  screens: Screens;
  fetcher?: typeof fetch;
  now?: () => number;
  /** How long to wait for another ask about the same exit, in ms. */
  waitMs?: number;
};

// ------------------------------------------------------------------ what it costs

let priced: { until: number; iris: string; info: StellarCctpInfo } | undefined;

/** Circle's fees each way, held a minute; a few seconds when it didn't answer for one, which would leave that network out. */
export async function cctpInfo(cctp: StellarCctp, fetcher: typeof fetch = fetch, now = Date.now()): Promise<StellarCctpInfo> {
  if (priced && priced.iris === cctp.iris && now < priced.until) return priced.info;
  let missed = false;
  const get = async (path: string) => {
    for (let i = 0; i < 2; i++) {
      const r = await irisGet(cctp, `/v2/burn/USDC/fees/${path}`, fetcher).catch(() => null);
      if (r?.status === 200) return r.json;
    }
    missed = true;
    return null;
  };
  const wire = (f: ForwardFee | null) => (f ? { low: String(f.low), med: String(f.med), high: String(f.high) } : null);
  const [sources, destinations] = await Promise.all([
    Promise.all(cctp.chains.map(async (c) => ({
      domain: c.domain, chainId: c.chainId,
      fastBps: c.fast ? feeBpsFrom(await get(`${c.domain}/${CCTP_STELLAR_DOMAIN}`), 1000) : 0,
    }))),
    Promise.all((cctp.exitFactory ? cctp.chains : []).map(async (c) => {
      const path = `${CCTP_STELLAR_DOMAIN}/${c.domain}?forward=true`;
      const [plain, setup] = await Promise.all([get(path), c.kind === "svm" ? get(`${path}&includeRecipientSetup=true`) : null]);
      return {
        domain: c.domain, chainId: c.chainId, forward: wire(forwardFeeFrom(plain, CCTP_STANDARD)),
        ...(c.kind === "svm" ? { forwardSetup: wire(forwardFeeFrom(setup, CCTP_STANDARD)) } : {}),
      };
    })),
  ]);
  const info: StellarCctpInfo = { on: true, sources, destinations };
  priced = { until: now + (missed ? 5_000 : 60_000), iris: cctp.iris, info };
  return info;
}

/** Whether `maxFee` still pays for delivery to `domain`, and isn't far over it: Circle keeps all of it. */
async function feeStands(cctp: StellarCctp, domain: number, setup: boolean, maxFee: bigint, fetcher?: typeof fetch): Promise<boolean | null> {
  const r = await irisGet(cctp, `/v2/burn/USDC/fees/${CCTP_STELLAR_DOMAIN}/${domain}?forward=true${setup ? "&includeRecipientSetup=true" : ""}`, fetcher).catch(() => null);
  const fee = r?.status === 200 ? forwardFeeFrom(r.json, CCTP_STANDARD) : null;
  const most = fee && exitMaxFee(fee);
  if (!fee || !most) return null;
  return maxFee >= fee.med * UNIT && maxFee <= most * 3n;
}

const bytes = (hex: string) => xdr.ScVal.scvBytes(hexToBytes(hex));
const address = (a: string) => Address.fromString(a).toScVal();
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });

/** Whether Circle would burn `amount` to `domain` now: read before any money goes to an exit. Throws when Stellar doesn't answer. */
async function circleOpen(chain: RelayNode, cctp: StellarCctp, domain: number, amount: bigint, maxFee: bigint): Promise<boolean> {
  const [paused, remote, least, most] = await Promise.all([
    chain.read(cctp.messenger, "paused", []),
    chain.read(cctp.messenger, "get_remote_token_messenger", [xdr.ScVal.scvU32(domain)]).then((v) => v !== null && v !== undefined, () => false),
    chain.read(cctp.messenger, "get_min_fee_amount", [address(cctp.usdc), i128(amount)]),
    chain.read(cctp.messenger, "get_max_burn_amount_per_message", [address(cctp.usdc)]),
  ]);
  return paused === false && remote && BigInt(least as bigint) <= maxFee && amount <= BigInt(most as bigint);
}

// ------------------------------------------------------------------ exits, kept until they are sent

const exitKey = (network: string, exit: string) => `gloam:stellar:v1:exit:${network}:${exit}`;
/** An exit that hasn't been sent is kept over a year; one that has, a month, for its transaction. */
const KEEP_S = 400 * DAY, KEEP_SENT_S = 30 * DAY;
type Kept = { terms: ExitTerms; /** The burn, once one was sent. */ burn: string | null };

export async function keptExit(network: string, exit: string): Promise<Kept | null> {
  const raw = await kv1(["GET", exitKey(network, exit)]);
  if (typeof raw !== "string") return null;
  try {
    const v = JSON.parse(raw) as { terms?: unknown; burn?: unknown };
    const terms = parseExit(v.terms);
    return terms && { terms, burn: typeof v.burn === "string" && /^[0-9a-f]{64}$/.test(v.burn) ? v.burn : null };
  } catch {
    return null;
  }
}

/** Keep the terms before the money goes. Throws when they didn't keep: then nothing is sent. */
async function keepExit(network: string, exit: string, terms: ExitTerms): Promise<void> {
  // The address is made of the terms, so what is there already says the same.
  await kv1(["SET", exitKey(network, exit), JSON.stringify({ terms: encodeExit(terms), burn: null }), "NX", "EX", KEEP_S]);
}
/** Note the burn that was sent, or (null) that it failed. Kept as long as an unsent exit until it is known to have landed. */
const keepBurn = (network: string, exit: string, terms: ExitTerms, burn: string | null, landed = false) =>
  kv1(["SET", exitKey(network, exit), JSON.stringify({ terms: encodeExit(terms), burn }), "EX", landed ? KEEP_SENT_S : KEEP_S]).catch(() => null);

// ------------------------------------------------------------------ the rules shared by both sends

type Checked = { ok: true; exit: string; setup: boolean } | { ok: false; refusal: RelayRefusal };

/** The terms are Gloam's shape, name a recipient that may be paid, and give the exit's address. */
async function checkTerms(d: CctpDeps, terms: ExitTerms): Promise<Checked> {
  const stop = (refusal: RelayRefusal): Checked => ({ ok: false, refusal });
  if (!d.cctp.exitFactory) return stop(no(503, "cctp_off", "Cashing out to other networks isn’t on here."));
  const shape = checkExit(terms, d.cctp);
  if (!shape.ok) return stop(no(422, "not_relayable", shape.message));
  const blocked = no(403, "screened", SCREEN_BLOCKED_MESSAGE);
  if (shape.dest.kind === "evm") {
    if (!(await d.screens.evm(`0x${terms.recipient.slice(-40)}`))) return stop(blocked);
  } else {
    const to = await d.screens.solanaAccount({ recipient: terms.recipient, setupOwner: shape.setupOwner });
    if (to === "unavailable") return stop(no(502, "upstream_unavailable", "Solana is slow to answer. Nothing was sent. Try again."));
    if ("refused" in to) return stop(no(422, "not_relayable", "That Solana address can’t be paid USDC. Check it and try again."));
    if (!(await d.screens.solana([to.recipient, to.owner]))) return stop(blocked);
  }
  return { ok: true, exit: exitAddress(d.cctp.exitFactory, stellarNet(d.vault.network).passphrase, terms), setup: shape.setupOwner !== null };
}

// ------------------------------------------------------------------ a cash out to another network

/** Send a proven cash out to the exit `terms` make. After it lands, sendExit sends it on. */
export async function cashOutAcross(d: CctpDeps & {
  op: VaultOp;
  terms: ExitTerms;
  verify: (op: VaultOp) => Promise<boolean>;
  count: () => Promise<RelayRefusal | null>;
}): Promise<RelayResult & { exit?: string }> {
  const { op, terms, vault, cctp, chain } = d;
  const stop = (r: RelayRefusal): RelayResult => ({ ok: false, ...r });
  if (op.kind !== "unshield" || op.asset !== vault.assets.USDC || op.asset !== cctp.usdc) return stop(no(422, "not_relayable", "Gloam cashes out only USDC to other networks."));
  const checked = await checkTerms(d, terms);
  if (!checked.ok) return stop(checked.refusal);
  const { exit } = checked;
  // The proof pays `op.to` and nobody else: anywhere but these terms' own exit, the money would be lost.
  if (op.to !== exit) return stop(no(422, "not_relayable", "That cash out doesn’t match where it is going. Nothing was sent. Try again."));
  try {
    const [said, fee, stands] = await Promise.all([
      chain.read(cctp.exitFactory!, "address", exitArgs(terms)),
      chain.read(vault.contract, "fee", []) as Promise<{ bps?: unknown }>,
      feeStands(cctp, terms.domain, checked.setup, terms.maxFee, d.fetcher),
    ]);
    if (said !== exit) return stop(no(503, "cctp_off", "Cashing out to other networks is paused. Nothing was sent."));
    if (typeof fee?.bps !== "number") return stop(SLOW);
    const net = exitGets(op.amount, fee.bps, terms.maxFee);
    if (net === null) return stop(no(422, "too_small", "That amount doesn’t cover the transfer fee. Nothing was sent."));
    if (stands === null) return stop(no(503, "circle_fee", "The transfer fee for that network isn’t available right now. Nothing was sent. Try again in a minute."));
    if (!stands) return stop(no(409, "fee_changed", "The transfer fee changed. Nothing was sent. Review the cash out again."));
    if (!(await circleOpen(chain, cctp, terms.domain, net, terms.maxFee))) return stop(CIRCLE_CLOSED);
  } catch {
    return stop({ ...SLOW, message: "Stellar is slow to answer. Nothing was sent. Try again." });
  }
  const out = await relaySend({
    op, vault, chain, exit, main: d.main, channels: d.channels, verify: d.verify, now: d.now,
    screen: async () => true, // the address on the other network was, above
    count: async () => {
      await keepExit(vault.network, exit, terms); // throws when it can't be kept: relaySend then sends nothing
      return d.count();
    },
  });
  return { ...out, exit };
}

// ------------------------------------------------------------------ sending an exit on

/** Under this at an exit Gloam's relay didn't pay itself, the network fee is more than it is worth. */
const LEAST_UNKNOWN = 10_000_000n;

export type ExitSent = { ok: true; burn: string } | ({ ok: false } & RelayRefusal);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Burn what the exit `terms` make holds, once: with nothing there, the burn that took it. */
export async function sendExit(d: CctpDeps & { terms: ExitTerms; count: () => Promise<RelayRefusal | null>; uncount: () => Promise<void> }): Promise<ExitSent> {
  const { terms, vault, cctp, chain } = d;
  const { network } = vault;
  const stop = (r: RelayRefusal): ExitSent => ({ ok: false, ...r });
  const checked = await checkTerms(d, terms);
  if (!checked.ok) return stop(checked.refusal);
  const { exit } = checked;
  for (const until = Date.now() + (d.waitMs ?? 60_000); ;) {
    let held: bigint, kept: Kept | null;
    try {
      [held, kept] = await Promise.all([chain.read(cctp.usdc, "balance", [address(exit)]) as Promise<bigint>, keptExit(network, exit)]);
    } catch {
      return stop(SLOW);
    }
    // The exit burns whole units of Circle's, and Circle wants more than its fee.
    if (held - (held % UNIT) <= terms.maxFee)
      return kept?.burn ? { ok: true, burn: kept.burn } : stop(no(409, "nothing_there", "There is nothing at that address to send."));
    if (!kept && held < LEAST_UNKNOWN) return stop(no(422, "too_small", "That’s too small to send."));
    const out = await relayInvoke({
      vault, main: d.main, channels: d.channels, chain, now: d.now,
      hold: `exit:${exit}`,
      call: { contract: cctp.exitFactory!, method: "send", args: exitArgs(terms), most: stellarNet(network).maxFee.move },
      // One of ours was counted as the cash out it is. Money that comes to it after that is counted.
      count: kept && !kept.burn ? async () => null : d.count,
      uncount: kept && !kept.burn ? undefined : d.uncount,
      sent: (hash) => keepBurn(network, exit, terms, hash),
    });
    if (out === "taken") {
      // Another ask is sending it: look again when that one is done.
      if (Date.now() >= until) return stop(no(409, "in_flight", "This is already on its way."));
      await sleep(1_500);
      continue;
    }
    if (!out.ok) {
      const asked = out.code === null ? out.refusal : no(503, "circle_closed", "Circle isn’t taking this transfer right now. Your money waits at its own address and can only go where you sent it. Try again later.");
      return stop(asked);
    }
    if (out.landed === "success") {
      await keepBurn(network, exit, terms, out.hash, true);
      return { ok: true, burn: out.hash };
    }
    if (out.landed === "failed") await keepBurn(network, exit, terms, null);
    return stop(out.landed === "failed"
      ? no(502, "relay_failed", "Stellar didn’t take it. Your money is where it was. Try again in a minute.")
      : no(502, "maybe_sent", "Stellar hasn’t confirmed it yet. Check again in a minute."));
  }
}

// ------------------------------------------------------------------ a bring-in

export type Received = { ok: true; hash: string | null; /** Stellar's units. */ amount: string; to: string } | ({ ok: false } & RelayRefusal);

const wholeNumber = (v: string | undefined) => (/^\d{1,7}$/.test((v ?? "").trim()) ? Number(v) : null);

/** What `cctpCount` allows a day. */
export function cctpCaps(mainnet: boolean, env: Env = process.env) {
  return {
    perIp: wholeNumber(env.STELLAR_CCTP_PER_IP_PER_DAY) ?? (mainnet ? 10 : 50),
    perDay: wholeNumber(env.STELLAR_CCTP_PER_DAY) ?? (mainnet ? 200 : 5_000),
  };
}

/** Counts one delivery that is about to be sent, and gives it back when it wasn't. On mainnet, without the shared count, nothing is sent. */
export function cctpCount(req: Request, vault: StellarVault, spendPerDay: bigint, env: Env = process.env, now = Date.now()) {
  const mainnet = vault.network === "mainnet";
  const strict = { failClosed: mainnet };
  const caps = cctpCaps(mainnet, env);
  const both = [[clientIp(req), "stellar-cctp-day"], ["all", "stellar-cctp-all"]] as const;
  const used = no(503, "relay_day_used", "Gloam’s Stellar relay has sent all it can today. Your money is safe. Try again after 00:00 UTC.");
  return {
    async count(): Promise<RelayRefusal | null> {
      try {
        if ((await addRateCount("all", "stellar-relay-spend", 0, now, DAY, strict)) >= Number(spendPerDay)) return used;
        const [ip, all] = await Promise.all(both.map(([who, bucket]) => addRateCount(who, bucket, 1, now, DAY, strict)));
        if (ip! > caps.perIp) return no(429, "rate_limited", "That’s all that can be brought in from here today. Your money is safe. Try again after 00:00 UTC.");
        return all! > caps.perDay ? used : null;
      } catch (e) {
        if (e instanceof SharedCountUnavailable) return no(503, "relay_unavailable", "Gloam’s Stellar relay is paused for a moment. Your money is safe. Try again shortly.");
        throw e;
      }
    },
    async uncount(): Promise<void> {
      await Promise.all(both.map(([who, bucket]) => addRateCount(who, bucket, -1, now, DAY, { failClosed: true }).catch(() => 0)));
    },
  };
}

const inKey = (network: string, nonce: string) => `gloam:stellar:v1:cctp-in:${network}:${nonce}`;
/** What Circle's contracts say when a message was delivered before, and what USDC says to a wallet that hasn't added it. */
const NONCE_USED = 6908, NO_TRUSTLINE = 13;
/** Ledgers before a message lapses in which it isn't sent any more: about a minute. */
const EXPIRY_MARGIN = 12n;

/** Deliver the burn in transaction `tx` on `domain` to the Stellar wallet it names. */
export async function receiveIn(d: CctpDeps & { domain: number; tx: string; count: () => Promise<RelayRefusal | null>; uncount: () => Promise<void> }): Promise<Received> {
  const { vault, cctp, chain } = d;
  const stop = (r: RelayRefusal): Received => ({ ok: false, ...r });
  let found: Awaited<ReturnType<typeof irisBurnTo>>;
  try {
    found = await irisBurnTo(cctp, d.domain, d.tx, CCTP_STELLAR_DOMAIN, d.fetcher);
  } catch {
    return stop(no(502, "circle_unavailable", "The bridge is slow to answer. Try again."));
  }
  if (!found) return stop(no(404, "not_to_stellar", "That transaction has no USDC transfer to Stellar."));
  if (found.status === "pending") return stop(no(409, "pending", "Circle hasn’t signed this transfer yet."));
  const m = checkReceive(found.decoded, cctp);
  if (!m.ok || found.decoded.sourceDomain !== d.domain) return stop(no(422, "not_relayable", "Gloam’s relay doesn’t deliver this transfer."));
  const sender = found.decoded.body.messageSender;
  const [toOk, fromOk] = await Promise.all([
    d.screens.stellar(m.to),
    m.source.kind === "evm" ? d.screens.evm(`0x${sender.slice(-40)}`) : import("../starknetPrivacy/cctpOutSolana").then((s) => d.screens.solana([s.bytes32ToSolana(sender)])),
  ]);
  if (!toOk || !fromOk) return stop(no(403, "screened", SCREEN_BLOCKED_MESSAGE));
  if (m.expiration > 0n) {
    const at = await chain.ledger().catch(() => null);
    if (at === null) return stop(SLOW);
    if (BigInt(at) + EXPIRY_MARGIN >= m.expiration) {
      await irisReattest(cctp, found.nonce, d.fetcher).catch(() => false);
      return stop(no(409, "cctp_expired", "Circle is signing this transfer again. Try again in a minute."));
    }
  }
  const { nonce } = found;
  const arrived = { amount: String(m.amount), to: m.to };
  const out = await relayInvoke({
    vault, main: d.main, channels: d.channels, chain, now: d.now,
    hold: `cctp-in:${nonce}`,
    call: { contract: cctp.forwarder, method: "mint_and_forward", args: [bytes(found.message), bytes(found.attestation)], most: stellarNet(vault.network).maxFee.stage },
    count: d.count,
    uncount: d.uncount,
    sent: (hash) => kv1(["SET", inKey(vault.network, nonce), hash, "EX", KEEP_SENT_S]).catch(() => null),
  });
  if (out === "taken") return stop(no(409, "in_flight", "This is already on its way."));
  if (!out.ok) {
    if (out.code === NONCE_USED) {
      const hash = await kv1(["GET", inKey(vault.network, nonce)]).catch(() => null);
      return { ok: true, hash: typeof hash === "string" ? hash : null, ...arrived };
    }
    if (out.code === NO_TRUSTLINE) return stop(no(422, "no_trustline", "That Stellar wallet hasn’t turned on USDC, so it can’t take this yet. Turn it on, then try again. Your money is safe."));
    return stop(out.refusal);
  }
  if (out.landed === "success") return { ok: true, hash: out.hash, ...arrived };
  return stop(out.landed === "failed"
    ? no(502, "relay_failed", "Stellar didn’t take it. Your money is safe. Try again in a minute.")
    : no(409, "in_flight", "This is already on its way."));
}
