/**
 * Gloam on Stellar for agents: the gloam_stellar_* tools.
 *
 * Stellar runs on Gloam's own vault there, through @gloamtrade/sdk/stellar. NOT OPEN ON MAINNET
 * YET: until it is, every tool that needs it says so (status "not_open") and sends nothing.
 * GLOAM_STELLAR_NETWORK=testnet uses the testnet vault where Gloam's testnet relay is on.
 *
 * What it hides, said plainly in every answer: who paid, who was paid and the amount. A cash out
 * shows the destination and the amount; a payroll shows about how many people it paid. A payment
 * can be taken back by its payer until the payee accepts it, so an agent accepts what it is paid
 * (gloam_stellar_accept) before it counts on it.
 *
 * The agent's private Stellar account comes from its EVM key (GLOAM_AGENT_PRIVATE_KEY): the key
 * signs the Gloam app's fixed account text, so it is the same account the Gloam app opens for that
 * wallet (index GLOAM_STELLAR_ACCOUNT_INDEX, default 0). The key never leaves this process. Proofs
 * are made here and Gloam's relay sends them, so the agent never needs XLM. Money reaches it by
 * being paid privately, from the Gloam app or another agent.
 *
 * Every tool that moves money out passes the owner's spending limits first (src/policy.ts) as
 * "pay", on the network "stellar-mainnet" or "stellar-testnet". A team payment is checked person by
 * person: each must be an allowed recipient inside the per-payment cap, and together they count
 * against the day. One refusal and nobody is paid. No limits configured means no spending.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  STELLAR_PRIVACY,
  STELLAR_PRIVACY_NOTE,
  STELLAR_TEAM_MAX,
  isStellarAddress,
  stellarAsset,
  stellarNetworkInfo,
  type StellarAsset,
  type StellarNetworkKey,
} from "@gloamtrade/sdk";
import type * as StellarSdk from "@gloamtrade/sdk/stellar";
import type { Address } from "viem";
import { agentPrivateKey } from "./signer.js";
import { authorizeSpend, settleSpend, type Gate } from "./spendGuard.js";

type Env = Record<string, string | undefined>;
type ToolAnswer = { content: { type: "text"; text: string }[] };

/** The Stellar tools' names, in the order they are registered. */
export const STELLAR_TOOLS = [
  "gloam_stellar_info",
  "gloam_stellar_balance",
  "gloam_stellar_accept",
  "gloam_stellar_pay",
  "gloam_stellar_pay_team",
  "gloam_stellar_cash_out",
] as const;

/** The plain line for agents, on every Stellar answer. */
export const STELLAR_AGENT_PRIVACY = STELLAR_PRIVACY_NOTE;

/** What every Stellar answer says while Gloam's relay is off for the network. */
export const STELLAR_NOT_OPEN = "Stellar is not open on Gloam yet. Nothing was sent.";

/** The Stellar network from GLOAM_STELLAR_NETWORK (default mainnet). */
export function stellarNetworkKey(env: Env = process.env): StellarNetworkKey {
  const v = env.GLOAM_STELLAR_NETWORK?.trim().toLowerCase() || "mainnet";
  if (v !== "mainnet" && v !== "testnet") throw new Error('GLOAM_STELLAR_NETWORK must be "mainnet" or "testnet".');
  return v;
}

/** Private account index from GLOAM_STELLAR_ACCOUNT_INDEX (default 0). */
export function stellarAccountIndex(env: Env = process.env): number {
  const raw = env.GLOAM_STELLAR_ACCOUNT_INDEX?.trim();
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0 || n > 1_000_000) throw new Error("GLOAM_STELLAR_ACCOUNT_INDEX must be a whole number from 0 to 1000000.");
  return n;
}

