/**
 * Gloam's private account on Stellar, for the chains page (./entry.mjs).
 *
 * Nothing of the engine is copied here: every key, proof and check is the web
 * app's own (app/src/lib/stellarPrivate), bundled from this repository, so an
 * account opened on the phone is the one gloam.trade opens and the two can't
 * drift apart. Proofs are made in this page; Gloam's relay sends them and pays
 * the network fee.
 *
 * An account is on one network and says which. Testnet is asked for by name
 * and never opens in place of mainnet: until a mainnet vault is pinned, opening
 * one there says Stellar isn't open yet.
 */
import { ChainRejected } from '../../../app/src/lib/stellarPrivate/confirmation';
import { currentVault, type StellarVault } from '../../../app/src/lib/stellarPrivate/deployment';
import { canReceive, cashOutFee, cashOutFeeBps, execute, statement, type Intent } from '../../../app/src/lib/stellarPrivate/flow';
import { openAccount, recipient, type Keys } from '../../../app/src/lib/stellarPrivate/keys';
import { makeMove, movesBefore, type Move } from '../../../app/src/lib/stellarPrivate/moves';
import { MAX_LINES, MAX_LINE_AMOUNT } from '../../../app/src/lib/stellarPrivate/payrollMessage';
import type { Circuit } from '../../../app/src/lib/stellarPrivate/pins';
import { loadFiles, proveLocal } from '../../../app/src/lib/stellarPrivate/proofEngine';
import { activityId, recordTimes, timeOf } from '../../../app/src/lib/stellarPrivate/recordTimes';
import { httpRelay, RelayRefused, type StellarRelay } from '../../../app/src/lib/stellarPrivate/relayClient';
import { stellarNet, stellarTx, type StellarNetwork } from '../../../app/src/lib/stellarNet';
import { validateAddress } from '../../../app/src/lib/stellarWallet';

/** Mainnet lists USDC only, and the phone shows the same on testnet. */
const SYMBOL = 'USDC';
const ASSET_ID = 'usdc';

type Account = { keys: Keys; vault: StellarVault; asset: string; relay: StellarRelay };
const accounts = new Map<string, Account>();
const files = new Map<Circuit, ReturnType<typeof loadFiles>>();

type Req = Record<string, unknown> & { id?: unknown };

function networkOf(v: unknown): StellarNetwork {
  return v === 'testnet' ? 'testnet' : 'mainnet';
}

function vaultOn(network: StellarNetwork): StellarVault {
  const vault = currentVault(network);
  if (!vault) throw new Error("Gloam isn't open on Stellar yet.");
  return vault;
}

function accountOf(id: unknown): Account {
  const a = typeof id === 'string' ? accounts.get(id) : undefined;
  if (!a) throw new Error('That Stellar account is not open.');
  return a;
}

function amountOf(v: unknown, most: bigint): bigint {
  const n = typeof v === 'string' && /^[1-9]\d{0,24}$/.test(v) ? BigInt(v) : 0n;
  if (n <= 0n) throw new Error('Enter an amount.');
  if (n > most) throw new Error('That amount is too large.');
  return n;
}

function assetOf(v: unknown): void {
  if (v !== undefined && v !== ASSET_ID) throw new Error('Gloam does not list that token on Stellar.');
}

/** The proof files of one circuit, kept while the page lives. A failed read is asked again next time. */
function filesFor(circuit: Circuit) {
  let f = files.get(circuit);
  if (!f) {
    f = loadFiles(circuit, `${location.origin}/circuits`);
    files.set(circuit, f);
    f.catch(() => files.delete(circuit));
  }
  return f;
}

/**
 * One proven move. After the proof is handed to the relay an error that isn't a
 * plain no (refused before sending, or run by the network and failed) may still
 * have gone out: it is marked, and the page words it so (./unsure.ts).
 */
