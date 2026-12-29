/**
 * Cashing out a Solana private balance to an address on another network: USDC
 * or USDT there, as a stablecoin on Base, Ethereum, Arbitrum or BNB Chain.
 *
 * It is the cash out this phone already makes on Solana (chains engine,
 * solana.cashOut), paid to the bridge's one-time address instead of a wallet.
 * gloam.trade asks the bridge for that address, screens who receives and checks
 * the order (app/api/cashout/cross-chain); solanaOutProblem reads the answer
 * again here, against what the review shows, before anything is sent.
 *
 * Public: the private account, the amount and the address it lands on. An order
 * that can't be filled is paid back on Solana to the account's own address, in
 * the open, where Home offers to make it private again.
 *
 * Checked by scripts/selftest-solana-out.mts.
 */
import { CROSS_CHAIN_DESTINATIONS, SOLANA_RELAY_ID, looksSolana, requestCrossChainQuote, type CrossChainDestination, type CrossChainQuote } from '../crossChain';
import { SOLANA_TREASURY } from './rules';

/** What gloam.trade's price service calls a private account on Solana (its FROM_SOLANA). */
const NETWORK_KEY = 'solana-mainnet';
const SYSTEM_PROGRAM = '11111111111111111111111111111111';

/** The coins that can leave this way, by listed asset (money/chains/assets): gloam.trade's SOLANA_CROSS_CHAIN_SOURCES. */
export const SOLANA_OUT_MINTS: Readonly<Record<string, string>> = {
  usdc: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  usdt: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
};

/** A price is read again this often while the review shows, and never paid on once it is older than the second. */
export const ORDER_EVERY_MS = 60_000;
export const ORDER_GOOD_MS = 2 * 60_000;
/** An order that ends sooner than this isn't paid. */
const ORDER_LEFT_MS = 60 * 60_000;

/** Where this coin can land besides Solana: none for SOL and ZEC. */
export function solanaOutDestinations(asset: string): readonly CrossChainDestination[] {
  return SOLANA_OUT_MINTS[asset] ? CROSS_CHAIN_DESTINATIONS.filter((d) => d.chainId !== SOLANA_RELAY_ID) : [];
}

/** The bridge takes $1 to $25,000. Said for what is typed, which Gloam's fee comes out of, so $1 itself falls just short. */
const LEAST = 1_010_000n;
const MOST = 25_000_000_000n;
export function solanaOutAmountProblem(value: bigint): string | null {
  if (value < LEAST) return 'To another network, cash out $1.01 or more';
  if (value > MOST) return 'To another network, cash out up to $25,000 at a time';
  return null;
}

export type SolanaOutAsk = {
  /** The listed asset's id. */
  asset: string;
  /** What the bridge is paid, base units. */
  out: bigint;
  dest: CrossChainDestination;
  recipient: string;
  /** The private account's own address, where a refund goes. */
  account: string;
};

/** Which order a review needs: anything in it changed, and the last answer is for something else. */
export const askKey = (a: SolanaOutAsk): string => [a.asset, a.out, a.dest.id, a.recipient, a.account].join('|');

export async function quoteSolanaOut(a: SolanaOutAsk, ask: typeof requestCrossChainQuote = requestCrossChainQuote): Promise<CrossChainQuote> {
  const got = await ask({ networkKey: NETWORK_KEY, asset: SOLANA_OUT_MINTS[a.asset]!, amount: a.out, destination: a.dest.id, recipient: a.recipient, refundTo: a.account });
  // Its age is told by this phone's clock, which may not agree with the service's.
  const q = { ...got, at: Date.now() };
  const bad = solanaOutProblem(q, a);
  if (bad) throw new Error(bad);
  return q;
}

const STALE = 'The price for the other network changed. Check it and try again.';
const WRONG = "This cash out isn't going to the right address. Nothing was sent. Try again.";
const positive = (v: unknown): bigint | null => (typeof v === 'string' && /^\d{1,40}$/.test(v) && BigInt(v) > 0n ? BigInt(v) : null);

/**
 * Why this order must not be paid for this cash out, or null when it fits:
 * exactly this coin and amount, from Solana, landing as the coin picked at the
 * address on the review, refunded to this account and nobody else, still fresh.
 */
export function solanaOutProblem(q: CrossChainQuote, a: SolanaOutAsk, now = Date.now()): string | null {
  const mint = SOLANA_OUT_MINTS[a.asset];
  if (!mint || q.sourceChainId !== SOLANA_RELAY_ID || q.asset !== mint) return STALE;
  const d = q.destination;
  if (d.id !== a.dest.id || d.chainId !== a.dest.chainId || d.symbol !== a.dest.token.symbol || d.decimals !== a.dest.token.decimals) return STALE;
  if (!/^0x[0-9a-fA-F]{64}$/.test(q.requestId)) return STALE;
  // A one-time address of the bridge's: never the coin itself, a program, Gloam's treasury or the account it leaves.
  if (!looksSolana(q.depositAddress) || [mint, SYSTEM_PROGRAM, SOLANA_TREASURY, a.account].includes(q.depositAddress)) return WRONG;
  if (q.amountIn !== a.out.toString()) return 'The amount no longer matches the price for the other network. Nothing was sent. Try again.';
  if (typeof q.recipient !== 'string' || q.recipient.toLowerCase() !== a.recipient.toLowerCase()) return WRONG;
  if (q.refundTo !== a.account) return WRONG;
  const gets = positive(q.receive?.amountRaw);
  const least = positive(q.receive?.minimumRaw);
  if (gets === null || least === null || least > gets) return STALE;
  if (!(q.deadline * 1000 >= now + ORDER_LEFT_MS) || !(now - q.at <= ORDER_GOOD_MS)) return STALE;
  return null;
}
