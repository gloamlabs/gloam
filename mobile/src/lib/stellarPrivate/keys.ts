// The Stellar testnet account uses its own random backup, never a signature or a wallet secret.
// HMAC domains separate deposits, spending change, receiving and securing.
//
// A received payment is not final: its payer made the note and knows its secret, so the payer
// can spend it until this backup secures it, moving it into a note only this backup can derive
// (`secured`). Replay reports such payments as `incoming`, never as balance, and reports a
// payment its payer took back as taken back, not received. Same rules as the web app. The ticket wire format is
// packages/sdk/src/receiveTag.ts v2, using portable primitives for Hermes without crypto.subtle.
import { Networks } from "@stellar/stellar-sdk/base";
import { gcm } from "@noble/ciphers/aes.js";
import { p256 } from "@noble/curves/nist.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes as join, bytesToHex, utf8ToBytes as utf8 } from "@noble/hashes/utils.js";
import type { Accelerate } from "./scanEngine";
import { base64, base64urlnopad as b64 } from "@scure/base";
import { TEST_VAULT, VAULTS, type StellarVault } from "./deployment";
import { fromWord, isField, toWord } from "./field";
import { poseidon3 } from "./poseidon";
import { makeNote, type Note } from "./note";
import { ensureActive, scanBudget } from "./scanBudget";
import { verifiedAppend, type History } from "./history";
import { WalletError, validateAddress } from "../stellarWallet";

export type Activity = {
  label: "Shielded" | "Received" | "Sent" | "Cashed out";
  ledger: number; asset: string; amount: bigint; inputs?: number;
  /** Received payments only. `open`: its payer can still take it back. `taken back`: it did. */
  status?: "open" | "final" | "taken back";
  /** Received payments only: the payment's nullifier, so a later refresh can settle its status. */
  payment?: bigint;
};

const domain = (vault: StellarVault) => "gloam/stellar/testnet/v1/" + vault.contract + "/";
const check = (scope: string, body: string, vault: StellarVault) => bytesToHex(sha256(utf8(domain(vault) + scope + "/" + body))).slice(0, 12);
function wrap(scope: string, body: string, vault: StellarVault = TEST_VAULT) {
  return body + "." + check(scope, body, vault);
}
export function newBackup(address: string) {
  const entropy = crypto.getRandomValues(new Uint8Array(32));
  return wrap(validateAddress(address), "gst-key1." + b64.encode(entropy));
}
export function recipient(tag: string) {
  const body = tag.trim().split(".")[1];
  const invalid = new WalletError("Paste the full Stellar testnet receive code from the recipient.");
  if (!body || body.length !== 1666 || tag.trim() !== wrap("receive", "gst1." + body)) throw invalid;
  try {
    const data = b64.decode(body);
    const point = data.slice(0, 65);
    if (data.length !== 1249 || point[0] !== 4 || !p256.utils.isValidPublicKey(point)) throw invalid;
    return { point, kem: data.slice(65) };
  } catch { throw invalid; }
}

function hybrid(kem: Uint8Array, shared: Uint8Array, ephem: Uint8Array, point: Uint8Array, ciphertext: Uint8Array) {
  const info = join(utf8("gloam-pay-to-tag-v2"), ephem, point, sha256(ciphertext));
  return hkdf(sha256, join(kem, shared.slice(1, 33)), undefined, info, 32);
}

