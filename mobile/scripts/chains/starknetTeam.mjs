/**
 * A payday from a private account on Starknet, as gloam.trade pays one
 * (lib/starknetPrivacy/payrollSession): one proof pays several people and lands
 * whole or not at all. Gloam's relay sends it for a fee taken inside the proof.
 *
 * In steps, so the phone has a payment written down before it goes out
 * (src/money/payrollStarknet.ts):
 *  - teamBuild makes the proof and says which notes it spends, the change it
 *    makes, who gets what and the block it was proven at, which is how it is
 *    known again. Nothing is sent; the proof stays in this page.
 *  - teamSend hands it to Gloam's relay and gives back its transaction. It
 *    doesn't wait: the phone writes the transaction down first.
 *  - teamLook says what became of one, from what teamBuild said of it alone, so
 *    it answers after the page or the app was closed too.
 *  - teamDrop forgets one that was never sent.
 *  - teamLink makes a claim link and sends nothing. teamLinkOpen opens its
 *    one-time account, which has to be open before it is paid.
 */
import {
  STARKNET_ASSETS,
  STARKNET_MAINNET_POOL,
  STARKNET_MAX_ACTIONS,
  STARKNET_PAY_MANY_MAX,
  StarknetError,
  StarknetFeeChangedError,
  closeStarknetAccount,
  newStarknetClaimSecret,
  openStarknetAccount,
  readStarknetClaimBody,
  registerStarknetAccount,
  sameStarknetAddress,
  starknetClaimAccountSeed,
  starknetClaimLinkUrl,
  starknetNewClaimSeed,
  // exported by scripts/vendor-chains.mjs
  starknetSteps,
  starknetTxStatus,
} from '@gloamtrade/sdk/starknet';

/** The relay took nothing and will in a moment: the same proof goes again (the SDK's own list). */
const AGAIN = new Set(['relay_busy', 'upstream_unavailable']);
const AGAIN_TIMES = 3;
/** Blocks behind the head that notes are read at, so the index has got there. */
const READ_BEHIND = 2;
/** And blocks past the last one it could land in before it is said that it never did. */
const MARGIN = 5;
const FELT = /^0x[0-9a-f]{1,64}$/;
const CHANGE = /^0x[0-9a-f]{1,64}:\d+$/;
const DIGITS = /^\d+$/;
const TX = /^0x[0-9a-fA-F]{1,64}$/;

