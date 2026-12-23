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
  confirm: (details: Readonly<Request>) => Promise<boolean>;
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
  async function approve(details: Readonly<Request>) {
    c.check();
    requestId(details);
    if (!(await ports.confirm(details))) throw Error('Payment cancelled');
    c.check();
    requestId(details);
  }
  async function run(id: string, details: Readonly<Request>) {
    const record = (await journal.list()).find((r) => r.id === id);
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
    await checkVault(c, ports);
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
  async function send(recipient: string, units: string) {
    return exclusive(async () => {
      if ((await pending()).length) throw Error('Finish the saved payment before starting another');
      const details = review(recipient, units);
      const { notes } = await readMirror(c, ports);
      const { net, client, engine } = ports;
      // readMirror already checked commitment and spent state at a pinned
      // block. Only that snapshot may supply inputs for this one plan.
      const available = new Set(notes.map(n => n.id));
      let approved = false;
      const prepared = await planPrivateSend({
        notes,
        net,
        token: net.stables[0],
        amountWei: BigInt(units),
        to: recipient,
        owner: owner as Address,
        client,
        engine,
        spent: async (_, candidates) => new Set(candidates.filter(n => !available.has(n.id)).map(n => n.id)),
        confirmPrepared: async parts => {
          if (!parts.length || parts.some(p => p.payee.tag !== recipient || !available.has(p.spends.id)) ||
              parts.reduce((sum, p) => sum + p.amountWei, 0n) !== BigInt(units))
            throw Error('Review the payment again');
          await approve(details);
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
      const current = await readMirror(c, ports);
      if (!plan.parts.every((p) => current.notes.some((n) => n.id === p.spends.id)))
        throw Error('Balance changed');
      const id = await c.withMirror((keys, backup) =>
        savePayment(plan, journal, { keys, backup, store, client }),
      );
      return run(id, details);
    });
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
  return { send, resume, pending, localEvents };
}
