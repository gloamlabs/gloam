/** Only public fixture values, separate services and a separate storage prefix.
 * Never calls the production keyStore or enumerates keychain entries. */
import { createPaymentRunStore } from '../money/paymentRuns';
import { createNativeKeyStore } from '../money/vault/keyStore.native';
import { asyncStorage, type BlobStore } from '../money/vault/notes';
import { paymentFixture } from './paymentFailures';

const SERVICE = 'gloam.dev-keychain-restart.v1';
const prefix = `${SERVICE}:`;
const same = (key: Uint8Array | null, byte: number) => key?.length === 32 && key.every(value => value === byte);
const requireThat = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };

export async function checkKeychainRestart(): Promise<string> {
  const native = asyncStorage();
  const blobs: BlobStore = {
    get: key => native.get(prefix + key), set: (key, value) => native.set(prefix + key, value), remove: key => native.remove(prefix + key),
  };
  const keys = createNativeKeyStore(`${SERVICE}.a`);
  const other = createNativeKeyStore(`${SERVICE}.b`);
  const input = paymentFixture();
  const store = createPaymentRunStore(input.account, keys, blobs);
  const slot = `gloam.payment-runs.v1:${input.account}`;
  const saved = await blobs.get(slot);
  if (!saved) {
    // Known public bytes, never generated wallet material.
    await keys.set(new Uint8Array(32).fill(73));
    await other.set(new Uint8Array(32).fill(74));
    requireThat(same(await keys.get(), 73) && same(await other.get(), 74), 'Native service isolation failed');
    await store.create(input);
    return 'STAGE 1 SAVED\nPublic fixture key stored by the native adapter.\nTwo test services remain separate.\nEncrypted payment journal saved.\nTerminate and relaunch the app, then reopen this route.';
  }
  requireThat(same(await keys.get(), 73) && same(await other.get(), 74), 'Native fixture keys did not survive restart');
  const runs = await store.list();
  requireThat(runs.length === 1 && runs[0].id === input.id && runs[0].totalWei === '6', 'Journal did not decrypt after restart');
  await keys.clear();
  requireThat(await keys.get() === null, 'Test service was not cleared');
  requireThat(same(await other.get(), 74), 'Clearing one service affected the other');
  let refused = false;
  try { await store.list(); } catch (error) { refused = error instanceof Error && /saved notes/.test(error.message); }
  requireThat(refused, 'Missing native key did not refuse journal recovery');
  requireThat(await blobs.get(slot) === saved && await keys.get() === null, 'Missing key replaced saved recovery data');
  await other.clear();
  requireThat(await other.get() === null, 'Second test service was not cleared');
  await blobs.remove(slot);
  return 'PASS — NATIVE KEY RESTART\nPublic fixture key survived process restart.\nEncrypted journal reopened.\nTest services stayed isolated.\nMissing key refused recovery without replacing data.\nBoth test keys and the fixture journal were removed.\nNo wallet entries, RPC or transactions used.';
}
