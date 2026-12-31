/**
 * Payments to your Gloam address land in your private balance on their own.
 *
 * Someone who pays a Gloam address (gloamr2… or gloamr1…, or a name that points to one)
 * posts the payment's code, encrypted to that address, on the network's
 * payment-memo board. Only the browser holding the address's receive key can
 * open it. This reads the board and, for every payment that opens with this
 * account's key, is in the vault and is still unspent, saves it to the balance
 * as a claimed payment, the same as Receive > Claim does.
 *
 * The payer made that payment's secret, so it is then secured: moved through
 * the relay into a fresh note only this browser knows (secureClaimsInBackground,
 * which hooks/useLocalShieldNotes runs right after). Nobody taps anything.
 *
 * Each network is read from where the last read stopped (a cursor per signed-in
 * account and vault), a few blocks back in case of a reorg, and at most once a
 * minute. Nothing is sent anywhere: the board is read like any other log, and
 * every payment is checked against the vault before it is counted. That check
 * is made here, against the vault's logs read up to the same block on every
 * pass (lib/vaultState), never by asking an RPC about the one note: anyone can
 * post to a Gloam address, and a made-up message must not make this browser
 * name a note, or read anything it would not have read anyway.
 *
 * A payment already spent when it is found is never saved. If it was posted
 * since this page last read the board, and no note here came from it, the page
 * says it was moved back before it was secured (lib/claimSweep
 * announceMovedBack). A first read (a new page, a new device, a restore) says
 * nothing about what it finds spent: that is history, most of it secured long ago.
 */
import type { Address, Hex, PublicClient } from "viem";
import { keepStorage } from "./backupGate";
import { CLAIM_PREFIX, announceMovedBack, type MovedBackPayment } from "./claimSweep";
import { accountShown } from "./accountSlot";
import { receiveCursorEpoch, receiveCursorKey } from "./receiveCursor";
import { knownTokens } from "./tokens";
import { readDemo } from "./demoFlag";
import { decodeNotePackage } from "./notePackage";
import { noteCommitmentPoseidon, noteNullifierPoseidon } from "./notePoseidon";
import { fetchPaymentMemos } from "./payMemo";
import { fieldToHex, getPoseidon, hexToField } from "./poseidon";
import { claimNetworkProblem } from "./paymentRequest";
import { publicClientFor } from "./rhClient";
import { dataKeyLocked, getAllNotes } from "./noteVault";
import { isNativeAsset, saveLocalNotes, type LocalNote } from "./shield";
import { displayAmount } from "./amountShort";
import { syncShieldTree } from "./treeSync";
import { syncVaultState } from "./vaultState";
import { getNetwork, isNetworkKey, type GloamNetwork, type NetworkKey } from "./networks";

/** Fired on window with the payments that just landed, so the page can say so. */
export const PAYMENTS_RECEIVED_EVENT = "gloam:payments-received";

export type ReceivedPayment = {
  label: string;
  note?: string;
  /** The network's name ("Ethereum") and key, to show it and switch to it. */
  network: string;
  networkKey: NetworkKey;
  asset: Address;
  amountWei: string;
  /** The note it was saved as (receivedNoteId), so the page can say once it is secured. */
  noteId?: string;
  /**
   * Part of one payment sent from several of the payer's balances (lib/multiNotePay):
   * the payment's id, how many parts it has, and which of them this entry holds, each
   * with its amount. Parts of one payment are shown as one (groupReceivedParts), their
   * amounts added up.
   */
  part?: { id: string; count: number; indexes: number[]; amounts: Record<number, string> };
  /** Every note this entry stands for, when it holds several parts. */
  noteIds?: string[];
};

/** The notes an entry stands for. */
export function receivedNoteIds(p: ReceivedPayment): string[] {
  return p.noteIds ?? (p.noteId ? [p.noteId] : []);
}

/**
 * Parts of one payment (the same id, network and asset) as one entry, at the first
 * one's place: the amounts added up, the notes and parts listed. A part listed twice
 * counts once. Everything else stays as it is.
 */
