import type { BackupServer } from '../backupWrite';
import type { BlobStore } from '../vault/notes';

// High water marks are local metadata only. The channel authenticates each
// ciphertext and revision. An interrupted operation must never restore a
// response from before a previously acknowledged write.
export function rememberVersions(remote: BackupServer, storage: BlobStore, scope: string): BackupServer {
  const queues = new Map<string, Promise<void>>();
  function serial<T>(
    id: string,
    op: (n: number, save: (next: number) => Promise<void>) => Promise<T>,
  ): Promise<T> {
    const slot = 'gloam.lab.version.' + scope + '.' + id;
    const work = (queues.get(slot) ?? Promise.resolve()).then(async () => {
      const stored = await storage.get(slot);
      const n = stored === null ? 0 : Number(stored);
      if (!Number.isSafeInteger(n) || n < 0 || (stored !== null && String(n) !== stored))
        throw Error('Invalid device checkpoint');
      return op(n, async (next) => {
        if (!Number.isSafeInteger(next) || next < n) throw Error('Older device record');
        if (next > n) await storage.set(slot, String(next));
      });
    });
    const end = work.then(
      () => {},
      () => {},
    );
    queues.set(slot, end);
    void end.then(() => {
      if (queues.get(slot) === end) queues.delete(slot);
    });
    return work;
  }
  return {
    get: (id) =>
      serial(id, async (_, save) => {
        const result = await remote.get(id);
        await save(result?.n ?? 0);
        return result;
      }),
    put: (body) =>
      serial(body.id, async (n, save) => {
        if (body.n <= n) return { status: 409 };
        const result = await remote.put(body);
        if (result.status === 200 && result.data?.n === body.n) await save(body.n);
        return result;
      }),
  };
}
