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
  // Only a browser can designate a previously unused slot. Both copies
  // commit in the same SQLite transaction or the write is rejected.
  db.exec(`
    CREATE TABLE IF NOT EXISTS retained (
      id TEXT PRIMARY KEY, expires INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0, c TEXT, t INTEGER
    );
    CREATE TRIGGER IF NOT EXISTS save_first AFTER INSERT ON sealed
    WHEN EXISTS(SELECT 1 FROM retained WHERE id=NEW.id) BEGIN
      UPDATE retained SET c=NEW.c, n=NEW.n, t=NEW.t WHERE id=NEW.id AND n=0 AND expires>NEW.t;
      SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'Recovery unavailable') END;
    END;
    CREATE TRIGGER IF NOT EXISTS save_revision AFTER UPDATE ON sealed
    WHEN EXISTS(SELECT 1 FROM retained WHERE id=NEW.id) BEGIN
      UPDATE retained SET c=NEW.c, n=NEW.n, t=NEW.t WHERE id=NEW.id AND n=OLD.n AND expires>NEW.t;
      SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'Recovery unavailable') END;
    END;
  `);
  const read = db.prepare(`SELECT s.c,s.n,s.t,r.expires AS retainedThrough FROM sealed s
    LEFT JOIN retained r ON s.id=r.id AND s.n=r.n AND s.c=r.c WHERE s.id=?`);
  const register = db.prepare(
    'INSERT INTO retained(id,expires) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM sealed WHERE id=?)',
  );
  const latest = db.prepare('SELECT c,n,t,expires AS retainedThrough FROM retained WHERE id=? AND n>0');
  const purge = db.prepare('DELETE FROM sealed WHERE id IN (SELECT id FROM retained WHERE expires<=?)');

  const create = db.prepare('INSERT OR IGNORE INTO sealed VALUES(?,?,?,?,?)');
  const update = db.prepare('UPDATE sealed SET c=?,n=?,t=? WHERE id=? AND w=? AND n=?');
  const valid = (s: string) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
  const retention = {
    async start(id: string, expires: number) {
      const now = Date.now();
      if (!valid(id) || !Number.isSafeInteger(expires) || expires <= now || expires > now + 86400000)
        throw Error('Invalid recovery slot');
      if (register.run(id, expires, id).changes !== 1) throw Error('Existing recovery slot');
    },
    async get(id: string) {
      if (!valid(id)) throw Error('Invalid recovery slot');
      return (latest.get(id) as Awaited<ReturnType<BackupServer['get']>>) ?? null;
    },
  };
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
      if (row.changes !== 1) return { status: 409 };
      const retainedThrough = latest.get(id)?.retainedThrough;
      return { status: 200, data: { n, t, ...(typeof retainedThrough === 'number' ? { retainedThrough } : {}) } };
    },
  };
  return { server, retention, purgeExpired: () => purge.run(Date.now()), close: () => db.close() };
}