export function groupReceivedParts(list: readonly ReceivedPayment[]): ReceivedPayment[] {
  const out: ReceivedPayment[] = [];
  const at = new Map<string, number>();
  for (const p of list) {
    if (!p.part) {
      out.push(p);
      continue;
    }
    const key = `${p.networkKey}:${p.asset.toLowerCase()}:${p.part.id}`;
    const i = at.get(key);
    if (i === undefined) {
      at.set(key, out.length);
      out.push(p);
      continue;
    }
    const was = out[i]!;
    const amounts = { ...p.part.amounts, ...was.part!.amounts };
    const indexes = Object.keys(amounts)
      .map(Number)
      .sort((a, b) => a - b);
    if (indexes.length === was.part!.indexes.length) continue;
    let total = 0n;
    try {
      for (const x of indexes) total += BigInt(amounts[x]!);
    } catch {
      continue;
    }
    const amountWei = total.toString();
    const net = isNetworkKey(p.networkKey) ? getNetwork(p.networkKey) : null;
    out[i] = {
      ...was,
      amountWei,
      label: net ? receivedLabel(net, amountWei, p.asset) : was.label,
      note: was.note ?? p.note,
      noteIds: [...new Set([...receivedNoteIds(was), ...receivedNoteIds(p)])],
      part: { ...was.part!, indexes, amounts },
    };
  }
  return out;
}

/** Blocks read again each time, in case the last ones were reorganised away. */
const REORG_BLOCKS = 64n;
/** At most one read of a network's board this often, ms. */
export const RECEIVE_EVERY_MS = 60_000;

const lastRun = new Map<string, number>();
const running = new Set<string>();

function cursorKey(net: GloamNetwork): string | null {
  if (!net.pool) return null;
  return receiveCursorKey(net.chainId, net.pool);
}

/**
 * "0.50 BNB" read on the network the payment landed on, not the one shown:
 * its native coin's name (ETH, BNB, HYPE) and its token's decimals (USDT and
 * USDC have 18 on BNB Chain, 6 elsewhere).
 */
export function receivedLabel(net: Pick<GloamNetwork, "chainId" | "primaryAsset">, amountWei: string, asset: string): string {
  const token = isNativeAsset(asset) ? null : knownTokens(net.chainId).find((t) => t.address.toLowerCase() === asset.toLowerCase());
  const symbol = isNativeAsset(asset) ? net.primaryAsset.symbol : (token?.symbol ?? `${asset.slice(0, 6)}…${asset.slice(-4)}`);
  const decimals = isNativeAsset(asset) ? 18 : (token?.decimals ?? 18);
  let raw: bigint;
  try {
    raw = BigInt(amountWei);
  } catch {
    return `${amountWei} ${symbol}`;
  }
  return `${displayAmount(raw, decimals)} ${symbol}`;
}

/**
 * The note id of a payment that landed here: the same for every tab and pass,
 * from its vault and commitment, so two saves of one payment are one note. The
 * payer makes a payment's secret, so its commitment alone names it on one
 * network only: the same one can be paid in on another.
 */
export function receivedNoteId(vault: { chainId: number; pool: string }, commitment: string): string {
  return `${CLAIM_PREFIX}rx-${vault.chainId}-${vault.pool.toLowerCase()}-${commitment.toLowerCase()}`;
}

/** The id payments were saved under before 31 December 2026: notes here, and what they were moved to, still name it. */
const oldReceivedNoteId = (commitment: string) => `${CLAIM_PREFIX}rx-${commitment.toLowerCase()}`;

/** Whether a note here came from this payment: a secure or split of it, made in this browser or restored from a backup. A move stays on its network. */
function movedFromHere(vault: { chainId: number; pool: string }, commitment: Hex, nullifier: Hex): boolean {
  const ids = [receivedNoteId(vault, commitment), oldReceivedNoteId(commitment)];
  const spend = nullifier.toLowerCase();
  return getAllNotes().some(
    (n) => n.chainId === vault.chainId && n.sweptFrom != null && (ids.includes(n.sweptFrom.id) || n.sweptFrom.nullifier.toLowerCase() === spend)
  );
}

