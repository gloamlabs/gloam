import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { readSavedBalance, recoveryDigest } from '../src/lib/savedBalance.ts';
import registry from '../src/lib/balanceAssets.json' with { type: 'json' };

// Fixed test vector from web recoveryMessageV2 + viem hashMessage, and
// lowSKeys with dummy r=1,s=2. No account or external service involved.
const owner = '0x' + 'ab'.repeat(20);
const digest = 'e3a3527dadc9a2e77fe4d996ae9194d4abb054624e10ff5db3e19fdf9f0e628a';
const id = '1f9aab44c396ad57bb1938dd812666ec5c99881fe7e7caa36b37181a22cf5b9f';
const host = 'https://www.gloam.trade';
const lookup = host + '/api/recovery?id=' + id;
const net = registry.find(x => x.name === 'Base')!;
const asset = net.assets.find(a => a.symbol === 'USDC')!.asset;
const row = { id: 'test', pool: net.vaults[0], chainId: net.id, asset, secret: '0x' + '22'.repeat(32),
  commitment: '0x' + '12'.repeat(32), amountWei: '123450000' };
const savedAt = 1700000000000;
function encrypted(notes: unknown[]) {
  const iv = randomBytes(12);
  const key = Buffer.from('oP12RReTTWdS5xJ83QCsB978zTHauEn+xGlpL/M9lY0=', 'base64');
  const aes = createCipheriv('aes-256-gcm', key, iv);
  aes.setAAD(Buffer.from(id));
  return Buffer.concat([iv, aes.update(JSON.stringify({ v: 1, savedAt, notes })), aes.final(), aes.getAuthTag()]);
}
const client = { async signRawPayload(input: unknown) {
  assert.deepEqual(input, { organizationId: 'test', signWith: owner, payload: digest,
    encoding: 'PAYLOAD_ENCODING_HEXADECIMAL', hashFunction: 'HASH_FUNCTION_NO_OP' });
  return { r: '1', s: '2' };
} };
function read(signal = new AbortController().signal) {
  return readSavedBalance(client, 'test', owner, signal);
}

test('web wallet backup opens with both signature forms. No history, secret or pending funds returned', async t => {
  assert.equal(recoveryDigest(owner), digest);
  const excluded = [{status:'recovered'}, {secret:''}, {id:'pay-x'}, {proofOutAt:1}, {cashOut:{}}, {sweepPending:true}, {unfunded:true}];
  const data = encrypted([row, row, ...excluded.map((override, i) => ({...row, commitment:'0x'+String(i).repeat(64), ...override}))]);
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls.push(url);
    assert.equal(options.method ?? 'GET', 'GET');
    assert.equal(options.credentials, 'omit');
    return Response.json({ data: { c: data.toString('base64') } });
  });
  const expected = { owner, savedAt, partial: false, lines: [{ network:'Base', symbol:'USDC', quantity:'123.45', usd:123.45 }] };
  assert.deepEqual(await read(), expected);
  assert.deepEqual(calls, [lookup, host+'/api/markets', host+'/api/token-marks']);
  const high = { async signRawPayload() { return { r:'1',s:'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd036413f' }; } };
  assert.deepEqual(await readSavedBalance(high, 'test', owner, new AbortController().signal), expected);
});
test('partial balances retain native quantities without invented prices', async t => {
  const eth = net.assets.find(a => a.symbol === 'ETH')!;
  const data = encrypted([{...row, asset:eth.asset, amountWei:'100000000000000001'}, {...row,chainId:0}]);
  t.mock.method(globalThis,'fetch', async (url: string) => url === lookup ? Response.json({data:{c:data.toString('base64')}}) : Response.error());
  const result = await read();
  assert.equal(result?.partial, true);
  assert.deepEqual(result?.lines, [{network:'Base',symbol:'ETH',quantity:'0.100000000000000001',usd:null}]);
});
test('lookup failures, cancellation and tampering never return an empty wallet', async t => {
  let status = 404;
  const data = encrypted([row]);
  data[18] ^= 1;
  const fetch = t.mock.method(globalThis,'fetch', async () => Response.json(status === 404 ? {error:{message:'No backup found.'}} : {data:{c:data.toString('base64')}},{status}));
  assert.equal(await read(), null);
  assert.equal(fetch.mock.callCount(), 3);
  status = 503;
  await assert.rejects(read(), /unavailable/);
  assert.equal(fetch.mock.callCount(), 4);
  status = 200;
  await assert.rejects(read());
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(read(controller.signal), /Canceled/);
});

test('web Home handoff is encrypted, one-use and scoped to a pending request', async () => {
  const { createViewRequest } = await import('../src/lib/savedBalance.ts');
  const { createHash } = await import('node:crypto');
  const wallet = { async signRawPayload() { return { r: '1', s: '2' }; } };
  const session = await createViewRequest(wallet, 'test', owner);
  const nonce = session.url.split('=')[1];
  assert.match(session.url, /^https:\/\/www\.gloam\.trade\/app#gloam-view=[0-9a-f]{64}$/);
  const aad = ['Gloam mobile balance view v1', owner, nonce,
    'Encrypt one read-only balance snapshot for my phone. No payments or approvals.'].join('\n');
  const iv = randomBytes(12);
  const key = createHash('sha256').update(Buffer.from('1'.padStart(64,'0')+'2'.padStart(64,'0'),'hex')).digest();
  const aes = createCipheriv('aes-256-gcm', key, iv);
  aes.setAAD(Buffer.from(aad));
  const at = Date.now();
  const input = JSON.stringify({ at, rows:[[8453,'USDC','123.45',123.45]] });
  const blob = Buffer.concat([iv, aes.update(input), aes.final(), aes.getAuthTag()]).toString('base64url');
  const answer = 'gloam://balance-sync#' + nonce + '.' + blob;
  const other = await createViewRequest(wallet,'test',owner);
  assert.equal(other.receive(answer), null);
  assert.throws(() => other.receive(answer.replace(nonce,other.url.split('=')[1])));
  assert.deepEqual(session.receive(answer),{ owner, fromWeb:true, savedAt:at, partial:false,
    lines:[{network:'Base',symbol:'USDC',quantity:'123.45',usd:123.45}] });
  assert.equal(session.receive(answer), null);
});
