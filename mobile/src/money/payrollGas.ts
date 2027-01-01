/**
 * What a payday's gas costs, and how it is paid (web lib/payrollGas; Duke, 1 January
 * 2027: companies pay the gas on their payroll).
 *
 * A payday from a vault pays its own gas first: one cash out from the private balance to
 * Gloam's treasury, in the coin the team is paid in, shown before the slide. It is public
 * like any cash out: its amount and the treasury's address, and nothing about who paid it.
 * The relay checks that it landed and sends the payments against what it paid, not against
 * the hourly limit everyone shares. Solana and Starknet have their own (./payrollChain).
 *
 * Each step is written down with the payday before the next one goes out, so an app that
 * closed picks up where it was: an amount set aside is used, a cash out that landed is
 * never made again, and one that may still land is waited for.
 */
import type { Address, Hex, PublicClient } from 'viem';

import { GLOAM_ORIGIN, type MoneyNetwork, type MoneyToken } from './config';
import { clientFor } from './deposit';
import {
  checkSpend,
  keepNote,
  markOf,
  maybeSent,
  pickNote,
  poolOf,
  postAndFind,
  postOrUndo,
  RelayError,
  relayServer,
  saveFirst,
  sentRecord,
  show,
  spendNoteOf,
  SpendRefused,
  tokensOn,
  waitLanded,
  type RelayServer,
  type SpendDeps,
  type SpendEngine,
} from './spend';
import { notConfirmed } from './landing';
import { timedFetch } from './timedFetch';
import { markNote } from './vault/notes';
import type { PhoneNote } from './vault/seal';

/** Where a payday's gas is cashed out to: Gloam's treasury, the same on every network (web lib/buybacks). */
export const PAYROLL_GAS_TO: Address = '0xB3900ac9350903218e4c7597bAb0f008F01B30B8';

/** How far the price may move up between what was shown and what is paid, in percent: both carry the same room. */
const ROOM_PCT = 20n;
/** Past this, a cash out nothing shows is sent again: from the same balance, so only one of the two can land. */
const LAND_WINDOW_MS = 10 * 60_000;

export type GasQuote = {
  /** Base units of the coin; null when this payday pays none. */
  amount: string | null;
  /** How many people the relay can pay there right now; null when it couldn't be read. */
  most: number | null;
};
/** The relay's receipt for gas that was paid: it goes with each of the payday's payments. */
export type GasPass = { tx: Hex; token: string };

/** A payday's gas, kept with it. */
export type RunGas = {
  /** Base units of the payday's coin. */
  amount: string;
  status: 'due' | 'paid';
  /** Setting the exact amount aside, until the vault shows which try landed: every try spends the same balance. */
  aside?: { input: string; nullifier: string; tries: { piece: string; commitment: string; change: string | null }[] };
  /** The balance it is cashed out from: exactly `amount`. */
  noteId?: string;
  commitment?: string;
  /** That balance's key. Spent once the cash out lands, when it only shows the relay who paid. */
  secret?: string;
  nullifier?: string;
  /** When the cash out was handed over. */
  sentAt?: number;
  txHash?: Hex;
  pass?: GasPass;
};

/** Whether what was shown still pays for it at the price now. */
export const gasStillFine = (shown: bigint, now: bigint) => now * 100n <= shown * (100n + ROOM_PCT);

// ---------------------------------------------------------------- gloam.trade

export type GasServer = {
  quote: (q: { chainId: number; asset: string; people: number }) => Promise<GasQuote>;
  claim: (q: { chainId: number; asset: string; amount: string; secret: string; tx?: Hex }) => Promise<GasPass>;
};

async function ask<T>(body: Record<string, unknown>): Promise<T> {
  const res = await timedFetch(`${GLOAM_ORIGIN}/api/relay/payroll-gas`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-gloam-client': 'phone' },
    body: JSON.stringify(body),
  }).catch(() => {
    throw new RelayError('Could not reach the relay. Check your connection.', 'network');
  });
  const json = (res.json ?? {}) as { ok?: boolean; error?: string; code?: string } & T;
  if (!res.ok || !json.ok) throw new RelayError(json.error ?? 'Couldn’t read the network cost right now.', json.code ?? 'error');
  return json;
}

