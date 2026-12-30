/**
 * A payday from a private account on Solana, as gloam.trade pays one
 * (lib/solanaRings/client buildPayments and settlePayments): one private
 * transfer pays up to fifteen people, and lands whole or not at all.
 *
 * In steps, so the phone has a batch written down before it goes out
 * (src/money/payrollSolana.ts):
 *  - teamBuild makes and signs the transfer, and says which notes it spends, its
 *    blockhash and the message that was signed, which is how it is known again.
 *    Nothing is sent; the signed transfer stays in this page.
 *  - teamSend hands it to Gloam's relay, once, and waits for Solana.
 *  - teamLook says what became of one, from what teamBuild said of it alone, so
 *    it answers after the page or the app was closed too.
 *  - teamDrop forgets one that was never sent.
 */
import {
  SolanaRelayError,
  isSolanaAddress,
  solanaErrorMessage,
  // exported by scripts/vendor-chains.mjs
  solanaPaySteps,
  solanaPriorityFeeFor,
  solanaTxBlockhash,
  solanaTxStatus,
  syncSolanaAccount,
} from '@gloamtrade/sdk/solana';
import { walletSnapshotCipher } from '@heliuslabs/spr';
import { getUserRecordAddress } from '@heliuslabs/spr/addresses';
import { buildMultiTransferTransaction, savePersistedWallet } from '@heliuslabs/spr/wallet';

import { holds, whoSpent } from './solanaMine.mjs';

/** The most one transfer pays: sixteen outputs, one of them the change. */
export const TEAM_BATCH_MAX = 15;
/** The program that keeps the record of every private account (gloam.trade's lib/solanaRings/relayPolicy). */
const USER_REGISTRY_PROGRAM = 'regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ';
const FEWER = new Set(['INTERFACE_TRANSACTION_TOO_LARGE', 'WALLET_TOO_MANY_INPUTS', 'WALLET_INVALID_PAYMENT_COUNT']);
const HEX32 = /^[0-9a-f]{64}$/;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,90}$/;

const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (h) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const toBase64 = (b) => btoa(Array.from(b, (x) => String.fromCharCode(x)).join(''));
const fromBase64 = (s) => Uint8Array.from(atob(s), (x) => x.charCodeAt(0));

/** Whether a build failed only because it was too much for one transaction. */
export function tooBig(e) {
  let cur = e;
  for (let depth = 0; cur && typeof cur === 'object' && depth < 8; depth++) {
    for (const c of [cur.code, cur.causeCode, ...(Array.isArray(cur.causeCodes) ? cur.causeCodes : [])]) if (FEWER.has(c)) return true;
    cur = cur.cause;
  }
  return false;
}