async function run(a: Account, intent: Intent): Promise<string | null> {
  let handed = false;
  try {
    return await execute(
      {
        keys: a.keys,
        intent,
        signal: new AbortController().signal,
        relay: a.relay,
        progress: () => {},
        pending: () => {},
        proved: () => {
          handed = true;
        },
        prove: async (job) => proveLocal(job, await filesFor(job.circuit)),
      },
      null,
    );
  } catch (e) {
    // Moving its own money together pays nobody, so nothing can have been paid.
    const pays = intent.kind !== 'arrange';
    if (handed && pays && !(e instanceof RelayRefused) && !(e instanceof ChainRejected)) throw Object.assign(new Error((e as Error)?.message ?? String(e)), { maybeSent: true });
    throw e;
  }
}

async function move(a: Account, m: Move) {
  const read = async () => (await statement(a.keys)).notes;
  const before = movesBefore(await read(), a.asset, m.amount, m.kind);
  if (before === null) throw new Error("That's more than your private balance. A payment still waiting has to be accepted first.");
  const hash = await makeMove({ symbol: SYMBOL, asset: a.asset, read, run: (intent) => run(a, intent) }, m);
  return sent(a, hash);
}

const sent = (a: Account, hash: string | null) => ({ txHash: hash, explorer: hash ? stellarTx(a.vault.network, hash) : null });

/** The payee of a private payment: a whole private address on this account's network, not its own. */
function payee(a: Account, raw: unknown): string {
  const to = String(raw ?? '').trim();
  try {
    recipient(to, a.vault);
  } catch {
    throw new Error(`That isn't a whole Gloam private address on ${stellarNet(a.vault.network).label}. Nothing was sent.`);
  }
  if (to === a.keys.tag) throw new Error("That's your own private address. Nothing was sent.");
  return to;
}