function readCursor(key: string): bigint | null {
  try {
    const v = window.localStorage.getItem(key);
    return v && /^\d{1,20}$/.test(v) ? BigInt(v) : null;
  } catch {
    return null;
  }
}

function writeCursor(key: string, block: bigint): void {
  try {
    window.localStorage.setItem(key, block.toString());
  } catch {
    /* storage off: the next read starts from the board's first block again, which is only slower */
  }
}

/**
 * Reads one network's board and saves each new payment for this account to
 * the balance. Returns what landed (empty when nothing did, or when it isn't
 * time yet). `force` skips the once-a-minute pacing.
 */
export async function receiveWaitingPayments(
  net: GloamNetwork,
  address: Address,
  opts: { client?: PublicClient; force?: boolean; now?: number } = {}
): Promise<ReceivedPayment[]> {
  // the balance is sealed until it is unlocked: nothing can be saved to it before then
  if (typeof window === "undefined" || readDemo() || !accountShown() || dataKeyLocked()) return [];
  if (!net.pool || !net.payMemo) return [];
  const key = cursorKey(net);
  if (!key) return [];
  const runKey = `${key}:${address.toLowerCase()}`;
  const now = opts.now ?? Date.now();
  if (running.has(runKey)) return [];
  if (!opts.force && now - (lastRun.get(runKey) ?? 0) < RECEIVE_EVERY_MS) return [];
  // this page has read this board before: a payment posted since is news, not history
  const readBefore = lastRun.has(runKey);
  running.add(runKey);
  lastRun.set(runKey, now);
  // a reset during this pass (keys restored, new address) wins: its cursor isn't written over
  const epoch = receiveCursorEpoch();
  try {
    const client = opts.client ?? publicClientFor(net);
    const pool = net.pool;
    const head = await client.getBlockNumber();
    const cursor = readCursor(key);
    const from = cursor != null && cursor > REORG_BLOCKS ? cursor - REORG_BLOCKS : undefined;
    // The vault's spends and notes are read up to the same block on every pass,
    // whatever the board holds, and each message is then checked against them
    // here (lib/vaultState): a message posted to this address, real or made up,
    // changes nothing this browser asks of the chain.
    const [memos, vault] = await Promise.all([
      fetchPaymentMemos(client, from, head, net),
      syncVaultState(client, net, { head }),
    ]);
    if (!vault) return [];

    const mine = new Set(
      getAllNotes()
        .filter((n) => n.chainId === net.chainId && n.pool.toLowerCase() === pool.toLowerCase())
        .map((n) => n.commitment.toLowerCase())
    );
    const found: { local: Omit<LocalNote, "id" | "leafIndex" | "unfunded">; label: string; note?: string; part?: ReceivedPayment["part"] }[] = [];
    const movedBack: MovedBackPayment[] = [];
    // The hash is loaded up front, so a failure to load it fails this pass (the cursor
    // stays) instead of reading every message below as a broken code and moving on.
    if (memos.length) await getPoseidon();
    for (const m of memos) {
      const commitmentNamed = m.paymentCommitment.toLowerCase();
      if (mine.has(commitmentNamed)) continue;
      let pack;
      try {
        pack = await decodeNotePackage(m.ticket, undefined, { tryTagDecrypt: true });
      } catch {
        continue; // not for this account
      }
      // Anyone who knows a Gloam address can post to it: only a real payment counts.
      if (claimNetworkProblem(net, pack)) continue;
      if (pack.pool && pack.pool.toLowerCase() !== pool.toLowerCase()) continue;
      // A code that opens here but names no real note (a secret that is not a number)
      // is skipped. Thrown, it would end every pass at this message: the cursor would
      // never move, and nothing sent to this address on this network would land again.
      let amount: bigint;
      let commitment: Hex;
      let nullifier: Hex;
      try {
        amount = BigInt(pack.amountWei);
        if (amount <= 0n) continue;
        commitment = fieldToHex(await noteCommitmentPoseidon(hexToField(pack.secret), amount, pack.asset)).toLowerCase() as Hex;
        if (commitment !== commitmentNamed) continue;
        // not in the vault: a message that names a note nobody paid in
        if (!vault.commitmentSeen(commitment)) continue;
        nullifier = fieldToHex(await noteNullifierPoseidon(hexToField(pack.secret), hexToField(commitment))) as Hex;
      } catch {
        continue;
      }
      if (vault.isSpent(nullifier)) {
        if (readBefore && cursor != null && m.blockNumber != null && m.blockNumber > cursor && !movedFromHere({ chainId: net.chainId, pool }, commitment, nullifier)) {
          movedBack.push({ chainId: net.chainId, pool, asset: pack.asset, amountWei: pack.amountWei, ...(pack.note ? { note: pack.note } : {}) });
        }
        continue;
      }
      mine.add(commitment);
      found.push({
        label: receivedLabel(net, pack.amountWei, pack.asset),
        note: pack.note,
        ...(pack.part
          ? { part: { id: pack.part.id, count: pack.part.count, indexes: [pack.part.index], amounts: { [pack.part.index]: pack.amountWei } } }
          : {}),
        local: {
          chainId: net.chainId,
          pool,
          asset: pack.asset,
          amountWei: pack.amountWei,
          commitment,
          secret: pack.secret,
          nullifier,
          bound: true,
          scheme: "poseidon",
          from: address,
          createdAt: now,
          status: "open",
          source: "local",
          ...(pack.note ? { note: pack.note } : {}),
        },
      });
    }

    // Recheck after the last network wait. A concurrent tab may have
    // imported the same payment or a restore may have reset the scan.
    const tree = found.length ? await syncShieldTree(client, net).catch(() => null) : null;
    const current = () => receiveCursorEpoch() === epoch && cursorKey(net) === key && accountShown() && !dataKeyLocked();
    if (!current()) return [];
    const onDisk = new Set<string>();
    if (found.length) {
      for (const n of getAllNotes()) {
        if (n.chainId === net.chainId && n.pool.toLowerCase() === pool.toLowerCase()) onDisk.add(n.commitment.toLowerCase());
      }
    }
    const fresh = found.filter(f => !onDisk.has(f.local.commitment.toLowerCase()));
    if (fresh.length) {
      keepStorage();
      await saveLocalNotes(fresh.map(({ local }) => ({
        ...local,
        id: receivedNoteId(local, local.commitment),
        leafIndex: tree?.indexByCommitment.get(local.commitment.toLowerCase()),
        unfunded: false,
      })));
      if (!current()) return [];
    }
    // read up to here: the next pass starts from this block (unless a reset came meanwhile)
    writeCursor(key, head);

    // the parts of a payment from several balances, as one
    const landed: ReceivedPayment[] = groupReceivedParts(
      fresh.map((f) => ({
        label: f.label,
        note: f.note,
        network: net.label,
        networkKey: net.key,
        asset: f.local.asset,
        amountWei: f.local.amountWei,
        noteId: receivedNoteId(f.local, f.local.commitment),
        ...(f.part ? { part: f.part } : {}),
      }))
    );
    if (landed.length) window.dispatchEvent(new CustomEvent<ReceivedPayment[]>(PAYMENTS_RECEIVED_EVENT, { detail: landed }));
    announceMovedBack(movedBack);
    return landed;
  } catch {
    // a failed read changes nothing: the cursor stays, and the next pass reads the same blocks
    lastRun.set(runKey, now - RECEIVE_EVERY_MS / 2);
    return [];
  } finally {
    running.delete(runKey);
  }
}

/**
 * Every other live network with a board: payments sent there land too, without
 * switching to it first. One network after another, each paced on its own.
 */
export async function receiveOnOtherNetworks(shown: GloamNetwork, address: Address, networks: GloamNetwork[]): Promise<ReceivedPayment[]> {
  const out: ReceivedPayment[] = [];
  for (const n of networks) {
    if (n.key === shown.key || !n.pool || !n.payMemo || n.status !== "live" || n.testnet !== shown.testnet) continue;
    out.push(...(await receiveWaitingPayments(n, address).catch(() => [])));
  }
  return out;
}

/** For the self-test: forget the pacing. */
export function resetAutoReceiveForTest(): void {
  lastRun.clear();
  running.clear();
}
