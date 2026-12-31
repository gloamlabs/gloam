import { addNotesToBackup, recoveryServer, type BackupServer } from './backupWrite';
import { isReceivedNote } from './receiveOpen';
import type { BackupPayload, RecoveryKeys } from './recovery';
import { noteKey, type DeviceNoteStore } from './vault/notes';
import type { PhoneNote } from './vault/seal';

// The pending marker is encrypted with the note in the same local write.
// A new login, backup switch or a legacy unscoped record cannot opt a note in.
export async function syncReceived(args: {
  owner: string;
  keys: RecoveryKeys;
  remote: BackupPayload;
  local: PhoneNote[];
  store: DeviceNoteStore;
  active: () => boolean;
  server?: BackupServer;
}) {
  const { owner, keys, remote, local, store, active, server = recoveryServer } = args;
  const pending = local.filter(
    (n) =>
      n.pendingBackupId === keys.id &&
      n.from?.toLowerCase() === owner.toLowerCase() &&
      isReceivedNote(n) &&
      n.status === 'open' &&
      !n.unfunded &&
      !n.sweepPending &&
      !n.secured &&
      !n.link &&
      !n.sent &&
      !n.cashOut &&
      !n.proofOutAt &&
      !!n.secret &&
      n.secret !== '0x',
  );
  if (!pending.length || !active()) return;
  const held = new Set(remote.notes.map(noteKey));
  const missing = pending.filter((n) => !held.has(noteKey(n)));
  if (missing.length) {
    const writable: BackupServer = {
      get: server.get,
      put: (body) => {
        if (!active()) throw Error('Wallet changed');
        return server.put(body);
      },
    };
    const copies = missing.map((note) => {
      const copy = { ...note };
      delete copy.pendingBackupId;
      return copy;
    });
    await addNotesToBackup(keys, copies, writable);
  }
  // A concurrent refresh can acknowledge the same receipt safely. If the
  // app closes first, the next pull finds it in the backup and skips upload.
  if (active()) await store.acknowledgeReceipts(keys.id, pending);
}