const hex = (v) => `0x${BigInt(v).toString(16)}`;
const long = (v) => `0x${BigInt(v).toString(16).padStart(64, '0')}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const slow = () => new Error('Starknet is slow to answer. Try again.');

/** How many of the first `n` go in one proof: aim under the relay's cap, then step down. */
export async function fits(n, actionsFor, cap = STARKNET_MAX_ACTIONS) {
  for (;;) {
    if (n <= 0) return 0;
    const used = await actionsFor(n);
    if (used <= cap) return n;
    if (n === 1) return 0;
    n = Math.max(1, Math.min(n - 1, Math.floor((n * cap) / used)));
  }
}

/** Who got what, by account: someone paid twice in one transaction is one total, as the history gives it. */
function totals(pays) {
  const out = new Map();
  for (const [to, amount] of pays) out.set(BigInt(to), (out.get(BigInt(to)) ?? 0n) + BigInt(amount));
  return out;
}

/** Whether one transaction of the account's history pays exactly these people these amounts, whoever made it. */
export function paysThese(t, assetId, pays) {
  const sent = t.actions.filter((a) => a.type === 'transferSent');
  if (!sent.length || !pays.length || !sent.every((a) => a.asset === assetId && a.other && a.amount)) return false;
  const got = totals(sent.map((a) => [a.other, a.amount]));
  const want = totals(pays);
  return got.size === want.size && [...want].every(([to, amount]) => got.get(to) === amount);
}

/**
 * What the notes say of a proof at one block. `spent`: its money was, and they
 * can't say by what. A note's name is made from its place, not from what is in
 * it, so another payment made from the same balance (on another phone) gives its
 * change the same name, and the same amount too when it was as large. Only with
 * another amount does it say something: that place is taken, so this one can
 * never land.
 */
export function readNotes(b, unspent, at, validity) {
  if (b.spends.some((id) => !unspent.has(id))) {
    for (const c of b.change) {
      const [id, amount] = c.split(':');
      if (unspent.has(id) && unspent.get(id) !== amount) return 'dropped';
    }
    return 'spent';
  }
  // All of it unspent at a block past the last one it could land in.
  return at > b.provedAt + validity + MARGIN ? 'dropped' : 'pending';
}

/** `d`: the page's own open accounts and their history (./entry.mjs). */
export function starknetTeam(d) {
  /** Proven and not sent yet, by a name of their own. */
  const built = new Map();
  let validity = null;

  /** Unspent notes of one token at a block: name to amount. */
  async function notesAt(account, token, at) {
    const w = await starknetSteps.wired(account);
    const got = await w.transfers.discoverNotes({ tokens: [BigInt(token.address)], blockIdentifier: at });
    return noteMap(got.notes, token);
  }
  const noteMap = (notes, token) => new Map((notes.get(token.address) ?? []).map((n) => [hex(n.id), String(n.amount)]));

  /** For how many blocks after the one it was made at the pool takes a proof. */
  async function proofWindow(account) {
    if (validity === null) {
      const w = await starknetSteps.wired(account);
      const r = await w.provider.callContract({ contractAddress: STARKNET_MAINNET_POOL, entrypoint: 'get_proof_validity_blocks', calldata: [] });
      const n = Number(BigInt(r[0] ?? '0x0'));
      if (!Number.isSafeInteger(n) || n <= 0) throw slow();
      validity = n;
    }
    return validity;
  }

  /** How each can be paid: closed (no private account), first (it shows their private account) or ready. */
  async function reachOf(account, token, owners) {
    const reach = {};
    const queue = [...new Set(owners)];
    const worker = async () => {
      for (let a = queue.shift(); a !== undefined; a = queue.shift()) reach[a] = await starknetSteps.requirement(account, a, token);
    };
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
    return reach;
  }

  async function canPay(req) {
    const account = d.accountOf(req.id);
    const token = d.assetOf(account, req.asset);
    const owners = (Array.isArray(req.owners) ? req.owners : []).map((o) => d.target(account, o));
    return { reach: await reachOf(account, token, owners) };
  }

  function claimOf(account, link) {
    const m = /#sn=([1-9A-HJ-NP-Za-km-z]+)$/.exec(String(link ?? ''));
    const claim = m && readStarknetClaimBody(m[1]);
    if (!claim || claim.network !== account.network) throw new Error('A claim link in this payday can’t be read. Nothing was sent.');
    return claim;
  }

  /** The link's one-time account, for as long as `run` takes. */
  async function withLink(account, claim, run) {
    const seed = await starknetClaimAccountSeed(claim);
    const { baseUrl, pollMs, confirmMs } = starknetSteps.live(account).opts;
    let one;
    try {
      one = await openStarknetAccount({ seed, network: account.network, baseUrl, pollMs, confirmMs });
    } finally {
      seed.fill(0);
    }
    try {
      return await run(one);
    } finally {
      closeStarknetAccount(one);
    }
  }

  /** Where one of them is paid. A link has to be for this amount, and its account the one written down. */
  async function destination(account, token, x, amount) {
    if (x.link === undefined) return d.target(account, x.to);
    const claim = claimOf(account, x.link);
    const listed = STARKNET_ASSETS[account.network][claim.token];
    if (!listed || !sameStarknetAddress(listed.address, token.address) || claim.amount !== amount) throw new Error('A claim link in this payday doesn’t match it. Nothing was sent.');
    return withLink(account, claim, (one) => {
      if (!sameStarknetAddress(one.address, String(x.to ?? ''))) throw new Error('A claim link in this payday doesn’t match its account. Nothing was sent.');
      return one.address;
    });
  }

  async function teamBuild(req) {
    const { wired, live, checkRelay, needOpen, settle, spentSince, execOpts, serverActions } = starknetSteps;
    const account = d.accountOf(req.id);
    const token = d.assetOf(account, req.asset);
    const people = Array.isArray(req.people) ? req.people : [];
    if (!people.length || people.length > STARKNET_PAY_MANY_MAX) throw new Error(`A payday goes out up to ${STARKNET_PAY_MANY_MAX} people at a time.`);
    let list = [];
    let after = 0;
    for (const x of people) {
      const amount = d.amountOf(x.amount);
      list.push({ to: await destination(account, token, x, amount), amount, link: x.link !== undefined });
      if (Number.isSafeInteger(x.openedAt)) after = Math.max(after, x.openedAt);
    }
    // Someone in it twice is paid the second time in the next one.
    const twice = list.findIndex((p, i) => list.slice(0, i).some((q) => sameStarknetAddress(q.to, p.to)));
    if (twice > 0) list = list.slice(0, twice);

    let base;
    try {
      base = await checkRelay(account, token, BigInt(req.maxFee));
    } catch (e) {
      if (e instanceof StarknetFeeChangedError && e.fee !== null) return { state: 'fee', fee: e.fee.toString() };
      throw e;
    }
    await needOpen(account, token);
    const reach = await reachOf(account, token, list.map((p) => p.to));
    const closed = list.filter((p) => reach[p.to] === 'closed');
    if (closed.some((p) => p.link)) throw new Error('A claim link’s account isn’t open on Starknet yet. Carry on in a minute.');
    if (closed.length) return { state: 'closed', to: closed.map((p) => p.to) };

    // Where it is proven: past the last thing this account did, past the links' accounts opening, and with
    // nothing it would spend spent since, here or on another device.
    const at = await settle(account, undefined, true, async (b) => b >= after && !(await spentSince(account, b, token)));
    const links = (n) => BigInt(list.slice(0, n).filter((p) => p.link).length);
    // A link holds its claim's fee on top; the relay takes this proof's fee and one per link it opened.
    const pays = (n) => list.slice(0, n).map((p) => ({ recipient: p.to, amount: p.link ? p.amount + base : p.amount }));
    const toRelay = (n) => base * (1n + links(n));
    const before = await notesAt(account, token, at);
    const have = [...before.values()].reduce((t, v) => t + BigInt(v), 0n);
    const need = pays(list.length).reduce((t, p) => t + p.amount, 0n) + toRelay(list.length);
    if (need > have) return { state: 'short', have: have.toString(), need: need.toString() };

    const w = await wired(account);
    const make = (n) => {
      const tb = w.transfers.build(execOpts(at, { autoSelectNotes: 'naive' })).with(token.address).transfer(...pays(n));
      if (toRelay(n) > 0n) tb.withdraw({ recipient: live(account).relay.relayer, amount: toRelay(n) });
      return tb.surplusTo(account.address);
    };
    // Run on the pool first, with no proof made: one the relay would refuse for its size is never made.
    const count = await fits(list.length, async (n) => {
      const used = await serverActions((await make(n).simulate({ node: w.provider })).callAndProof.call);
      if (used === null) throw new Error('This payment couldn’t be checked before sending, so it wasn’t sent.');
      return used;
    });
    if (!count) return { state: 'too_big' };
    const r = await make(count).execute();
    const left = noteMap(r.registry.notes, token);
    const spends = [...before.keys()].filter((id) => !left.has(id));
    const change = [...left].filter(([id]) => !before.has(id)).map(([id, amount]) => `${id}:${amount}`);
    // Without what it spends, nobody could say later what became of it.
    if (!spends.length) throw new Error('This payment couldn’t be checked before sending, so it wasn’t sent.');
    const batch = hex(crypto.getRandomValues(new Uint8Array(16)).reduce((t, x) => (t << 8n) | BigInt(x), 0n));
    for (const [k, b] of built) if (b.id === req.id) built.delete(k);
    built.set(batch, { id: req.id, call: r.callAndProof.call, proof: r.callAndProof.proof });
    return {
      state: 'built',
      batch,
      count,
      spends,
      change,
      provedAt: at,
      pays: pays(count).map((p) => [long(p.recipient), p.amount.toString()]),
      fee: (base * (1n + 2n * links(count))).toString(),
      first: list.slice(0, count).some((p) => !p.link && reach[p.to] === 'first'),
    };
  }

  /**
   * Hands a proven one over. `refused`: the relay took nothing, so nobody in it
   * was paid; when it only had enough for this minute, the proof stays here to go
   * again as it is. Any error is a lost answer: only teamLook says what became of it.
   */
  async function teamSend(req) {
    const account = d.accountOf(req.id);
    const b = built.get(req.batch);
    if (!b || b.id !== req.id) throw new Error('That payment is not in this page any more.');
    for (let tries = 0; ; tries++) {
      try {
        const tx = await starknetSteps.relayPost(starknetSteps.live(account).opts, [b.call], b.proof);
        built.delete(req.batch);
        d.moved(req.id);
        return { state: 'pending', signature: long(tx) };
      } catch (e) {
        if (!(e instanceof StarknetError) || e.maybeSent) {
          built.delete(req.batch);
          throw e;
        }
        if (AGAIN.has(e.code) && tries < AGAIN_TIMES) {
          await wait(2_000 * 2 ** tries);
          continue;
        }
        // "That's all for today" is not over in a minute.
        const minute = e.code === 'rate_limited' && !/today/i.test(e.message);
        if (!minute) built.delete(req.batch);
        const message = e instanceof StarknetFeeChangedError ? 'Gloam’s fee on Starknet just changed, so nothing was sent. Carry on to see it.' : e.code === 'not_relayable' ? 'Gloam’s relay didn’t take that payment, so nobody in it was paid. Carry on to make it again.' : e.message;
        return { state: 'refused', status: minute ? 429 : 400, message };
      }
    }
  }

  async function teamDrop(req) {
    built.delete(req.batch);
    return { dropped: true };
  }

  /** The transaction that paid these people, from the account's own history since the proof. Null when it isn't there. */
  async function inHistory(req, assetId, b) {
    const { txs, done } = await d.history(req.id);
    const mine = txs.find((t) => t.block > b.provedAt && paysThese(t, assetId, b.pays));
    if (mine) return { tx: long(mine.tx) };
    // Read back past the proof's own block, so there is none.
    return done || txs.some((t) => t.block <= b.provedAt) ? null : undefined;
  }

  /**
   * What became of a payment handed over (or about to be): by its transaction,
   * else by its notes at a block the index has read. When its money was spent, the
   * account's own history says whether it was by this one. `dropped`: it never
   * landed and never can. `unknown`: its money was spent and nothing says by what,
   * long after it could still land; it must not be sent again. What can't be told
   * just now is an error, and it stays open.
   */
  async function teamLook(req) {
    const account = d.accountOf(req.id);
    const token = d.assetOf(account, req.asset);
    const b = {
      spends: (Array.isArray(req.spends) ? req.spends : []).map(String),
      change: (Array.isArray(req.change) ? req.change : []).map(String),
      pays: Array.isArray(req.pays) ? req.pays : [],
      provedAt: req.provedAt,
    };
    const signature = req.signature === undefined ? null : String(req.signature);
    if (
      !b.spends.length || !b.spends.every((x) => FELT.test(x)) || !b.change.every((x) => CHANGE.test(x)) || !Number.isSafeInteger(b.provedAt) || b.provedAt <= 0 ||
      !b.pays.length || !b.pays.every((p) => Array.isArray(p) && TX.test(p[0]) && DIGITS.test(p[1])) || (signature !== null && !TX.test(signature))
    )
      throw new Error('That is not a payment from this account.');
    const s = starknetSteps.live(account);
    const landed = (block, tx) => {
      s.lastBlock = Math.max(s.lastBlock, block);
      d.moved(req.id);
      return { state: 'landed', signature: tx };
    };
    try {
      if (signature) {
        const st = await starknetTxStatus(signature, s.opts);
        if (st.state === 'accepted') return landed(st.block, signature);
        if (st.state === 'reverted') return { state: 'failed' };
      }
      const w = await starknetSteps.wired(account);
      const at = (await w.provider.getBlockNumber()) - READ_BEHIND;
      if (!Number.isSafeInteger(at) || at < b.provedAt) throw slow();
      const window = await proofWindow(account);
      // At a block by its number: an index that isn't there yet says so, where its "latest" would quietly be an older one.
      const said = readNotes(b, await notesAt(account, token, at), at, window);
      if (said !== 'spent') return { state: said };
      const found = await inHistory(req, token.id, b);
      if (found) return landed(at, found.tx);
      // Too soon to say: it may be in a block the history doesn't have yet.
      if (at <= b.provedAt + window + MARGIN) return { state: 'pending' };
      if (found === undefined) throw slow();
      return { state: 'unknown' };
    } catch (e) {
      // The index and the node fail in words nobody should have to read.
      if (e instanceof StarknetError && e.code !== 'failed') throw e;
      throw slow();
    }
  }

  /** A new claim link of `amount`, as the SDK makes one. Nothing is sent: it is the only copy of its account's key. */
  async function teamLink(req) {
    const account = d.accountOf(req.id);
    const token = d.assetOf(account, req.asset);
    const amount = d.amountOf(req.amount);
    if (amount >= 1n << 64n) throw new Error('That is more than a link can hold.');
    const secret = newStarknetClaimSecret();
    const { seed, tag } = await starknetNewClaimSeed(secret, account.network);
    seed.fill(0);
    const claim = { network: account.network, token: STARKNET_ASSETS[account.network].findIndex((t) => sameStarknetAddress(t.address, token.address)), amount, secret, ...tag };
    const url = starknetClaimLinkUrl(claim, starknetSteps.live(account).opts.baseUrl);
    const address = await withLink(account, claim, (one) => one.address);
    secret.fill(0);
    return { url, address: long(address) };
  }

  /** Puts a link's one-time account on Starknet (Gloam pays) and says the block it is open from. Asked twice, it says so again. */
  async function teamLinkOpen(req) {
    const account = d.accountOf(req.id);
    return withLink(account, claimOf(account, req.link), async (one) => {
      await registerStarknetAccount(one);
      const w = await starknetSteps.wired(one);
      return { block: starknetSteps.live(one).lastBlock || (await w.provider.getBlockNumber()) };
    });
  }

  /** Closing an account forgets what was built from it. */
  const forget = (id) => {
    for (const [k, b] of built) if (b.id === id) built.delete(k);
  };

  return {
    ops: {
      'starknet.canPay': canPay,
      'starknet.teamBuild': teamBuild,
      'starknet.teamSend': teamSend,
      'starknet.teamDrop': teamDrop,
      'starknet.teamLook': teamLook,
      'starknet.teamLink': teamLink,
      'starknet.teamLinkOpen': teamLinkOpen,
    },
    forget,
  };
}
