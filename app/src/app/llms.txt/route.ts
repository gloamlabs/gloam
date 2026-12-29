import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { liveMainnetNames } from "@/lib/mainnet";
import { SITE_MAINNET_COUNT } from "@/lib/siteMainnets";
import { GLOAM_TOKEN } from "@/lib/buybacks";
import { RINGS_PRIVACY_NOTE, SOLANA_NAME, SOLANA_RINGS_ENABLED } from "@/lib/solanaRings/config";
import { STARKNET_PRIVACY_NOTE, STELLAR_PRIVACY_NOTE } from "@gloamtrade/sdk";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";
import { STELLAR_LIVE } from "@/lib/stellarLive";
import { swapsPausedForMove } from "@/lib/vaultSwap";

/**
 * /llms.txt (llmstxt.org): what Gloam is and where an agent or a model should
 * read next, as plain markdown. Built from the same values the app shows, so
 * the live networks and the cash-out fee stay current.
 */
export const revalidate = 3600;

const SITE = "https://www.gloam.trade";

const DOCS: [path: string, title: string, about: string][] = [
  ["/docs/quickstart", "Quickstart", "shield a first private balance with @gloamtrade/sdk: install, prove, deposit, cash out"],
  ["/docs/agents", "Build a private agent", "give an AI agent a private balance through the SDK or the MCP server, under spending policy"],
  ["/docs/integrate", "Add Gloam to an agent kit or marketplace", "a drop-in tool pack, and private payments for sellers on x402 marketplaces"],
  ["/docs/agents/commitments", "Private commerce with commitments", "agents pay each other privately and every payment stays checkable against a posted merkle root"],
  ["/docs/sdk", "SDK", "@gloamtrade/sdk: networks, intents (plan and exec), proofs, guardrails"],
  ["/docs/sdk/reference", "SDK API reference", "every export of @gloamtrade/sdk"],
  ["/docs/partners", "Partner program and API", "the v1 REST API with an API key, partner codes, attributed volume"],
  ["/docs/payroll", "Private payroll", "pay a team from a list; nobody sees who got what"],
  ["/docs/private-swaps", "Private swaps", "swap inside the vault without showing who swapped"],
  ["/docs/bridge", "Deposit from another chain", "pay in from Solana, Bitcoin, Tron or EVM chains through Relay"],
  ["/docs/proofs", "Proofs", "prove a balance, a payment or a payroll total to one chosen person"],
  ["/docs/privacy-model", "What stays private", "what an explorer still shows, what stays hidden, the anonymity set"],
  ["/docs/threat-model", "Threat model", "who Gloam defends against and the known gaps"],
  ["/docs/chain", "Networks", "chains, vault addresses, deploy blocks and verified source"],
  // only while Starknet is on (lib/starknetPrivacy/config): the page answers 404 otherwise
  ...(STARKNET_ENABLED ? ([["/docs/starknet", "Starknet", "Gloam on Starknet's privacy pool: what is public and hidden, the auditor key, fees, the SDK and MCP tools"]] as [string, string, string][]) : []),
  // only while Stellar mainnet is on (lib/stellarLive), the same way
  ...(STELLAR_LIVE ? ([["/docs/stellar", "Stellar", "Gloam's own vault on Stellar: private USDC payments, payroll in one transaction, what is public and hidden, fees, contracts, the SDK and MCP tools"]] as [string, string, string][]) : []),
  ["/docs/virtuals", "Virtuals agents", "private balances and payments for Virtuals (GAME and ACP) agents"],
];

/** Gloam on Solana, only while it is on: its own line, since a payment there hides less than in the vault. */
function solanaLine(): string {
  if (!SOLANA_RINGS_ENABLED) return "";
  return `- Gloam is on ${SOLANA_NAME} too, through Helius Privacy Rings, in the app at ${SITE}/app/solana. ${RINGS_PRIVACY_NOTE} Gloam's relay pays the Solana fees. The SDK (@gloamtrade/sdk/solana) and the local MCP server (@gloamtrade/mcp, gloam_solana_* tools) cover it; the hosted MCP server only lists it.\n`;
}

/** Gloam on Starknet, only while it is on: its own line, since the first payment there shows the payee. */
function starknetLine(): string {
  if (!STARKNET_ENABLED) return "";
  return `- Gloam is on Starknet too, through Starknet's own privacy pool (${SITE}/docs/starknet). ${STARKNET_PRIVACY_NOTE} Gloam's relay pays Starknet's fees. The SDK (@gloamtrade/sdk/starknet) and the local MCP server (gloam_starknet_* tools) cover it.\n`;
}

