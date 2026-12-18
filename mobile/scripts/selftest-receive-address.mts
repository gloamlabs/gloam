import assert from 'node:assert/strict';
import { receiveKeyTag, shortReceiveTag, receiveTagFromPartCode, type ReceiveKeyJwk } from '@gloamtrade/sdk';
import { base64urlnopad } from '@scure/base';
import { newIdentity } from '../src/money/backupCreate';
import { matchesReceiveAddress, payableAddress, receiveForms, resolveReceive } from '../src/money/receiveAddress';
import type { Address } from 'viem';

const current = newIdentity(1, new Uint8Array(32).fill(42));
const unreachable = { async getCode() { throw new Error('offline'); } };
const classic = 'gloamr1.' + current.publicSpkiB64;
assert.equal(await payableAddress(current, unreachable), classic);
for (const byte of [1, 2]) {
  const identity = { ...current, mlkemSeed: base64urlnopad.encode(new Uint8Array(64).fill(byte)) };
  const full = receiveKeyTag({ ...identity, privateJwk: current.privateJwk as ReceiveKeyJwk });
  const short = shortReceiveTag(full)!;
  const forms = receiveForms(identity);
  assert.equal(forms.full, full);
  assert.equal(forms.reference?.short, short);
  assert.equal(receiveTagFromPartCode(forms.reference!.code, short), full);
  const reader = { async getCode({address}: {address: Address}) {
    assert.equal(address, forms.reference!.address);
    return forms.reference!.code;
  } };
  assert.equal(await payableAddress(identity, reader), short);
  assert.equal(await payableAddress(identity, unreachable), full);
  assert.deepEqual(await resolveReceive(identity, unreachable), { tag: full, forms: [classic, full, short] });
  assert.deepEqual(await resolveReceive(identity, reader), { tag: short, forms: [classic, full, short] });
  assert.equal(await payableAddress(identity, { async getCode() { return '0x00' as const; } }), full);
  assert.equal(matchesReceiveAddress(identity, short), true);
  assert.equal(matchesReceiveAddress(identity, full), true);
  assert.equal(matchesReceiveAddress(current, short), false);
  assert.equal(matchesReceiveAddress(null, short), false);
  assert.equal(matchesReceiveAddress({ ...identity, mlkemSeed: base64urlnopad.encode(new Uint8Array(64).fill(3)) }, short), false);
  assert.throws(() => receiveForms({ ...identity, publicSpkiB64: current.publicSpkiB64 + 'x' }));
  assert.throws(() => receiveForms({ ...identity, mlkemSeed: 'aA' }));
}
console.log('Receive addresses match the web SDK. Wrong keys, missing code and offline reads checked.');
