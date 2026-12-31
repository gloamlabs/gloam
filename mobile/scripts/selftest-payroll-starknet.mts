/**
 * A payday from Starknet against a made-up chain, index, relay and storage: no network,
 * no real money. The app's half (src/money/payrollChain, payrollStarknet) and the
 * engine's (scripts/chains/starknetTeam.mjs) run together here as they do on the phone,
 * with StarkWare's library stood in for. What it is here to show is one thing, tried
 * every way it could break: everyone is paid what they are owed, once, and no link with
 * money in it is ever lost.
 *
 * The made-up chain keeps the two things that make Starknet hard: a note's name comes
 * from its place, so another payment can leave change of the same name, and the index
 * that finds notes runs behind the chain.
 *
 * Run: EXPO_PUBLIC_MONEY_LIVE=1 EXPO_PUBLIC_MONEY_SEND_LIVE=1 npx tsx scripts/selftest-payroll-starknet.mts
 */
import './stub-images.mts';

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as sdk from '@gloamtrade/sdk/starknet';
import { build } from 'esbuild';

import type { ChainMoveRecord } from '../src/money/chains/moves';
import type { StarknetTeamBuilt, StarknetTeamLooked, StarknetTeamSent } from '../src/money/chains/types';
import type { Payroll, PayrollPerson } from '../src/money/payrollBook';
import type { Reach, StarknetPayrollDeps } from '../src/money/payrollStarknet';
import type { KeyStore } from '../src/money/vault/keyStore';
import type { BlobStore } from '../src/money/vault/notes';

globalThis.fetch = async () => {
  throw new Error('A selftest tried to use the network');
};
const { STARKNET_ID } = await import('../src/money/chains/assets');
const { isMoveRecord, linkPaid, linkUnsent, moveIdOf, recordMove, recordPayee, withMove } = await import('../src/money/chains/moves');
const { payeeKey, payToProblem, placeAt, placeOf } = await import('../src/money/payroll');
const { createPayrollBook, finished, slim } = await import('../src/money/payrollBook');
const { matchTeam, readPayrollText } = await import('../src/money/payrollFile');
const { draftChainPayroll, landedMoves, linkKept, misfit } = await import('../src/money/payrollChain');
const { checkStarknetPeople, leaveOutStarknet, NO_APPROVAL_STARKNET, PROOF_LINKS, PROOF_PEOPLE, runStarknetPayroll, starknetFees } = await import('../src/money/payrollStarknet');

