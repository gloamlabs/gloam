/**
 * What a scanned code holds. Payment codes come in a few shapes: Gloam's own
 * links (a request to pay, a claim link), a Gloam address or @name, and the
 * URIs other wallets and exchanges print (EIP-681 "ethereum:", "solana:").
 * This only sorts them; the flow that receives the text still checks it.
 */
import { isAddress } from 'viem';

import { CHAIN_NETWORK } from './chains/assets';
import type { ChainKey } from './chains/keys';
import { isChainRequest } from './chains/requests';

export type Scanned =
  /** gloam.trade/r#... or /app/vault?...#...: someone asking to be paid, on any network (money/chains/requests for Solana's and Starknet's). */
  | { kind: 'request'; text: string }
  /** gloam.trade/c#...: money someone sent as a link. */
  | { kind: 'claim'; text: string }
  /** Someone to pay: a Gloam address, an @name, or a wallet address. */
  | { kind: 'to'; text: string; chainId?: number }
  | { kind: 'unknown'; text: string };

const SOLANA = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** EIP-681: ethereum:[pay-]<target>[@chainId][/function][?params]. A token transfer names the payee in ?address=. */
function fromEthereumUri(t: string): Scanned | null {
  const m = /^ethereum:(?:pay-)?(0x[0-9a-fA-F]{40})(?:@(\d+))?(?:\/([A-Za-z]\w*))?(?:\?(.*))?$/.exec(t);
  if (!m) return null;
  const [, target, chain, fn, query] = m;
  const params = new URLSearchParams(query ?? '');
  const to = fn === 'transfer' ? params.get('address') : target;
  if (!to || !isAddress(to, { strict: false })) return null;
  return { kind: 'to', text: to, ...(chain ? { chainId: Number(chain) } : {}) };
}

export function readScanned(raw: string): Scanned {
  const t = raw.trim();
  if (/https:\/\/(?:www\.)?gloam\.trade\/app\/vault\?[^\s]*#(?:[^\s]*&)?to=/i.test(t)) return { kind: 'request', text: t };
  if (/gloam\.trade\/r(#|%23)[0-9A-Za-z]{8,}/i.test(t) || isChainRequest(t)) return { kind: 'request', text: t };
  if (/gloam\.trade\/c(#|%23)/i.test(t) || /(^|[#&?])claim=/i.test(t) || /^gloam1[=:]/i.test(t)) return { kind: 'claim', text: t };
  if (/^ethereum:/i.test(t)) return fromEthereumUri(t) ?? { kind: 'unknown', text: t };
  if (/^solana:/i.test(t)) {
    const a = t.slice('solana:'.length).split('?')[0];
    return SOLANA.test(a) ? { kind: 'to', text: a } : { kind: 'unknown', text: t };
  }
  // gloamr1.<base64url> or the post-quantum gloamr2 (gloamr3 short), the way the app and gloam.trade print a Gloam address.
  if (/^gloamr[123][.0-9A-Za-z_-]{20,}$/.test(t)) return { kind: 'to', text: t };
  if (/^@[a-z0-9_]{3,20}$/i.test(t)) return { kind: 'to', text: t.toLowerCase() };
  if (isAddress(t, { strict: false })) return { kind: 'to', text: t };
  if (SOLANA.test(t)) return { kind: 'to', text: t };
  return { kind: 'unknown', text: t };
}

const STARKNET = /^0x[0-9a-fA-F]{50,64}$/;

/** starknet:<target>[@chain][/transfer][?params]. A token transfer names the payee in ?recipient= (or ?address=). */
function fromStarknetUri(t: string): string | null {
  const m = /^starknet:(0x[0-9a-fA-F]{1,64})(?:@[\w-]+)?(?:\/([A-Za-z]\w*))?(?:\?(.*))?$/i.exec(t);
  if (!m) return null;
  const [, target, fn, query] = m;
  if (!fn) return target;
  const params = new URLSearchParams(query ?? '');
  const to = fn === 'transfer' ? (params.get('recipient') ?? params.get('address')) : null;
  return to && /^0x[0-9a-fA-F]{1,64}$/.test(to) ? to : null;
}

/**
 * SEP-7: web+stellar:pay?destination=... A code that asks for a memo (an exchange's
 * deposit code does) can't be paid by a cash out, which carries none: the money
 * would arrive with no name on it.
 */
function fromStellarUri(t: string): { to: string } | { problem: string } {
  const m = /^web\+stellar:pay\?(.*)$/i.exec(t);
  const params = new URLSearchParams(m?.[1] ?? '');
  const to = params.get('destination');
  if (!to) return { problem: "That code isn't an address." };
  if (params.get('memo')) return { problem: "That code needs a memo, as exchanges' do, and a cash out can't carry one. Cash out to your own wallet, then send it on." };
  return { to };
}

/**
 * A code scanned on a Solana, Starknet or Stellar send sheet: the address to fill in, or why it isn't one.
 * `lands` is the 0x network a Starknet cash out goes to (null: Starknet), and `dests` the ones it could.
 * The sheet's own checks still apply to what comes back.
 */
export function readChainScan(
  chain: ChainKey,
  raw: string,
  lands: { chainId: number; name: string } | null = null,
  dests: readonly { chainId: number; name: string }[] = [],
): { to: string } | { problem: string } {
  const t = raw.trim();
  if (/^web\+stellar:/i.test(t)) return fromStellarUri(t);
  // A Stellar payment link: the sheet reads who it is for (stellar.readRequest).
  if (/#xlmreq=/.test(t)) return chain === 'stellar' ? { to: t } : { problem: 'That code is for a private account on Stellar.' };
  if (/^gst?1\./.test(t) || /^[GM][A-Z2-7]{55,68}$/.test(t)) return { to: t };
  if (/^starknet:/i.test(t)) {
    const to = fromStarknetUri(t);
    return to ? { to } : { problem: "That code isn't an address." };
  }
  if (STARKNET.test(t)) return { to: t };
  const s = readScanned(t);
  if (s.kind === 'claim') return { problem: "That's a claim link. Open it from Receive, under Claim a link." };
  if (s.kind === 'request' || (s.kind === 'to' && /^(@|gloamr)/.test(s.text))) {
    return { problem: `That one is paid from your main balance, not from ${CHAIN_NETWORK[chain]}.` };
  }
  if (s.kind !== 'to') return { problem: "That code isn't an address." };
  if (s.chainId && s.chainId !== lands?.chainId) {
    // An exchange's code can name its network. Paying that address on another one can lose the money.
    const named = dests.find((d) => d.chainId === s.chainId);
    if (named) return { problem: `That code is for ${named.name}. Pick it under Lands on, then scan again.` };
    return { problem: `That code is for another network, not ${lands?.name ?? CHAIN_NETWORK[chain]}.` };
  }
  return { to: s.text };
}
