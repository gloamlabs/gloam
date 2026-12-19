import { base64urlnopad as b64 } from '@scure/base';
import { p256 } from '@noble/curves/nist.js';

export type Review = Readonly<{ recipient: string; units: string; runId?: string }>;

// Full test addresses are self-contained. Never send a pasted address or name
// to a public resolver from the isolated fork.
export function paymentReview(to: string, input: string, available: string): Review {
  const recipient = to.trim();
  try {
    if (!/^gloamr2\.[\w-]{1666}$/.test(recipient)) throw Error();
    const bytes = b64.decode(recipient.slice(8));
    if (bytes.length !== 1249 || bytes[0] !== 4) throw Error();
    p256.Point.fromBytes(bytes.subarray(0, 65)).assertValidity();
  } catch {
    throw Error('Use a full gloamr2 test address.');
  }
  const amount = input.trim().replace(',', '.');
  if (!/^(?:\d{1,31}(?:\.\d{0,6})?|\.\d{1,6})$/.test(amount)) {
    throw Error('Enter a USDC amount with up to 6 decimals.');
  }
  const [whole, fraction = ''] = amount.split('.');
  const units = BigInt((whole || '0') + fraction.padEnd(6, '0'));
  if (units === 0n) throw Error('Enter an amount above zero.');
  if (units > BigInt(available)) throw Error('Amount exceeds your test balance.');
  return Object.freeze({ recipient, units: units.toString() });
}

export function savedReview(saved: { id: string; recipient?: string; units: string }): Review {
  if (!saved.id || !saved.recipient || !/^[1-9]\d{0,36}$/.test(saved.units)) {
    throw Error('Missing saved payment details.');
  }
  return Object.freeze({ runId: saved.id, recipient: saved.recipient, units: saved.units });
}
