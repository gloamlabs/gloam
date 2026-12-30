import type { ChainsRequest } from './types';

/**
 * The queue between the app and the chains WebView. The WebView mounts the first
 * time anything is asked for, and every request waits until its page is ready.
 * Same shape as the prover's (money/prover/host.ts), its own page and queue.
 */
type Waiting = { op: ChainsRequest['op']; resolve: (o: unknown) => void; reject: (e: Error) => void };

let nextId = 1;
const waiting = new Map<number, Waiting>();
const queue: { id: number; req: ChainsRequest }[] = [];
let inject: ((js: string) => void) | null = null;
let wanted = false;
const listeners = new Set<() => void>();

function send(id: number, req: ChainsRequest) {
  inject?.(`window.gloamRun(${id}, ${JSON.stringify(req)}); true;`);
}

export function request<T>(req: ChainsRequest): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { op: req.op, resolve: resolve as (o: unknown) => void, reject });
    if (inject) send(id, req);
    else queue.push({ id, req });
    if (!wanted) {
      wanted = true;
      listeners.forEach((l) => l());
    }
  });
}

export function attach(fn: (js: string) => void) {
  inject = fn;
  for (const q of queue.splice(0)) send(q.id, q.req);
}

/** What moves money when it runs. Claiming a link and starknet.receive aren't here: done a second time, neither pays anything twice. */
const MOVES_MONEY: ReadonlySet<ChainsRequest['op']> = new Set<ChainsRequest['op']>([
  'solana.pay',
  'solana.cashOut',
  'solana.linkGo',
  'solana.putBack',
  'solana.teamSend',
  'starknet.add',
  'starknet.pay',
  'starknet.cashOut',
  'starknet.cashOutTo',
  'starknet.linkGo',
  'starknet.teamSend',
  'stellar.pay',
  'stellar.payTeam',
  'stellar.cashOut',
  'stellar.accept',
  'stellar.linkGo',
]);

/**
 * The page went away (reload or crash): its requests fail and its open accounts
 * are gone. A payment the page had already been handed may be out, so it fails
 * with the words the sheets offer no second slide on ("may still go through").
 * One still waiting for the page never started: it is dropped with its failure,
 * so it can't run behind the back of someone who has been told to try again.
 */
export function detach(reason: string) {
  inject = null;
  const unsent = new Set(queue.splice(0).map((q) => q.id));
  for (const [id, w] of waiting) {
    const maybeSent = MOVES_MONEY.has(w.op) && !unsent.has(id);
    w.reject(new Error(maybeSent ? `${reason} It may still go through, so check the balance before sending again.` : `${reason} Try again.`));
    waiting.delete(id);
  }
  lost.forEach((l) => l());
}

/** Asks the page only whether it is there (../pageLife). Its answer has no request waiting for it. */
export function ping() {
  send(0, { op: 'ping' });
}

/** The page has been asked something it has not answered. */
export const busy = () => inject !== null && waiting.size > 0;

export function answer(raw: string): 'ready' | void {
  let msg: { ready?: boolean; id?: number; ok?: boolean; result?: unknown; error?: string };
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  if (msg.ready) return 'ready';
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

/** Told when the page is lost, so whoever opened accounts there opens them again. */
const lost = new Set<() => void>();
export function onPageLost(fn: () => void) {
  lost.add(fn);
  return () => {
    lost.delete(fn);
  };
}
