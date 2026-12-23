/**
 * Moving money from a network's old vault into its new one, the way gloam.trade
 * does it (lib/vaultMove moveOne and moveAll, lib/vaultMoveApp): one whole note
 * per move, in one call to the move router (GloamVaultMigrate.migrate) that the
 * Gloam relay sends, so the wallet never shows next to it.
 *
 *  - The old note's unshield (Groth16) pays an escrow the router derives from the
 *    whole move, and in the same transaction the router deposits what arrived
 *    into the new vault under a fresh note (post-quantum shield proof). Both
 *    proofs are made on the phone (the money engine, proveMove).
 *  - The old vault keeps its cash-out fee on the way out, read live.
 *  - The fresh note is saved (sealed on the phone, then in the backup) before the
 *    relay gets anything, and counts once the new vault shows it.
 *  - A move that may have gone out is settled from the chain on the next try, and
 *    one whose unshield landed alone is finished into the same fresh note
 *    (proveMoveFinish). An empty note, or one already spent, is retired.
 *
 * Sending only with MONEY_SEND_LIVE on, like every spend: off, each move is
 * proved on the phone and stops there ('checked'), with nothing saved or sent.
 */
import { formatUnits, type Address, type Hex, type PublicClient } from 'viem';

import { MONEY_SEND_LIVE } from '@/data/flags';

import { spendable } from './balance';
import { oldVaultNetwork, type MoneyNetwork } from './config';
import { clientFor, vaultAbi } from './deposit';
import { receiptOf } from './landing';
import type { EngineAnswer, MoveRelayBody, PoolRef, SpendNote } from './prover/types';
import { RelayError, keepNote, maybeSent, mustSend, poolOf, postAndFind, relayServer, saveFirst, spendNoteOf, type RelayServer, type SpendDeps } from './spend';
import type { PhoneNote } from './vault/seal';

/** Ids of the fresh notes moves make (web MOVED_NOTE_PREFIX). */
export const MOVED_NOTE_PREFIX = 'pqm-';

export type MoveStatus = 'waiting' | 'proving' | 'sending' | 'landing' | 'done' | 'checked' | 'retired' | 'held' | 'failed';

export type MoveItem = {
  id: string;
  chainId: number;
  asset: string;
  amountWei: string;
  /** What lands in the new vault: the note less the old vault's fee. */
  movesWei: string;
  status: MoveStatus;
  reason?: string;
  hash?: Hex;
};

/** The engine calls a move needs (src/money/engine.ts). */
export type MoveEngine = {
  proveMove: (oldPool: PoolRef, note: SpendNote, router: string) => Promise<EngineAnswer['proveMove']>;
  proveMoveFinish: (m: { chainId: number; router: string; nullifier: string; asset: string; amountIn: string; fresh: { secret: string; commitment: string; amountWei: string } }) => Promise<EngineAnswer['proveMoveFinish']>;
};

export type MoveDeps = Omit<SpendDeps, 'engine'> & { engine: MoveEngine; owner: Address; now?: () => number };

const same = (a: string | null | undefined, b: string | null | undefined) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

/** What lands when `amount` leaves the old vault at `bps` (SDK moveAmount). */
export function moveAmount(amount: bigint, bps: number): bigint {
  if (!Number.isInteger(bps) || bps <= 0) return amount;
  return amount - (amount * BigInt(bps)) / 10_000n;
}

/**
 * The notes this phone can move out of `net`'s old vault: its own (with the
 * secret), not waiting on anything (a deposit or move still landing, a payment
 * not funded yet, a swap refund on its way).
 */
export function oldVaultNotes(notes: readonly PhoneNote[], net: MoneyNetwork): PhoneNote[] {
  const old = net.legacy;
  if (!old || net.vault !== 'new') return [];
  return notes.filter((n) => n.chainId === net.chainId && same(n.pool, old.pool) && spendable(n) && !n.sweepPending && !n.refundHeld && !n.id.startsWith('out-'));
}

