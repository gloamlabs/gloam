import type { Address } from 'viem';
import { hex } from '../../lib/phoneProtocol';
import { planPrivateSend, isMultiSend, savePayment, resumeSavedPayment, type MultiSendPlan } from '../multiSend';
import { createPaymentRunStore, type PaymentRun } from '../paymentRuns';
import type { SpendEngine, RelayServer } from '../spend';
import { createNoteStore, type BlobStore } from '../vault/notes';
import type { KeyStore } from '../vault/keyStore';
import { randomBytes } from '../vault/random';
import { activity } from './activity';
import { chainId, pool, usdc, requestId, type Request } from './approval';
import type { Channel } from './channel';
import { checkVault, readMirror, paymentEvent, type VaultReader } from './mirror';

export type NativePorts = VaultReader & {
  engine: SpendEngine;
  relay: RelayServer;
  keys: KeyStore;
  blobs: BlobStore;
  confirm: (details: Readonly<Request>, transfer?: Record<string, unknown>) => Promise<boolean>;
};

// Use distinct encrypted journals even when two private wallets share
// an EVM owner. No default http transport, production store or relay.
export function nativePayments(c: Channel, ports: NativePorts) {
  c.check();
  if (c.role !== 'device' || !c.pair.native || !ports.relay) throw Error('Pair for native test payments first');
  const { owner, wallet, device } = c.pair;
  const name = (k: string) => 'gloam.device.testnet.' + c.id + '.' + k;
  const blobs: BlobStore = {
    get: (k) => ports.blobs.get(name(k)),
    set: (k, v) => ports.blobs.set(name(k), v),
    remove: (k) => ports.blobs.remove(name(k)),
  };
  const store = createNoteStore(owner, ports.keys, blobs);
  const journal = createPaymentRunStore(owner, ports.keys, blobs, 'device-testnet');
  const events = activity(c);
  let busy = false;
  async function exclusive<T>(op: () => Promise<T>) {
    if (busy) throw Error('A payment is in progress');
    busy = true;
    try {
      return await op();
    } finally {
      busy = false;
    }
  }
  function review(recipient: string, units: string): Readonly<Request> {
    const details = Object.freeze({
      owner,
      wallet,
      device,
      recipient,
      units,
      nonce: hex(randomBytes(32)),
      expires: Math.min(c.pair.expires, Date.now() + 300000),
    });
    requestId(details);
    return details;
  }
  async function approve(details: Readonly<Request>, transfer?: Record<string, unknown>) {
    c.check();
    requestId(details);
    if (!(await ports.confirm(details, transfer))) throw Error('Payment cancelled');
    c.check();
    requestId(details);
  }
  async function run(id: string, details: Readonly<Request>) {
    const [records] = await Promise.all([journal.list(), checkVault(c, ports)]);
    c.check();
    const record = records.find((r) => r.id === id);
    if (
      !record ||
      record.cancelled ||
      record.account !== owner ||
      record.recipientTag !== details.recipient ||
      record.totalWei !== details.units ||
      record.chainId !== chainId ||
      record.pool.toLowerCase() !== pool ||
      record.asset.toLowerCase() !== usdc
    )
      throw Error('Wrong saved payment');
    const relay: RelayServer = {
      post: async (body) => {
        await checkVault(c, ports);
        requestId(details);
        if (
          body.chainId !== chainId ||
          !((body.action === 'transfer' && String(body.pool).toLowerCase() === pool) || body.action === 'memo')
        )
          throw Error('Unexpected device relay');
        return ports.relay.post(body);
      },
    };
    const result = await c.withMirror((keys, backup) =>
      resumeSavedPayment(
        journal,
        id,
        { store, keys, backup, client: ports.client, relay, engine: ports.engine },
        () => {
          c.check();
          return owner;
        },
      ),
    );
    // The saved run is the outbox. Never reclassify a landed payment as
    // failed because the activity feed is unavailable.
    try {
      await events.sync([event(record, result.landed === result.count)]);
      return { ...result, syncPending: false };
    } catch {
      return { ...result, syncPending: true };
    }
  }
  function event(r: PaymentRun, confirmed: boolean) {
    return paymentEvent(r.id, r.createdAt, r.totalWei, confirmed ? 'confirmed' : 'pending');
  }
  async function localEvents() {
    c.check();
    const saved = await journal.list();
    c.check();
    return saved
      .filter((r) => !r.cancelled)
      .map((r) =>
        event(
          r,
          r.parts.every((p) => p.state === 'landed'),
        ),
      );
  }
  // A review is single-use and bound to its original amount, recipient,
  // wallet and expiry. A cancelled review cannot be reused by a later tap.
  function prepare(recipient: string, units: string) {
    c.check();
    const details = review(recipient, units);
    let decide!: (send: boolean) => void;
    const decision = new Promise<boolean>(resolve => { decide = resolve; });
    let approved = false;
    let used = false;
    // Memoize only deterministic derivation within this one review. A new
    // mirror, block, inclusion, spent and reorg check still follow approval.
    const openings = new Map<string, ReturnType<VaultReader['openNote']>>();
    const reader: VaultReader = {
      net: ports.net, client: ports.client,
      openNote: (secret, amount, asset) => {
        const key = JSON.stringify([secret, amount.toString(), asset]);
        let opened = openings.get(key);
        if (!opened) {
          opened = ports.openNote(secret, amount, asset);
          openings.set(key, opened);
        }
        return opened;
      },
    };
    const planned = (async () => {
      const { notes } = await readMirror(c, reader);
      const { net, client, engine } = ports;
      // readMirror already checked commitment and spent state at a pinned
      // block. Only that snapshot may supply inputs for this one plan.
      const available = new Set(notes.map(n => n.id));
      const prepared = await planPrivateSend({
        notes,
        net,
        token: net.stables[0],
        amountWei: BigInt(units),
        to: recipient,
        owner: owner as Address,
        client,
        // Keep the first proof local while the user reviews. Nothing reaches
        // dryRun, the biometric prompt, the journal, or the relay on preview.
        engine: {
          ...engine,
          proveSend: async (...args) => {
            c.check();
            const proof = await engine.proveSend(...args);
            if (!(await decision)) throw Error('Payment cancelled');
            c.check();
            requestId(details);
            return proof;
          },
        },
        spent: async (_, candidates) => new Set(candidates.filter(n => !available.has(n.id)).map(n => n.id)),
        confirmPrepared: async parts => {
          if (!parts.length || parts.some(p => p.payee.tag !== recipient || !available.has(p.spends.id)) ||
              parts.reduce((sum, p) => sum + p.amountWei, 0n) !== BigInt(units))
            throw Error('Review the payment again');
          await approve(details, parts[0].proof.relay);
          approved = true;
        },
      });
      if (!approved || !prepared.dryRun.ok || prepared.payee.tag !== recipient || prepared.amountWei !== BigInt(units))
        throw Error('Review the payment again');
      const plan: MultiSendPlan = isMultiSend(prepared)
        ? prepared
        : { ...prepared, runId: hex(randomBytes(16)), parts: [prepared] };
      c.check();
      requestId(details);
      return plan;
    })().then(plan => ({ plan }), (error: unknown) => ({ error }));

    function cancel() {
      if (used) return;
      used = true;
      decide(false);
    }

    const confirm = () => exclusive(async () => {
      if (used) throw Error('Review the payment again');
      used = true;
      try {
        c.check();
        requestId(details);
        if ((await pending()).length) throw Error('Finish the saved payment before starting another');
        decide(true);
      } catch (error) {
        decide(false);
        throw error;
      }
      const result = await planned;
      if ('error' in result) throw result.error;
      const { plan } = result;
      c.check();
      requestId(details);
      const current = await readMirror(c, reader);
      if (!plan.parts.every((p) => current.notes.some((n) => n.id === p.spends.id)))
        throw Error('Balance changed');
      const id = await c.withMirror((keys, backup) =>
        savePayment(plan, journal, { keys, backup, store, client: ports.client }),
      );
      return run(id, details);
    });
    return { confirm, cancel };
  }
  async function send(recipient: string, units: string) {
    if (busy) throw Error('A payment is in progress');
    if ((await pending()).length) throw Error('Finish the saved payment before starting another');
    return prepare(recipient, units).confirm();
  }
  async function resume(id: string) {
    return exclusive(async () => {
      const record = (await journal.list()).find((r) => r.id === id);
      if (!record?.recipientTag || record.cancelled) throw Error('Unknown payment');
      const details = review(record.recipientTag, record.totalWei);
      await approve(details);
      return run(id, details);
    });
  }
  async function pending() {
    c.check();
    const saved = await journal.list();
    c.check();
    return saved
      .filter((r) => !r.cancelled && r.parts.some((p) => p.state !== 'landed' || !p.finalized || p.memoPending))
      .map((r) => ({ id: r.id, recipient: r.recipientTag, units: r.totalWei }));
  }
  return { prepare, send, resume, pending, localEvents };
}
