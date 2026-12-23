/**
 * Claim links on Starknet, wired to the page's sessions
 * (lib/starknetPrivacy/session): the link's one-time account is a session of
 * its own, opened from the link's secret, its proofs made through Gloam's
 * prover and every transaction sent by Gloam's relay, as any private account's.
 *
 *  - Making one (payroll's link step, lib/starknetPrivacy/payroll): keep it
 *    under Sent links first, then open its account: the relay deploys it, and
 *    its open (viewing key and its own channel) is its first proof. The
 *    payment into it rides the sender's proof (lib/starknetPrivacy/payrollSession).
 *    Create link can take a spare instead (lib/starknetPrivacy/spareLink): a
 *    link whose account was deployed and opened ahead, so only the payment runs.
 *  - Claiming it, or taking it back: the link's account pays the claimer's
 *    own account what it holds, less Gloam's fee (claimAll).
 */
import { keysFromSeed } from "./account";
import { hasPhrase } from "@/lib/claimLock";
import { bytesOf, linkAccountSeed, lockClaimBody, newClaimSecret, newLinkSeed, hexOf, type StarknetLinkKey } from "./claimLink";
import { claimAll, type ClaimResult, type LinkHolding } from "./claim";
import { sameStarknetAddress, type StarknetNetworkConfig, type StarknetToken } from "./config";
import type { PayrollDeps } from "./payroll";
import { StarknetSession, relayFee, type StarknetRelayInfo, type StepReporter } from "./session";
import { sentLinkKey, sentLinkOpenBlock, type SentLinksStore } from "./sentLinks";
import { SpareGone, spareLinks, webLocks, type SpareLinks, type SpareLocks, type SpareStore, type StarknetSpareLink } from "./spareLink";

/**
 * The one-time account of a link, as a session. Its keys stay in this object.
 * A link's account is the one its seed version gives on `cfg`'s network (claimLink linkAccountSeed).
 */
export async function linkSession(cfg: StarknetNetworkConfig, relay: StarknetRelayInfo, origin: string, link: StarknetLinkKey, pollMs?: number): Promise<StarknetSession> {
  const seed = await linkAccountSeed(link, cfg.network);
  try {
    return new StarknetSession(cfg, await keysFromSeed(seed, 0, cfg.accountClassHash), relay, origin, pollMs);
  } finally {
    seed.fill(0);
  }
}

/** What a link's account holds: open (deployed and registered) and its private balance. */
export async function readLink(a: StarknetSession, token: StarknetToken): Promise<LinkHolding> {
  if (!(await a.deployed())) return { open: false, balance: 0n };
  if (!(await a.ready(token))) return { open: false, balance: 0n };
  return { open: true, balance: await a.privateBalance(token) };
}

/** Steps a claim reports: 0 waiting for Starknet, 1 claiming privately (the session's pay). */
export const CLAIM_STEPS = ["Waiting for Starknet", "Claiming privately"];

/**
 * Move what the link holds into `to` (the claimer's own private account, or
 * the sender's to take it back), less Gloam's fee for the move.
 */
export async function claimInto(a: StarknetSession, to: string, token: StarknetToken, step: StepReporter, toLandedAt = 0): Promise<ClaimResult> {
  // `toLandedAt`: the block of the claimer's last transaction (their account's open, when they just made one). The link's proof comes after it, or their account isn't registered where it proves.
  a.proveAfter(toLandedAt);
  return claimAll({
    read: () => readLink(a, token),
    fee: async () => {
      await a.refreshRelay(token);
      return relayFee(a.relayInfo, token)?.amount ?? 0n;
    },
    move: (amount) => a.pay(to, token, amount, step),
  });
}

/** Steps a link's open reports (the session's ensureOpen). */
export const LINK_OPEN_STEPS = ["Setting up the link", "Waiting for Starknet", "Opening the link"];

/**
 * Payroll's link step over the sender's session `s` (lib/starknetPrivacy/payroll):
 * keep a new link, open its account, and mark it paid once its payment lands.
 * With `phrase` (one link at a time, Pay as a claim link), the link is locked
 * with it (lib/claimLock) before it is kept, so the record holds the shared
 * form from the start; the phrase goes no further than this.
 *
 * With `spare` (Create link), a new link first tries to take the account's
 * spare (lib/starknetPrivacy/spareLink): one that is taken is kept under Sent
 * links already open, with the block it was opened in, so its open step only
 * has the payment prove after that block. `onSpare` says whether one was
 * taken. With none (or any failure taking one) the link is made as before.
 */
