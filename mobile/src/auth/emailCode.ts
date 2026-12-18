/** iOS AutoFill can insert the entire code at the caret of a partially filled field. */
export function emailCode(previous: string, input: string, length: number, letters: boolean) {
  const flat = input.normalize('NFKC');
  const clean = letters ? flat.replace(/[^a-zA-Z0-9]/g, '') : flat.replace(/[^0-9]/g, '');
  if (clean.length <= length) return clean;
  if (previous && clean.length === previous.length + length) {
    for (let i = 0; i <= previous.length; i++) {
      if (clean.slice(0, i) + clean.slice(i + length) === previous) return clean.slice(i, i + length);
    }
  }
  // Never submit a truncated code when a paste contains extra digits.
  return previous;
}

/** A key event and a tap can arrive together before React renders a disabled button. */
export function emailRequestGate() {
  let active = false;
  return {
    begin() {
      if (active) return false;
      active = true;
      return true;
    },
    end() { active = false; },
  };
}