/** Gloam on Stellar, only while its mainnet is on: its own line, since its contracts and tools are its own. */
function stellarLine(): string {
  if (!STELLAR_LIVE) return "";
  return `- Gloam is on Stellar too, with its own vault there (${SITE}/docs/stellar). ${STELLAR_PRIVACY_NOTE} Payments and payroll are free, and Gloam's relay pays the network fee. The SDK (@gloamtrade/sdk/stellar) and the local MCP server (gloam_stellar_* tools) cover it.\n`;
}

function body(): string {
  const chains = liveMainnetNames();
  return `# Gloam

> Private finance on public chains. Gloam supports ${SITE_MAINNET_COUNT}. Its EVM vaults give people and AI agents a private stablecoin balance on ${chains}: hold, pay, get paid${swapsPausedForMove() ? " and run payroll" : ", run payroll and swap"}, with amounts and payees hidden from the public chain. It is self-custodial: zero-knowledge proofs are made on the user's own device, and nobody, including the Gloam team, can move a user's money.

- Adding money and cashing out are public transfers. Everything in between (balances, private payments, payroll, swaps) stays private.
- Private payments are free. Cashing out costs ${CASH_OUT_FEE_PERCENT}. The Gloam relay can send private transactions for the user, so their wallet doesn't appear next to them.
- Depositing wallets are screened. A user can prove a balance, a payment or a payroll total to one person they choose.
- Gloam names: an @name points to a Gloam address and is paid for in $GLOAM.
- $GLOAM is on Robinhood Chain at ${GLOAM_TOKEN}. A copycat token uses the same name, so match the address, not the name.
${solanaLine()}${starknetLine()}${stellarLine()}
## For agents

- [Hosted MCP server](${SITE}/mcp): streamable HTTP, no key. Tools: gloam_info, gloam_networks, gloam_vault_stats, gloam_plan_deposit, gloam_swap_quote, gloam_create_payment_request, gloam_verify_proof, gloam_mpp_how_to, gloam_connect_full_agent. Add it with \`claude mcp add --transport http gloam-hosted ${SITE}/mcp\`.
- [Local MCP server with a wallet](https://www.npmjs.com/package/@gloamtrade/mcp): \`npx -y @gloamtrade/mcp\` holds, pays and proves for the agent, under spending limits. MCP Registry name: trade.gloam/gloam.
- [SDK](https://www.npmjs.com/package/@gloamtrade/sdk): \`npm i @gloamtrade/sdk\` (TypeScript, ES modules).
- [x402 and MPP payments](https://www.npmjs.com/package/@gloamtrade/mppx-gloam): \`@gloamtrade/mppx-gloam\`, a private payment method for paid endpoints.
- [Virtuals GAME plugin](https://www.npmjs.com/package/@gloamtrade/game-plugin-gloam): \`@gloamtrade/game-plugin-gloam\`.
- [Starter app](https://www.npmjs.com/package/create-gloam-app): \`npx create-gloam-app\`.
- [Plugins for Claude Code, Codex and Cursor](https://github.com/gloamlabs/gloam-plugins)

## Docs

${DOCS.map(([path, title, about]) => `- [${title}](${SITE}${path}): ${about}`).join("\n")}

## Optional

- [App](${SITE}/app): the web app
- [How to send USDC privately](${SITE}/send-usdc-privately): the steps, what it costs, what still shows, and the other ways to do it
- [Payroll](${SITE}/payroll): pay a team in stablecoins without publishing anyone's salary: what it costs, what still shows
- [Wallet X-ray](${SITE}/xray): paste an address and see what anyone can already read about it
- [Transparency](${SITE}/transparency): what each vault holds, read live from the chain
- [Verify a proof](${SITE}/verify)
- [Whitepaper](${SITE}/whitepaper): the thesis, one private balance that pays today and earns, borrows and trades next, with what is live and what is not
- [Private yield](${SITE}/whitepaper/private-yield): a draft paper on a private balance that earns; not open yet
- [Security](${SITE}/security)
- [$GLOAM](${SITE}/token)
- [Status](https://status.gloam.trade)
- [Source code](https://github.com/gloamlabs/gloam): MIT
`;
}

export function GET() {
  return new Response(body(), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