const here = path.dirname(fileURLToPath(import.meta.url));
const g = globalThis as Record<string, unknown>;
const STOOD_IN = ['closeStarknetAccount', 'openStarknetAccount', 'registerStarknetAccount', 'starknetSteps', 'starknetTxStatus'];
const bundle = await build({
  entryPoints: [path.join(here, 'chains/starknetTeam.mjs')],
  bundle: true,
  write: false,
  format: 'esm',
  plugins: [
    {
      name: 'stand-ins',
      setup(b) {
        b.onResolve({ filter: /^@/ }, (a) => ({ path: a.path, namespace: 'stand' }));
        b.onLoad({ filter: /.*/, namespace: 'stand' }, () => ({ contents: [...Object.keys(sdk).filter((n) => !STOOD_IN.includes(n)).map((n) => `export const ${n} = globalThis.__sdk.${n};`), ...STOOD_IN.map((n) => `export const ${n} = new Proxy(function () {}, { apply: (_, __, a) => globalThis.__there.${n}(...a), get: (_, k) => globalThis.__there.${n}[k] });`)].join('\n') }));
      },
    },
  ],
});
g.__sdk = sdk;
const { fits, paysThese, readNotes, starknetTeam } = (await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`)) as typeof import('./chains/starknetTeam.mjs');

const OWNER = '0x0000000000000000000000000000000000000001';
const usd = (n: number) => BigInt(Math.round(n * 1e6));
const FEE = usd(0.25);
/** A Starknet address of its own for a number. */
const addr = (n: number) => `0x4${n.toString(16).padStart(62, '7')}`;
const ME = addr(0xfffff);
const ID = 'starknet:me';
const TOKEN = sdk.STARKNET_ASSETS.mainnet[0]!;
const WINDOW = 450;
const BLOCK_MS = 1_700;

let count = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  count++;
  console.log(`ok ${name}`);
}

type Note = { id: string; amount: bigint; born: number; spent: number | null };
type Pay = { recipient: string; amount: bigint };
type Tx = { hash: string; ins: Note[]; pays: Pay[]; fee: bigint; change: { id: string; amount: bigint } | null; provedAt: number; block: number | null; failed: boolean };
/** What the relay and the chain do with the next send. */
type Fate = 'land' | 'lost-landed' | 'lost' | 'late' | 'late-lost' | 'never' | 'failed' | 'busy' | 'limit' | 'refuse' | 'today';
class Gone extends Error {}

/** One phone, one account, one chain. `kill` stops everything at the nth thing the app does, as if the phone died there. */
function world(start: bigint[]) {
  const data = new Map<string, string>();
  const T0 = 1_800_000_000_000;
  let clock = T0;
  let steps = 0;
  let killAt = 0;
  let dead = false;
  const alive = () => {
    if (dead) throw new Gone('the app is gone');
  };
  const step = () => {
    alive();
    if (++steps === killAt) {
      dead = true;
      throw new Gone('the app is gone');
    }
  };
  /** Before and after: what happened may have happened with nobody told. */
  const around = async <T,>(job: () => T): Promise<T> => {
    step();
    const out = job();
    step();
    return out;
  };
  const blobs: BlobStore = {
    get: async (k) => {
      alive();
      return data.get(k) ?? null;
    },
    set: (k, v) => around(() => void data.set(k, v)),
    remove: (k) => around(() => void data.delete(k)),
  };
  let key: Uint8Array | null = null;
  const keys: KeyStore = { get: async () => key, set: async (k) => void (key = k), clear: async () => void (key = null) };

  // ---- the chain
  const head = () => 1_000 + Math.floor((clock - T0) / BLOCK_MS);
  let place = 0;
  const notes: Note[] = start.map((amount) => ({ id: `0x${(0xa000 + place++).toString(16)}`, amount, born: 1, spent: null }));
  const at = (b: number) => notes.filter((n) => n.born <= b && (n.spent === null || n.spent > b));
  const paid = new Map<string, bigint[]>();
  const txs: Tx[] = [];
  const opened = new Map<string, number>();
  const closed = new Set<string>();
  const known = new Set<string>();
  let serial = 1;
  let relayGot = 0n;
  const settleTx = (t: Tx) => {
    const b = head();
    if (t.block !== null || t.failed || b - t.provedAt > WINDOW || t.ins.some((n) => n.spent !== null) || (t.change && notes.some((n) => n.id === t.change!.id))) return;
    t.block = b;
    for (const n of t.ins) n.spent = b;
    for (const x of t.pays) {
      const k = payeeKey(x.recipient);
      paid.set(k, [...(paid.get(k) ?? []), x.amount]);
      known.add(k);
    }
    if (t.change) notes.push({ ...t.change, born: b, spent: null });
    relayGot += t.fee;
  };
  const late: { at: number; t: Tx }[] = [];
  const tick = (ms: number) => {
    clock += ms;
    for (const x of late.splice(0)) if (x.at <= clock) settleTx(x.t);
      else late.push(x);
  };
  let turns = 0;
  const pass = async (ms: number) => {
    alive();
    tick(ms);
    if (++turns > 200_000) throw new Error('it never ends');
  };
  // The engine's own waits.
  g.setTimeout = (f: () => void, ms = 0) => void (tick(ms), queueMicrotask(f));

  // ---- what the account and the relay are asked
  let fee = FEE;
  let lag = 0;
  let indexDown = 0;
  let opensLeft = 1_000;
  let actionsMore = 0;
  const fates: Fate[] = [];
  const sends: { at: number; people: number }[] = [];
  const page = { account: { network: 'mainnet', address: ME, lastBlock: 0 } as { network: string; address: string; lastBlock: number; block?: number } };
  const s = { opts: { baseUrl: 'https://www.gloam.trade', pollMs: 1_000, confirmMs: 60_000 }, relay: { relayer: '0x99' }, get lastBlock() { return page.account.lastBlock; }, set lastBlock(v: number) { page.account.lastBlock = v; } };
  const reachOf = (to: string): Reach => {
    const k = payeeKey(to);
    if (closed.has(k)) return 'closed';
    return known.has(k) ? 'ready' : 'first';
  };
  const discoverNotes = async ({ blockIdentifier }: { blockIdentifier: number | 'latest' }) => {
    alive();
    if (indexDown > 0) {
      indexDown--;
      throw new Error('OHTTP inner response /v1/sync failed (503)');
    }
    if (blockIdentifier !== 'latest' && blockIdentifier > head() - lag) throw new Error('STORAGE_ERROR');
    const b = blockIdentifier === 'latest' ? head() - lag : blockIdentifier;
    return { notes: new Map([[TOKEN.address, at(b).map((n) => ({ id: BigInt(n.id), amount: n.amount }))]]), timestamp: blockIdentifier };
  };
  const make = (opts: { provingBlockId: number }) => {
    let pays: Pay[] = [];
    let toRelay = 0n;
    const seen = at(opts.provingBlockId);
    /** Its steps on the pool: eight of its own, and more the first time someone is paid. */
    const actions = () => 8 + actionsMore + pays.reduce((n, x) => n + (reachOf(x.recipient) === 'ready' ? 2 : 7), 0);
    const call = () => ({ actions: actions() });
    /** As the pool has it at that block: an account opened later isn't there to pay. */
    const there = () => {
      for (const x of pays) if ((opened.get(payeeKey(x.recipient)) ?? 0) > opts.provingBlockId) throw new Error('proven before that account was open');
    };
    const run = () => {
      there();
      const need = pays.reduce((t, x) => t + x.amount, 0n) + toRelay;
      const ins: Note[] = [];
      let have = 0n;
      for (const n of seen) {
        if (have >= need) break;
        ins.push(n);
        have += n.amount;
      }
      if (have < need) throw new Error('insufficient notes');
      // Its place in the account's own channel, as it was at the block it is proven at.
      const change = have > need ? { id: `0x${(0xa000 + notes.filter((n) => n.born <= opts.provingBlockId).length).toString(16)}`, amount: have - need } : null;
      const t: Tx = { hash: `0x${(0xbeef00 + serial++).toString(16)}`, ins, pays: pays.map((x) => ({ ...x })), fee: toRelay, change, provedAt: opts.provingBlockId, block: null, failed: false };
      const left = seen.filter((n) => !ins.includes(n)).map((n) => ({ id: BigInt(n.id), amount: n.amount }));
      return { registry: { notes: new Map([[TOKEN.address, [...left, ...(change ? [{ id: BigInt(change.id), amount: change.amount }] : [])]]]) }, callAndProof: { call: { ...call(), t }, proof: { proofFacts: [], data: '' } } };
    };
    const tb = {
      with: () => tb,
      transfer: (...x: Pay[]) => ((pays = x), tb),
      withdraw: (x: { recipient: string; amount: bigint }) => (assert.equal(x.recipient, '0x99'), (toRelay = x.amount), tb),
      surplusTo: () => ({ simulate: async () => (alive(), there(), { callAndProof: { call: call() } }), execute: async () => (await pass(20_000), run()) }),
    };
    return tb;
  };
  const provider = { getBlockNumber: async () => (alive(), head()), callContract: async () => [`0x${WINDOW.toString(16)}`] };
  const wired = async (a: { address: string }) => ({ provider, transfers: { discoverNotes, build: make }, a });
  const status = async (hash: string) => {
    alive();
    const t = txs.find((x) => BigInt(x.hash) === BigInt(hash));
    return t?.block ? { state: 'accepted', txHash: hash, block: t.block } : t?.failed ? { state: 'reverted', txHash: hash, reason: null } : { state: 'pending', txHash: hash };
  };
  const refuse = (code: string, message: string, maybeSent = false) => new sdk.StarknetError(code, message, maybeSent);
  const there = {
    openStarknetAccount: async ({ seed }: { seed: Uint8Array }) => ({ network: 'mainnet', address: `0x4${createHash('sha256').update(seed).digest('hex').slice(2)}`, link: true }),
    closeStarknetAccount: () => undefined,
    registerStarknetAccount: async (a: { address: string; block?: number }) => {
      step();
      const k = payeeKey(a.address);
      if (!opened.has(k)) {
        if (opensLeft-- <= 0) throw new sdk.StarknetBusyError('rate_limited', "That's all the private accounts that can be opened from here today. Try again tomorrow.");
        opened.set(k, head());
        closed.delete(k);
        a.block = head();
      }
      step();
      return {};
    },
    starknetTxStatus: status,
    starknetSteps: {
      wired,
      live: (a: { link?: boolean; block?: number }) => (a.link ? { lastBlock: a.block ?? 0, opts: s.opts } : s),
      checkRelay: async (_: unknown, __: unknown, max: bigint) => {
        alive();
        if (fee > max) throw new sdk.StarknetFeeChangedError('Higher now.', fee, max);
        return fee;
      },
      needOpen: async () => undefined,
      requirement: async (_: unknown, to: string) => (alive(), reachOf(to)),
      settle: async (_: unknown, __: unknown, spend: boolean, until: (b: number) => Promise<boolean>) => {
        assert.ok(spend);
        for (;;) {
          const b = head() - sdk.STARKNET_PROOF_DEPTH;
          if (b > page.account.lastBlock && (await until(b))) return b;
          await pass(1_000);
        }
      },
      spentSince: async (_: unknown, b: number) => {
        const now = new Set(at(head()).map((n) => n.id));
        return at(b).some((n) => !now.has(n.id));
      },
      execOpts: (provingBlockId: number, more: object) => ({ provingBlockId, ...more }),
      serverActions: async (call: { actions: number }) => call.actions,
      relayPost: async (_: unknown, [call]: [{ t: Tx; actions: number }]) => {
        step();
        const { t } = call;
        assert.ok(call.actions <= sdk.STARKNET_MAX_ACTIONS, 'the relay takes no more than this');
        const kept: Payroll = (await book.current())!;
        assert.ok(kept.batch?.spends?.length && kept.batch.provedAt === t.provedAt, 'it is written down before it goes out');
        const fate = fates.shift() ?? 'land';
        if (fate === 'busy') throw refuse('relay_busy', 'Busy.');
        sends.push({ at: clock, people: t.pays.length });
        if (fate === 'limit') throw new sdk.StarknetBusyError('rate_limited', 'Too many requests. Try again in a little while.');
        if (fate === 'today') throw new sdk.StarknetBusyError('rate_limited', "That's all the private moves that can be sent from here today. Try again tomorrow.");
        if (fate === 'refuse' || t.ins.some((n) => n.spent !== null) || head() - t.provedAt > WINDOW) throw refuse('not_relayable', 'reverted: 0x1234');
        txs.push(t);
        if (fate === 'land' || fate === 'lost-landed') settleTx(t);
        if (fate === 'late' || fate === 'late-lost') late.push({ at: clock + 45_000, t });
        if (fate === 'failed') t.failed = true;
        step();
        if (fate === 'lost' || fate === 'lost-landed' || fate === 'late-lost') throw refuse('relay_failed', "Gloam's Starknet relay didn't answer.", true);
        return t.hash;
      },
    },
  };

  /** The account's history, as the index gives it: newest first, as far as it has read. */
  let historyDone = true;
  const history = async () => {
    alive();
    const read = txs.filter((t) => t.block !== null && t.block <= head() - lag).sort((a, b) => b.block! - a.block!);
    return { txs: read.map((t) => ({ tx: t.hash, block: t.block!, actions: t.pays.map((x) => ({ type: 'transferSent', asset: TOKEN.id, amount: x.amount.toString(), other: `0x${BigInt(x.recipient).toString(16)}` })) })), done: historyDone };
  };
  const enter = () =>
    starknetTeam({
      accountOf: (id: string) => {
        if (id !== ID) throw new Error('That Starknet account is not open.');
        return page.account;
      },
      assetOf: () => TOKEN,
      target: (_: unknown, t: string) => {
        if (placeOf(t) !== 'starknet' || payeeKey(t) === payeeKey(ME)) throw new Error('Not a Starknet address. Nothing was sent.');
        return t;
      },
      amountOf: (v: string) => BigInt(v),
      history,
      moved: () => undefined,
    } as never);
  let engine = enter();
  const op = <T,>(name: string, req: object = {}) => {
    g.__there = there;
    return (engine.ops as Record<string, (r: object) => Promise<unknown>>)[`starknet.${name}`]({ id: ID, asset: 'usdc', ...req }) as Promise<T>;
  };

  // ---- what this phone keeps of the account
  const MOVES = 'moves';
  const kept = (): ChainMoveRecord[] => JSON.parse(data.get(MOVES) ?? '[]');
  const edit = async (f: (l: ChainMoveRecord[]) => ChainMoveRecord[]) => {
    const next = f(kept());
    assert.ok(next.every(isMoveRecord), 'every record kept is one it would read back');
    await blobs.set(MOVES, JSON.stringify(next));
  };

  const book = createPayrollBook(OWNER, keys, blobs);
  let who: string | null = OWNER;
  /** As src/payroll.tsx has them. */
  const deps: Omit<StarknetPayrollDeps, 'shouldStop' | 'onChange'> = {
    book,
    currentAccount: () => who,
    now: () => clock,
    sleep: pass,
    build: async (asset, people, maxFee) => {
      for (const x of people) if (x.link) assert.equal(x.link, kept().find((r) => r.to === x.to)?.link, 'a link is kept before money moves for it');
      return op<StarknetTeamBuilt>('teamBuild', { asset, people: people.map((x) => ({ ...x, amount: x.amount.toString() })), maxFee: maxFee.toString() });
    },
    send: (batch) => op<StarknetTeamSent>('teamSend', { batch }),
    drop: (batch) => op('teamDrop', { batch }),
    look: (b, asset) => op<StarknetTeamLooked>('teamLook', { asset, spends: b.spends, change: b.change, provedAt: b.provedAt, pays: b.pays, ...(b.signature ? { signature: b.signature } : {}) }),
    makeLink: async (asset, amount) => {
      const made = await op<{ url: string; address: string }>('teamLink', { asset, amount: amount.toString() });
      closed.add(payeeKey(made.address));
      await edit((l) => withMove(l, linkKept('starknet', asset, amount, made, clock)));
      return made.address;
    },
    openLink: async (link) => (await op<{ block: number }>('teamLinkOpen', { link })).block,
    linkAt: async (to) => {
      alive();
      return kept().find((r) => r.kind === 'link' && r.to === to)?.link ?? null;
    },
    unmakeLink: (to) => edit((l) => linkUnsent(l, to)),
    landed: async (p, rows, tx) => {
      const { links, out } = landedMoves(p, rows, tx, clock);
      for (const x of links) await edit((l) => linkPaid(l, x.to, x.paid));
      if (out) await edit((l) => withMove(l, out));
    },
  };
  return {
    book, deps, fates, sends, paid, txs, notes, kept, tick, op, closed, known, opened, data,
    clock: () => clock,
    head,
    balance: () => at(head()).reduce((t, n) => t + n.amount, 0n),
    relayGot: () => relayGot,
    kill: (n: number) => {
      steps = 0;
      killAt = n;
    },
    dead: () => dead,
    reopen: () => {
      dead = false;
      killAt = 0;
      page.account = { network: 'mainnet', address: ME, lastBlock: 0 };
      engine = enter();
    },
    set: (x: { fee?: bigint; lag?: number; indexDown?: number; opensLeft?: number; actionsMore?: number; who?: string | null; historyDone?: boolean }) => {
      fee = x.fee ?? fee;
      lag = x.lag ?? lag;
      indexDown = x.indexDown ?? indexDown;
      opensLeft = x.opensLeft ?? opensLeft;
      actionsMore = x.actionsMore ?? actionsMore;
      historyDone = x.historyDone ?? historyDone;
      if (x.who !== undefined) who = x.who;
    },
    /** Another phone with the same account pays someone from the same notes, before ours lands. */
    elsewhere: (ins: Note[], to: string, amount: bigint, change: { id: string; amount: bigint } | null) => {
      const t: Tx = { hash: `0x${(0xe15e00 + serial++).toString(16)}`, ins, pays: [{ recipient: to, amount }], fee: 0n, change, provedAt: head(), block: null, failed: false };
      txs.push(t);
      settleTx(t);
      assert.ok(t.block);
      return t;
    },
  };
}
type World = ReturnType<typeof world>;

const person = (n: number, amount: string, link = false): PayrollPerson => ({ id: `p${n}`, name: `Person ${n}`, to: link ? '' : addr(n), amount });
const team = (people: number, links: number) => [...Array.from({ length: people }, (_, i) => person(i + 1, `${100 + i}.5`)), ...Array.from({ length: links }, (_, i) => person(900 + i, `${50 + i}`, true))];
const tagsOf = (people: PayrollPerson[]) => new Map(people.filter((x) => x.to).map((x) => [x.id, x.to]));
const total = (people: PayrollPerson[]) => people.reduce((s, x) => s + usd(Number(x.amount)), 0n);

async function begin(w: World, people: PayrollPerson[], one = FEE) {
  const p = draftChainPayroll({ place: 'starknet', people, tags: tagsOf(people), account: { id: ID, address: ME }, symbol: 'USDC', balance: w.balance(), now: w.clock(), fee: { one, all: starknetFees({ ready: 0, first: people.filter((x) => x.to).length, links: people.filter((x) => !x.to).length }, one) } });
  await w.book.put(p);
  return p;
}
const go = (w: World, id: string, more: Partial<StarknetPayrollDeps> = {}) => runStarknetPayroll(id, { ...w.deps, ...more });
/** Carries on as someone would, until it is over. */
async function finish(w: World, id: string, out: Payroll | null = null) {
  for (let i = 0; i < 6 && !(out && finished(out.status)); i++) out = await go(w, id);
  return out!;
}

/** Everyone in `people` has exactly what they are owed, in one payment, and nobody else has anything. A link holds its claim's fee too. */
function exactly(w: World, p: Payroll, people: PayrollPerson[], what = '') {
  const want = new Map<string, bigint>();
  for (const x of people) {
    const row = p.rows.find((r) => r.person === x.id)!;
    assert.equal(row.state, 'paid', `${what} ${x.name} is ${row.state}`);
    want.set(payeeKey(x.to || row.linkTo!), usd(Number(x.amount)) + (x.to ? 0n : FEE));
  }
  assert.deepEqual([...w.paid.keys()].sort(), [...want.keys()].sort(), `${what} who was paid`);
  for (const [to, amount] of want) assert.deepEqual(w.paid.get(to), [amount], `${what} ${to}`);
  // Activity says the same: a row for each transaction, or each link in it, and every link with money in it is kept.
  // One made just as the app was killed has nothing in it, and is told by having no payment of its own.
  const rows = w.kept().filter((r) => r.tx !== r.to);
  const landed = w.txs.filter((t) => t.block !== null);
  let fees = 0n;
  for (const t of landed) {
    const mine = rows.filter((r) => BigInt(r.tx) === BigInt(t.hash));
    const links = mine.filter((r) => r.kind === 'link');
    if (links.length) {
      assert.deepEqual(links.map((r) => payeeKey(r.to)).sort(), t.pays.map((x) => payeeKey(x.recipient)).sort(), `${what} links`);
      assert.equal(links.reduce((s, r) => s + BigInt(r.amount) + BigInt(r.fee), 0n), t.pays.reduce((s, x) => s + x.amount, 0n) + t.fee, `${what} what the links cost`);
      assert.equal(new Set(links.map(moveIdOf)).size, links.length);
      assert.ok(links.every((r) => r.link && Boolean(r.shared) === links.length > 1));
    } else {
      assert.equal(mine.length, 1, `${what} one row for a payment`);
      assert.deepEqual([BigInt(mine[0].amount), BigInt(mine[0].fee), mine[0].people], [t.pays.reduce((s, x) => s + x.amount, 0n), t.fee, t.pays.length > 1 ? t.pays.length : undefined]);
    }
    fees += mine.reduce((s, r) => s + BigInt(r.fee), 0n);
  }
  assert.equal(rows.length, landed.reduce((n, t) => n + (rows.some((r) => r.kind === 'link' && BigInt(r.tx) === BigInt(t.hash)) ? t.pays.length : 1), 0), `${what} no other rows`);
  assert.equal(BigInt(p.fees ?? '0'), fees, `${what} what the fees came to`);
}

await test('a payday from start to end: as many at once as a proof takes, links together once their accounts are open', async () => {
  const people = team(11, 10);
  const w = world([usd(2000), usd(900)]);
  for (const x of people.slice(0, 3)) w.known.add(payeeKey(x.to));
  const p = await begin(w, people);
  const stages = new Set<string>();
  const out = await go(w, p.id, { onChange: (_, now) => now && stages.add(`${now.stage}:${now.rows.length}`) });
  assert.equal(out.status, 'done');
  exactly(w, out, people);
  // 3 x 2 + 7 x 7 is 55 of the 56 a proof has room for; then the last one, then eight links and two.
  assert.deepEqual(w.sends.map((s) => s.people), [10, 1, 8, 2]);
  assert.ok(stages.has('proof:11') && stages.has('sending:10') && stages.has('link:1') && stages.has('sending:8'));
  assert.equal(w.opened.size, 10);
  assert.equal(w.relayGot(), FEE * BigInt(4 + 10), 'one for each proof, one for each account opened');
  assert.equal(w.balance(), usd(2900) - total(people) - FEE * BigInt(4 + 20));
  assert.equal(BigInt(out.fees!), FEE * BigInt(4 + 20));
  await go(w, p.id);
  assert.equal(w.sends.length, 4, 'over is over');
});

await test('the app killed at every write, every send and every account opened, whatever became of the send', async () => {
  const people = team(2, 2);
  let tried = 0;
  for (const fate of ['land', 'lost-landed', 'lost', 'late', 'late-lost', 'never', 'busy'] as Fate[]) {
    for (const where of [0, 1]) {
      for (let n = 1; ; n++) {
        const w = world([usd(400), usd(300)]);
        w.set({ lag: n % 3 });
        const p = await begin(w, people);
        for (let i = 0; i < where; i++) w.fates.push('land');
        w.fates.push(fate);
        w.kill(n);
        const first = await go(w, p.id).catch(() => null);
        const died = w.dead();
        w.reopen();
        const at = `${fate} ${where} kill ${n}`;
        const out = await finish(w, p.id, died ? null : first);
        assert.equal(out.status, 'done', `${at}: ${out.why}`);
        exactly(w, out, people, at);
        tried++;
        if (!died) break;
        assert.ok(n < 400);
      }
    }
  }
  assert.ok(tried > 300, `${tried} places`);
});

await test('killed twice: once, and again at every place on the way back', async () => {
  const people = team(1, 2);
  for (let a = 1; ; a += 4) {
    let over = false;
    for (let b = 1; ; b++) {
      const w = world([usd(400)]);
      const p = await begin(w, people);
      w.fates.push('lost-landed', 'late-lost');
      w.kill(a);
      await go(w, p.id).catch(() => null);
      if (!w.dead()) {
        over = true;
        break;
      }
      w.reopen();
      w.kill(b);
      await go(w, p.id).catch(() => null);
      const again = w.dead();
      w.reopen();
      exactly(w, await finish(w, p.id), people, `kill ${a} then ${b}`);
      if (!again) break;
    }
    if (over) break;
  }
});

await test('an answer that was lost: found when it landed, and paid again only once it never can', async () => {
  const people = team(3, 0);
  for (const fate of ['lost-landed', 'late-lost', 'late'] as Fate[]) {
    const w = world([usd(1000)]);
    const p = await begin(w, people);
    w.fates.push(fate);
    exactly(w, await finish(w, p.id), people, fate);
    assert.equal(w.sends.length, 1, fate);
  }
  for (const fate of ['lost', 'never'] as Fate[]) {
    const w = world([usd(1000)]);
    const p = await begin(w, people);
    w.fates.push(fate);
    const from = w.head();
    const first = await go(w, p.id);
    assert.match(first.why!, /hasn’t said yet/, 'it says so rather than wait a quarter of an hour');
    assert.equal(w.sends.length, 1);
    exactly(w, await finish(w, p.id, first), people, fate);
    assert.equal(w.sends.length, 2);
    assert.ok(w.head() - from > WINDOW, 'only after the last block it could land in');
  }
});

await test('another phone spends the same money, and leaves change of the same name: never called ours', async () => {
  for (const same of [true, false]) {
    const people = team(1, 0);
    const w = world([usd(1000)]);
    const p = await begin(w, people);
    w.fates.push('lost');
    // Killed once it was sent: the next thing it does is ask.
    let sent: Tx | null = null;
    const first = go(w, p.id, {
      send: async () => {
        const b = (await w.book.current())!.batch!;
        const [id, amount] = b.spends ? b.change[0].split(':') : [];
        sent = w.elsewhere([w.notes[0]], addr(77), same ? usd(1000) - BigInt(amount!) : usd(5), { id: id!, amount: same ? BigInt(amount!) : usd(995) });
        throw new Error('It may still go through.');
      },
    });
    const out = await first;
    assert.ok(sent);
    if (same) {
      // Nothing on chain tells it from ours but who it paid. Nobody is paid again on a guess.
      const end = await finish(w, p.id, out);
      assert.deepEqual([end.rows[0].state, end.rows[0].unsure, w.paid.has(payeeKey(addr(1)))], ['left', true, false]);
      assert.equal(w.kept().length, 0, 'and Activity doesn’t say they were');
    } else {
      const end = await finish(w, p.id, out);
      exactly({ ...w, txs: w.txs.filter((t) => t !== sent), paid: new Map([...w.paid].filter(([k]) => k !== payeeKey(addr(77)))) } as World, end, people);
    }
  }
});

await test('the relay’s refusals: its limit waits with the same proof, a no stops, and a day that is used up says so', async () => {
  const people = team(2, 0);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  w.fates.push('limit', 'limit');
  const out = await go(w, p.id);
  exactly(w, out, people);
  assert.equal(w.txs.length, 1);
  assert.ok(w.sends[2].at - w.sends[0].at < 4 * 60_000);

  const no = world([usd(1000)]);
  const q = await begin(no, people);
  no.fates.push('refuse');
  const stopped = await go(no, q.id);
  assert.deepEqual([stopped.status, stopped.batch, stopped.rows.map((r) => r.state)], ['paused', undefined, ['waiting', 'waiting']]);
  assert.match(stopped.why!, /nobody in it was paid/);
  assert.doesNotMatch(stopped.why!, /0x/);
  exactly(no, await go(no, q.id), people);

  const day = world([usd(1000)]);
  const r = await begin(day, people);
  day.fates.push('today');
  assert.match((await go(day, r.id)).why!, /today/);
  assert.equal(day.sends.length, 1, 'and doesn’t ask again every minute');

  const full = world([usd(1000)]);
  const t = await begin(full, people);
  full.fates.push(...Array<Fate>(20).fill('limit'));
  assert.match((await go(full, t.id)).why!, /at its limit/);
  full.fates.length = 0;
  exactly(full, await go(full, t.id), people);
});

await test('one that failed on Starknet stops it and says so, then goes again', async () => {
  const people = team(2, 1);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  w.fates.push('failed');
  const out = await go(w, p.id);
  assert.match(out.why!, /failed on Starknet/);
  assert.equal(w.paid.size, 0);
  exactly(w, await go(w, p.id), people);
});

await test('a higher fee stops it until it is agreed to; a lower one is just paid', async () => {
  const people = team(2, 0);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  w.set({ fee: usd(0.4) });
  const out = await go(w, p.id);
  assert.match(out.why!, /\$0\.40 for each payment now, not \$0\.25/);
  assert.deepEqual([out.fee, w.sends.length], [usd(0.4).toString(), 0]);
  const done = await go(w, p.id);
  assert.deepEqual([done.status, done.fees, w.relayGot()], ['done', usd(0.4).toString(), usd(0.4)]);
  const low = world([usd(1000)]);
  const q = await begin(low, people);
  low.set({ fee: usd(0.1) });
  assert.equal((await go(low, q.id)).fees, usd(0.1).toString());
});

await test('so many accounts opened a day: the links that are open are paid, and the rest say why not', async () => {
  const people = team(0, 7);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  w.set({ opensLeft: 5 });
  const out = await go(w, p.id);
  assert.match(out.why!, /opened from here today/);
  assert.deepEqual(out.rows.map((r) => r.state), ['paid', 'paid', 'paid', 'paid', 'paid', 'waiting', 'waiting']);
  w.set({ opensLeft: 5 });
  exactly(w, await go(w, p.id), people);
  assert.equal(w.opened.size, 7, 'none opened twice');
});

await test('money that isn’t there any more, and an account that is gone: words with an amount or a name', async () => {
  const people = team(2, 0);
  const w = world([usd(300)]);
  const p = await begin(w, people);
  w.elsewhere([w.notes[0]], addr(77), usd(150), { id: '0xb001', amount: usd(150) });
  const out = await go(w, p.id);
  assert.match(out.why!, /^You are 52\.25 USDC short on Starknet, with Gloam’s fee/);
  const c = world([usd(300)]);
  const q = await begin(c, people);
  c.closed.add(payeeKey(people[1].to));
  assert.match((await go(c, q.id)).why!, /^Person 2 has no private account at that Starknet address/);
  assert.equal(c.sends.length, 0);
});

await test('fewer fit than were tried: the rest go in the next, and too many small pieces is said', async () => {
  const people = team(8, 0);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  w.set({ actionsMore: 30 });
  exactly(w, await go(w, p.id), people);
  assert.deepEqual(w.sends.map((s) => s.people), [3, 3, 2]);
  const none = world([usd(1000)]);
  const q = await begin(none, people);
  none.set({ actionsMore: 60 });
  assert.match((await go(none, q.id)).why!, /too many small pieces to pay Person 1/);
  assert.equal(none.sends.length, 0);
});

await test('someone on the list twice is paid in two payments, not one', async () => {
  const people = [person(1, '5'), { ...person(2, '6'), to: `0x0${addr(1).slice(2)}` }];
  const w = world([usd(100)]);
  const p = await begin(w, people);
  const out = await go(w, p.id);
  assert.equal(out.status, 'done');
  assert.deepEqual([w.paid.get(payeeKey(addr(1))), w.sends.map((s) => s.people)], [[usd(5), usd(6)], [1, 1]]);
});

await test('Starknet or its index not answering is never an answer', async () => {
  const people = team(2, 0);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  w.fates.push('lost-landed');
  const first = await go(w, p.id, { look: async (b, a) => (w.set({ indexDown: 1 }), w.deps.look(b, a)) });
  assert.match(first.why!, /slow to answer/);
  assert.ok(first.batch && first.rows.every((r) => r.state === 'paying'));
  w.set({ indexDown: 0 });
  exactly(w, await go(w, p.id), people);
  // An index far behind knows no better.
  const far = world([usd(1000)]);
  const q = await begin(far, people);
  far.fates.push('lost-landed');
  let looks = 0;
  const out = await go(far, q.id, { look: async (b, a) => (far.set({ lag: looks++ < 3 ? 40 : 0 }), far.deps.look(b, a)) });
  exactly(far, out, people);
});

await test('stopping, leaving someone out, and ending it: a link that was never paid goes with them', async () => {
  const people = team(1, 2);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  let stop = false;
  const out = await go(w, p.id, { shouldStop: () => stop, onChange: (_, now) => now?.stage === 'link' && (stop = true) });
  assert.deepEqual([out.status, out.why, out.rows.map((r) => r.state)], ['paused', undefined, ['paid', 'waiting', 'waiting']]);
  assert.equal(w.kept().filter((r) => r.kind === 'link').length, 1);
  await leaveOutStarknet(p.id, out.rows[1].id, w.deps);
  assert.equal(w.kept().filter((r) => r.kind === 'link').length, 0);
  const end = await leaveOutStarknet(p.id, 'rest', w.deps);
  assert.deepEqual([end.status, end.rows.map((r) => r.state)], ['ended', ['paid', 'left', 'left']]);
  assert.equal(w.paid.size, 1);
});

await test('one that may still land can’t be left out; past its last block it can; one nobody can ask about ends after an hour', async () => {
  const people = team(2, 0);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  w.fates.push('never');
  await go(w, p.id);
  await assert.rejects(leaveOutStarknet(p.id, 'rest', w.deps), /may still go through/);
  w.tick(WINDOW * BLOCK_MS + 60_000);
  assert.equal((await leaveOutStarknet(p.id, 'rest', w.deps)).status, 'ended');
  assert.equal(w.paid.size, 0);

  const lost = world([usd(1000)]);
  const q = await begin(lost, people);
  lost.fates.push('lost-landed');
  await go(lost, q.id, { look: async () => assert.fail('no answer') });
  const nobody = { ...lost.deps, look: async () => assert.fail('That Starknet account is not open.') };
  await assert.rejects(leaveOutStarknet(q.id, 'rest', nobody), /may still go through/);
  lost.tick(61 * 60_000);
  const end = await leaveOutStarknet(q.id, 'rest', nobody);
  assert.deepEqual([end.status, end.rows.every((r) => r.state === 'left' && r.unsure)], ['ended', true]);
});

await test('someone who has to approve, another account, and what is kept out of a copy', async () => {
  const people = team(1, 1);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  await w.book.saveApprovers(() => [{ kind: 'name', name: 'ada', holder: '0x00000000000000000000000000000000000000Ad' }]);
  assert.equal((await go(w, p.id)).why, NO_APPROVAL_STARKNET);
  assert.equal(w.sends.length, 0);
  const x = world([usd(1000)]);
  const q = await begin(x, people);
  x.set({ who: '0x0000000000000000000000000000000000000002' });
  await assert.rejects(async () => {
    const out = await go(x, q.id);
    throw new Error(out.why);
  }, /account changed/);
  const c = world([usd(1000)]);
  const r = await begin(c, people);
  const copy = slim(await go(c, r.id));
  assert.deepEqual([copy.account, copy.batch, copy.fee, copy.rows.some((y) => y.linkTo || y.tag || y.linkOpen !== undefined)], [undefined, undefined, undefined, false]);
  assert.equal(copy.chainId, STARKNET_ID);
});

await test('nothing is built for a link that doesn’t match, or for more than a proof is tried with', async () => {
  const w = world([usd(1000)]);
  const made = await w.op<{ url: string; address: string }>('teamLink', { amount: '7000000' });
  assert.match(made.url, /^https:\/\/www\.gloam\.trade\/c#sn=/);
  const one = (x: object) => w.op('teamBuild', { people: [{ to: made.address, amount: '7000000', link: made.url, ...x }], maxFee: FEE.toString() });
  await assert.rejects(one({ amount: '8000000' }), /doesn’t match it/);
  await assert.rejects(one({ to: addr(4) }), /doesn’t match its account/);
  await assert.rejects(one({ link: 'https://www.gloam.trade/c#sn=abc' }), /can’t be read/);
  w.closed.add(payeeKey(made.address));
  await assert.rejects(one({}), /isn’t open/);
  await assert.rejects(w.op('teamBuild', { people: Array.from({ length: PROOF_PEOPLE + 1 }, (_, i) => ({ to: addr(i + 1), amount: '1' })), maxFee: '0' }), /up to 28/);
  await assert.rejects(w.op('teamBuild', { people: [{ to: ME, amount: '1' }], maxFee: '0' }), /Nothing was sent/);
  await assert.rejects(w.op('teamSend', { batch: '0x1' }), /not in this page/);
  for (const bad of [{ spends: [] }, { spends: ['zz'] }, { change: ['0x1'] }, { provedAt: 0 }, { pays: [] }, { pays: [['0x1', '-1']] }, { signature: 'x' }])
    await assert.rejects(w.op('teamLook', { spends: ['0xa000'], change: ['0xa001:5'], provedAt: 990, pays: [[addr(1), '5']], ...bad }), /not a payment/);
});

await test('the rules on their own: what the notes say, whose payment it is, how many fit', async () => {
  const b = { spends: ['0x1', '0x2'], change: ['0x9:50'], provedAt: 1000 };
  const m = (...x: [string, string][]) => new Map(x);
  const both: [string, string][] = [['0x1', '5'], ['0x2', '6']];
  assert.equal(readNotes(b, m(...both), 1100, 450), 'pending');
  assert.equal(readNotes(b, m(...both), 1455, 450), 'pending', 'a little past the end is still too soon');
  assert.equal(readNotes(b, m(...both), 1456, 450), 'dropped');
  assert.equal(readNotes(b, m(['0x9', '50']), 1100, 450), 'spent', 'the same change is not proof');
  assert.equal(readNotes(b, m(['0x9', '51']), 1100, 450), 'dropped');
  assert.equal(readNotes(b, m(['0x1', '5']), 1100, 450), 'spent');
  assert.equal(readNotes(b, m(), 1100, 450), 'spent');
  const t = (...a: [string, string][]) => ({ actions: [{ type: 'transferReceived', asset: 'usdc', amount: '1', other: '0x5' }, ...a.map(([other, amount]) => ({ type: 'transferSent', asset: 'usdc', amount, other }))] });
  const pays: [string, string][] = [['0x0a', '5'], ['0x0b', '6']];
  assert.ok(paysThese(t(['0xb', '6'], ['0xa', '5']), 'usdc', pays));
  for (const x of [t(['0xa', '5']), t(['0xa', '6'], ['0xb', '5']), t(['0xa', '5'], ['0xb', '6'], ['0xc', '1']), t()]) assert.ok(!paysThese(x, 'usdc', pays));
  assert.ok(!paysThese(t(['0xb', '6'], ['0xa', '5']), 'usdt', pays));
  assert.ok(paysThese(t(['0xa', '8'], ['0xb', '6']), 'usdc', [...pays, ['0x0a', '3']]), 'someone paid twice is one total in the history');
  assert.ok(!paysThese(t(['0xa', '5'], ['0xb', '6']), 'usdc', [...pays, ['0x0a', '3']]));
  assert.equal(await fits(28, async (n) => 8 + 2 * n), 28);
  assert.equal(await fits(28, async (n) => 8 + 7 * n), 8);
  assert.equal(await fits(3, async () => 65), 0);
});

await test('what it costs, before: a proof takes twenty-eight people it knows, or eight it doesn’t', () => {
  const n = (ready: number, first: number, links: number) => Number(starknetFees({ ready, first, links }, 1n));
  assert.deepEqual([n(0, 0, 0), n(1, 0, 0), n(28, 0, 0), n(29, 0, 0), n(0, 8, 0), n(0, 9, 0), n(3, 7, 0), n(4, 7, 0)], [0, 1, 1, 2, 1, 2, 1, 2]);
  assert.deepEqual([n(0, 0, 1), n(0, 0, PROOF_LINKS), n(0, 0, PROOF_LINKS + 1), n(2, 0, 1)], [3, 17, 20, 4]);
});

await test('who can be paid from where, in words, and from a file', async () => {
  const them = addr(1);
  const sol = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
  assert.deepEqual([placeOf(them), placeOf(sol), placeOf('@ada'), placeOf(''), placeAt(STARKNET_ID), placeAt(8453), placeAt(undefined)], ['starknet', 'solana', null, null, 'starknet', null, null]);
  assert.equal(payeeKey(`0x0${them.slice(2).toUpperCase()}`), payeeKey(them));
  assert.equal(payToProblem(them, { too: ['starknet'] }), null);
  assert.match(payToProblem(them, { too: ['solana'] })!, /^That is a Starknet address, and you have no dollars there/);
  assert.match(payToProblem(sol, { only: 'starknet' })!, /^This team is paid from Starknet/);
  assert.equal(payToProblem('', { only: 'starknet' }), null);
  assert.match(payToProblem('0x4c1D000000000000000000000000000000007e1a', { too: ['starknet'] })!, /public wallet|check out/);
  assert.match(misfit([{ name: 'Ada', to: them }], null)!, /^Ada is paid on Starknet\. Pay from Starknet/);
  assert.match(misfit([{ name: 'Ada', to: sol }], 'starknet')!, /^Ada has no Starknet address here/);
  assert.match(misfit([{ name: 'Me', to: `0x0${ME.slice(2)}` }], 'starknet', ME)!, /your own Starknet account/);

  const people = [person(1, '5'), person(2, '6'), person(3, '7', true)];
  const got = await checkStarknetPeople(people, ME, async (o) => Object.fromEntries(o.map((x): [string, Reach] => [x, x === addr(2) ? 'first' : 'ready'])));
  assert.deepEqual([[...got.tags], got.first], [[['p1', addr(1)], ['p2', addr(2)]], ['p2']]);
  await assert.rejects(checkStarknetPeople(people, ME, async () => ({ [addr(1)]: 'ready', [addr(2)]: 'closed' })), /Person 2 has no private account/);
  await assert.rejects(checkStarknetPeople(people, ME, async () => ({ [addr(1)]: 'ready' })), /Person 2 has no private account/, 'and nothing said is not a yes');
  const draft = (balance: bigint) => draftChainPayroll({ place: 'starknet', people, tags: tagsOf(people), account: { id: ID, address: ME }, symbol: 'USDC', balance, fee: { one: FEE, all: FEE * 4n } });
  assert.throws(() => draft(usd(18)), /You are 1 USDC short on Starknet, with Gloam’s fee/);
  assert.equal(draft(usd(19)).fee, FEE.toString());

  const csv = `Name,Amount,Starknet address\nAda,5,${them}\nBen,6,`;
  const on = readPayrollText(csv, ['starknet']);
  assert.ok(!('error' in on));
  assert.deepEqual([on.rows.map((r) => r.to), on.wallets], [[them, ''], 0]);
  const off = readPayrollText(csv, ['solana']);
  assert.ok(!('error' in off));
  assert.deepEqual([off.rows.map((r) => r.to), off.wallets], [['', ''], 1]);
  // The same address with its zeros written out is the same person, whatever they are called here.
  const met = matchTeam(on.rows, [{ ...person(1, '3'), to: `0x0${them.slice(2).toUpperCase()}` }]).people;
  assert.deepEqual([met[0].person.id, met[0].person.to, met[0].isNew, met[1].isNew], ['p1', them, false, true]);
});

await test('its rows in Activity: links paid together keep a row each, whatever else is paid after', () => {
  const link = (n: number): ChainMoveRecord => linkKept('starknet', 'usdc', usd(5), { url: `https://www.gloam.trade/c#sn=${'k'.repeat(30)}${n}`, address: addr(n) }, n);
  let list = [link(1), link(2), link(3)].reduce<ChainMoveRecord[]>((l, r) => withMove(l, r), []);
  for (const [i, n] of [1, 2].entries()) list = linkPaid(list, addr(n), { tx: '0xaa', fee: i ? '500000' : '750000', explorer: null, at: 9, shared: true });
  assert.equal(list.length, 3);
  assert.equal(new Set(list.map(moveIdOf)).size, 3);
  list = linkPaid(list, addr(1), { tx: '0xaa', fee: '750000', explorer: null, at: 9, shared: true });
  assert.equal(list.length, 3, 'said twice, it is the same');
  const r: ChainMoveRecord = { v: 1, chain: 'starknet', tx: '0xbb', kind: 'out', asset: 'usdc', amount: '9000000', got: '9000000', fee: '250000', to: addr(1), at: 5, explorer: null, usd: null, people: 4 };
  assert.deepEqual([recordMove(r).who, recordMove(r).account?.fee, recordPayee(r)], ['Payroll, 4 people', '0.25 USDC', null]);
  assert.match(recordMove(r).account!.sees, /amounts do not show/);
  assert.match(recordMove({ ...r, first: true }).account!.sees, /first time showed on chain/);
  assert.ok(!isMoveRecord({ ...r, shared: true }) && isMoveRecord(list[0]));
});

console.log(`\n${count} passed`);