/** Where Gloam's Stellar routes are (GLOAM_STELLAR_BASE_URL, default https://www.gloam.trade). */
export function stellarBaseUrl(env: Env = process.env): string | undefined {
  const v = env.GLOAM_STELLAR_BASE_URL?.trim().replace(/\/+$/, "");
  if (!v) return undefined;
  if (!/^https:\/\/[^/?#]+$/.test(v) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(v)) throw new Error("GLOAM_STELLAR_BASE_URL must be an https origin.");
  return v;
}

export interface StellarToolContext {
  env: Env;
  text: (value: unknown) => ToolAnswer;
  errMsg: (e: unknown) => string;
  /** The Stellar client module (tests pass a fake). */
  sdk?: () => Promise<typeof StellarSdk>;
}

type Opened = { sdk: typeof StellarSdk; account: StellarSdk.GloamStellarAccount; network: StellarNetworkKey };

const amountArg = z.string().describe('Amount in whole units, like "2.5" (at most 7 decimals).');
const assetArg = z.enum(["USDC", "XLM"]).optional().describe("The asset. Default USDC. Mainnet takes USDC only; XLM is on testnet.");
const toArg = z.string().describe("The person's whole Gloam private address on Stellar (starts gs1. on mainnet, gst1. on testnet; about 1,700 characters). Never shorten it.");

export function registerStellarTools(server: McpServer, ctx: StellarToolContext): void {
  const { env, text, errMsg } = ctx;
  const load = ctx.sdk ?? (() => import("@gloamtrade/sdk/stellar"));
  const fail = (value: Record<string, unknown>) => ({ ...text({ status: "error", ...value, privacy: STELLAR_AGENT_PRIVACY }), isError: true });

  /** The opened account, kept for the life of the server (its keys stay in memory, never in an answer). */
  let opened: { key: string; account: Promise<StellarSdk.GloamStellarAccount> } | null = null;

  async function open(): Promise<Opened | { error: Record<string, unknown> }> {
    let key: string | null, index: number, base: string | undefined, network: StellarNetworkKey;
    try {
      key = agentPrivateKey(env);
      index = stellarAccountIndex(env);
      base = stellarBaseUrl(env);
      network = stellarNetworkKey(env);
    } catch (e) {
      return { error: { error: errMsg(e) } };
    }
    if (!key) {
      return {
        error: {
          error:
            "No agent key. Set GLOAM_AGENT_PRIVATE_KEY (the agent's EVM key) in the environment or ~/.gloam/agent.env, then restart this server. It opens the same private Stellar account the Gloam app opens for that wallet.",
        },
      };
    }
    const sdk = await load();
    const fingerprint = `${network}:${index}:${base ?? ""}:${[...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)}`;
    if (!opened || opened.key !== fingerprint) {
      const { privateKeyToAccount } = await import("viem/accounts");
      const p = sdk.openStellarAccount({ wallet: privateKeyToAccount(key as `0x${string}`), index, network, ...(base ? { baseUrl: base } : {}) });
      p.catch(() => {
        if (opened?.account === p) opened = null;
      });
      opened = { key: fingerprint, account: p };
    }
    try {
      return { sdk, account: await opened.account, network };
    } catch (e) {
      return { error: errorFields(sdk, e) };
    }
  }

  /** A Stellar error as the answer's fields: whether anything may have been sent, and what to do. */
  function errorFields(sdk: typeof StellarSdk, e: unknown): Record<string, unknown> {
    const se = sdk.asStellarError(e);
    if (se instanceof sdk.StellarOffError) return { status: "not_open", code: se.code, error: se.message, next: STELLAR_NOT_OPEN };
    return {
      code: se.code,
      error: se.message,
      maybeSent: se.maybeSent,
      next: se.maybeSent ? "It may have been sent. Read gloam_stellar_balance before sending again: if the balance fell, it went through." : "Nobody was paid.",
    };
  }

  /** What a spend needs before the limits are asked: the asset, and the relay on. */
  async function ready(a: Opened, symbol: "USDC" | "XLM" | undefined): Promise<{ asset: StellarAsset } | { error: Record<string, unknown> }> {
    const info = stellarNetworkInfo(a.network), asset = stellarAsset(symbol ?? "USDC", a.network);
    if (!asset) return { error: { error: `Gloam takes ${info.assets.map((x) => x.symbol).join(" and ")} on ${info.name}, not ${symbol}. Nothing was sent.` } };
    const base = stellarBaseUrl(env);
    const relay = await a.sdk.stellarRelayStatus({ network: a.network, ...(base ? { baseUrl: base } : {}) });
    // Not open: said before the owner's limits are asked, so nothing is reserved or logged.
    if (!relay.on) return { error: relay.reachable ? { status: "not_open", code: "off", error: STELLAR_NOT_OPEN } : { error: "Gloam's Stellar relay can't be reached. Nothing was sent; try again shortly." } };
    return { asset };
  }

  /** Gate every payment, send once, settle every payment. All must be allowed or nothing is sent. */
  async function spend(
    a: Opened,
    asset: StellarAsset,
    payments: { recipient: string; amount: bigint }[],
    detail: string | undefined,
    send: () => Promise<StellarSdk.StellarSent>,
    said: (r: StellarSdk.StellarSent) => Record<string, unknown>
  ) {
    const info = stellarNetworkInfo(a.network), gates: Extract<Gate, { ok: true }>[] = [];
    const settle = (status: "sent" | "unconfirmed" | "failed", extra: { hash?: string; reason?: string }) => gates.map((g) => settleSpend(g, status, extra)).find(Boolean);
    for (const [i, { recipient, amount }] of payments.entries()) {
      const gate = authorizeSpend(
        { tool: "pay", network: info.key, chainId: info.listId, asset: asset.address as Address, amountWei: amount, recipient },
        env, Date.now(), { relay: true, ...(detail ? { detail } : {}) }
      );
      if (!gate.ok) {
        settle("failed", { reason: "Not sent: another payment of the same team was refused." });
        return fail({ ...gate.refusal, error: gate.refusal.message, ...(payments.length > 1 ? { payment: i + 1, next: "Nobody was paid." } : {}) });
      }
      gates.push(gate);
    }
    try {
      const r = await send();
      const logError = settle("sent", r.txHash ? { hash: r.txHash } : {});
      return text({
        status: "sent",
        network: info.key,
        txHash: r.txHash,
        explorer: r.explorer,
        ...(r.txHash ? {} : { note: "It landed; which transaction it was isn't known." }),
        ...said(r),
        ...(logError ? { logWarning: logError } : {}),
        privacy: STELLAR_AGENT_PRIVACY,
      });
    } catch (e) {
      const se = a.sdk.asStellarError(e);
      settle(se.maybeSent ? "unconfirmed" : "failed", { reason: se.message });
      return fail(errorFields(a.sdk, se));
    }
  }

  const badAmount = (amount: string, who = "") => ({ error: `${who}"${amount}" is not a positive amount with at most 7 decimals. Nothing was sent.` });

  server.registerTool(
    "gloam_stellar_info",
    {
      title: "Gloam on Stellar",
      description:
        "Gloam on Stellar (Gloam's own vault there; not open on mainnet yet): the assets, what a payment hides (who paid, who was paid, the amount), what a cash out and a payroll show, whether Gloam's relay is on, and this agent's private Stellar address to be paid at, if GLOAM_AGENT_PRIVATE_KEY is set. Read only.",
    },
    async () => {
      let network: StellarNetworkKey, base: string | undefined;
      try {
        network = stellarNetworkKey(env);
        base = stellarBaseUrl(env);
      } catch (e) {
        return fail({ error: errMsg(e) });
      }
      const info = stellarNetworkInfo(network), sdk = await load();
      const relay = await sdk.stellarRelayStatus({ network, ...(base ? { baseUrl: base } : {}) });
      let agent: Record<string, unknown> = { configured: false, how: "Set GLOAM_AGENT_PRIVATE_KEY to pay and get paid on Stellar." };
      if (env.GLOAM_AGENT_PRIVATE_KEY?.trim()) {
        const a = await open();
        agent = "error" in a ? { configured: true, ...a.error } : { configured: true, privateAddress: a.account.address, accountIndex: a.account.index };
      }
      return text({
        status: relay.on ? "open" : "not_open",
        ...(relay.on ? {} : { note: STELLAR_NOT_OPEN }),
        network: { key: info.key, name: info.name, assets: info.assets.map((x) => ({ symbol: x.symbol, contract: x.address, issuer: x.issuer, decimals: x.decimals })) },
        privacy: STELLAR_AGENT_PRIVACY,
        hidden: STELLAR_PRIVACY.hidden,
        visible: STELLAR_PRIVACY.visible,
        accept: STELLAR_PRIVACY.accept,
        issuer: STELLAR_PRIVACY.issuer,
        review: STELLAR_PRIVACY.review,
        relay: { reachable: relay.reachable, on: relay.on, funded: relay.funded, address: relay.relayer },
        agent,
        getPaid: "Give payers the whole privateAddress. Money reaches this agent by being paid privately, from Pay in the Gloam app or by another agent.",
        tools: [
          "gloam_stellar_balance: the private balance, and payments waiting to be accepted (read)",
          "gloam_stellar_accept: accept what this agent was paid, so its payer can't take it back; pays nobody",
          'gloam_stellar_pay: pay someone privately; free (limits tool "pay")',
          `gloam_stellar_pay_team: pay up to ${STELLAR_TEAM_MAX} people in one transaction, all or none; free (limits tool "pay", each person checked)`,
          'gloam_stellar_cash_out: cash out to a public Stellar account; the destination and amount are public (limits tool "pay")',
        ],
        limits: `Spending limits name the network "${info.key}": USDC with "network": "${info.key}" (or GLOAM_LIMIT_NETWORK=${info.key}). A recipient is the whole private address, or a public G address for a cash out.`,
      });
    }
  );

  server.registerTool(
    "gloam_stellar_balance",
    {
      title: "Stellar private balance",
      description:
        "This agent's private balance on Stellar, read and decrypted here, and the payments waiting for it to accept (their payers can still take those back). Needs GLOAM_AGENT_PRIVATE_KEY. Read only.",
      inputSchema: { asset: assetArg },
    },
    async ({ asset }) => {
      const a = await open();
      if ("error" in a) return fail(a.error);
      const symbol = asset ?? "USDC", show = a.sdk.formatStellarAmount;
      try {
        const b = await a.sdk.stellarBalance(a.account, { asset: symbol });
        return text({
          network: stellarNetworkInfo(a.network).key,
          asset: symbol,
          balance: show(b.balance),
          waiting: b.waiting.map((w) => ({ id: w.id, amount: show(w.amount) })),
          ...(b.waiting.length ? { next: "Call gloam_stellar_accept to make them yours. Until then whoever sent them can take them back." } : {}),
          privateAddress: a.account.address,
          privacy: STELLAR_AGENT_PRIVACY,
        });
      } catch (e) {
        return fail(errorFields(a.sdk, e));
      }
    }
  );

  server.registerTool(
    "gloam_stellar_accept",
    {
      title: "Accept payments on Stellar",
      description:
        "Accept the private payments this agent received on Stellar: each moves into a note only this agent can spend, so its payer can no longer take it back. Do this before treating a payment as final or handing over what it paid for. Pays nobody and is free, so no spending limit applies.",
      inputSchema: { asset: assetArg, ids: z.array(z.string().regex(/^\d{1,80}$/)).max(50).optional().describe("Accept only these payments (ids from gloam_stellar_balance). Default: all of them.") },
    },
    async ({ asset, ids }) => {
      const a = await open();
      if ("error" in a) return fail(a.error);
      const r = await ready(a, asset);
      if ("error" in r) return fail(r.error);
      const show = a.sdk.formatStellarAmount;
      try {
        const rows = await a.sdk.acceptStellarPayments(a.account, { asset: r.asset.symbol, ...(ids ? { ids } : {}) });
        const bad = rows.filter((x) => x.error);
        return {
          ...text({
            status: !rows.length ? "nothing_waiting" : !bad.length ? "accepted" : bad.length < rows.length ? "partly_accepted" : "error",
            asset: r.asset.symbol,
            accepted: show(rows.filter((x) => !x.error).reduce((sum, x) => sum + x.amount, 0n)),
            payments: rows.map((x) => ({ id: x.id, amount: show(x.amount), ...(x.error ? { error: x.error.message } : { txHash: x.txHash }) })),
            ...(bad.length ? { next: "Read gloam_stellar_balance: a payment still waiting can be accepted again, and one that is gone was taken back by its payer." } : {}),
            privacy: STELLAR_AGENT_PRIVACY,
          }),
          ...(rows.length && bad.length === rows.length ? { isError: true } : {}),
        };
      } catch (e) {
        return fail(errorFields(a.sdk, e));
      }
    }
  );

  server.registerTool(
    "gloam_stellar_pay",
    {
      title: "Pay privately on Stellar",
      description:
        'Pay someone from this agent\'s private Stellar balance. Hides who paid, who was paid and the amount. Free. It can be taken back until they accept it. Passes the owner\'s spending limits as tool "pay" on network "stellar-mainnet" (or "stellar-testnet").',
      inputSchema: { to: toArg, amount: amountArg, asset: assetArg },
    },
    async ({ to, amount, asset }) => {
      const a = await open();
      if ("error" in a) return fail(a.error);
      const raw = a.sdk.stellarAmount(amount), tag = to.trim();
      if (raw === null) return fail(badAmount(amount));
      if (!a.sdk.isStellarPrivateAddress(tag, a.network)) return fail({ error: `\`to\` is not a whole Gloam private address on ${stellarNetworkInfo(a.network).name}. Nothing was sent.` });
      const r = await ready(a, asset);
      if ("error" in r) return fail(r.error);
      return spend(a, r.asset, [{ recipient: tag, amount: raw }], undefined, () => a.sdk.payStellarPrivately(a.account, { to: tag, amount: raw, asset: r.asset.symbol }), () => ({
        paid: `${a.sdk.formatStellarAmount(raw)} ${r.asset.symbol}`,
      }));
    }
  );

  server.registerTool(
    "gloam_stellar_pay_team",
    {
      title: "Pay a team privately on Stellar",
      description: `Pay from 1 to ${STELLAR_TEAM_MAX} people in one Stellar transaction with one proof: all of them are paid or none is. Payroll, contractors or a payout run. Hides who paid, who was paid and every amount; the explorer shows about how many people. Free. For more people call it again with the next ones. Passes the owner's spending limits as tool "pay": every person must be an allowed recipient inside the per-payment cap, and the total counts against the day.`,
      inputSchema: {
        payments: z.array(z.object({ to: toArg, amount: amountArg, name: z.string().max(80).optional().describe("A name for this answer only. It is never sent or stored.") }).strict()).min(1).max(STELLAR_TEAM_MAX),
        asset: assetArg,
      },
    },
    async ({ payments, asset }) => {
      const a = await open();
      if ("error" in a) return fail(a.error);
      const rows: { recipient: string; amount: bigint; name?: string }[] = [];
      for (const [i, p] of payments.entries()) {
        const who = `Payment ${i + 1}${p.name ? ` (${p.name})` : ""}: `, raw = a.sdk.stellarAmount(p.amount), tag = p.to.trim();
        if (raw === null) return fail(badAmount(p.amount, who));
        if (!a.sdk.isStellarPrivateAddress(tag, a.network)) return fail({ error: `${who}that is not a whole Gloam private address on ${stellarNetworkInfo(a.network).name}. Nobody was paid.` });
        rows.push({ recipient: tag, amount: raw, ...(p.name ? { name: p.name } : {}) });
      }
      const r = await ready(a, asset);
      if ("error" in r) return fail(r.error);
      const show = (n: bigint) => `${a.sdk.formatStellarAmount(n)} ${r.asset.symbol}`;
      return spend(a, r.asset, rows, `one of a team of ${rows.length}`, () => a.sdk.payStellarTeam(a.account, { payments: rows.map((x) => ({ to: x.recipient, amount: x.amount })), asset: r.asset.symbol }), () => ({
        people: rows.length,
        total: show(rows.reduce((sum, x) => sum + x.amount, 0n)),
        payments: rows.map((x, i) => ({ payment: i + 1, ...(x.name ? { name: x.name } : {}), amount: show(x.amount), to: `${x.recipient.slice(0, 12)}...${x.recipient.slice(-6)}` })),
        next: "Each person accepts their payment on Receive in the Gloam app.",
      }));
    }
  );

  server.registerTool(
    "gloam_stellar_cash_out",
    {
      title: "Cash out on Stellar",
      description:
        'Cash out from this agent\'s private Stellar balance to a public Stellar account (G...). PUBLIC on chain: the destination and the amount, never the private account it came from. The vault keeps its fee out of the amount. The destination must be open and, for USDC, have added it. Passes the owner\'s spending limits as tool "pay" (the whole amount counts, and the destination must be an allowed recipient).',
      inputSchema: { to: z.string().describe("Destination public Stellar account (G, 56 characters)."), amount: amountArg, asset: assetArg },
    },
    async ({ to, amount, asset }) => {
      const dest = to.trim();
      if (!isStellarAddress(dest)) return fail({ error: "`to` is not a public Stellar account (G...). Nothing was sent." });
      const a = await open();
      if ("error" in a) return fail(a.error);
      const raw = a.sdk.stellarAmount(amount);
      if (raw === null) return fail(badAmount(amount));
      const r = await ready(a, asset);
      if ("error" in r) return fail(r.error);
      let fee = 0n;
      const show = (n: bigint) => `${a.sdk.formatStellarAmount(n)} ${r.asset.symbol}`;
      return spend(a, r.asset, [{ recipient: dest, amount: raw }], "cash out", async () => {
        const sent = await a.sdk.cashOutStellar(a.account, { to: dest, amount: raw, asset: r.asset.symbol });
        fee = sent.fee;
        return sent;
      }, () => ({ cashedOut: show(raw), fee: show(fee), arrives: show(raw - fee) }));
    }
  );
}