export function openKeys(address: string, backup: string, accelerate?: Accelerate) {
  const body = backup.trim().split(".")[1];
  const account = validateAddress(address);
  // The vault whose checksum the backup carries; any vault but the current one is withdrawal only.
  const found = body && /^[\w-]{43}$/.test(body) ? VAULTS.find(v => backup.trim() === wrap(account, "gst-key1." + body, v)) : undefined;
  if (!found) throw new WalletError("Use the testnet backup for this Stellar account and vault.");
  const vault: StellarVault = found;
  const legacy = vault !== TEST_VAULT;
  const context = domain(vault);
  const seed = b64.decode(body);
  const derive = (purpose: string, size = 32) => hkdf(sha256, seed, undefined, utf8(context + address + "/" + purpose), size);
  const secret = (purpose: string) => fromWord(join(Uint8Array.of(0), derive(purpose, 31)));
  const sk = derive("p256");
  const point = p256.getPublicKey(sk, false);
  const kem = ml_kem768.keygen(derive("mlkem", 64));
  const tag = wrap("receive", "gst1." + b64.encode(join(point, kem.publicKey)), vault);
  const deposit = (asset: string, amount: bigint, ordinal: number) =>
    makeNote(amount, asset, secret("shield/" + asset + "/" + amount + "/" + ordinal));
  const changeKey = (nullifier: bigint, payment: bigint) => secret("change/" + nullifier + "/" + payment);
  // The note a received payment is secured into: the same note every time, and only this backup can make it.
  const securedSecret = (payment: bigint) => secret("secured/" + payment);
  const secured = (payment: Note) => makeNote(payment.amount, payment.asset, securedSecret(payment.nullifier));
  // Same masked change IV technique as walletNotes.changeMemoIv. A fresh payment
  // commitment and new ephemeral keys are used on every attempt.
  const mask = (commitment: bigint, data: Uint8Array) =>
    derive("iv/" + commitment, 12).map((b, i) => b ^ data[i]!);

  /** `secures`: the nullifier of the received payment this note secures (a move to this backup's own code). */
  function seal(note: Note, dest: string, change: bigint, remainder: bigint, secures?: bigint) {
    if (legacy) throw new WalletError("Previous vault is withdrawal only.");
    if (remainder < 0n || remainder >= 1n << 96n) throw new WalletError("Change exceeds the testnet limit.");
    const to = recipient(dest);
    const ephemeral = p256.utils.randomSecretKey();
    const pub = p256.getPublicKey(ephemeral, false);
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(to.kem);
    const aes = hybrid(sharedSecret, p256.getSharedSecret(ephemeral, to.point, false), pub, to.point, cipherText);
    const iv = mask(change, toWord(remainder).slice(20));
    if (secures !== undefined && (dest.trim() !== tag || secures <= 0n || !isField(secures)))
      throw new WalletError("Secure a payment only to this backup.");
    const plain = JSON.stringify({ v: 1, chain: "stellar", vault: vault.contract, asset: note.asset,
      amount: String(note.amount), secret: String(note.secret), ...(secures === undefined ? {} : { secures: String(secures) }) });
    const cipher = gcm(aes, iv).encrypt(utf8(plain.padEnd(512, " ")));
    return utf8("gloam2t." + b64.encode(join(Uint8Array.of(255, 2), pub, cipherText, iv, cipher)));
  }

  type Prepared = { raw: Uint8Array; shared: Uint8Array; pq: Uint8Array };
  function parse(memo: Uint8Array) {
    try {
      const text = new TextDecoder().decode(memo);
      if (!text.startsWith("gloam2t.")) return;
      const raw = b64.decode(text.slice(8));
      if (raw[0] === 255 && raw[1] === 2 && raw.length >= 1183) return raw;
    } catch { /* Ignore malformed public memos. */ }
  }

  async function prepareMemos(memos: History["memos"], prepared: Map<Uint8Array, Prepared>, signal?: AbortSignal) {
    if (!accelerate || memos.length < 16) return;
    const checkpoint = scanBudget(signal);
    for (let start = 0; start < memos.length; start += 1024) {
      const pending: { memo: Uint8Array; raw: Uint8Array }[] = [];
      for (const { memo } of memos.slice(start, start + 1024)) {
        const pause = checkpoint();
        if (pause) await pause;
        const raw = parse(memo);
        if (raw) pending.push({ memo, raw });
      }
      if (pending.length < 16) continue;
      const points = pending.map(p => base64.encode(p.raw.subarray(2, 67)));
      const classical = await accelerate({ kind: "points", scalar: base64.encode(sk), points }, signal);
      ensureActive(signal);
      const ciphertexts = pending.map(p => base64.encode(p.raw.subarray(67, 1155)));
      const pq = await accelerate({ kind: "kem", key: base64.encode(kem.secretKey), ciphertexts }, signal);
      ensureActive(signal);
      if (classical.length !== pending.length || pq.length !== pending.length)
        throw new WalletError("Incomplete local scan.");
      pending.forEach(({ memo, raw }, i) => {
        if (!classical[i]) return; // Retry malformed points via the standard reader.
        const shared = base64.decode(classical[i]!);
        const secret = base64.decode(pq[i]!);
        if (shared.length !== 65 || shared[0] !== 4 || secret.length !== 32)
          throw new WalletError("Invalid local scan.");
        prepared.set(memo, { raw, shared, pq: secret });
      });
    }
  }

  type View = { notes: Note[]; incoming: Note[]; activity: Activity[] };
  type Prefix = { history: History; view: View };
  function* replaySteps(history: History, prepared?: Map<Uint8Array, Prepared>, prefix?: Prefix) {
    if (history.vault !== vault.contract || history.passphrase !== Networks.TESTNET) throw new WalletError("Wrong testnet vault.");
    const owned = new Map<bigint, Note>([...prefix?.view.notes ?? [], ...prefix?.view.incoming ?? []].map(n => [n.nullifier, n]));
    // "own": made from this backup (deposit, change, secured). "open": made by a payer.
    const kinds = new Map<bigint, "own" | "open">([
      ...(prefix?.view.notes ?? []).map(n => [n.nullifier, "own"] as const),
      ...(prefix?.view.incoming ?? []).map(n => [n.nullifier, "open"] as const)]);
    // Payments this backup spent itself: secured, sent from or cashed out to this account.
    const ours = new Set<bigint>();
    // Copies: a failed or interrupted replay must not change the cached view.
    const activity: Activity[] = prefix?.view.activity.map(r => ({ ...r })) ?? [];
    const previous = prefix?.history;
    // A replayed output with the same nullifier cannot be spent twice.

    const assets = Object.values(vault.assets) as string[];
    const add = (note: Note, index: number, kind: "own" | "open" = "own") => {
      if (previous?.spent.has(note.nullifier) || owned.has(note.nullifier)) return false;
      if (!assets.includes(note.asset) || history.tree.leaf(index) !== note.commitment) return;
      owned.set(note.nullifier, { ...note, index });
      kinds.set(note.nullifier, kind);
      return true;
    };
    const decrypt = (raw: Uint8Array, iv: Uint8Array, pair?: Prepared) => {
      try {
        const pub = raw.slice(2, 67), ct = raw.slice(67, 1155);
        const shared = pair?.shared ?? p256.getSharedSecret(sk, pub, false);
        const aes = hybrid(pair?.pq ?? ml_kem768.decapsulate(ct, kem.secretKey), shared, pub, point, ct);
        const data = JSON.parse(new TextDecoder().decode(gcm(aes, iv).decrypt(raw.slice(1167))));
        if (data?.v !== 1 || data.chain !== "stellar" || data.vault !== vault.contract || !assets.includes(data.asset)
          || typeof data.amount !== "string" || typeof data.secret !== "string") return null;
        if (data.secures !== undefined && (typeof data.secures !== "string" || !/^[0-9]{1,78}$/.test(data.secures)
          || !isField(BigInt(data.secures)))) return null;
        return { note: makeNote(BigInt(data.amount), data.asset, BigInt(data.secret)),
          secures: data.secures === undefined ? undefined : BigInt(data.secures) };
      } catch { return null; } // A public memo for someone else, or malformed. Never treat it as money.
    };
    const counts = new Map<string, number>();
    const events = new Map(history.events.slice(previous?.events.length ?? 0).map(e => [e.index, e]));
    // Earlier deposits still count toward the deterministic note ordinal.
    for (const { deposit: d, index, ledger } of history.events) {
      yield;
      if (!d || d.from !== address || !assets.includes(d.asset)) continue;
      const id = d.asset + "/" + d.amount;
      const ordinal = counts.get(id) ?? 0;
      counts.set(id, ordinal + 1);
      if (previous && index < previous.tree.size) continue;
      if (add(deposit(d.asset, d.amount, ordinal), index))
        activity.push({ label: "Shielded", amount: d.amount, asset: d.asset, ledger });
    }
    const processed = new Set<number>();
    for (const { memo, commitment, index } of history.memos.slice(previous?.memos.length ?? 0)) {
      yield;
      const event = events.get(index);
      if (!event || event.kind === "shield" || event.leaves[0] !== commitment || processed.has(index)) continue;
      const pair = prepared?.get(memo);
      const raw = pair?.raw ?? parse(memo);
      if (!raw) continue;
      const iv = raw.slice(1155, 1167);
      processed.add(index);
      const opened = decrypt(raw, iv, pair);
      // This backup securing a payment it received: only it can derive the note's secret, and the
      // send must have spent exactly that payment. A marker a payer wrote fails both checks.
      const s = opened?.secures;
      if (opened && s !== undefined && event.kind === "transfer" && event.nullifiers.length === 1
          && event.nullifiers[0] === s && opened.note.secret === securedSecret(s)) {
        add(opened.note, index);
        ours.add(s);
        continue;
      }
      // A sender can recognize the change commitment even for exact payments.
      // Only report a sent amount when every input belongs to this backup.
      const first = owned.get(event.nullifiers[0]!);
      const value = first ? fromWord(join(new Uint8Array(20), mask(event.leaves[1]!, iv))) : 0n;
      if (first && value <= 1000000000n) {
        const key = changeKey(first.nullifier, commitment);
        const inputs = event.nullifiers.map(n => owned.get(n));
        if (inputs.every(n => n && n.asset === first.asset) &&
            poseidon3(key, value, first.assetInput) === event.leaves[1]) {
          const amount = inputs.reduce((sum, n) => sum + n!.amount, 0n) - value;
          if (amount > 0n) {
            if (value > 0n) add(makeNote(value, first.asset, key), index + 1);
            for (const n of event.nullifiers) ours.add(n);
            activity.push({ label: "Sent", ledger: event.ledger, asset: first.asset, amount, inputs: inputs.length });
          }
        }
      }
      if (opened && add(opened.note, index, "open"))
        activity.push({ label: "Received", ledger: event.ledger, asset: opened.note.asset, amount: opened.note.amount,
          status: "open", payment: opened.note.nullifier });
    }
    for (const row of history.withdrawals.slice(previous?.withdrawals.length ?? 0)) {
      yield;
      const input = owned.get(row.nullifier);
      // A payer can cash out a payment it made, to any account: that is a take-back, not ours.
      if (input && input.asset === row.asset && input.amount === row.amount
          && (kinds.get(row.nullifier) === "own" || row.to === address)) {
        ours.add(row.nullifier);
        activity.push({ label: "Cashed out", ledger: row.ledger, asset: row.asset, amount: row.amount - row.fee });
      }
    }
    // Settle every payment still open, including ones an earlier refresh left open.
    for (const row of activity)
      if (row.status === "open" && row.payment !== undefined)
        row.status = ours.has(row.payment) ? "final" : history.spent.has(row.payment) ? "taken back" : "open";
    const live = [...owned.values()].filter(n => !history.spent.has(n.nullifier));
    // Balance counts only notes no one else can spend. A received payment stays incoming until secured.
    const notes = live.filter(n => kinds.get(n.nullifier) === "own");
    const incoming = live.filter(n => kinds.get(n.nullifier) === "open");
    return { notes, incoming, activity: activity.sort((a, b) => b.ledger - a.ledger) };
  }
  function replay(history: History) {
    const steps = replaySteps(history);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }
  // In-memory only, scoped to this unlock. Keep only unspent notes and
  // display records. A failed or interrupted replay cannot replace this view.
  let cached: Prefix | undefined;
  const copy = (view: View) => ({ notes: view.notes.map(n => ({ ...n })), incoming: view.incoming.map(n => ({ ...n })), activity: view.activity.map(e => ({ ...e })) });
  async function replayAsync(history: History, signal?: AbortSignal) {
    ensureActive(signal);
    if (history.vault !== vault.contract || history.passphrase !== Networks.TESTNET) throw new WalletError("Wrong testnet vault.");
    if (cached?.history === history) return copy(cached.view);
    const prefix = cached && verifiedAppend(cached.history, history) ? cached : undefined;
    const prepared = new Map<Uint8Array, Prepared>();
    try {
      await prepareMemos(history.memos.slice(prefix?.history.memos.length ?? 0), prepared, signal);
      ensureActive(signal);
      const checkpoint = scanBudget(signal);
      const steps = replaySteps(history, prepared, prefix);
      for (;;) {
        const step = steps.next();
        if (step.done) {
          ensureActive(signal);
          cached = { history, view: step.value };
          return copy(step.value);
        }
        const pause = checkpoint();
        if (pause) await pause;
      }
    } finally {
      prepared.forEach(({ shared, pq }) => { shared.fill(0); pq.fill(0); });
    }
  }
  const recover = (history: History) => replay(history).notes;
  return { legacy, vault, tag, address, deposit, changeKey, secured, seal, replay, replayAsync, recover, accelerate };
}
export type Keys = ReturnType<typeof openKeys>;