/** A fresh note of an earlier try at moving `note`, saved and not settled yet. */
function pendingFreshFor(notes: readonly PhoneNote[], net: MoneyNetwork, note: PhoneNote): PhoneNote[] {
  return notes.filter((n) => n.sweepPending && n.status !== 'recovered' && n.sweptFrom?.id === note.id && same(n.pool, net.pool));
}

const RETIRED_EMPTY = 'Holds nothing, so there is nothing to move.';
const CHECKED = 'Proved on this phone. Sending is off in this build, so nothing moved.';
const RETIRED_SPENT = 'Already moved or spent.';

const ROUTER_ABI = [
  {
    type: 'function',
    name: 'escrowFor',
    stateMutability: 'view',
    inputs: [
      { name: 'nullifier', type: 'bytes32' },
      { name: 'asset', type: 'address' },
      { name: 'amountIn', type: 'uint256' },
      { name: 'commitment', type: 'bytes32' },
      { name: 'amountOut', type: 'uint256' },
    ],
    outputs: [{ type: 'address' }],
  },
] as const;
const SPENT_ABI = [{ type: 'function', name: 'isSpent', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'bool' }] }] as const;
const FEE_ABI = [
  { type: 'function', name: 'withdrawFeeBps', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint16' }] },
  { type: 'function', name: 'feeRecipient', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
] as const;
const BALANCE_ABI = [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }] as const;
const NATIVE = '0x0000000000000000000000000000000000000000';

/** The old vault's cash-out fee as a move pays it (web readOldVaultFeeBps): 0 with no fee recipient. */
export async function readOldVaultFeeBps(client: PublicClient, oldPool: Address): Promise<number> {
  let bps: number;
  try {
    bps = Number(await client.readContract({ address: oldPool, abi: FEE_ABI, functionName: 'withdrawFeeBps' }));
  } catch {
    return 0;
  }
  const to = await client.readContract({ address: oldPool, abi: FEE_ABI, functionName: 'feeRecipient' });
  return same(to, NATIVE) ? 0 : bps;
}

/** Why the new vault would not take `amount` of `asset` now (its deposit limits), or null. */
async function newVaultLimit(client: PublicClient, net: MoneyNetwork, asset: Address, amount: bigint): Promise<string | null> {
  const [on, limit, deposited] = await Promise.all([
    client.readContract({ address: net.pool, abi: vaultAbi, functionName: 'depositLimitsOn' }).catch(() => null),
    client.readContract({ address: net.pool, abi: vaultAbi, functionName: 'depositLimit', args: [asset] }).catch(() => null),
    client.readContract({ address: net.pool, abi: vaultAbi, functionName: 'deposited', args: [asset] }).catch(() => null),
  ]);
  // unread: the relay's dry run still refuses a move over the limit
  if (on !== true || !limit) return null;
  const [per, total] = limit as readonly [bigint, bigint];
  const max = (1n << 128n) - 1n;
  const sym = [...net.stables, ...net.priced].find((t) => same(t.address, asset));
  const show = (v: bigint) => (sym ? `${Number(formatUnits(v, sym.decimals)).toLocaleString('en-US', { maximumFractionDigits: 2 })} ${sym.symbol}` : v.toString());
  if (total === 0n) return `The new vault doesn't take ${sym?.symbol ?? 'this coin'} right now. You can still cash it out from the old vault.`;
  if (per !== max && amount > per) return `One move into the new vault can be up to ${show(per)}. Cash out the rest from the old vault, or wait for the limit to rise.`;
  if (total !== max && deposited !== null) {
    const room = total > (deposited as bigint) ? total - (deposited as bigint) : 0n;
    if (amount > room) return 'The new vault is at its deposit limit for this coin. Try again later.';
  }
  return null;
}

async function readSpent(client: PublicClient, pool: Address, nullifier: Hex): Promise<boolean> {
  return Boolean(await client.readContract({ address: pool, abi: SPENT_ABI, functionName: 'isSpent', args: [nullifier] }));
}

async function newSeen(client: PublicClient, pool: Address, commitment: string): Promise<boolean> {
  return Boolean(await client.readContract({ address: pool, abi: vaultAbi, functionName: 'commitmentSeen', args: [commitment as Hex] }));
}

/** Whether the money of a move whose unshield landed alone waits at its escrow, unopened. Null when it can't be read. */
async function escrowHolds(client: PublicClient, router: Address, k: { nullifier: Hex; asset: Address; amountIn: bigint; commitment: Hex; amountOut: bigint }): Promise<boolean | null> {
  try {
    const escrow = await client.readContract({ address: router, abi: ROUTER_ABI, functionName: 'escrowFor', args: [k.nullifier, k.asset, k.amountIn, k.commitment, k.amountOut] });
    // opened already: its code is one byte that refuses every call
    const code = await client.getCode({ address: escrow });
    if (code && code !== '0x') return false;
    const held = same(k.asset, NATIVE) ? await client.getBalance({ address: escrow }) : await client.readContract({ address: k.asset, abi: BALANCE_ABI, functionName: 'balanceOf', args: [escrow] });
    return held > 0n && held >= k.amountOut;
  } catch {
    return null;
  }
}

/** Posts a move to the relay, and looks for it in the old vault when the answer is lost; when the relay refuses outright nothing went out, so the fresh note this try saved goes again. */
async function postMove(relay: RelayServer, body: MoveRelayBody, deps: MoveDeps, saved: PhoneNote[], client: PublicClient, old: MoneyNetwork): Promise<Hex> {
  try {
    return (await postAndFind(relay, body as unknown as Record<string, unknown>, { client, net: old, mark: { nullifier: body.nullifier }, sleep: deps.sleep })).hash;
  } catch (e) {
    if (!maybeSent(e)) for (const n of saved) await deps.store.remove(n.id).catch(() => undefined);
    throw e;
  }
}

type Landing = 'success' | 'reverted' | null;
async function landed(client: PublicClient, hash: Hex): Promise<Landing> {
  try {
    const r = await receiptOf(client, hash);
    return r.status === 'success' ? 'success' : 'reverted';
  } catch {
    return null;
  }
}

/** Counts a fresh note that landed, and retires the old note and any other try for it. */
async function settleLanded(deps: MoveDeps, net: MoneyNetwork, note: PhoneNote, fresh: PhoneNote, hash?: string) {
  await deps.store.update(fresh.id, { status: 'open', sweepPending: false, ...(hash ? { txHash: hash } : {}) });
  await deps.store.update(note.id, { status: 'recovered' });
  for (const other of pendingFreshFor(await deps.store.list(), net, note)) {
    if (other.id !== fresh.id) await deps.store.update(other.id, { status: 'recovered', sweepPending: false });
  }
}

/**
 * Moves one note out of `net`'s old vault (`net` is the network's new-vault
 * view). Never throws: the item says how it ended.
 */
export async function moveOne(net: MoneyNetwork, note: PhoneNote, feeBps: number, deps: MoveDeps, onStatus: (s: MoveStatus) => void = () => {}): Promise<MoveItem> {
  const amount = BigInt(note.amountWei);
  const out = amount > 0n ? moveAmount(amount, feeBps) : 0n;
  const item: MoveItem = { id: note.id, chainId: net.chainId, asset: note.asset, amountWei: note.amountWei, movesWei: out.toString(), status: 'waiting' };
  const end = (status: MoveStatus, extra: Partial<MoveItem> = {}): MoveItem => {
    Object.assign(item, { status, ...extra });
    onStatus(status);
    return item;
  };
  const old = oldVaultNetwork(net);
  const router = net.moveRouter;
  if (!old || !router || net.vault !== 'new' || net.proofSystem !== 'pq') return end('failed', { reason: 'Moving is not open on this network yet.' });
  const client = deps.client ?? clientFor(net);
  const relay = deps.relay ?? relayServer;
  const now = deps.now ?? Date.now;

  try {
    // Dust: a note of 0 (a send's empty change) holds nothing.
    if (amount <= 0n || out <= 0n) {
      await deps.store.update(note.id, { status: 'recovered' });
      return end('retired', { reason: RETIRED_EMPTY });
    }

    // An earlier try may have landed, or still be on its way.
    for (const fresh of pendingFreshFor(await deps.store.list(), net, note)) {
      if (await newSeen(client, net.pool, fresh.commitment)) {
        await settleLanded(deps, net, note, fresh, fresh.txHash);
        return end('done', { hash: fresh.txHash as Hex | undefined, movesWei: fresh.amountWei });
      }
      if (fresh.txHash) {
        onStatus('landing');
        const r = await landed(client, fresh.txHash as Hex);
        if (r === 'success' && (await newSeen(client, net.pool, fresh.commitment))) {
          await settleLanded(deps, net, note, fresh, fresh.txHash);
          return end('done', { hash: fresh.txHash as Hex, movesWei: fresh.amountWei });
        }
        if (r === 'reverted') await deps.store.update(fresh.id, { status: 'recovered', sweepPending: false });
      }
    }

    const nullifier = note.nullifier && note.nullifier !== '0x' ? (note.nullifier as Hex) : null;
    if (nullifier && (await readSpent(client, old.pool, nullifier))) {
      // Spent by this move's own unshield, sent alone: the money waits at that move's escrow for the same new note.
      for (const fresh of pendingFreshFor(await deps.store.list(), net, note)) {
        const key = { nullifier, asset: note.asset as Address, amountIn: amount, commitment: fresh.commitment as Hex, amountOut: BigInt(fresh.amountWei) };
        if ((await escrowHolds(client, router, key)) !== true) continue;
        onStatus('proving');
        const fin = await deps.engine.proveMoveFinish({
          chainId: net.chainId,
          router,
          nullifier,
          asset: note.asset,
          amountIn: amount.toString(),
          fresh: { secret: fresh.secret, commitment: fresh.commitment, amountWei: fresh.amountWei },
        });
        if (!MONEY_SEND_LIVE) return end('checked', { reason: CHECKED });
        mustSend();
        onStatus('sending');
        const hash = await postMove(relay, fin.relay, deps, [], client, old);
        await deps.store.update(fresh.id, { txHash: hash });
        onStatus('landing');
        const r = await landed(client, hash);
        if (r === 'success' && (await newSeen(client, net.pool, fresh.commitment))) {
          await settleLanded(deps, net, note, fresh, hash);
          return end('done', { hash, movesWei: fresh.amountWei });
        }
        return end('failed', { hash, reason: r === 'reverted' ? 'The move did not go through. Try again.' : 'Still landing. Check again in a minute.' });
      }
      await deps.store.update(note.id, { status: 'recovered' });
      return end('retired', { reason: RETIRED_SPENT });
    }

    const limit = await newVaultLimit(client, net, note.asset as Address, out);
    if (limit) return end('held', { reason: limit });

    onStatus('proving');
    let move: EngineAnswer['proveMove'];
    try {
      move = await deps.engine.proveMove(poolOf(old), spendNoteOf(note), router);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/not in the vault yet/.test(msg)) return end('held', { reason: 'Not in the vault yet. Wait for it to confirm, then try again.' });
      throw e;
    }
    if (nullifier === null && (await readSpent(client, old.pool, move.nullifier))) {
      await deps.store.update(note.id, { status: 'recovered' });
      return end('retired', { reason: RETIRED_SPENT });
    }

    if (!MONEY_SEND_LIVE) return end('checked', { reason: CHECKED, movesWei: move.fresh.amountWei });
    mustSend();
    // Saved before anything is sent: if the app closes, this is the only copy of the new note.
    const at = now();
    const fresh = keepNote(move.fresh, net, `${MOVED_NOTE_PREFIX}${at}-${note.id.slice(-8)}`, deps.owner, at, {
      sweptFrom: { id: note.id, nullifier: move.nullifier },
      sweepPending: true,
      ...(note.note ? { note: note.note } : {}),
    });
    const added = await saveFirst({ store: deps.store, keys: deps.keys, ...(deps.backup ? { backup: deps.backup } : {}) }, [fresh]);

    onStatus('sending');
    let hash: Hex;
    try {
      hash = await postMove(relay, move.relay, deps, added, client, old);
    } catch (e) {
      return end('failed', { reason: e instanceof Error && e.message ? e.message : 'Could not send this move. Try again.' });
    }
    await deps.store.update(fresh.id, { txHash: hash });

    onStatus('landing');
    const r = await landed(client, hash);
    if (r === 'success') {
      await settleLanded(deps, net, note, fresh, hash);
      return end('done', { hash, movesWei: fresh.amountWei });
    }
    if (r === 'reverted') {
      await deps.store.update(fresh.id, { status: 'recovered', sweepPending: false });
      return end('failed', { hash, reason: 'The move did not go through. Nothing moved. Try again.' });
    }
    return end('failed', { hash, reason: 'Still landing. Check again in a minute.' });
  } catch (e) {
    if (e instanceof RelayError && e.code === 'off') return end('failed', { reason: e.message });
    return end('failed', { reason: e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.' });
  }
}

/** What a network's old vault holds that can move, and what arrives, by coin. */
export type MoveGroup = { net: MoneyNetwork; notes: PhoneNote[]; feeBps: number | null; totals: { asset: string; amountWei: bigint; movesWei: bigint }[] };

/** Every network with money this phone can move out of its old vault, with the old vault's fee read live. */
export async function movableGroups(notes: readonly PhoneNote[], nets: readonly MoneyNetwork[], clientOf: (net: MoneyNetwork) => PublicClient = clientFor): Promise<MoveGroup[]> {
  const groups = nets.map((net) => ({ net, notes: oldVaultNotes(notes, net) })).filter((g) => g.notes.length > 0 && g.net.moveRouter);
  return Promise.all(
    groups.map(async ({ net, notes: list }) => {
      const old = oldVaultNetwork(net)!;
      const feeBps = await readOldVaultFeeBps(clientOf(net), old.pool).catch(() => null);
      const byAsset = new Map<string, { asset: string; amountWei: bigint; movesWei: bigint }>();
      for (const n of list) {
        const k = n.asset.toLowerCase();
        const t = byAsset.get(k) ?? { asset: n.asset, amountWei: 0n, movesWei: 0n };
        t.amountWei += BigInt(n.amountWei);
        t.movesWei += moveAmount(BigInt(n.amountWei), feeBps ?? 0);
        byAsset.set(k, t);
      }
      return { net, notes: list, feeBps, totals: [...byAsset.values()] };
    }),
  );
}

/**
 * Moves every note of every group, one after another (each takes a few seconds to
 * prove), reporting each item as it changes. Run it again to retry what failed.
 */
export async function moveAll(groups: readonly MoveGroup[], deps: MoveDeps, onItem: (item: MoveItem, index: number) => void = () => {}): Promise<MoveItem[]> {
  const items: MoveItem[] = [];
  let i = 0;
  for (const g of groups) {
    let bps = g.feeBps;
    if (bps === null) {
      const old = oldVaultNetwork(g.net)!;
      bps = await readOldVaultFeeBps(deps.client ?? clientFor(g.net), old.pool).catch(() => null);
    }
    for (const n of g.notes) {
      const index = i++;
      if (bps === null) {
        const failed: MoveItem = { id: n.id, chainId: g.net.chainId, asset: n.asset, amountWei: n.amountWei, movesWei: '0', status: 'failed', reason: 'Could not read the old vault. Try again.' };
        onItem(failed, index);
        items.push(failed);
        continue;
      }
      const live: MoveItem = { id: n.id, chainId: g.net.chainId, asset: n.asset, amountWei: n.amountWei, movesWei: moveAmount(BigInt(n.amountWei), bps).toString(), status: 'waiting' };
      onItem({ ...live }, index);
      const done = await moveOne(g.net, n, bps, { ...deps, ...(deps.client ? {} : { client: clientFor(g.net) }) }, (status) => onItem({ ...live, status }, index));
      onItem({ ...done }, index);
      items.push(done);
    }
  }
  return items;
}