export const gasServer: GasServer = {
  quote: async (q) => {
    const { amount, most } = await ask<GasQuote>({ action: 'quote', ...q });
    if (amount !== null && !(typeof amount === 'string' && /^[1-9]\d{0,77}$/.test(amount))) throw new RelayError('Couldn’t read the network cost right now.', 'error');
    return { amount, most: typeof most === 'number' ? most : null };
  },
  claim: async (q) => {
    const { tx, token } = await ask<GasPass>({ action: 'claim', ...q });
    if (typeof tx !== 'string' || typeof token !== 'string') throw new RelayError('Couldn’t read the network cost right now.', 'error');
    return { tx, token };
  },
};

/** The same relay, with the receipt on each private payment. */
export const withPass = (relay: RelayServer | undefined, pass: GasPass | undefined): RelayServer | undefined =>
  pass ? { post: (body) => (relay ?? relayServer).post(body.action === 'transfer' ? { ...body, gasPass: pass } : body) } : relay;

// ---------------------------------------------------------------- words

/** When the relay's own gas can't cover everyone: nobody is charged for a payday it can't finish. */
export const tooManyForRelay = (most: number, network: string) =>
  most > 0
    ? `Gloam can pay up to ${most === 1 ? '1 person' : `${most} people`} on ${network} right now. Take some out, or pay from another network.`
    : `Gloam is low on gas on ${network} right now. Try again later, or pay from another network.`;
export const COST_UNREAD = 'Couldn’t read the network cost just now. Try again in a minute.';
const CONFIRMING = 'The network cost was sent and the network hasn’t confirmed it yet. Carry on in a minute to check. It is never paid twice.';
const UNREAD = 'Couldn’t read the network just now. Carry on in a minute.';
const NOT_THROUGH = 'The network cost didn’t go through, so nobody was paid yet. Carry on to try again.';
const ASIDE_UNSURE = 'The network was slow while the network cost was set aside. Your money is safe in your balance. Carry on in a minute.';

// ---------------------------------------------------------------- paying it

const vaultAbi = [
  { type: 'function', name: 'spent', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'commitmentSeen', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'bool' }] },
] as const;
/** Answers after which asking for the receipt again gives the same one. */
const NO_PASS = new Set(['not_gas', 'not_yours', 'too_old', 'bad_request']);

export type GasRun = {
  owner: Address;
  net: MoneyNetwork;
  token: MoneyToken;
  gas: RunGas | undefined;
  /** Writes it down with the payday. */
  save: (gas: RunGas | undefined) => Promise<void>;
  /** How many are still to be paid. */
  people: number;
  /** What a private payment may be made from, read fresh. */
  notes: () => Promise<PhoneNote[]>;
  /** Why these don't cover everyone left and this cost, or null: nobody is charged for a payday that can't be paid. */
  short: (notes: PhoneNote[], cost: bigint) => string | null;
  spend: SpendDeps;
  engine: SpendEngine;
  server: GasServer;
  /** Throws once another account is open. */
  same: () => void;
  spent?: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>>;
  client?: PublicClient;
  now?: () => number;
  sleep: (ms: number) => Promise<void>;
};

type Piece = Pick<PhoneNote, 'id' | 'asset' | 'amountWei' | 'commitment' | 'secret'>;