export const stellarOps = {
  'stellar.open': async (req: Req) => {
    if (typeof req.id !== 'string') throw new Error('That Stellar account is not open.');
    const old = accounts.get(req.id);
    if (old) return { address: old.keys.tag, network: old.vault.network };
    const hex = String(req.seed ?? '');
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('That private account key is malformed.');
    const vault = vaultOn(networkOf(req.network));
    const asset = vault.assets[SYMBOL];
    if (!asset) throw new Error('Gloam does not list that token on Stellar.');
    const seed = Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16));
    try {
      const keys = openAccount(seed, vault);
      accounts.set(req.id, { keys, vault, asset, relay: httpRelay(`${location.origin}/api/stellar/relay`) });
      return { address: keys.tag, network: vault.network };
    } finally {
      seed.fill(0);
    }
  },

  /** What can be spent, and what was received and still waits to be accepted (its sender can take it back until then). */
  'stellar.balances': async (req: Req) => {
    const a = accountOf(req.id);
    const v = await statement(a.keys);
    const sum = v.notes.filter((n) => n.asset === a.asset).reduce((s, n) => s + n.amount, 0n);
    return {
      balances: { [ASSET_ID]: sum.toString() },
      waiting: v.incoming.filter((n) => n.asset === a.asset).map((n) => ({ id: n.commitment.toString(), amount: n.amount.toString() })),
    };
  },

  /** Whether Gloam's relay sends for this account's vault now, and the vault's cash-out fee (null when it can't be read). */
  'stellar.relay': async (req: Req) => {
    const a = accountOf(req.id);
    const [res, bps] = await Promise.all([
      fetch(`${location.origin}/api/stellar/relay`, { cache: 'no-store', signal: AbortSignal.timeout(20_000) }).then((r) => (r.ok ? r.json() : null), () => null) as Promise<{
        ok?: unknown;
        networks?: { network?: unknown; vault?: unknown; on?: unknown; funded?: unknown }[];
      } | null>,
      cashOutFeeBps(a.vault).catch(() => null),
    ]);
    // A relay on another vault than this account's can't send for it.
    const row = res?.ok === true && Array.isArray(res.networks) ? res.networks.find((n) => n.network === a.vault.network && n.vault === a.vault.contract) : undefined;
    return { on: row?.on === true, funded: row?.funded === true, cashOutFeeBps: bps };
  },

  'stellar.pay': async (req: Req) => {
    const a = accountOf(req.id);
    assetOf(req.asset);
    return move(a, { kind: 'pay', tag: payee(a, req.to), amount: amountOf(req.amount, stellarNet(a.vault.network).maxSend) });
  },

  /** Up to 25 people in one transaction with one proof: all of them are paid or none is. */
  'stellar.payTeam': async (req: Req) => {
    const a = accountOf(req.id);
    if (!a.vault.payroll) throw new Error("This vault doesn't take payrolls.");
    const list = Array.isArray(req.people) ? (req.people as { to?: unknown; amount?: unknown }[]) : [];
    if (!list.length || list.length > MAX_LINES) throw new Error(`Pay from 1 to ${MAX_LINES} people at a time.`);
    const { maxSend } = stellarNet(a.vault.network);
    const most = maxSend < MAX_LINE_AMOUNT ? maxSend : MAX_LINE_AMOUNT;
    const people = list.map((p) => ({ tag: payee(a, p?.to), amount: amountOf(p?.amount, most) }));
    return move(a, { kind: 'payroll', people, amount: people.reduce((s, p) => s + p.amount, 0n) });
  },

  /** Cash out to a public Stellar account. `feeBps`: the fee the review showed; past it nothing is sent. */
  'stellar.cashOut': async (req: Req) => {
    const a = accountOf(req.id);
    assetOf(req.asset);
    const amount = amountOf(req.amount, stellarNet(a.vault.network).maxSend);
    let to: string;
    try {
      to = validateAddress(String(req.to ?? '').trim());
    } catch {
      throw new Error("That isn't a Stellar address. Nothing was sent.");
    }
    const feeBps = Number(req.feeBps);
    if (!Number.isSafeInteger(feeBps) || feeBps < 0 || feeBps > 100) throw new Error('Read the fee again, then cash out. Nothing was sent.');
    const can = await canReceive(a.vault, SYMBOL, to);
    if (can !== 'yes') throw new Error(can === 'not open' ? "That Stellar account isn't open yet, so it can't be paid. Nothing was sent." : "That Stellar account hasn't added USDC, so it can't be paid. Nothing was sent.");
    const r = await move(a, { kind: 'cash', amount, to, feeBps });
    const fee = cashOutFee(amount, feeBps);
    return { ...r, fee: fee.toString(), out: (amount - fee).toString() };
  },

  /** Accept one payment that waits: it moves into a note only this account can spend. */
  'stellar.accept': async (req: Req) => {
    const a = accountOf(req.id);
    const v = await statement(a.keys);
    const note = v.incoming.find((n) => n.asset === a.asset && n.commitment.toString() === req.payment);
    if (!note) throw new Error('That payment is not waiting any more. Refresh to see it.');
    return { ...sent(a, await run(a, { kind: 'secure', symbol: SYMBOL, amount: note.amount, commitment: note.commitment })), amount: note.amount.toString() };
  },

  /**
   * What the account did, newest first. The hour and the transaction come from one
   * list of every record in the vault, the same for whoever reads it: no node or
   * server is asked about one of this account's own.
   */
  'stellar.history': async (req: Req) => {
    const a = accountOf(req.id);
    const [v, times] = await Promise.all([statement(a.keys), recordTimes(a.vault).catch(() => null)]);
    return {
      rows: v.activity
        .filter((r) => r.asset === a.asset)
        .map((r, i) => {
          const id = r.record ? activityId(r.record) : null;
          const at = id ? timeOf(times, id) : null;
          return {
            key: `${id ?? `${r.label}-${r.ledger}-${i}`}${r.note !== undefined ? `:${r.note}` : ''}`,
            label: r.label,
            ledger: r.ledger,
            amount: r.amount.toString(),
            status: r.status ?? null,
            party: r.party ?? null,
            people: r.payroll ?? null,
            at: at?.at ?? null,
            tx: at?.tx ?? null,
          };
        }),
    };
  },

  'stellar.close': (req: Req) => {
    if (typeof req.id === 'string') accounts.delete(req.id);
    return { closed: true };
  },
};
