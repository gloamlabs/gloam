/**
 * People saved to pay again, and the Gloam addresses paid (src/money/peopleStore.ts):
 *
 *  - kept per account; another account never sees them; signing back in finds them
 *  - the lists the app kept before come in once, behind what is already here
 *  - an address paid is kept as a hash, never itself
 *  - changes at the same moment all stay; one that alters nothing writes nothing
 *
 * Run: npx tsx scripts/selftest-people.mts
 */
import assert from 'node:assert/strict';

import { NO_PEOPLE, decodePeople, encodePeople, hasPerson, paidBefore, peopleIn, withEarlier, withPaid, withPerson, withoutPerson } from '../src/money/peopleStore';

const disk = new Map<string, Uint8Array>();
let writes = 0;
const store = (owner: string) => ({
  get: async () => disk.get(owner) ?? null,
  set: async (v: Uint8Array) => {
    writes++;
    disk.set(owner, v);
  },
  clear: async () => void disk.delete(owner),
});
const tag = `gloamr1${'a'.repeat(90)}`;

const people = peopleIn(store);
const first = await people.change('0xa', (b) => withEarlier(b, ['@ada', '@Bola', 7, ''], [tag, null]));
assert.deepEqual(first.saved, ['@ada', '@Bola']);
assert.ok(paidBefore(first, tag));
assert.ok(!paidBefore(first, `${tag}b`));
assert.ok(!Buffer.from(disk.get('0xa')!).toString('utf8').includes(tag.slice(0, 20)), 'never the address itself');

await Promise.all([people.change('0xa', (b) => withPerson(b, '@chidi')), people.change('0xa', (b) => withoutPerson(b, '@ADA')), people.change('0xa', (b) => withPaid(b, `${tag}b`))]);
// Another run of the app, signed in to the same account, then to another one.
const again = peopleIn(store);
const back = await again.change('0xa', (b) => b);
assert.deepEqual(back.saved, ['@chidi', '@Bola']);
assert.ok(paidBefore(back, tag) && paidBefore(back, `${tag}b`));
assert.deepEqual(await again.change('0xb', (b) => b), NO_PEOPLE);

const before = writes;
await again.change('0xa', (b) => withPerson(b, '@CHIDI'));
await again.change('0xa', (b) => withPaid(b, tag));
await again.change('0xa', (b) => withoutPerson(b, '@nobody'));
await again.change('0xa', (b) => withEarlier(b, ['@bola'], [tag]));
await again.change('0xa', (b) => withEarlier(b, null, null));
assert.equal(writes, before);
assert.ok(hasPerson(back, '@bola'));

let many = NO_PEOPLE;
for (let i = 0; i < 400; i++) many = withPaid(withPerson(many, `@n${i}`), `t${i}`);
assert.deepEqual([many.saved.length, many.saved[0], many.paid.length], [100, '@n399', 300]);
assert.ok(paidBefore(many, 't399') && !paidBefore(many, 't0'));
assert.ok(encodePeople(many).length < 20_000, 'small enough for the Keychain');

assert.deepEqual(decodePeople(new Uint8Array([1, 2])), NO_PEOPLE);
assert.deepEqual(decodePeople(new TextEncoder().encode(JSON.stringify({ v: 1, saved: ['@a', 3], paid: [tag] }))), { saved: ['@a'], paid: [] });
await again.clear('0xa');
assert.deepEqual(await again.change('0xa', (b) => b), NO_PEOPLE);

console.log('selftest-people: ok');