/** Pays a payday's gas, and throws in words for the person when it can't yet. Only an amount that was shown is ever paid. */
export async function payRunGas(x: GasRun): Promise<void> {
  const { net, token, owner, engine, sleep } = x;
  const { store } = x.spend;
  const relay = x.spend.relay ?? relayServer;
  const client = x.client ?? x.spend.client ?? clientFor(net);
  const clock = x.now ?? Date.now;
  let gas = x.gas;
  const keep = async (next: RunGas | undefined) => {
    await x.save(next);
    gas = next;
  };
  /** One of this account's balances, from the phone or else from its backup. */
  const noteOf = async (id: string | undefined) => (id ? ((await store.list()).find((n) => n.id === id) ?? (await x.notes()).find((n) => n.id === id)) : undefined);
  const stop = (why: string): never => {
    throw new SpendRefused(why);
  };
  const read = async (functionName: 'spent' | 'commitmentSeen', of: string): Promise<boolean> => {
    try {
      return (await client.readContract({ address: net.pool, abi: vaultAbi, functionName, args: [of as Hex] })) as boolean;
    } catch {
      return stop(UNREAD);
    }
  };
  /** The relay's own words when it said no; ours when nothing says what happened. */
  const refused = (e: unknown) => (e instanceof RelayError || (e instanceof SpendRefused && !/reverted/.test(e.message)) ? e.message : NOT_THROUGH);

  /** The relay's receipt. Without it the payments still go, within the limit everyone shares, and the next try asks again. */
  async function claim() {
    const g = gas!;
    if (!g.pass && g.secret) {
      for (let i = 0; i < 3; i++) {
        try {
          const pass = await x.server.claim({ chainId: net.chainId, asset: token.address, amount: g.amount, secret: g.secret, ...(g.txHash ? { tx: g.txHash } : {}) });
          // Its balance is spent and counted: the key has no more use.
          await keep({ ...g, pass, txHash: pass.tx, secret: undefined });
          break;
        } catch (e) {
          if (e instanceof RelayError && NO_PASS.has(e.code)) break;
          if (i < 2) await sleep(1_500 * (i + 1));
        }
      }
    }
    // For the history: held once, whatever was cut short. Nothing waits on it.
    if (g.nullifier && g.sentAt) {
      const note = sentRecord('out', net, token, BigInt(g.amount), PAYROLL_GAS_TO, gas!.txHash ?? null, g.nullifier, g.sentAt);
      await store.add([{ ...note, sent: { ...note.sent!, cost: true } }]).catch(() => 0);
    }
  }
  async function paid() {
    const g = gas!;
    const note = await noteOf(g.noteId);
    if (note) await markNote(store, note, { status: 'recovered', sweepPending: false });
    await keep({ ...g, status: 'paid' });
    await claim();
  }

  /** Which try at setting it aside landed, by the vault's word. */
  async function settleAside() {
    const a = gas?.aside;
    if (!a) return;
    // In this order: one that lands between the two reads is found, never thrown away.
    const taken = await read('spent', a.nullifier);
    for (const t of a.tries) {
      if (!(await read('commitmentSeen', t.commitment))) continue;
      const input = await noteOf(a.input);
      if (input) await markNote(store, input, { status: 'recovered' });
      for (const id of [t.change, t.piece]) if (id) await store.update(id, { sweepPending: false });
      await keep({ ...gas!, aside: undefined, noteId: t.piece });
      return;
    }
    if (!taken) return;
    // Another payment took that balance, so none of these can land.
    for (const t of a.tries) for (const id of [t.piece, t.change]) if (id) await store.remove(id).catch(() => undefined);
    await keep({ ...gas!, aside: undefined });
  }

  /** Puts exactly `amount` into a balance of its own, from `note`. */
  async function setAside(note: PhoneNote, amount: bigint) {
    const proof = await engine.proveSend(poolOf(net), 'self', spendNoteOf(note), { amountPayWei: amount });
    x.same();
    const check = await checkSpend(client, net.pool, proof.relay.root);
    if (!check.ok) stop(check.detail ?? NOT_THROUGH);
    // Named by the moment, and never like one of an earlier try: they are found by name.
    const names = new Set((await store.list()).map((n) => n.id));
    let at = clock();
    while (names.has(`cut-${at}`) || names.has(`chg-${at}`)) at++;
    const piece = keepNote(proof.payment, net, `cut-${at}`, owner, at);
    const change = BigInt(proof.change.amountWei) > 0n ? keepNote(proof.change, net, `chg-${at}`, owner, at) : null;
    const added = await saveFirst(x.spend, [piece, ...(change ? [change] : [])].map((n) => ({ ...n, sweepPending: true })));
    const before = gas!.aside?.nullifier === proof.nullifier ? gas!.aside.tries : [];
    await keep({ ...gas!, aside: { input: note.id, nullifier: proof.nullifier, tries: [...before, { piece: piece.id, commitment: piece.commitment, change: change?.id ?? null }] } });
    x.same();
    try {
      const { hash } = await postOrUndo(relay, proof.relay, x.spend, added, { client, net });
      await waitLanded(client, hash, 'split', sleep);
    } catch (e) {
      await settleAside();
      if (gas!.noteId) return;
      if (e instanceof SpendRefused || (e instanceof RelayError && !maybeSent(e))) {
        // Nothing of this try is out, and it can't come back.
        for (const n of added) await store.remove(n.id).catch(() => undefined);
        await keep({ ...gas!, aside: before.length ? { ...gas!.aside!, tries: before } : undefined });
        stop(refused(e));
      }
      stop(ASIDE_UNSURE);
    }
    // A node that hasn't caught up: looked at again before it is called unsure.
    for (let i = 0; i < 4; i++) {
      await settleAside();
      if (gas!.noteId) return;
      await sleep(1_250);
    }
    stop(ASIDE_UNSURE);
  }

  if (gas?.status === 'paid') return claim();

  if (gas?.nullifier) {
    if (await read('spent', gas.nullifier)) return paid();
    const since = clock() - (gas.sentAt ?? 0);
    const receipt = gas.txHash ? await client.getTransactionReceipt({ hash: gas.txHash }).catch(() => null) : null;
    if (since < LAND_WINDOW_MS && receipt?.status !== 'reverted') stop(CONFIRMING);
  } else {
    await settleAside();
    const q = await x.server.quote({ chainId: net.chainId, asset: token.address, people: x.people }).catch(() => stop(COST_UNREAD));
    if (q.most !== null && x.people > q.most) stop(tooManyForRelay(q.most, net.name));
    if (q.amount === null) return keep(undefined);
    const now = BigInt(q.amount);
    const shown = gas ? BigInt(gas.amount) : null;
    if (shown === null || !gasStillFine(shown, now)) {
      // What was set aside at the old price is in the balance like any other money.
      await keep({ amount: now.toString(), status: 'due', ...(gas?.aside ? { aside: gas.aside } : {}) });
      stop(`The network cost is ${show(now, token)} now. Nothing was sent. Carry on to pay it and start.`);
    }
    // Less than was shown: only that is paid, unless the old amount is set aside already, or may be.
    if (now < shown! && !gas!.noteId && !gas!.aside) await keep({ ...gas!, amount: now.toString() });
  }

  const amount = BigInt(gas!.amount);
  const notes = await x.notes();
  x.same();
  let from: Piece | undefined = await noteOf(gas!.noteId);
  if (from && BigInt(from.amountWei) !== amount) from = undefined;
  if (!gas!.nullifier) {
    // Set aside, and then used for something else: it comes out of the balance again.
    if (from && (await read('spent', (from as PhoneNote).nullifier!))) from = undefined;
    if (!from && gas!.noteId) await keep({ ...gas!, noteId: undefined });
    const why = x.short(notes, amount);
    if (why) stop(why);
    if (!from) {
      const again = gas!.aside && notes.find((n) => n.id === gas!.aside!.input && BigInt(n.amountWei) >= amount);
      const note = again ?? (await pickNote(notes, net, token, amount, x.spent));
      // One a proof of funds was made with never leaves the vault itself: that would tie the two together.
      if (BigInt(note.amountWei) === amount && !note.fundsProofAt) from = note;
      else {
        await setAside(note, amount);
        from = await noteOf(gas!.noteId);
        // One from an older price landed instead: it is in the balance, and the amount that was shown is set aside next time.
        if (from && BigInt(from.amountWei) !== amount) stop(ASIDE_UNSURE);
      }
    }
  }
  // Sent before and never landed: that same balance again, from the payday's own record if nothing else has it.
  const g = gas!;
  if (!from && g.nullifier && g.noteId && g.commitment && g.secret) from = { id: g.noteId, asset: token.address, amountWei: g.amount, commitment: g.commitment, secret: g.secret };
  if (!from) return stop(UNREAD);

  // It is a leaf once the tree shows it: the cash out proves over its path.
  for (let i = 0; i < 8 && !(await engine.leafOf(poolOf(net), from.commitment)).found; i++) await sleep(2_000);
  const out = await engine.proveCashOut(poolOf(net), spendNoteOf(from), PAYROLL_GAS_TO, { tokens: tokensOn(net), payMemo: net.memo?.address ?? null });
  x.same();
  const check = await checkSpend(client, net.pool, out.relay.root);
  if (!check.ok) stop(check.detail ?? NOT_THROUGH);
  const before = gas!;
  await keep({ ...before, noteId: from.id, commitment: from.commitment, secret: from.secret, nullifier: out.relay.nullifier, sentAt: clock(), txHash: undefined, aside: undefined });
  x.same();
  let hash: Hex;
  try {
    ({ hash } = await postAndFind(relay, out.relay, { client, net, mark: markOf(out.relay), sleep }));
  } catch (e) {
    if (await read('spent', out.relay.nullifier)) return paid();
    if (maybeSent(e)) return stop(CONFIRMING);
    // Nothing went out: as it was, so the next try sends at once.
    await keep({ ...before, noteId: from.id });
    return stop(refused(e));
  }
  await keep({ ...gas!, txHash: hash });
  await waitLanded(client, hash, 'cash out', sleep).catch((e: unknown) => stop(notConfirmed(e) ? CONFIRMING : NOT_THROUGH));
  // The vault's own record decides, not the receipt alone.
  for (let i = 0; i < 4; i++) {
    if (await read('spent', out.relay.nullifier)) return paid();
    await sleep(1_250);
  }
  stop(CONFIRMING);
}
