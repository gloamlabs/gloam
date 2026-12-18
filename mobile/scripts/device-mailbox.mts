import { DatabaseSync } from 'node:sqlite';
import { digest } from '../src/lib/phoneProtocol';
import type { BackupServer } from '../src/money/backupWrite';

// The Mac test host is the only filesystem writer. Only authenticated
// ciphertext and a verifier for the per-record write credential go to disk.
export function mailbox(file: string) {
  const db = new DatabaseSync(file);
  db.exec(
    'PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS sealed (id TEXT PRIMARY KEY, w TEXT NOT NULL,c TEXT NOT NULL,n INTEGER NOT NULL,t INTEGER NOT NULL)',
  );
  const read = db.prepare('SELECT c,n,t FROM sealed WHERE id=?');
  const create = db.prepare('INSERT OR IGNORE INTO sealed VALUES(?,?,?,?,?)');
  const update = db.prepare('UPDATE sealed SET c=?,n=?,t=? WHERE id=? AND w=? AND n=?');
  const valid = (s: string) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
  const server: BackupServer = {
    get: async (id) => {
      if (!valid(id)) throw Error('Invalid slot');
      return (read.get(id) as { c: string; n: number; t: number } | undefined) ?? null;
    },
    put: async ({ id, write, c, n, v }) => {
      if (
        v !== 2 ||
        !valid(id) ||
        !valid(write) ||
        typeof c !== 'string' ||
        !c.length ||
        c.length > 512000 ||
        !Number.isSafeInteger(n) ||
        n < 1
      )
        return { status: 400 };
      const t = Date.now(),
        w = digest(write);
      const row = n === 1 ? create.run(id, w, c, n, t) : update.run(c, n, t, id, w, n - 1);
      return row.changes === 1 ? { status: 200, data: { n, t } } : { status: 409 };
    },
  };
  return { server, close: () => db.close() };
}
