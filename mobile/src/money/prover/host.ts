import type { PageRequest } from './types';
import { askVault, type VaultQuestion } from './vaultAsk';

/**
 * The queue between the app and the hidden WebView (proofs and money-engine
 * requests). The WebView mounts the first time anything is asked for (wanted),
 * and every request waits until its page says it is ready.
 *
 * Nothing asked of this page sends anything (scripts/engine/entry.mjs): it makes
 * notes and proofs and reads public data, and the app acts only on its answer. So
 * a request whose page went away is asked again of the next one, and fails only
 * when that goes too.
 */
type Waiting = { req: PageRequest; lost: number; resolve: (o: unknown) => void; reject: (e: Error) => void };

let nextId = 1;
const waiting = new Map<number, Waiting>();
const queue: { id: number; req: PageRequest }[] = [];
let inject: ((js: string) => void) | null = null;
let wanted = false;
/** The circuit files last fetched ahead of time: a new page has none of them, so it is asked for them again. */
let warm: PageRequest | null = null;
let pages = 0;
const listeners = new Set<() => void>();

function send(id: number, req: PageRequest) {
  inject?.(`window.gloamRun(${id}, ${JSON.stringify(req)}); true;`);
}

export function request<T>(req: PageRequest): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { req, lost: 0, resolve: resolve as (o: unknown) => void, reject });
    if ('op' in req && req.op === 'warm') warm = req;
    if (inject) send(id, req);
    else queue.push({ id, req });
    if (!wanted) {
      wanted = true;
      listeners.forEach((l) => l());
    }
  });
}

/** The page loaded: everything queued goes in, then the files the last page had. */
export function attach(fn: (js: string) => void) {
  inject = fn;
  const asked = queue.splice(0).filter((q) => waiting.has(q.id));
  for (const q of asked) send(q.id, q.req);
  if (pages++ > 0 && warm && !asked.some((q) => q.req === warm)) send(0, warm);
}

/** The page went away: what it was asked goes to the next page, once; asked twice for nothing, it fails with `reason`. */
export function detach(reason: string) {
  inject = null;
  queue.length = 0;
  for (const [id, w] of waiting) {
    if (++w.lost < 2) {
      queue.push({ id, req: w.req });
      continue;
    }
    waiting.delete(id);
    w.reject(new Error(reason));
  }
}

/** Asks the page only whether it is there (../pageLife). Its answer has no request waiting for it. */
export function ping() {
  send(0, { op: 'ping' });
}

/** The page has been asked something it has not answered. */
export const busy = () => inject !== null && waiting.size > 0;

export function answer(raw: string): 'ready' | void {
  let msg: { ready?: boolean; id?: number; ok?: boolean; result?: unknown; error?: string; vault?: number; q?: VaultQuestion };
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  if (msg.ready) return 'ready';
  if (msg.vault && msg.q) {
    // The engine asks about one note: answered from the phone's own copy of the vault, never by the page itself.
    const n = Number(msg.vault);
    // Told only to the page that asked: every page counts its questions from 1, so a new one's question n is another.
    const page = inject;
    const tell = (js: string) => {
      if (page && inject === page) page(js);
    };
    askVault(msg.q).then(
      (yes) => tell(`window.gloamVaultAnswer(${n}, true, ${yes === true}); true;`),
      (e: unknown) => tell(`window.gloamVaultAnswer(${n}, false, ${JSON.stringify(e instanceof Error ? e.message : String(e))}); true;`),
    );
    return;
  }
  const w = msg.id ? waiting.get(msg.id) : undefined;
  if (!w || !msg.id) return;
  waiting.delete(msg.id);
  if (msg.ok && msg.result !== undefined) w.resolve(msg.result);
  else w.reject(new Error(msg.error ?? 'The request failed'));
}

export function subscribeWanted(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export const isWanted = () => wanted;
