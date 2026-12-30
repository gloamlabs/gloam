/**
 * Whether a private payment on Solana is the one this phone signed. Its notes
 * being spent doesn't say so: something else may have been paid with the same
 * money since, and then ours never went. What a payment makes does: every
 * output has a hash of its own, and ours are in the message that was signed.
 */

/** `needle` somewhere in `hay`, byte for byte. */
export function holds(hay, needle) {
  if (!needle.length) return false;
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * What spent any of `nullifiers`, from the index's list of transactions:
 * `ours` with its signature, `other` when it was another payment (a note is
 * spent once, so ours can never land), or null when the list has neither.
 */
export function whoSpent(transactions, nullifiers, message) {
  let other = false;
  for (const t of transactions ?? [])
    for (const e of t.events ?? []) {
      if (!e.nullifiers?.some((n) => nullifiers.some((m) => same(n, m)))) continue;
      const made = (e.outputSlots ?? []).map((s) => s.outputContext.hash);
      if (made.length && made.every((h) => holds(message, h))) return { who: 'ours', signature: String(t.signature) };
      // One that says nothing of what it made can't be told apart.
      if (made.length) other = true;
    }
  return other ? { who: 'other' } : null;
}
