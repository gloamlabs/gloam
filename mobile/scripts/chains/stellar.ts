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
import { linkAccount, readHolding } from '../../../app/src/lib/stellarPrivate/claim';
import { claimBody, claimUrl, linkProblem, newClaimSecret, readClaimBody, unlockClaimBody, type StellarLink } from '../../../app/src/lib/stellarPrivate/claimLink';
import { ChainRejected } from '../../../app/src/lib/stellarPrivate/confirmation';
import { currentVault, type StellarVault } from '../../../app/src/lib/stellarPrivate/deployment';
import { canReceive, circuitForIntent, cashOutFee, cashOutFeeBps, execute, statement, vaultHistory, type Intent } from '../../../app/src/lib/stellarPrivate/flow';
import { openAccount, recipient, type Keys } from '../../../app/src/lib/stellarPrivate/keys';
import { makeMove, type Move } from '../../../app/src/lib/stellarPrivate/moves';
import { MAX_LINES, MAX_LINE_AMOUNT } from '../../../app/src/lib/stellarPrivate/payrollMessage';
import type { Circuit } from '../../../app/src/lib/stellarPrivate/pins';
import { loadFiles, proveLocal } from '../../../app/src/lib/stellarPrivate/proofEngine';
import { ledgerClock } from '../../../app/src/lib/stellarPrivate/ledgerTime';
import { REQUEST_KEY, requestBodyFromHash } from '../../../app/src/lib/stellarPrivate/links';
import { readRequest, requestLinks } from '../../../app/src/lib/stellarPrivate/requestLink';
import { activityId, recordTimes, timeOf } from '../../../app/src/lib/stellarPrivate/recordTimes';
import { httpRelay, RelayRefused, type StellarRelay } from '../../../app/src/lib/stellarPrivate/relayClient';
import { stellarNet, stellarTx, type StellarNetwork } from '../../../app/src/lib/stellarNet';
import { validateAddress } from '../../../app/src/lib/stellarWallet';
import { MISTYPED_LINK, WRONG_PHRASE, stellarLinkBody } from '../../src/money/chains/claimLinks';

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
  // Overlap fetching verified public files with the live history read.
  // filesFor evicts failed fetches and the actual job selects its own circuit.
  void filesFor(circuitForIntent(intent));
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
    // Moving its own money together pays nobody, and a link's money is claimed once however often it is asked for.
    const pays = intent.kind !== 'arrange' && intent.kind !== 'claim';
    if (handed && pays && !(e instanceof RelayRefused) && !(e instanceof ChainRejected)) throw Object.assign(new Error((e as Error)?.message ?? String(e)), { maybeSent: true });
    throw e;
  }
}

async function move(a: Account, m: Move) {
  const read = async () => (await statement(a.keys)).notes;
  // makeMove already reads and checks the current balance before its first
  // step. Keep its re-reads after joins and execute's final vault check.
  const hash = await makeMove({ symbol: SYMBOL, asset: a.asset, read, run: (intent) => run(a, intent) }, m);
  return sent(a, hash);
}

const sent = (a: Account, hash: string | null) => ({ txHash: hash, explorer: hash ? stellarTx(a.vault.network, hash) : null });

/** Why `to` can't be paid privately from this account, or null: it takes a whole private address on this account's network, not its own. */
function payProblem(a: Account, to: string): string | null {
  if (/^G[A-Z2-7]{55}$/.test(to)) return "That's a public Stellar address. Ask for their private one, or cash out to it.";
  try {
    recipient(to, a.vault);
  } catch {
    return `That isn't a whole Gloam private address on ${stellarNet(a.vault.network).label}.`;
  }
  return to === a.keys.tag ? "That's your own private address." : null;
}

/** Why a cash out can't go to `to`, or null. The network says whether the account is open, takes USDC, and needs no memo. */
async function outProblem(a: Account, to: string): Promise<string | null> {
  if (/^M[A-Z2-7]{68}$/.test(to)) return "Addresses that start with M don't work here. Use one that starts with G.";
  try {
    validateAddress(to);
  } catch {
    return "That isn't a Stellar address.";
  }
  const can = await canReceive(a.vault, SYMBOL, to);
  if (can === 'not open') return "That Stellar account isn't open yet, so it can't be paid.";
  if (can === 'not added') return "That Stellar account hasn't added USDC, so it can't be paid.";
  if (can === 'needs memo') return "That address needs a memo, as exchanges' do, and a cash out can't carry one. Cash out to your own wallet, then send it on.";
  return null;
}

const nothingSent = (problem: string) => new Error(`${problem} Nothing was sent.`);

