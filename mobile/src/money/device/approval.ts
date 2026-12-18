// Testnet only. A paired View, a login or a matching EVM account is never a
// payment permit. Each approval names the device, exact outputs and sealed memos.
import { formatUnits, recoverMessageAddress, type Hex } from 'viem';
import { digest } from '../../lib/phoneProtocol';
import type { PrivateSendPlan } from '../multiSend';
import type { RelayBody } from '../prover/types';
import type { RelayServer } from '../spend';

export const chainId = 84532;
export const pool = '0xe5449fdd96072c44fca678bcc5cc3733ba4a8e7c';
export const usdc = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const lifetime = 5 * 60_000;
export type Request = {
  owner: string;
  wallet: string; // fingerprint of the complete Gloam receive address
  device: string;
  nonce: string;
  expires: number;
  recipient: string;
  units: string;
};
type Call = Extract<RelayBody, { action: 'transfer' }> & { pool: Hex };
export type Part = { call: Call; memo: Hex; units: string };
export type Approval = { request: Request; parts: Part[]; signature: Hex };
const field = /^0x[\da-f]{64}$/i;
const word = /^[\da-f]{64}$/;
const amount = /^[1-9]\d{0,36}$/;
const tag = /^gloamr(?:1\.[\w-]{122}|2\.[\w-]{1666}|3\.[\w-]{28})$/;
const bytes = /^0x(?:[a-f\d]{2})+$/i;
function check(value: unknown): asserts value {
  if (!value) throw Error('Invalid or expired Base Sepolia payment approval');
}

export function requestId(r: Request, now = Date.now()) {
  check(
    /^0x[\da-f]{40}$/.test(r.owner) &&
      [r.wallet, r.device, r.nonce].every((v) => typeof v === 'string' && word.test(v)),
  );
  check(
    typeof r.units === 'string' &&
      amount.test(r.units) &&
      typeof r.recipient === 'string' &&
      tag.test(r.recipient),
  );
  check(Number.isSafeInteger(r.expires) && r.expires > now && r.expires <= now + lifetime);
  return digest(
    JSON.stringify([
      'Gloam Wallet/testnet/send/v1',
      chainId,
      pool,
      usdc,
      r.owner,
      r.wallet,
      r.device,
      r.nonce,
      r.recipient,
      r.units,
      r.expires,
    ]),
  );
}

function cleanPart(p: Part): Part {
  const c = p.call;
  check(c.action === 'transfer' && c.chainId === chainId && c.pool.toLowerCase() === pool);
  check(
    typeof p.units === 'string' &&
      amount.test(p.units) &&
      Array.isArray(c.commitments) &&
      c.commitments.length === 2,
  );
  check([c.root, c.nullifier, ...c.commitments].every((w) => typeof w === 'string' && field.test(w)));
  check([c.proof, p.memo].every((b) => typeof b === 'string' && b.length <= 600_000 && bytes.test(b)));
  // Never forward extra fields, note openings, recovery material or arbitrary calldata.
  return {
    units: p.units,
    memo: p.memo,
    call: {
      action: 'transfer',
      chainId,
      pool,
      root: c.root,
      nullifier: c.nullifier,
      proof: c.proof,
      commitments: [c.commitments[0], c.commitments[1]],
    },
  };
}

export function approvalMessage(r: Request, parts: Part[]) {
  const id = requestId(r);
  check(Array.isArray(parts) && parts.length >= 1 && parts.length <= 5);
  const calls = parts.map(cleanPart);
  check(new Set(calls.map((p) => p.call.nullifier.toLowerCase())).size === calls.length);
  check(calls.reduce((sum, p) => sum + BigInt(p.units), 0n) === BigInt(r.units));
  return [
    'Gloam Wallet • Approve one private payment on Base Sepolia testnet',
    'Send ' + formatUnits(BigInt(r.units), 6) + ' test USDC',
    'From ' + r.owner,
    'To ' + r.recipient,
    'Device ' + r.device,
    'Wallet ' + r.wallet,
    'Vault ' + pool,
    'Continue before ' + new Date(r.expires).toISOString(),
    'Request ' + id,
    'Transfers and sealed memos ' + digest(JSON.stringify(calls)),
    'No other payments or backup access.',
  ].join('\n');
}

// Called on the approving client ONLY for a locally prepared, persisted plan.
// Never accept a plan or arbitrary relay body supplied by the requesting phone.
export function forApproval(r: Request, plan: PrivateSendPlan) {
  requestId(r);
  const parts = ('parts' in plan ? plan.parts : [plan]).map((p) => {
    const call = p.proof.relay;
    check(p.owner.toLowerCase() === r.owner && p.net.chainId === chainId && p.net.pool.toLowerCase() === pool);
    check(p.dryRun.ok && !p.link && p.payee.tag === r.recipient && p.token.address.toLowerCase() === usdc);
    check(
      call.action === 'transfer' &&
        call.pool &&
        p.proof.memo &&
        p.proof.payment.amountWei === String(p.amountWei),
    );
    check(
      call.commitments[0] === p.proof.payment.commitment && call.commitments[1] === p.proof.change.commitment,
    );
    return cleanPart({ units: String(p.amountWei), call: { ...call, pool: call.pool }, memo: p.proof.memo });
  });
  return { parts, message: approvalMessage(r, parts) };
}

export type Session = { owner: string; wallet: string; device: string };
export type Action = 'transfer' | 'memo';
export async function approvedRelay(opts: {
  expected: Request;
  approval: Approval;
  current: () => Session | null;
  confirm: (review: Readonly<Request>) => Promise<boolean>;
  // Must atomically reserve this exact step before submission. No automatic
  // replay after an ambiguous reply. Reconcile with the vault and memo board.
  reserve: (id: string, part: number, action: Action) => Promise<boolean>;
  relay: RelayServer;
}): Promise<RelayServer> {
  const r = Object.freeze({ ...opts.expected });
  const id = requestId(r);
  const active = () => {
    const session = opts.current();
    check(session && session.owner === r.owner && session.wallet === r.wallet && session.device === r.device);
    check(requestId(r) === id);
  };
  active();
  check(id === requestId(opts.approval.request));
  const parts = opts.approval.parts.map(cleanPart);
  const signer = await recoverMessageAddress({
    message: approvalMessage(r, parts),
    signature: opts.approval.signature,
  });
  check(signer.toLowerCase() === r.owner);
  active();
  check(await opts.confirm(r));
  active();
  return {
    post: async (body) => {
      active();
      check(body.chainId === chainId && (body.action === 'transfer' || body.action === 'memo'));
      const action = body.action;
      const i = parts.findIndex(({ call, memo }) =>
        action === 'transfer'
          ? call.nullifier === body.nullifier
          : body.paymentCommitment === call.commitments[0] && body.memo === memo,
      );
      check(i >= 0);
      const part = parts[i];
      if (action === 'transfer') {
        const proposed = cleanPart({ ...part, call: body as Call });
        check(JSON.stringify(proposed) === JSON.stringify(part));
      }
      const ticket = body.ticket;
      check(!ticket || typeof ticket === 'string');
      check(await opts.reserve(id, i, action));
      active();
      return opts.relay.post(
        action === 'transfer'
          ? { ...part.call, commitments: [...part.call.commitments] }
          : {
              action,
              chainId,
              paymentCommitment: part.call.commitments[0],
              memo: part.memo,
              ...(ticket ? { ticket } : {}),
            },
      );
    },
  };
}
