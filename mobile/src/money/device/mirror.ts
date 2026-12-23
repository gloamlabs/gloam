// Local testnet adapter. Only selected bearer notes and subsequent change
// belong here. The ordinary browser recovery record is never a write target.
import { type Address, type Hex, type PublicClient } from 'viem';
import { digest } from '../../lib/phoneProtocol';
import { sealBackup } from '../backupWrite';
import type { MoneyNetwork } from '../config';
import type { engine } from '../engine';
import { observeAbi } from '../multiSend';
import { openBackup, type BackupNote } from '../recovery';
import { keepNote } from '../spend';
import type { PhoneNote } from '../vault/seal';
import { activity, followUpdates, eventId, type Event } from './activity';
import { chainId, pool, usdc } from './approval';
import { unlockTestNotes } from './browserWallet';
import type { Channel, Selection } from './channel';

export type VaultReader = {
  net: MoneyNetwork;
  client: PublicClient;
  openNote: typeof engine.openNote;
};
const word = /^0x[0-9a-f]{64}$/i;
export function selection(notes: Pick<BackupNote, 'amountWei' | 'commitment'>[]): Selection {
  const ids = notes.map((n) => n.commitment.toLowerCase()).sort();
  if (
    !ids.length ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !word.test(id)) ||
    notes.some((n) => !/^[1-9]\d{0,36}$/.test(n.amountWei))
  )
    throw Error('Select unique funded notes');
  return {
    units: notes.reduce((sum, n) => sum + BigInt(n.amountWei), 0n).toString(),
    commitments: digest(JSON.stringify(ids)),
  };
}

type VaultSession = Pick<Channel, 'check' | 'pair'>;
export async function checkVault(c: VaultSession, { net, client }: VaultReader) {
  c.check();
  if (
    !c.pair.native ||
    net.chainId !== chainId ||
    net.pool.toLowerCase() !== pool ||
    net.proofSystem !== 'pq' ||
    net.vault !== 'new' ||
    net.stables[0]?.address.toLowerCase() !== usdc ||
    net.stables[0]?.decimals !== 6 ||
    net.memo?.address.toLowerCase() !== '0x01b3172d9900cb26d57e986429b9b23854c74598' ||
    (await client.getChainId()) !== chainId
  )
    throw Error('Wrong native test vault');
  c.check();
}

export async function inspectTestNotes(c: VaultSession, reader: VaultReader, raw: BackupNote[]) {
  await checkVault(c, reader);
  const { net, client, openNote } = reader;
  const block = await client.getBlock({ blockTag: 'latest' });
  const ids = new Set<string>();
  const nullifiers = new Set<string>();
  const notes: PhoneNote[] = [];
  async function inspect(n: BackupNote) {
    c.check();
    const id = n.commitment.toLowerCase();
    if (
      n.chainId !== chainId ||
      n.pool.toLowerCase() !== pool ||
      n.asset.toLowerCase() !== usdc ||
      !word.test(id) ||
      ids.has(id) ||
      !word.test(n.secret) ||
      !/^(0|[1-9]\d{0,36})$/.test(n.amountWei) ||
      !Number.isSafeInteger(n.createdAt) ||
      n.createdAt <= 0 ||
      n.status !== 'open' ||
      n.unfunded ||
      n.secured ||
      n.id.startsWith('pay-') ||
      n.id.startsWith('imp-') ||
      n.cashOut ||
      n.proofOutAt
    )
      throw Error('Invalid shared note');
    ids.add(id);
    const made = await openNote(n.secret, BigInt(n.amountWei), usdc);
    if (
      made.commitment.toLowerCase() !== id ||
      (n.nullifier && made.nullifier.toLowerCase() !== n.nullifier.toLowerCase())
    )
      throw Error('Shared note does not match');
    if (nullifiers.has(made.nullifier.toLowerCase())) throw Error('Repeated shared input');
    nullifiers.add(made.nullifier.toLowerCase());
    if (n.amountWei === '0') return;
    c.check();
    const read = { address: pool, abi: observeAbi, blockNumber: block.number } as const;
    const [seen, spent] = await Promise.all([
      client.readContract({ ...read, functionName: 'commitmentSeen', args: [made.commitment] }),
      client.readContract({ ...read, functionName: 'spent', args: [made.nullifier] }),
    ]);
    if (!seen && !n.sweepPending) throw Error('Unconfirmed shared note');
    if (!seen || spent) return;
    return keepNote(
      { ...made, secret: n.secret as Hex, asset: usdc, amountWei: n.amountWei },
      net,
      'device-' + id,
      c.pair.owner as Address,
      n.createdAt,
    );
  }
  // Up to eight calls in flight. Retain input order and reject the whole
  // snapshot on any bad note or reorg, even across batches.
  for (let i = 0; i < raw.length; i += 4) {
    const batch = await Promise.all(raw.slice(i, i + 4).map(inspect));
    for (const note of batch) if (note) notes.push(note);
  }
  if ((await client.getBlock({ blockNumber: block.number })).hash !== block.hash)
    throw Error('Vault head changed');
  c.check();
  return {
    notes,
    block: block.number,
    hash: block.hash,
    units: notes.reduce((sum, n) => sum + BigInt(n.amountWei), 0n).toString(),
  };
}

