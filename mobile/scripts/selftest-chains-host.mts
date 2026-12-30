/**
 * The queue between the app and the Solana and Starknet page
 * (src/money/chains/host.ts) when iOS or Android kills the page.
 *
 *  - a payment the page had been handed says it may still go through, the words
 *    the sheets offer no second slide on; a read says to try again
 *  - a payment still waiting for the page is dropped with its failure, and never
 *    runs once the page is back
 *  - every request that moves money is on the list, so a new one can't be missed
 *
 * Run: npx tsx scripts/selftest-chains-host.mts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { answer, attach, detach, request } from '../src/money/chains/host.ts';

let n = 0;
const ok = async (name: string, f: () => void | Promise<void>) => {
  await f();
  n++;
  console.log(`ok  ${name}`);
};
const said = (p: Promise<unknown>) => p.then(() => 'resolved', (e: Error) => e.message);
const page: string[] = [];
const run = (js: string) => void page.push(js);
const pay = () => request({ op: 'starknet.pay', id: 'a', to: '0x1', asset: 'usdc', amount: '1' });

await ok('a payment waiting for the page is dropped when it fails, and never runs later', async () => {
  const waiting = said(pay());
  detach('Stopped.');
  assert.equal(await waiting, 'Stopped. Try again.');
  attach(run);
  assert.deepEqual(page, [], 'nothing was run once the page was back');
});

await ok('one the page had been handed says it may still go through; a read says to try again', async () => {
  const [sent, read] = [said(pay()), said(request({ op: 'starknet.balances', id: 'a' }))];
  assert.equal(page.length, 2);
  detach('Stopped.');
  assert.equal(await sent, 'Stopped. It may still go through, so check the balance before sending again.');
  assert.equal(await read, 'Stopped. Try again.');
});

await ok('after that the page answers as before', async () => {
  page.length = 0;
  const later = request<{ x: number }>({ op: 'starknet.balances', id: 'a' });
  attach(run);
  const id = Number(/gloamRun\((\d+),/.exec(page[0]!)![1]);
  answer(JSON.stringify({ id, ok: true, result: { x: 1 } }));
  assert.deepEqual(await later, { x: 1 });
});

await ok('every request is sorted: it moves money, or it is one of these', async () => {
  const types = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/money/chains/types.ts'), 'utf8');
  const ops = [...types.matchAll(/\{ op: '([\w.]+)'/g)].map((m) => m[1]!);
  const harmless = ['ping', 'open', 'balances', 'at', 'waiting', 'history', 'status', 'close', 'relay', 'payee', 'readLink', 'unlockLink', 'claimLink', 'linkStart', 'linkStop', 'outFees', 'delivery', /* one use of Circle's message: a second try is told it arrived */ 'receive', 'destination', 'request', 'readRequest', 'canPay', /* signed and kept in the page: nothing goes out */ 'teamBuild', 'teamDrop', 'teamLook', /* a link with nothing in it, and its account: Gloam pays, and it is safe to ask twice */ 'teamLink', 'teamLinkOpen'];
  const money: string[] = [];
  for (const op of ops) {
    attach(() => {});
    const p = said(request({ op, id: 'a' } as never));
    detach('Stopped.');
    if (/may still go through/i.test(await p)) money.push(op);
    else assert.ok(harmless.includes(op.split('.').at(-1)!), `${op} is on neither list`);
  }
  assert.deepEqual(money.sort(), ['solana.cashOut', 'solana.linkGo', 'solana.pay', 'solana.putBack', 'solana.teamSend', 'starknet.add', 'starknet.cashOut', 'starknet.cashOutTo', 'starknet.linkGo', 'starknet.pay', 'starknet.teamSend', 'stellar.accept', 'stellar.cashOut', 'stellar.linkGo', 'stellar.pay', 'stellar.payTeam']);
});

console.log(`\n${n} passed`);
