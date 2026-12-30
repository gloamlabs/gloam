/**
 * The engine's half of a payday from Solana (scripts/chains/solanaTeam.mjs), with Helius'
 * library and Gloam's relay stood in for: what it says it built, that it hands a payment
 * over once, and what it says became of one. No network.
 *
 * What matters most is the last: "landed" only when what spent the money is this payment,
 * "dropped" only when it never can land, and an error, never a guess, for anything else.
 *
 * Run: npx tsx scripts/selftest-solana-team.mts
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const g = globalThis as Record<string, unknown>;
const NAMES: Record<string, string[]> = {
  '@gloamtrade/sdk/solana': ['SolanaRelayError', 'isSolanaAddress', 'solanaErrorMessage', 'solanaPaySteps', 'solanaPriorityFeeFor', 'solanaTxBlockhash', 'solanaTxStatus', 'syncSolanaAccount'],
  '@heliuslabs/spr': ['walletSnapshotCipher'],
  '@heliuslabs/spr/addresses': ['getUserRecordAddress'],
  '@heliuslabs/spr/wallet': ['buildMultiTransferTransaction', 'savePersistedWallet'],
};
const out = await build({
  entryPoints: [path.join(here, 'chains/solanaTeam.mjs')],
  bundle: true,
  write: false,
  format: 'esm',
  plugins: [
    {
      name: 'stand-ins',
      setup(b) {
        b.onResolve({ filter: /^@/ }, (a) => ({ path: a.path, namespace: 'stand' }));
        b.onLoad({ filter: /.*/, namespace: 'stand' }, (a) => ({ contents: NAMES[a.path].map((n) => `export const ${n} = globalThis.__team.${n};`).join('\n') }));
      },
    },
  ],
});

let n = 0;
const ok = async (name: string, f: () => void | Promise<void>) => {
  await f();
  n++;
  console.log(`ok  ${name}`);
};

const bytes = (fill: number) => new Uint8Array(32).fill(fill);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const addr = (c: string) => c.repeat(43);
const HASH = addr('H');
const [ME, ADA, BEN, LINK] = [addr('M'), addr('A'), addr('B'), addr('L')];
class RelayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly maybeSent: boolean,
  ) {
    super(message);
  }
}
type Note = { nullifier: Uint8Array; spent: boolean; outputContext: { hash: Uint8Array } };
type Spend = { signature: string; events: { nullifiers: Uint8Array[]; outputSlots: { outputContext: { hash: Uint8Array } }[] }[] };

