import type { Entry } from './phoneProtocol';

// Keep every decimal, including quantities too precise for a JS number.
export function quantityText(raw: string) {
  const [whole, fraction] = raw.split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? '.' + fraction : '');
}

const valid = (at: number) => at > 0 && Number.isFinite(new Date(at).getTime());
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const longDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export function clockText(at: number) {
  return valid(at) ? time.format(at) : '';
}

export function dayText(at: number, now: Date) {
  if (!valid(at)) return 'Undated';
  const d = new Date(at);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return (d.getFullYear() === now.getFullYear() ? date : longDate).format(d);
}

// Keep distinct events, even if the amounts and times happen to match.
export function byDay(rows: Entry[], network: string | null, now: Date) {
  const days = new Map<string, Entry[]>();
  const filtered = rows.filter((row) => network === null || row.network === network);
  const stamp = (row: Entry) => (valid(row.at) ? row.at : 0);
  for (const row of filtered.sort((a, b) => stamp(b) - stamp(a))) {
    const title = dayText(row.at, now);
    const group = days.get(title);
    if (group) group.push(row);
    else days.set(title, [row]);
  }
  return Array.from(days, ([title, data]) => ({ title, data }));
}

export function comparePublicAddress(forms: readonly string[], text: string) {
  const value = text.trim();
  if (!/^gloamr(?:1\.[\w-]{122}|2\.[\w-]{1666}|3\.[\w-]{28})$/.test(value)) return 'invalid';
  if (forms.includes(value)) return 'match';
  // A classic-only backup has no hybrid public key to compare.
  return forms.some((form) => form.startsWith(value.slice(0, 8))) ? 'different' : 'unknown';
}

export const linkFilters = [
  { value: 'all', label: 'All' },
  { value: 'links', label: 'Links' },
  { value: 'used', label: 'Used' },
] as const;
export type LinkFilter = (typeof linkFilters)[number]['value'];

export function linkStatus(kind: string) {
  if (kind === 'Link used') return 'Used';
  if (kind === 'Link reclaimed') return 'Reclaimed';
  // A saved code is not evidence that its note can still be claimed.
  if (kind === 'Saved payment link') return 'Saved';
  return null;
}

export function filterLinks(rows: Entry[], filter: LinkFilter) {
  if (filter === 'all') return rows;
  return rows.filter((row) => (filter === 'used' ? linkStatus(row.kind) === 'Used' : !!linkStatus(row.kind)));
}

export function linkExplanation(kind: string) {
  switch (linkStatus(kind)) {
    case 'Used':
      return 'This link has been used. It can’t be claimed again.';
    case 'Reclaimed':
      return 'The sender took this payment back.';
    case 'Saved':
      return 'Usage hasn’t been confirmed. Check the link in your web wallet.';
  }
}
