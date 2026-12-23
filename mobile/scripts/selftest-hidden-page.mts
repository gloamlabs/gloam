/**
 * The hidden pages (prover, Solana and Starknet) when one goes away, and the
 * prover's queue (src/money/prover/host.ts). On 23 December a cash out sat on
 * "Sealing on your phone" for good. Ending the prover's page in the Simulator, as
 * iOS does to an app in the background, did the same: the page was reloaded, and
 * a page made from a string doesn't come back from that.
 *
 *  - a page that goes is replaced by a new WebView, never reloaded
 *  - a proof the page was making is made again by the next page, once
 *  - an answer about a note reaches only the page that asked
 *  - a page that doesn't load, or doesn't answer, counts as gone; time in the
 *    background doesn't
 *  - a circuit file that stops downloading is given up and can be fetched again
 *
 * Run: npx tsx scripts/selftest-hidden-page.mts
 */
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { BUSY_MS, IDLE_MS, LOAD_MS, pageLife } from '../src/money/pageLife.ts';
import { answer, attach, busy, detach, ping, request } from '../src/money/prover/host.ts';
import { RUNNER } from '../src/money/prover/page.ts';
import { answerVaultAsks } from '../src/money/prover/vaultAsk.ts';

let n = 0;
const ok = async (name: string, f: () => void | Promise<void>) => {
  await f();
  n++;
  console.log(`ok  ${name}`);
};
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const said = (p: Promise<unknown>) => p.then(() => 'resolved', (e: Error) => e.message);
const newPage = () => {
  const ran: string[] = [];
  return { ran, run: (js: string) => void ran.push(js) };
};
const idIn = (js: string) => Number(/gloamRun\((\d+),/.exec(js)![1]);
const settle = () => new Promise((r) => setTimeout(r, 5));

await ok('no hidden page is ever reloaded, and both use the one that replaces itself', () => {
  for (const f of ['src/money/HiddenPage.native.tsx', 'src/money/prover/ProverHost.native.tsx', 'src/money/chains/ChainsHost.native.tsx']) {
    const src = readFileSync(path.join(root, f), 'utf8');
    assert.doesNotMatch(src, /\.reload\(\)/, f);
    if (!f.includes('HiddenPage.native')) assert.match(src, /<HiddenPage /, f);
  }
});

await ok('a proof under way is made again by the next page, and its answer comes back', async () => {
  const [a, b] = [newPage(), newPage()];
  attach(a.run);
  const proof = request<{ pong: boolean }>({ op: 'ping' });
  assert.equal(a.ran.length, 1);
  assert.equal(busy(), true);
  detach('Stopped.');
  assert.equal(busy(), false, 'no page: nothing is under way');
  attach(b.run);
  assert.equal(b.ran.length, 1, 'asked again of the new page');
  assert.equal(idIn(b.ran[0]!), idIn(a.ran[0]!));
  answer(JSON.stringify({ id: idIn(b.ran[0]!), ok: true, result: { pong: true } }));
  assert.deepEqual(await proof, { pong: true });
  assert.equal(busy(), false);
});

await ok('one that loses two pages fails with the reason, and never runs after that', async () => {
  detach('Stopped.');
  const [a, b] = [newPage(), newPage()];
  const proof = said(request({ op: 'ping' }));
  attach(a.run);
  detach('Stopped.');
  detach('Stopped.');
  assert.equal(await proof, 'Stopped.');
  attach(b.run);
  assert.deepEqual(b.ran, []);
});

await ok('a new page is asked for the circuit files the last one had', async () => {
  const [a, b] = [newPage(), newPage()];
  attach(a.run);
  const warmed = request({ op: 'warm', files: [] });
  answer(JSON.stringify({ id: idIn(a.ran.at(-1)!), ok: true, result: { loaded: 0 } }));
  await warmed;
  detach('Stopped.');
  attach(b.run);
  assert.equal(b.ran.length, 1);
  assert.match(b.ran[0]!, /gloamRun\(0, \{"op":"warm"/);
});

await ok("an answer about a note goes only to the page that asked: the next page's question 1 is another", async () => {
  const [a, b] = [newPage(), newPage()];
  let tell: (yes: boolean) => void = () => {};
  answerVaultAsks(() => new Promise((r) => (tell = r)));
  attach(a.run);
  answer(JSON.stringify({ vault: 1, q: { chainId: 1, pool: '0x', view: 'isSpent', word: '0x', rpc: [] } }));
  detach('Stopped.');
  attach(b.run);
  tell(true);
  await settle();
  assert.ok(![...a.ran, ...b.ran].some((js) => js.includes('gloamVaultAnswer')));
  answer(JSON.stringify({ vault: 1, q: { chainId: 1, pool: '0x', view: 'isSpent', word: '0x', rpc: [] } }));
  tell(false);
  await settle();
  assert.equal(b.ran.filter((js) => js.includes('gloamVaultAnswer(1, true, false)')).length, 1);
});

await ok('a ping waits for nothing, and its answer is no request', () => {
  const a = newPage();
  attach(a.run);
  ping();
  assert.match(a.ran.at(-1)!, /gloamRun\(0, \{"op":"ping"\}\)/);
  assert.equal(answer(JSON.stringify({ id: 0, ok: true, result: {} })), undefined);
});

const watched = () => {
  const s = { t: 0, pings: 0, lost: 0, busy: false };
  const life = pageLife({ ping: () => s.pings++, busy: () => s.busy, lost: () => s.lost++, now: () => s.t });
  const pass = (ms: number) => {
    for (const end = s.t + ms; s.t < end; ) {
      s.t += 1_000;
      life.tick();
    }
  };
  return { s, life, pass };
};

await ok('a page that never says it is ready is given up, once', () => {
  const { s, pass } = watched();
  pass(LOAD_MS);
  assert.equal(s.lost, 0);
  pass(60_000);
  assert.equal(s.lost, 1);
});

await ok('coming back to the app asks the page, and one that is gone is noticed in seconds', () => {
  const { s, life, pass } = watched();
  life.ready();
  life.front(false);
  pass(8 * 3_600_000);
  assert.equal(s.lost, 0, 'a night in the background is not silence');
  life.front(true);
  assert.equal(s.pings, 1);
  s.busy = true; // a cash out asked after the ping doesn't buy a dead page more time
  pass(IDLE_MS + 1_000);
  assert.equal(s.lost, 1);
});

await ok('a page that answers stays; one making a long proof gets the longer time', () => {
  const { s, life, pass } = watched();
  life.ready();
  life.front(false);
  life.front(true);
  life.heard();
  pass(300_000);
  assert.deepEqual([s.lost, s.pings], [0, 1], 'idle: not asked again');
  s.busy = true;
  pass(2_000);
  assert.equal(s.pings, 2, 'silent with work: asked');
  pass(BUSY_MS - 5_000);
  assert.equal(s.lost, 0);
  life.heard();
  pass(9_000);
  assert.equal(s.lost, 0);
  pass(BUSY_MS + 10_000);
  assert.equal(s.lost, 1);
});

await ok('a circuit file that stops downloading is given up, and the next proof fetches it again', async () => {
  const bytes = new Uint8Array([1, 2, 3, 4, 5]);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let calls = 0;
  const fetcher = async (_: string, o: { signal: AbortSignal }) => {
    const stalls = ++calls === 1;
    let part = 0;
    return {
      ok: true,
      body: {
        getReader: () => ({
          read: () =>
            part++ === 0
              ? Promise.resolve({ done: false, value: bytes.slice(0, 2) })
              : stalls
                ? new Promise((_r, no) => o.signal.addEventListener('abort', () => no(new Error('aborted'))))
                : Promise.resolve(part === 2 ? { done: false, value: bytes.slice(2) } : { done: true, value: undefined }),
        }),
      },
    };
  };
  const window: Record<string, unknown> = {};
  // Timers a thousand times faster: the 20 seconds pass in 20 ms.
  const quick = (f: () => void, ms: number) => setTimeout(f, ms / 1_000);
  vm.runInNewContext(RUNNER, { window, fetch: fetcher, crypto: webcrypto, AbortController, setTimeout: quick, clearTimeout, performance, Uint8Array, Map, Promise, Array, Error });
  const load = window.gloamLoad as (f: { url: string; sha256: string }) => Promise<Uint8Array>;
  assert.match(await said(load({ url: 'https://x/a', sha256 })), /stalled/);
  assert.deepEqual([...(await load({ url: 'https://x/a', sha256 }))], [...bytes]);
  assert.equal(calls, 2);
});

console.log(`\n${n} passed`);