const w = {
  notes: [] as Note[],
  /** The ones the next payment spends, and what it makes. */
  takes: [] as Note[],
  makes: [bytes(101), bytes(102)],
  buildError: null as unknown,
  paid: null as { recipient: unknown; amount: bigint }[] | null,
  relay: null as Error | null,
  sent: 0,
  reloads: 0,
  land: 'landed',
  status: 'pending',
  valid: true as boolean | undefined,
  slot: 500 as number | undefined,
  spends: [] as Spend[],
  indexSlot: 500n,
  asked: 0,
  synced: [] as (bigint | undefined)[],
  onSync: null as (() => void) | null,
  released: [] as string[],
  reservations: [] as { id: string; utxoHashes: Uint8Array[] }[],
  records: new Set<string>(),
};
const wallet = {
  utxos: () => w.notes,
  _activeReservations: () => w.reservations,
  _releaseReservation: (id: string) => {
    w.released.push(id);
    w.reservations = w.reservations.filter((r) => r.id !== id);
  },
};
const client = {
  getMultipleAccounts: async (list: string[]) => list.map((a) => (w.records.has(a) ? { owner: 'regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ', data: new Uint8Array(4) } : undefined)),
  getShieldedTransactionsByNullifiers: async () => {
    w.asked++;
    return { data: w.spends, context: { slot: w.indexSlot } };
  },
};
g.__team = {
  SolanaRelayError: RelayError,
  isSolanaAddress: (a: string) => /^[A-Za-z]{43}$/.test(a),
  solanaErrorMessage: (e: Error) => e.message,
  solanaPriorityFeeFor: () => 1n,
  solanaTxBlockhash: () => HASH,
  solanaTxStatus: async () => ({ state: w.status, slot: 400n }),
  syncSolanaAccount: async (_: unknown, slot?: bigint) => {
    w.synced.push(slot);
    w.onSync?.();
  },
  solanaPaySteps: {
    relayer: async () => ({ address: 'relay', price: 1 }),
    withPriorityFee: (tx: unknown) => tx,
    computeUnitsOf: () => 1,
    encodeTx: () => 'wire',
    reloadWallet: async () => void w.reloads++,
    relaySend: async () => {
      w.sent++;
      if (w.relay) throw w.relay;
      return { signature: 'SIG', signedTx: 'wire' };
    },
    land: async () => ({ state: w.land, slot: 450n }),
  },
  walletSnapshotCipher: () => null,
  getUserRecordAddress: async (a: string) => a,
  savePersistedWallet: async () => undefined,
  buildMultiTransferTransaction: async (q: { payments: { recipient: unknown; amount: bigint }[] }) => {
    w.paid = q.payments;
    if (w.buildError) throw w.buildError;
    return { messageBytes: Buffer.concat([bytes(0), ...w.takes.map((t) => t.nullifier), ...w.makes]), signatures: {} };
  },
};
const { solanaTeam } = (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].contents).toString('base64')}`)) as typeof import('./chains/solanaTeam.mjs');

const entry = { account: { address: ME, network: 'mainnet', _: { rings: wallet, client, keys: null, opts: {}, store: null, keypair: { toSolanaSigner: () => ({ signTransactions: async () => [{}] }) } } }, changed: false, snapshot: 'sealed' };
const link = { kind: 'open', network: 'mainnet', asset: 'usdc', amount: 7n, secret: 's' };
const team = solanaTeam({
  accountOf: (id: string) => {
    if (id !== 'me') throw new Error('That account is not open.');
    return entry;
  },
  assetOf: () => ({ id: 'usdc', mint: 'mint' }),
  amountOf: (v: string) => BigInt(v),
  linkOf: () => ({ r: link }),
  linkKeypair: async () => ({ toSolanaSigner: () => ({ address: LINK }), shieldedAddress: () => 'shielded', destroy: () => {} }),
  ask: async (method: string) => (method === 'getSlot' ? w.slot : { value: w.valid }),
} as never);
const op = (name: string, req: object = {}) => (team.ops as Record<string, (r: object) => Promise<Record<string, unknown>>>)[`solana.${name}`]({ id: 'me', ...req });

const note = (i: number): Note => ({ nullifier: bytes(i), spent: false, outputContext: { hash: bytes(50 + i) } });
const pay = (...who: string[]) => ({ asset: 'usdc', people: who.map((to) => ({ to, amount: '5' })) });
/** A payment built from two of the account's three notes, as the phone writes it down. */
async function built() {
  w.notes = [note(1), note(2), note(3)];
  w.takes = w.notes.slice(0, 2);
  w.reservations = [
    { id: 'ours', utxoHashes: [bytes(51), bytes(52)] },
    { id: 'other', utxoHashes: [bytes(53)] },
  ];
  Object.assign(w, { released: [], reloads: 0, sent: 0, asked: 0, synced: [], onSync: null, spends: [], valid: true, slot: 500, indexSlot: 500n, status: 'pending', relay: null, land: 'landed', buildError: null });
  const b = (await op('teamBuild', pay(ADA, BEN))) as { state: string; batch: string; nullifiers: string[]; blockhash: string; message: string };
  return { ...b, look: { nullifiers: b.nullifiers, blockhash: b.blockhash, message: b.message } };
}
const spend = (signature: string, by: Note[], made: Uint8Array[]): Spend => ({ signature, events: [{ nullifiers: by.map((x) => x.nullifier), outputSlots: made.map((hash) => ({ outputContext: { hash } })) }] });
const gone = (which: Note[]) => which.forEach((x) => (x.spent = true));

await ok('who can be paid: only an address with a record the registry owns', async () => {
  w.records.add(ADA);
  assert.deepEqual(await op('canPay', { owners: [ADA, BEN, 'nonsense', ADA] }), { ready: { [ADA]: true, [BEN]: false, nonsense: false } });
});

await ok('one that is built says which notes it spends and what was signed, and sends nothing', async () => {
  const b = await built();
  assert.equal(b.state, 'built');
  assert.deepEqual(b.nullifiers, [hex(bytes(1)), hex(bytes(2))]);
  assert.ok(Buffer.from(b.message, 'base64').includes(Buffer.from(bytes(102))));
  assert.equal(w.sent, 0);
  assert.deepEqual(w.paid, [{ recipient: ADA, amount: 5n }, { recipient: BEN, amount: 5n }]);
});

await ok('nobody it can’t be sure of is paid', async () => {
  await built();
  for (const people of [pay('nonsense'), pay(ME), { asset: 'usdc', people: [] }, pay(...Array.from({ length: 16 }, () => ADA))]) await assert.rejects(op('teamBuild', people));
  const one = (x: object) => op('teamBuild', { asset: 'usdc', people: [{ to: LINK, amount: '7', link: 'url', ...x }] });
  assert.equal((await one({})).state, 'built');
  assert.deepEqual(w.paid, [{ recipient: 'shielded', amount: 7n }]);
  await assert.rejects(one({ amount: '8' }), /doesn’t match it/);
  await assert.rejects(one({ to: ADA }), /doesn’t match its account/);
  w.takes = [];
  await assert.rejects(op('teamBuild', pay(ADA)), /wasn’t sent/);
  assert.equal(w.reloads, 1);
});

await ok('too much for one transaction is told apart from everything else that can go wrong', async () => {
  await built();
  w.buildError = Object.assign(new Error('x'), { cause: { cause: { code: 'INTERFACE_TRANSACTION_TOO_LARGE' } } });
  assert.equal((await op('teamBuild', pay(ADA))).state, 'too_big');
  w.buildError = Object.assign(new Error('x'), { code: 'Y', causeCodes: ['WALLET_TOO_MANY_INPUTS'] });
  assert.equal((await op('teamBuild', pay(ADA))).state, 'too_big');
  w.buildError = new Error('The prover is down.');
  await assert.rejects(op('teamBuild', pay(ADA)), /prover is down/);
});

await ok('handed over once: a second time, after a drop, or from another page, there is nothing to send', async () => {
  const b = await built();
  assert.deepEqual([(await op('teamSend', { batch: b.batch })).state, w.sent], ['landed', 1]);
  await assert.rejects(op('teamSend', { batch: b.batch }), /not in this page/);
  const c = await built();
  await op('teamDrop', { batch: c.batch });
  await assert.rejects(op('teamSend', { batch: c.batch }), /not in this page/);
  const d = await built();
  team.forget('me');
  await assert.rejects(op('teamSend', { batch: d.batch }), /not in this page/);
  assert.equal(w.sent, 0);
});

await ok('a relay that took nothing is a refusal; one that may have is not', async () => {
  const b = await built();
  w.relay = new RelayError('Too many.', 429, false);
  assert.deepEqual(await op('teamSend', { batch: b.batch }), { state: 'refused', status: 429, message: 'Too many.', snapshot: null });
  const c = await built();
  w.relay = new RelayError('No answer.', 0, true);
  await assert.rejects(op('teamSend', { batch: c.batch }), /No answer/);
});

await ok('its notes unspent and time left: it waits, and no one else is asked about them', async () => {
  const b = await built();
  assert.equal((await op('teamLook', b.look)).state, 'pending');
  assert.equal(w.asked, 0);
});

await ok('its notes spent by this very payment: landed, with its signature, whether or not time ran out', async () => {
  for (const valid of [true, false]) {
    const b = await built();
    gone(w.takes);
    w.valid = valid;
    w.spends = [spend('SIG', w.takes, w.makes)];
    const got = await op('teamLook', b.look);
    assert.deepEqual([got.state, got.signature], ['landed', 'SIG']);
    assert.deepEqual(w.released, []);
  }
});

await ok('its notes spent by something else: it never landed, never paid, and only its own notes are freed', async () => {
  const b = await built();
  gone([w.takes[0]]);
  w.spends = [spend('OTHER', [w.takes[0]], [bytes(200)])];
  const got = await op('teamLook', b.look);
  assert.deepEqual([got.state, got.signature], ['dropped', undefined]);
  assert.deepEqual(w.released, ['ours']);
});

await ok('time ran out with its notes unspent, read past the end: it never can land', async () => {
  const b = await built();
  w.valid = false;
  assert.equal((await op('teamLook', b.look)).state, 'dropped');
  assert.deepEqual(w.synced.slice(-2), [undefined, 500n]);
  assert.deepEqual(w.released, ['ours']);
  // It lands at the last moment, between the two reads.
  const c = await built();
  w.valid = false;
  w.onSync = () => {
    if (w.synced.length < 3) return;
    gone(w.takes);
    w.spends = [spend('SIG', w.takes, w.makes)];
  };
  assert.equal((await op('teamLook', c.look)).state, 'landed');
});

await ok('anything that can’t be told is an error, never a guess', async () => {
  const slow = async (set: () => void) => {
    const b = await built();
    set();
    await assert.rejects(op('teamLook', b.look), /slow to answer/);
    assert.deepEqual(w.released, []);
  };
  await slow(() => (w.valid = undefined));
  await slow(() => ((w.valid = false), (w.slot = undefined)));
  // Spent here, and the index hasn't said by what.
  await slow(() => gone(w.takes));
  await slow(() => ((w.valid = false), gone(w.takes)));
  // Spent by something the index lists without what it made.
  await slow(() => (gone(w.takes), (w.spends = [spend('X', w.takes, [])])));
  // Notes this account doesn't list any more, and an index that is behind.
  await slow(() => ((w.valid = false), (w.notes = []), (w.indexSlot = 499n)));
});

await ok('notes this account doesn’t list any more are asked about by name', async () => {
  const b = await built();
  w.notes = [];
  assert.equal((await op('teamLook', b.look)).state, 'pending');
  assert.equal(w.asked, 1);
  w.valid = false;
  assert.equal((await op('teamLook', b.look)).state, 'dropped');
  const c = await built();
  const took = w.takes;
  w.notes = [];
  w.spends = [spend('SIG', took, w.makes)];
  assert.equal((await op('teamLook', c.look)).state, 'landed');
});

await ok('with its signature: what Solana says of it, first', async () => {
  const b = await built();
  w.status = 'landed';
  const got = await op('teamLook', { ...b.look, signature: 'SIG' });
  assert.deepEqual([got.state, got.signature, w.asked], ['landed', 'SIG', 0]);
  w.status = 'failed';
  assert.equal((await op('teamLook', { ...b.look, signature: 'SIG' })).state, 'failed');
  assert.deepEqual(w.released, ['ours']);
  w.status = 'pending';
  assert.equal((await op('teamLook', { ...b.look, signature: 'SIG' })).state, 'pending');
});

await ok('something that isn’t one of these is refused', async () => {
  const b = await built();
  for (const x of [{ nullifiers: [] }, { nullifiers: ['zz'] }, { blockhash: '0' }, { message: '' }, { message: undefined }]) await assert.rejects(op('teamLook', { ...b.look, ...x }), /not a payment/);
  await assert.rejects(op('teamLook', { ...b.look, id: 'else' }), /not open/);
});

console.log(`\nselftest-solana-team: ${n} passed`);
