// Browser only. Supply passkeySecret("use") on an explicit user gesture.
// The authenticated backup never crosses the device channel.
import { digest } from '../../lib/phoneProtocol';
import { keysFromSecret, openBackup, type BackupNote } from '../recovery';
import { receiveForms } from '../receiveAddress';
import { chainId, pool, usdc } from './approval';
import type { Channel } from './channel';

export async function unlockTestNotes(
  c: Channel,
  readPasskey: () => Promise<Uint8Array>,
  fetch: (id: string) => Promise<{ c: string } | null>,
) {
  c.check();
  if (c.role !== 'browser') throw Error('Approve in the browser');
  const secret = await readPasskey();
  try {
    if (secret.length !== 32) throw Error('Passkey unavailable');
    c.check();
    const keys = keysFromSecret(secret);
    try {
      const remote = await fetch(keys.id);
      c.check();
      if (!remote) throw Error('Wallet unavailable');
      const backup = openBackup(keys, remote.c);
      const identity = backup.receive?.current;
      if (!identity) throw Error('No receive identity');
      const forms = receiveForms(identity);
      // Require the exact public address selected on the phone. A classic
      // address cannot identify the hybrid half of a different receive key.
      if (![forms.full, forms.reference?.short].some((tag) => tag && digest(tag) === c.pair.wallet))
        throw Error('Different private wallet');
      return backup.notes.filter(
        (note: BackupNote) =>
          note.chainId === chainId &&
          note.pool.toLowerCase() === pool &&
          note.asset.toLowerCase() === usdc &&
          note.status === 'open' &&
          !note.unfunded &&
          !note.sweepPending &&
          !note.secured &&
          !note.id.startsWith('pay-') &&
          !!note.secret &&
          note.secret !== '0x',
      );
    } finally {
      keys.key.fill(0);
    }
  } finally {
    secret.fill(0);
  }
}