// The browser signs the explicit selection in linkMessage and then opens
// the matching private identity once. Never infer permission from email.
export async function fundMirror(
  c: Channel,
  reader: VaultReader,
  selected: readonly string[],
  usePasskey: Parameters<typeof unlockTestNotes>[1],
  fetch: Parameters<typeof unlockTestNotes>[2],
) {
  if (c.role !== 'browser' || !c.pair.native) throw Error('New browser consent required');
  const wanted = new Set(selected.map((s) => s.toLowerCase()));
  const raw = (await unlockTestNotes(c, usePasskey, fetch)).filter((n) => wanted.has(n.commitment.toLowerCase()));
  const { notes } = await inspectTestNotes(c, reader, raw);
  const grant = selection(notes);
  if (
    notes.length !== selected.length ||
    grant.units !== c.pair.native.units ||
    grant.commitments !== c.pair.native.commitments
  )
    throw Error('Selected notes changed');
  await c.withMirror(async (keys, server) => {
    const sealed = sealBackup(keys, { v: 1, savedAt: Date.now(), notes });
    const res = await server.put({ id: keys.id, write: keys.write, c: sealed, n: 1, v: 2 });
    if (res.status !== 200) throw Error('Device already funded');
  });
}

export function checkSelection(c: VaultSession, raw: ReturnType<typeof openBackup>) {
  if (raw.receive || !c.pair.native) throw Error('Unexpected wallet data');
  if (raw.notes.some((n) => !n.id.startsWith('device-') && !n.id.startsWith('chg-')))
    throw Error('Unexpected note in device backup');
  const initial = selection(raw.notes.filter((n) => n.id.startsWith('device-')));
  if (initial.units !== c.pair.native.units || initial.commitments !== c.pair.native.commitments)
    throw Error('Device selection changed');
  return initial;
}

export async function readMirror(c: Channel, reader: VaultReader) {
  return c.withMirror(async (keys, server) => {
    const record = await server.get(keys.id);
    if (!record) throw Error('Awaiting device funding');
    const raw = openBackup(keys, record.c);
    const initial = checkSelection(c, raw);
    const result = await inspectTestNotes(c, reader, raw.notes);
    if (BigInt(result.units) > BigInt(initial.units)) throw Error('Device balance exceeds selection');
    if ((await server.get(keys.id))?.n !== record.n) throw Error('Device balance changed during refresh');
    return { ...result, revision: record.n };
  });
}

export const paymentEvent = (id: string, at: number, units: string, status: 'pending' | 'confirmed'): Event => ({
  id: eventId('send', id),
  chainId,
  pool,
  asset: usdc,
  at,
  units,
  kind: 'send',
  status,
});

// Both clients reconcile against the vault, including change saved before
// broadcast. Do not infer an available balance from payment history.
export function watchMirror(
  c: Channel,
  reader: VaultReader,
  local: () => Promise<Event[]>,
  apply: (snapshot: { units: string; block: bigint; events: Event[] }) => void,
  failed: () => void,
  interval = 30000,
) {
  const journal = activity(c);
  return followUpdates(
    c,
    local,
    async (rows) => {
      const events = await journal.sync(rows);
      const { units, block } = await readMirror(c, reader);
      return { events, units, block };
    },
    apply,
    failed,
    interval,
  );
}
