import "server-only";

/** What the routes under api/stellar/cctp share: which vault, who may ask, and the relay's hands (cctpServer.ts has the rules). */
import { NextResponse } from "next/server";
import { readCappedBody } from "@/lib/cspReport";
import { addRateCount, clientIp } from "@/lib/mcpRemote/rateLimit";
import { screenAddresses, screenOtherChainAddresses, screenStellarAddress } from "@/lib/screeningServer";
import { checkSolanaBurn } from "@/lib/starknetPrivacy/cctpOutSolanaServer";
import { stellarCctp, type StellarCctp } from "./cctp";
import type { CctpDeps } from "./cctpServer";
import { currentVault, stellarOn, type StellarVault } from "./deployment";
import type { RelayRefusal } from "./relayPolicy";
import { relayChain, relayChannels, relayMain } from "./relayServer";

export const answer = (body: Record<string, unknown>) => NextResponse.json({ ok: true, ...body }, { headers: { "Cache-Control": "no-store" } });
export const refuse = ({ status, code, message }: RelayRefusal) => NextResponse.json({ ok: false, error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });
const no = (status: number, code: string, message: string) => refuse({ status, code, message });

export const OFF = () => no(404, "off", "Stellar is not on here.");
export const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The vault on `network` and Circle's contracts beside it, while Stellar is on there. */
export function cctpOn(network: unknown): { vault: StellarVault; cctp: StellarCctp } | null {
  if ((network !== "mainnet" && network !== "testnet") || !stellarOn(network)) return null;
  const vault = currentVault(network), cctp = stellarCctp(network);
  return vault && vault.assets.USDC === cctp.usdc ? { vault, cctp } : null;
}

/** A POST from Gloam's own pages: its JSON body, or the answer to send back. */
export async function readPost(req: Request, max = 2_048): Promise<Record<string, unknown> | NextResponse> {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return no(403, "forbidden", "Forbidden.");
  try {
    const text = await readCappedBody(req, max);
    if (text === null) return no(413, "too_large", "That request is too large.");
    const body: unknown = JSON.parse(text);
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    /* below */
  }
  return no(400, "bad_request", "That request isn’t one Gloam makes.");
}

/** Null under `most` asks a minute from this IP (a page waiting for Circle asks every few seconds). */
export async function limit(req: Request, bucket: string, most: number): Promise<NextResponse | null> {
  const n = await addRateCount(clientIp(req), bucket, 1, Date.now()).catch(() => Infinity);
  return n > most ? no(429, "rate_limited", "Too many requests. Try again in a little while.") : null;
}

/** The relay for `on`, or null while it has no key. */
export function relayDeps(on: { vault: StellarVault; cctp: StellarCctp }): CctpDeps | null {
  const main = relayMain();
  if (!main) return null;
  return {
    ...on, main, channels: relayChannels(main), chain: relayChain(on.vault, main),
    screens: {
      evm: async (a) => (await screenAddresses([a])).allowed,
      solana: screenOtherChainAddresses,
      stellar: screenStellarAddress,
      solanaAccount: checkSolanaBurn,
    },
  };
}
export const RELAY_OFF = () => no(503, "relay_off", "Gloam’s Stellar relay isn’t set up yet.");