/** The payee of a private payment. */
function payee(a: Account, raw: unknown): string {
  const to = String(raw ?? '').trim();
  const problem = payProblem(a, to);
  if (problem) throw nothingSent(problem);
  return to;
}

/** The claim link in `text`, on `vault`. Says why it can't be used here: cut short, another network's, or an older vault's. */
function linkOn(vault: StellarVault | null, text: unknown): StellarLink {
  const body = stellarLinkBody(String(text ?? ''));
  const link = body && readClaimBody(body);
  if (!link) throw new Error(MISTYPED_LINK);
  const problem = linkProblem(link.claim ?? link.locked, vault);
  if (problem) throw new Error(problem);
  return link;
}

/** The secret of an unlocked link. */
function secretIn(vault: StellarVault, text: unknown) {
  const link = linkOn(vault, text);
  if (!link.claim) throw new Error('That link is locked. Open it with its phrase first.');
  return link.claim;
}

/** The vault a link is read on: the open account's, or mainnet's when none is. */
const linkVault = (id: unknown) => (typeof id === 'string' ? accountOf(id).vault : currentVault('mainnet'));

/** Links this page tried to claim and got no answer for. One found empty after may have reached this account. */
const claimsLeftOpen = new Set<string>();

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

  /**
   * Whether an address can be paid (or cashed out to), as soon as it is typed: why not, or null.
   * A node that doesn't answer isn't a reason to stop: it is read again before anything is sent.
   */
  'stellar.destination': async (req: Req) => {
    const a = accountOf(req.id);
    const to = String(req.to ?? '').trim();
    return { problem: req.kind === 'pay' ? payProblem(a, to) : await outProblem(a, to).catch(() => null) };
  },

  /**
   * This account's private address as a link that opens Pay filled in, asking for `amount` or for any.
   * `qr` is the same link in digits, which a QR code packs tighter: the address alone is too long for one.
   */
  'stellar.request': async (req: Req) => {
    const a = accountOf(req.id);
    const amount = req.amount === undefined ? null : amountOf(req.amount, stellarNet(a.vault.network).maxSend);
    return requestLinks({ to: a.keys.tag, amount, note: String(req.note ?? ''), name: String(req.name ?? '') }, a.vault);
  },

  /** Such a link (scanned or pasted) back to who it asks to be paid. */
  'stellar.readRequest': async (req: Req) => {
    const a = accountOf(req.id);
    const text = String(req.text ?? '').trim();
    const from = text.indexOf(`#${REQUEST_KEY}=`);
    const body = from < 0 ? null : requestBodyFromHash(text.slice(from));
    if (!body) throw new Error("That isn't a payment link for Stellar.");
    const r = readRequest(body, a.vault);
    if (!r.ok) {
      throw new Error(
        {
          damaged: 'That link is cut off or damaged. Ask them to send it again.',
          unknown: 'That link is from a newer Gloam. Update the app and try again.',
          network: `That link is for another Stellar network, not ${stellarNet(a.vault.network).label}.`,
          vault: 'That link holds an address from an earlier Gloam vault on Stellar. Ask them for a new one.',
        }[r.why],
      );
    }
    const { to, amount, note, name } = r.request;
    return { to, amount: amount?.toString() ?? null, note, name };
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
    const to = String(req.to ?? '').trim();
    const feeBps = Number(req.feeBps);
    if (!Number.isSafeInteger(feeBps) || feeBps < 0 || feeBps > 100) throw new Error('Read the fee again, then cash out. Nothing was sent.');
    const problem = await outProblem(a, to);
    if (problem) throw nothingSent(problem);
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
   * server is asked about one of this account's own. A record older than the list gets
   * its day off the line between two ledgers that are the same for everyone (`exact` false).
   */
  'stellar.history': async (req: Req) => {
    const a = accountOf(req.id);
    const [v, times] = await Promise.all([statement(a.keys), recordTimes(a.vault).catch(() => null)]);
    const rows = v.activity
      .filter((r) => r.asset === a.asset)
      .map((r) => {
        const id = r.record ? activityId(r.record) : null;
        return { r, id, at: id ? timeOf(times, id) : null };
      });
    const day = rows.some((x) => !x.at) ? await ledgerClock(a.vault).catch(() => null) : null;
    return {
      rows: rows.map(({ r, id, at }, i) => ({
        key: `${id ?? `${r.label}-${r.ledger}-${i}`}${r.note !== undefined ? `:${r.note}` : ''}`,
        label: r.label,
        ledger: r.ledger,
        amount: r.amount.toString(),
        status: r.status ?? null,
        payment: r.status === 'open' && r.note !== undefined ? r.note.toString() : null,
        party: r.party ?? null,
        people: r.payroll ?? null,
        at: at?.at ?? day?.(r.ledger) ?? null,
        exact: at !== null,
        tx: at?.tx ?? null,
      })),
    };
  },

  /**
   * What a claim link holds now, read from the vault's whole history as any
   * account reads its own. Locked, only what it was made for.
   */
  'stellar.readLink': async (req: Req) => {
    const vault = linkVault(req.id);
    const link = linkOn(vault, req.link);
    const { amount } = link.claim ?? link.locked;
    if (!link.claim) return { locked: true, asset: ASSET_ID, amount: amount.toString() };
    const keys = linkAccount(link.claim.secret, vault!);
    // An open account has already read most of the history.
    const history = await vaultHistory(typeof req.id === 'string' ? accountOf(req.id).keys : keys);
    const h = await readHolding(keys, history, vault!.assets[SYMBOL]!);
    return { locked: false, asset: ASSET_ID, amount: amount.toString(), holds: h.amount.toString(), used: h.used };
  },

  /** A locked link opened with its phrase: the same link, unlocked. The phrase is used here and kept nowhere. */
  'stellar.unlockLink': async (req: Req) => {
    const vault = linkVault(req.id);
    const link = linkOn(vault, req.link);
    if (link.claim) return { link: claimUrl(link.body) };
    const opened = await unlockClaimBody(link.body, String(req.phrase ?? ''));
    if (!opened) throw new Error(WRONG_PHRASE);
    return { link: claimUrl(claimBody(vault!, opened.amount, opened.secret)) };
  },

  /**
   * Everything a link holds, moved into notes only this account can spend: from
   * then on nobody who has the link can touch it. One move per payment in it,
   * almost always one. Taking a link back is the same, into the account that made it.
   */
  'stellar.claimLink': async (req: Req) => {
    const a = accountOf(req.id);
    const claim = secretIn(a.vault, req.link);
    const link = linkAccount(claim.secret, a.vault);
    const h = await readHolding(link, await vaultHistory(a.keys), a.asset);
    if (!h.notes.length) return { state: !h.used ? 'empty' : claimsLeftOpen.has(link.tag) ? 'gone' : 'used' };
    const moved: { amount: string; txHash: string | null; explorer: string | null }[] = [];
    for (const n of h.notes) {
      try {
        moved.push({ amount: n.amount.toString(), ...sent(a, await run(a, { kind: 'claim', symbol: SYMBOL, amount: n.amount, commitment: n.commitment, link })) });
      } catch (e) {
        if (!(e instanceof RelayRefused) && !(e instanceof ChainRejected)) claimsLeftOpen.add(link.tag);
        // What already moved is this account's: said as claimed. What is left stays in the link.
        if (moved.length) break;
        throw e;
      }
    }
    return { state: 'claimed', moved };
  },

  /** A new claim link for `amount`. Nothing is sent: the app keeps the link first, then lets it go. */
  'stellar.linkStart': async (req: Req) => {
    const a = accountOf(req.id);
    const amount = amountOf(req.amount, stellarNet(a.vault.network).maxSend);
    const secret = newClaimSecret();
    try {
      // Its account's whole address is long (it carries a post-quantum key); the check at its end names it.
      const name = linkAccount(secret, a.vault).tag.split('.').at(-1)!;
      return { url: claimUrl(claimBody(a.vault, amount, secret)), address: `xlm-link-${name}`, amount: amount.toString() };
    } finally {
      secret.fill(0);
    }
  },

  /**
   * Pay a link made by linkStart: an ordinary private payment to its one-time
   * account. `not_sent` when that payment surely doesn't exist, so the link can
   * be forgotten. After any other failure it is kept: the vault says later
   * whether it was paid, and its secret is the only key to what it holds.
   */
  'stellar.linkGo': async (req: Req) => {
    const a = accountOf(req.id);
    const claim = secretIn(a.vault, req.link);
    const { tag } = linkAccount(claim.secret, a.vault);
    try {
      return { state: 'landed', ...(await move(a, { kind: 'pay', tag, amount: claim.amount })) };
    } catch (e) {
      const err = e as Error & { maybeSent?: boolean };
      // The relay had this one and says it couldn't send it: not a promise that it never lands.
      if (err.maybeSent || (e instanceof RelayRefused && e.code === 'relay_failed')) throw e;
      return { state: 'not_sent', message: err.message };
    }
  },

  'stellar.close': (req: Req) => {
    if (typeof req.id === 'string') accounts.delete(req.id);
    return { closed: true };
  },
};
