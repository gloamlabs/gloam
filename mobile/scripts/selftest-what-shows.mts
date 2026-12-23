/** The privacy tray (src/data/whatShows): every public step says so, and nothing promises more than the docs. */
import assert from 'node:assert/strict';
import { WHAT_SHOWS, type Where } from '../src/data/whatShows';

const row = (where: Where, action: string) => {
  const r = WHAT_SHOWS[where].rows.find((x) => x.action === action);
  assert.ok(r, `${where}: ${action}`);
  return r;
};
for (const where of Object.keys(WHAT_SHOWS) as Where[]) {
  const { rows, note } = WHAT_SHOWS[where];
  assert.ok(note.length > 0);
  for (const r of rows) assert.ok(r.public || r.hidden, `${where}: ${r.action} says something`);
  // Money going in and out is public on every network, with its amount.
  for (const action of ['Add money', 'Cash out']) assert.match(row(where, action).public ?? '', /amount/, `${where}: ${action}`);
  assert.match(row(where, 'Cash out').public!, /address/);
  // Every send hides the amount.
  assert.match(row(where, 'Send').hidden ?? '', /how much|amount/);
  const text = JSON.stringify(WHAT_SHOWS[where]);
  assert.doesNotMatch(text, /anonym|untrace|trustless|audited|guarantee|nobody can|\u2014|\u2013/i, where);
  assert.doesNotMatch(text, /helius|starkscan|avnu|relay\b/i, `${where}: no provider names`);
}
// A swap's amounts are public, always.
assert.match(row('vaults', 'Swap').public!, /amounts/);
assert.doesNotMatch(row('vaults', 'Swap').hidden!, /amount|much/);
// Solana names both accounts; Starknet names the payee once, and its auditor key is said out loud.
assert.match(row('solana', 'Send').public!, /private account and theirs/);
assert.equal(row('solana', 'Cash out').hidden, undefined);
assert.match(row('starknet', 'Send').public!, /first time/);
assert.match(WHAT_SHOWS.starknet.note, /auditor key/);
// Stellar shows that a payment happened, and its sender can take it back at first.
assert.match(row('stellar', 'Send').public!, /a payment was made/);
assert.match(WHAT_SHOWS.stellar.note, /take it back until you accept/);
console.log('what shows: 4 networks checked');
