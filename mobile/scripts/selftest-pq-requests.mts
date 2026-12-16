import './stub-images.mts';
import assert from 'node:assert/strict';
import { generateReceiveKey } from '@gloamtrade/sdk';
import { makeRequestLink, readRequestLink, type SpendEngine } from '../src/money/spend';
import { MONEY_NETWORKS } from '../src/money/config';
import { readScanned } from '../src/money/scanned';

const key = await generateReceiveKey({ postQuantum: true });
const net = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
const token = net.stables.find((t) => t.symbol === 'USDC')!;
const engine = {
  requestLink: async () => { throw new Error('Compact format must not downgrade the key'); },
  readRequest: async () => { throw new Error('Long requests must retain the whole key'); },
} as unknown as SpendEngine;
const link = await makeRequestLink({ to: key.tag, net, token, amount: '12.5', note: 'Invoice & 9' }, engine);
assert.equal(readScanned(link).kind, 'request');
const url = new URL(link);
assert.equal(url.searchParams.has('to'), false, 'recipient stays in the fragment');
assert.equal(url.searchParams.has('amount'), false);
const result = await readRequestLink(link, engine);
assert.equal(result.to, key.tag, 'ML-KEM recipient is preserved');
assert.equal(result.amountWei, 12_500_000n);
assert.equal(result.note, 'Invoice & 9');
assert.equal(result.net.chainId, 8453);
await assert.rejects(readRequestLink(link.replace('chain=base-mainnet', 'chain=unknown'), engine), /damaged/);
console.log('post-quantum request links: passed');
