import { unlockTestNotes } from './browserWallet';
import type { BackupNote } from '../recovery';
import { recoverMessageAddress, type Hex } from 'viem';
import { hex } from '../../lib/phoneProtocol';
import { randomBytes } from '../vault/random';
import type { PrivateSendPlan } from '../multiSend';
import type { RelayServer } from '../spend';
import { approvalMessage, approvedRelay, forApproval, requestId, type Approval, type Request } from './approval';
import type { Channel } from './channel';

function ensure(c: Channel, r: Request, role: Channel['role']) {
  c.check();
  if (
    c.role !== role ||
    c.pair.device !== r.device ||
    c.pair.wallet !== r.wallet ||
    c.pair.owner !== r.owner ||
    c.pair.expires < r.expires
  )
    throw Error('Payment session changed');
  return requestId(r);
}

export async function requestPayment(c: Channel, recipient: string, units: string) {
  const { owner, wallet, device } = c.pair;
  const request = Object.freeze({
    owner,
    wallet,
    device,
    recipient,
    units,
    nonce: hex(randomBytes(32)),
    expires: Math.min(c.pair.expires, Date.now() + 300000),
  });
  const id = ensure(c, request, 'device');
  await c.send(id, request);
  return { id, request };
}

// Browser side. Build from the authenticated wallet's own notes. Leave the
// private inputs, backups and change records there, just as for web payments.
export async function reviewPayment(
  c: Channel,
  id: string,
  ops: {
    usePasskey: () => Promise<Uint8Array>;
    fetch: (id: string) => Promise<{ c: string } | null>;
    prepare: (r: Readonly<Request>, notes: BackupNote[]) => Promise<PrivateSendPlan>;
    preserve: (p: PrivateSendPlan) => Promise<void>;
    sign: (message: string) => Promise<Hex>;
  },
) {
  const r = await c.receive<Request>(id);
  if (!r || ensure(c, r, 'browser') !== id) throw Error('Request unavailable');
  const notes = await unlockTestNotes(c, ops.usePasskey, ops.fetch);
  if (!notes.length) throw Error('No eligible testnet notes');
  const plan = await ops.prepare(Object.freeze(r), notes);
  for (const part of 'parts' in plan ? plan.parts : [plan]) {
    if (!notes.some((n) => n.commitment === part.spends.commitment && n.nullifier === part.proof.relay.nullifier))
      throw Error('Payment input does not belong to this backup');
  }
  const { parts, message } = forApproval(r, plan);
  ensure(c, r, 'browser');
  const signature = await ops.sign(message);
  ensure(c, r, 'browser');
  if ((await recoverMessageAddress({ message, signature })).toLowerCase() !== r.owner)
    throw Error('Different authorizing wallet');
  ensure(c, r, 'browser');
  if (message !== approvalMessage(r, parts)) throw Error('Request changed');
  await ops.preserve(plan);
  ensure(c, r, 'browser');
  await c.send(id, { request: r, parts, signature } satisfies Approval);
}

export async function deviceRelay(
  c: Channel,
  r: Request,
  confirm: (r: Readonly<Request>) => Promise<boolean>,
  relay: RelayServer,
) {
  const id = ensure(c, r, 'device');
  const approval = await c.receive<Approval>(id);
  if (!approval) throw Error('Awaiting approval');
  return approvedRelay({
    expected: r,
    approval,
    current: () => {
      c.check();
      return c.pair;
    },
    reserve: c.reserve,
    confirm,
    relay,
  });
}