/** `d`: the page's own open accounts and links (./entry.mjs). */
export function solanaTeam(d) {
  /** Built and not sent yet, by a name of their own. */
  const built = new Map();

  const sealed = (e) => (e.changed ? e.snapshot : null);

  /** Which of `owners` have a private account to be paid at, read together: one question per hundred. */
  async function canPay(req) {
    const e = d.accountOf(req.id);
    const owners = [...new Set((Array.isArray(req.owners) ? req.owners : []).map(String))];
    const ready = Object.fromEntries(owners.map((o) => [o, false]));
    const real = owners.filter((o) => isSolanaAddress(o));
    for (let i = 0; i < real.length; i += 100) {
      const some = real.slice(i, i + 100);
      const found = await e.account._.client.getMultipleAccounts(await Promise.all(some.map((o) => getUserRecordAddress(o))));
      some.forEach((o, j) => {
        const a = found[j];
        ready[o] = Boolean(a && a.owner === USER_REGISTRY_PROGRAM && a.data.length > 0);
      });
    }
    return { ready };
  }

  /** Where one of them is paid: their address, or a claim link's one-time account by its shielded address. */
  async function destination(e, asset, x, amount) {
    if (x.link === undefined) {
      const to = String(x.to ?? '');
      if (!isSolanaAddress(to) || to === e.account.address) throw new Error('One of these addresses can’t be paid. Nothing was sent.');
      return to;
    }
    const { r } = d.linkOf(x.link);
    if (r.kind !== 'open' || r.network !== e.account.network || r.asset !== asset.id || r.amount !== amount) throw new Error('A claim link in this payday doesn’t match it. Nothing was sent.');
    const keypair = await d.linkKeypair(r.secret, r.network);
    try {
      if (keypair.toSolanaSigner().address !== x.to) throw new Error('A claim link in this payday doesn’t match its account. Nothing was sent.');
      return keypair.shieldedAddress();
    } finally {
      keypair.destroy();
    }
  }

  async function teamBuild(req) {
    const e = d.accountOf(req.id);
    const asset = d.assetOf(e.account, req.asset);
    const people = Array.isArray(req.people) ? req.people : [];
    if (!people.length || people.length > TEAM_BATCH_MAX) throw new Error('A payday goes out up to 15 people at a time.');
    e.changed = false;
    const relay = await solanaPaySteps.relayer(e.account._.opts);
    const payments = [];
    for (const x of people) {
      const amount = d.amountOf(x.amount);
      payments.push({ recipient: await destination(e, asset, x, amount), amount });
    }
    await syncSolanaAccount(e.account);
    const unspent = e.account._.rings.utxos().filter((u) => !u.spent);
    let tx;
    try {
      tx = await buildMultiTransferTransaction({
        client: e.account._.client,
        wallet: e.account._.rings,
        keys: e.account._.keys,
        feePayer: relay.address,
        payments,
        ...(asset.mint ? { asset: asset.mint } : {}),
      });
    } catch (err) {
      if (tooBig(err)) return { state: 'too_big', snapshot: sealed(e) };
      throw err;
    }
    const paced = solanaPaySteps.withPriorityFee(tx, solanaPriorityFeeFor(relay.price, solanaPaySteps.computeUnitsOf(tx.messageBytes) ?? 200_000));
    const message = new Uint8Array(paced.messageBytes);
    const nullifiers = unspent.filter((u) => holds(message, u.nullifier)).map((u) => hex(u.nullifier));
    if (!nullifiers.length) {
      await solanaPaySteps.reloadWallet(e.account);
      throw new Error('This payment couldn’t be checked before sending, so it wasn’t sent.');
    }
    const [sigs] = await e.account._.keypair.toSolanaSigner().signTransactions([paced]);
    const wire = solanaPaySteps.encodeTx({ ...paced, signatures: { ...paced.signatures, ...sigs } });
    const blockhash = solanaTxBlockhash(wire);
    const batch = hex(crypto.getRandomValues(new Uint8Array(16)));
    for (const [k, b] of built) if (b.id === req.id) built.delete(k);
    built.set(batch, { id: req.id, wire, blockhash });
    return { state: 'built', batch, nullifiers, blockhash, message: toBase64(message), snapshot: sealed(e) };
  }

  /**
   * Hands a built one over, once. `refused`: the relay took nothing, so nobody in
   * it was paid. Any error is a lost answer: only teamLook says what became of it.
   */
  async function teamSend(req) {
    const e = d.accountOf(req.id);
    const b = built.get(req.batch);
    if (!b || b.id !== req.id) throw new Error('That payment is not in this page any more.');
    built.delete(req.batch);
    e.changed = false;
    let out;
    try {
      out = await solanaPaySteps.relaySend(e.account._.opts, b.wire, b.blockhash);
    } catch (err) {
      if (!(err instanceof SolanaRelayError) || err.maybeSent) throw err;
      await solanaPaySteps.reloadWallet(e.account);
      return { state: 'refused', status: err.status, message: solanaErrorMessage(err), snapshot: null };
    }
    const st = await solanaPaySteps.land(e.account, { signature: out.signature, blockhash: b.blockhash, signedTx: out.signedTx, timeoutMs: 90_000 });
    if (st.state === 'landed') await syncSolanaAccount(e.account, st.slot).catch(() => undefined);
    return { state: st.state, signature: out.signature, snapshot: sealed(e) };
  }

  async function teamDrop(req) {
    const e = d.accountOf(req.id);
    if (built.delete(req.batch)) await solanaPaySteps.reloadWallet(e.account);
    return { dropped: true };
  }

  /**
   * Frees the notes a payment set aside, once it can never land. The snapshot
   * every sync keeps has the reservation in it (two minutes), so reopening the
   * snapshot would bring it back and the next payment would read as short.
   */
  async function release(e, nullifiers) {
    const w = e.account._.rings;
    if (typeof w._activeReservations !== 'function' || typeof w._releaseReservation !== 'function') return solanaPaySteps.reloadWallet(e.account);
    const held = new Set(w.utxos().filter((u) => nullifiers.includes(hex(u.nullifier))).map((u) => hex(u.outputContext.hash)));
    for (const r of w._activeReservations(BigInt(Date.now()))) if (r.utxoHashes.some((h) => held.has(hex(h)))) w._releaseReservation(r.id);
    await savePersistedWallet({ wallet: w, store: e.account._.store, cipher: walletSnapshotCipher(e.account._.keypair) }).catch(() => undefined);
  }

  /**
   * What became of a payment handed over (or about to be): by its signature, else by what
   * spent its notes. Spent by another payment, or its blockhash over with them unspent, it can
   * never land (`dropped`). What can't be told is an error, and it stays open.
   */
  async function teamLook(req) {
    const e = d.accountOf(req.id);
    const nullifiers = (Array.isArray(req.nullifiers) ? req.nullifiers : []).map(String);
    const blockhash = String(req.blockhash ?? '');
    const signed = String(req.message ?? '');
    if (!nullifiers.length || !nullifiers.every((n) => HEX32.test(n)) || !BASE58.test(blockhash) || !BASE64.test(signed)) throw new Error('That is not a payment from this account.');
    e.changed = false;
    if (req.signature !== undefined) {
      const st = await solanaTxStatus({ signature: String(req.signature) }, e.account._.opts);
      if (st.state === 'failed') {
        await release(e, nullifiers);
        return { state: 'failed', snapshot: sealed(e) };
      }
      if (st.state === 'landed') {
        await syncSolanaAccount(e.account, st.slot);
        return { state: 'landed', signature: String(req.signature), snapshot: sealed(e) };
      }
    }
    const slow = () => new Error('Solana is slow to answer. Try again.');
    /** Null while every note of it is here and unspent, which needs nobody asked. `past`: the slot the answer has to reach. */
    const settled = async (past) => {
      const mine = new Map(e.account._.rings.utxos().map((u) => [hex(u.nullifier), u.spent]));
      if (nullifiers.every((n) => mine.get(n) === false)) return null;
      const all = nullifiers.map(fromHex);
      const page = await e.account._.client.getShieldedTransactionsByNullifiers({ nullifiers: all });
      const by = whoSpent(page.data, all, fromBase64(signed));
      if (by?.who === 'ours') return { state: 'landed', signature: by.signature, snapshot: sealed(e) };
      if (by) {
        await release(e, nullifiers);
        return { state: 'dropped', snapshot: sealed(e) };
      }
      // Notes this account doesn't list any more, and nothing spent them as far as the index has read.
      if (page.data.length || nullifiers.some((n) => mine.get(n) === true) || past === null || page.context.slot < past) throw slow();
      return null;
    };
    await syncSolanaAccount(e.account);
    const valid = await d.ask('isBlockhashValid', [blockhash, { commitment: 'confirmed' }]);
    if (typeof valid?.value !== 'boolean') throw slow();
    if (valid.value) return (await settled(0n)) ?? { state: 'pending', snapshot: sealed(e) };
    // Expired: from here on it can never land. Read up to now and look once more.
    const slot = await d.ask('getSlot', [{ commitment: 'confirmed' }]);
    if (!Number.isSafeInteger(slot)) throw slow();
    await syncSolanaAccount(e.account, BigInt(slot));
    const got = await settled(BigInt(slot));
    if (got) return got;
    await release(e, nullifiers);
    return { state: 'dropped', snapshot: sealed(e) };
  }

  /** Closing an account forgets what was built from it. */
  const forget = (id) => {
    for (const [k, b] of built) if (b.id === id) built.delete(k);
  };

  return { ops: { 'solana.canPay': canPay, 'solana.teamBuild': teamBuild, 'solana.teamSend': teamSend, 'solana.teamDrop': teamDrop, 'solana.teamLook': teamLook }, forget };
}