export function starknetLinkDeps(
  s: StarknetSession,
  token: StarknetToken,
  links: SentLinksStore,
  origin: string,
  pollMs?: number,
  opts: { phrase?: string; spare?: () => Promise<StarknetSpareLink | null>; onSpare?: (used: boolean) => void } = {}
): Required<Pick<PayrollDeps, "newLink" | "openLink" | "onPaid">> {
  /** Keep a link under Sent links (locked with the phrase when there is one); its id. */
  async function keep(row: { name: string; amount: bigint; runId: string }, secret: Uint8Array, tag: { seed?: 2 }, address: string, opened?: number): Promise<string> {
    const locked = hasPhrase(opts.phrase) ? await lockClaimBody({ network: s.cfg.network, token: 0, amount: row.amount, secret, ...tag }, opts.phrase) : undefined;
    const id = `snl-${hexOf(globalThis.crypto.getRandomValues(new Uint8Array(8)))}`;
    await links.save({
      v: 1,
      id,
      network: s.cfg.network,
      owner: s.address,
      secret: hexOf(secret),
      ...tag,
      address,
      amount: row.amount.toString(),
      claimFee: (relayFee(s.relayInfo, token)?.amount ?? 0n).toString(),
      name: row.name,
      createdAt: Date.now(),
      state: opened ? "open" : "new",
      runId: row.runId,
      ...(locked ? { locked } : {}),
      ...(opened ? { openBlock: opened } : {}),
    });
    return id;
  }

  return {
    async newLink(row) {
      // A spare, when Create asks for one: taken out of its list before it is kept here, so no other tab pays it.
      const spare = opts.spare ? await opts.spare().catch(() => null) : null;
      opts.onSpare?.(Boolean(spare));
      if (spare) {
        const secret = bytesOf(spare.secret);
        try {
          const address = `0x${BigInt(spare.address).toString(16)}`;
          return { id: await keep(row, secret, spare.seed === 2 ? { seed: 2 } : {}, address, spare.openBlock), address };
        } finally {
          secret.fill(0);
        }
      }
      const secret = newClaimSecret();
      // the seed per network only once WRITE_SEED_V2 is on (claimLink); until then a version 1 or 2 link
      const { seed, tag } = await newLinkSeed(secret, s.cfg.network);
      const keys = await keysFromSeed(seed, 0, s.cfg.accountClassHash);
      seed.fill(0);
      const address = `0x${BigInt(keys.address).toString(16)}`;
      const id = await keep(row, secret, tag, address);
      secret.fill(0);
      return { id, address };
    },
    async openLink(id, onWait) {
      const l = (await links.load()).find((x) => x.id === id);
      if (!l) throw new Error("This browser lost the link before it was paid, so it wasn't paid. Close the run and pay them again.");
      // Opened ahead (a spare): nothing to send, only the block the payment must prove after.
      const opened = sentLinkOpenBlock(l);
      if (opened !== null) {
        s.proveAfter(opened);
        return;
      }
      const a = await linkSession(s.cfg, s.relayInfo, origin, sentLinkKey(l), pollMs);
      await a.ensureOpen((at, detail) => onWait(detail ?? LINK_OPEN_STEPS[at] ?? LINK_OPEN_STEPS[0]!));
      // The payment proves on the sender's session, which didn't send the open: never at a block before it, where the link's account isn't registered yet.
      s.proveAfter(a.landedBlock);
      if (l.state === "new") await links.update(id, (x) => ({ ...x, state: "open" }));
    },
    async onPaid(rows, txHash) {
      for (const r of rows) {
        const id = r.link?.id;
        if (!id) continue;
        await links.update(id, (x) => ({ ...x, state: x.state === "used" ? "used" : "paid", ...(txHash ? { txHash } : {}), claimFee: (relayFee(s.relayInfo, token)?.amount ?? BigInt(x.claimFee)).toString() }));
      }
    },
  };
}

/**
 * The account's spare link (lib/starknetPrivacy/spareLink) over the sender's
 * session `s`: its one-time account deployed and opened by Gloam's relay, as
 * any link's (linkSession, ensureOpen), its key kept in `spares`, sealed with
 * the account. Wanted only once this account sent a link from this browser
 * (`sent` isn't empty) and while the relay sends moves.
 */
export function starknetSpareLinks(
  s: StarknetSession,
  token: StarknetToken,
  opts: { spares: SpareStore; sent: Pick<SentLinksStore, "load">; origin: string; pollMs?: number; locks?: SpareLocks | null; now?: () => number }
): SpareLinks {
  const pool = s.cfg.pool;
  const sessionOf = (x: StarknetSpareLink) => linkSession(s.cfg, s.relayInfo, opts.origin, sentLinkKey(x), opts.pollMs);
  return spareLinks({
    store: opts.spares,
    network: s.cfg.network,
    owner: s.address,
    pool: pool ?? "0x0",
    // No pool here: nothing to open a spare on.
    locks: pool ? (opts.locks === undefined ? webLocks() : opts.locks) : null,
    async wanted() {
      const r = s.relayInfo;
      if (!r.on || !r.funded || !r.relayer || r.moves === "off") return false;
      return (await opts.sent.load()).length > 0;
    },
    async newKey() {
      const secret = newClaimSecret();
      try {
        const { seed, tag } = await newLinkSeed(secret, s.cfg.network);
        const keys = await keysFromSeed(seed, 0, s.cfg.accountClassHash);
        seed.fill(0);
        return { secret: hexOf(secret), ...tag, address: `0x${BigInt(keys.address).toString(16)}` };
      } finally {
        secret.fill(0);
      }
    },
    async open(x) {
      const a = await sessionOf(x);
      if (!sameStarknetAddress(a.address, x.address)) throw new SpareGone();
      await a.ensureOpen(() => undefined);
      return a.landedBlock;
    },
    head: () => s.provider.getBlockNumber(),
    async check(x) {
      const a = await sessionOf(x);
      return sameStarknetAddress(a.address, x.address) && (await a.stillOpen(token));
    },
    now: opts.now ?? (() => Date.now()),
  });
}
