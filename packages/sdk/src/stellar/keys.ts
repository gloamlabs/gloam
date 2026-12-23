// Copied from app/src/lib/stellarPrivate/keys.ts by scripts/vendor-stellar.mjs. Edit it there.
// Two ways in, one set of keys. `openAccount` opens the private account a person gets back by
// signing in: its seed comes from their wallet or their Gloam account (account.ts), any public
// Stellar wallet can add to it, and the relay sends for it. `openKeys` opens the testnet page's
// older kind: a random backup, bound to one public account that signs everything itself.
// HMAC domains separate deposits, spending change, receiving and securing.
//
// A received payment is not final: its payer made the note and knows its secret, so the payer
// can spend it until this backup secures it, moving it into a note only this backup can derive
// (`secured`). replay() reports such payments as `incoming`, never as balance, and reports a
// payment its payer took back as taken back, not received. The ticket wire format is
// packages/sdk/src/receiveTag.ts v2, using portable primitives for Hermes without crypto.subtle.
import { gcm } from "@noble/ciphers/aes.js";
import { p256 } from "@noble/curves/nist.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes as join, bytesToHex, utf8ToBytes as utf8 } from "@noble/hashes/utils.js";
import { base64urlnopad as b64 } from "@scure/base";
import { TEST_VAULT, VAULTS, type StellarVault } from "./deployment.js";
import { fromWord, isField, toWord } from "./field.js";
import { poseidon3 } from "./poseidon.js";
import { makeNote, type Note } from "./note.js";
import { ensureActive, scanBudget } from "./scanBudget.js";
import type { History } from "./history.js";
import { MAX_LINE_AMOUNT, openPayroll, readPayroll, sealPayroll } from "./payrollMessage.js";
import type { Output } from "./prover.js";
import { stellarNet } from "./stellarNet.js";
import { WalletError, validateAddress } from "./stellarWallet.js";

export type Activity = {
  label: "Shielded" | "Received" | "Sent" | "Cashed out";
  ledger: number; asset: string; amount: bigint; inputs?: number;
  /** A payroll this account sent: how many payments it made, as the explorer counts them. */
  payroll?: number;
  /** Received payments only. `open`: its payer can still take it back. `taken back`: it did. */
  status?: "open" | "final" | "taken back";
  /** The vault's own record of it (recordBatch.ts recordId): a deposit's or a payment's new note, the note a cash out spent, or a payroll's first payment (everyone it paid shares it). */
  record?: readonly [tag: 0 | 1 | 2 | 3, word: bigint];
  /** The public side, as the vault's record says it: who a deposit came from, or where a cash out went. */
  party?: string;
  /** Received payments only: the payment's own note, by its commitment (holderProof.ts). */
  note?: bigint;
};

const domain = (vault: StellarVault) => "gloam/stellar/" + vault.network + "/v1/" + vault.contract + "/";
const check = (scope: string, body: string, vault: StellarVault) => bytesToHex(sha256(utf8(domain(vault) + scope + "/" + body))).slice(0, 12);
function wrap(scope: string, body: string, vault: StellarVault = TEST_VAULT) {
  return body + "." + check(scope, body, vault);
}
export function newBackup(address: string) {
  const entropy = crypto.getRandomValues(new Uint8Array(32));
  return wrap(validateAddress(address), "gst-key1." + b64.encode(entropy));
}
export function recipient(tag: string, vault: StellarVault = TEST_VAULT) {
  const net = stellarNet(vault.network);
  const body = tag.trim().split(".")[1];
  const invalid = new WalletError("Paste the full " + net.label + " receive code from the recipient.");
  if (!body || body.length !== 1666 || tag.trim() !== wrap("receive", net.receivePrefix + body, vault)) throw invalid;
  try {
    const data = b64.decode(body);
    const point = data.slice(0, 65);
    if (data.length !== 1249 || point[0] !== 4 || !p256.utils.isValidPublicKey(point)) throw invalid;
    return { point, kem: data.slice(65) };
  } catch { throw invalid; }
}

/** The receive code of a P-256 point (uncompressed) and an ML-KEM key: what `recipient` reads back (requestLink.ts). */
export function receiveTag(point: Uint8Array, kem: Uint8Array, vault: StellarVault = TEST_VAULT) {
  return wrap("receive", stellarNet(vault.network).receivePrefix + b64.encode(join(point, kem)), vault);
}

function hybrid(kem: Uint8Array, shared: Uint8Array, ephem: Uint8Array, point: Uint8Array, ciphertext: Uint8Array) {
  const info = join(utf8("gloam-pay-to-tag-v2"), ephem, point, sha256(ciphertext));
  return hkdf(sha256, join(kem, shared.slice(1, 33)), undefined, info, 32);
}

export function openKeys(address: string, backup: string) {
  const body = backup.trim().split(".")[1];
  const account = validateAddress(address);
  // The vault whose checksum the backup carries; any vault but the current one is withdrawal only.
  const found = body && /^[\w-]{43}$/.test(body) ? VAULTS.find(v => backup.trim() === wrap(account, "gst-key1." + body, v)) : undefined;
  if (!found) throw new WalletError("Use the testnet backup for this Stellar account and vault.");
  return keysFor({ vault: found, seed: b64.decode(body!), who: address, address, legacy: found !== TEST_VAULT });
}

/**
 * The private account `seed` opens on `vault` (account.ts makes the seed). It belongs to no public
 * Stellar account: every deposit in the history that this seed's notes match is its own, whichever
 * wallet paid it in.
 */
export function openAccount(seed: Uint8Array, vault: StellarVault = TEST_VAULT) {
  if (seed.length !== 32) throw new WalletError("An account seed is 32 bytes.");
  return keysFor({ vault, seed: seed.slice(), who: "account", address: null, legacy: false });
}

function keysFor({ vault, seed, who, address, legacy }: {
  vault: StellarVault; seed: Uint8Array; who: string; address: string | null; legacy: boolean;
}) {
  const net = stellarNet(vault.network);
  const context = domain(vault);
  const derive = (purpose: string, size = 32) => hkdf(sha256, seed, undefined, utf8(context + who + "/" + purpose), size);
  const secret = (purpose: string) => fromWord(join(Uint8Array.of(0), derive(purpose, 31)));
  const sk = derive("p256");
  const point = p256.getPublicKey(sk, false);
  const kem = ml_kem768.keygen(derive("mlkem", 64));
  const tag = wrap("receive", net.receivePrefix + b64.encode(join(point, kem.publicKey)), vault);
  // `from` is the public wallet paying in. The older kind has only one, its own, so leaves it out.
  const deposit = (asset: string, amount: bigint, ordinal: number, from?: string) =>
    makeNote(amount, asset, secret("shield/" + (address === null ? validateAddress(from ?? "") + "/" : "") + asset + "/" + amount + "/" + ordinal));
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
    if (remainder < 0n || remainder >= 1n << 96n) throw new WalletError("Change exceeds the limit.");
    const to = recipient(dest, vault);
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

  /** The one message a payroll posts: each payment's line opens for the account it is `to` only. */
  function sealMany(payments: readonly { to: string; note: Output }[], change: bigint, remainder: bigint) {
    if (legacy) throw new WalletError("Previous vault is withdrawal only.");
    if (remainder < 0n || remainder >= 1n << 96n) throw new WalletError("Change exceeds the limit.");
    if (payments.some(({ note }) => note.amount > MAX_LINE_AMOUNT)) throw new WalletError("One payment is too large for a payroll.");
    return sealPayroll(vault.contract, payments.map(({ to, note }) =>
      ({ to: recipient(to, vault), commitment: toWord(note.commitment), secret: toWord(note.secret), amount: note.amount })), mask(change, toWord(remainder).slice(20)));
  }

  function* replaySteps(history: History) {
    if (history.vault !== vault.contract || history.passphrase !== net.passphrase) throw new WalletError("Wrong Stellar vault.");
    const owned = new Map<bigint, Note>();
    // "own": made from this backup (deposit, change, secured). "open": made by a payer.
    const kinds = new Map<bigint, "own" | "open">();
    // Payments this backup spent itself: secured, sent from or cashed out to this account.
    const ours = new Set<bigint>();
    const received: { nullifier: bigint; row: Activity }[] = [];
    const activity: Activity[] = [];
    // A replayed output with the same nullifier cannot be spent twice.

    const assets = Object.values(vault.assets) as string[];
    const add = (note: Note, index: number, kind: "own" | "open" = "own") => {
      if (owned.has(note.nullifier)) return false;
      if (!assets.includes(note.asset) || history.tree.leaf(index) !== note.commitment) return;
      owned.set(note.nullifier, { ...note, index });
      kinds.set(note.nullifier, kind);
      return true;
    };
    const decrypt = (raw: Uint8Array, iv: Uint8Array) => {
      try {
        const pub = raw.slice(2, 67), ct = raw.slice(67, 1155);
        const aes = hybrid(ml_kem768.decapsulate(ct, kem.secretKey), p256.getSharedSecret(sk, pub, false), pub, point, ct);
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
    const events = new Map(history.events.map(e => [e.index, e]));
    for (const { deposit: d, index, ledger } of history.events) {
      yield;
      if (!d || (address !== null && d.from !== address) || !assets.includes(d.asset)) continue;
      const id = d.from + "/" + d.asset + "/" + d.amount;
      const ordinal = counts.get(id) ?? 0;
      counts.set(id, ordinal + 1);
      // One wallet paying into two private accounts at once can land out of the order they
      // counted, so an account also tries the few places before.
      for (let i = ordinal; i >= 0 && i >= ordinal - (address === null ? 3 : 0); i--) {
        if (!add(deposit(d.asset, d.amount, i, d.from), index)) continue;
        activity.push({ label: "Shielded", amount: d.amount, asset: d.asset, ledger, record: [0, history.tree.leaf(index)!], party: d.from });
        break;
      }
    }
    const processed = new Set<number>();
    for (const { memo, commitment, index } of history.memos) {
      yield;
      const event = events.get(index);
      if (!event || event.kind === "shield" || event.leaves[0] !== commitment || processed.has(index)) continue;
      if (event.kind === "payroll") {
        processed.add(index);
        const payments = event.leaves.slice(0, -1), change = event.leaves.at(-1)!;
        const parts = readPayroll(memo, payments.length);
        if (!parts) continue;
        // Paid by this account: the note it spent is ours, and only this account can make its change.
        const spent = owned.get(event.nullifiers[0]!);
        const left = fromWord(join(new Uint8Array(20), mask(change, parts.change)));
        const key = spent && changeKey(spent.nullifier, commitment);
        const mine = spent !== undefined && left <= spent.amount && poseidon3(key!, left, spent.assetInput) === change;
        let toSelf = 0n;
        for (const line of openPayroll(vault.contract, memo, payments.map(toWord), { point, p256: sk, kem: kem.secretKey })) {
          yield;
          // A payment of nothing only hides how many people were paid.
          if (!line || line.amount < 1n) continue;
          const secret = fromWord(line.secret);
          if (secret === 0n || !isField(secret)) continue;
          const note = assets.map(asset => makeNote(line.amount, asset, secret)).find(n => n.commitment === payments[line.line]);
          if (!note || !add(note, index + line.line, mine ? "own" : "open")) continue;
          if (mine) { toSelf += note.amount; continue; }
          const row: Activity = { label: "Received", ledger: event.ledger, asset: note.asset, amount: note.amount, status: "open", record: [3, commitment], note: note.commitment };
          activity.push(row);
          received.push({ nullifier: note.nullifier, row });
        }
        if (!mine) continue;
        if (left > 0n) add(makeNote(left, spent.asset, key!), index + payments.length);
        ours.add(spent.nullifier);
        const amount = spent.amount - left - toSelf;
        if (amount > 0n) activity.push({ label: "Sent", ledger: event.ledger, asset: spent.asset, amount, inputs: 1, payroll: payments.length, record: [3, commitment] });
        continue;
      }
      let raw: Uint8Array;
      try {
        const text = new TextDecoder().decode(memo);
        if (!text.startsWith("gloam2t.")) continue;
        raw = b64.decode(text.slice(8));
      } catch { continue; }
      if (raw[0] !== 255 || raw[1] !== 2 || raw.length < 1183) continue;
      const iv = raw.slice(1155, 1167);
      const value = fromWord(join(new Uint8Array(20), mask(event.leaves[1]!, iv)));
      processed.add(index);
      const opened = decrypt(raw, iv);
      // This backup securing a payment it received: only it can derive the note's secret, and the
      // send must have spent exactly that payment. A marker a payer wrote fails both checks.
      const s = opened?.secures;
      if (opened && s !== undefined && event.kind === "transfer" && event.nullifiers.length === 1
          && event.nullifiers[0] === s && opened.note.secret === securedSecret(s)) {
        add(opened.note, index);
        ours.add(s);
        // A payment made to a claim link's own account (claim.ts): this is where it reached this one.
        if (!owned.has(s)) activity.push({ label: "Received", ledger: event.ledger, asset: opened.note.asset, amount: opened.note.amount, status: "final", record: [1, commitment], note: commitment });
        continue;
      }
      // A sender can recognize the change commitment even for exact payments.
      // Only report a sent amount when every input belongs to this backup.
      const first = owned.get(event.nullifiers[0]!);
      if (first) {
        const key = changeKey(first.nullifier, commitment);
        const inputs = event.nullifiers.map(n => owned.get(n));
        if (inputs.every(n => n && n.asset === first.asset) &&
            poseidon3(key, value, first.assetInput) === event.leaves[1]) {
          const amount = inputs.reduce((sum, n) => sum + n!.amount, 0n) - value;
          if (amount > 0n) {
            if (value > 0n) add(makeNote(value, first.asset, key), index + 1);
            for (const n of event.nullifiers) ours.add(n);
            // Paid to itself: this backup arranging its own notes (flow.ts "arrange"). Nobody else
            // knows the new note's secret, so it is balance, and nothing was sent or received.
            if (opened) {
              add(opened.note, index);
              continue;
            }
            activity.push({ label: "Sent", ledger: event.ledger, asset: first.asset, amount, inputs: inputs.length, record: [1, commitment] });
          }
        }
      }
      if (opened && add(opened.note, index, "open")) {
        const row: Activity = { label: "Received", ledger: event.ledger, asset: opened.note.asset, amount: opened.note.amount, status: "open", record: [1, commitment], note: commitment };
        activity.push(row);
        received.push({ nullifier: opened.note.nullifier, row });
      }
    }
    for (const row of history.withdrawals) {
      yield;
      const input = owned.get(row.nullifier);
      // A payer can cash out a payment it made, to any account: that is a take-back, not ours.
      if (input && input.asset === row.asset && input.amount === row.amount
          && (kinds.get(row.nullifier) === "own" || (address !== null && row.to === address))) {
        ours.add(row.nullifier);
        activity.push({ label: "Cashed out", ledger: row.ledger, asset: row.asset, amount: row.amount - row.fee, record: [2, row.nullifier], party: row.to });
      }
    }
    for (const { nullifier, row } of received)
      row.status = ours.has(nullifier) ? "final" : history.spent.has(nullifier) ? "taken back" : "open";
    const live = [...owned.values()].filter(n => !history.spent.has(n.nullifier));
    // Balance counts only notes no one else can spend. A received payment stays incoming until secured.
    const notes = live.filter(n => kinds.get(n.nullifier) === "own");
    const incoming = live.filter(n => kinds.get(n.nullifier) === "open");
    return { notes, incoming, all: [...owned.values()], activity: activity.sort((a, b) => b.ledger - a.ledger) };
  }
  function replay(history: History) {
    const steps = replaySteps(history);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }
  async function replayAsync(history: History, signal?: AbortSignal) {
    ensureActive(signal);
    const checkpoint = scanBudget(signal);
    const steps = replaySteps(history);
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      const pause = checkpoint();
      if (pause) await pause;
    }
  }
  const recover = (history: History) => replay(history).notes;
  /** A key for what this browser keeps about the account (payroll runs), apart from every key above. */
  const localKey = (purpose: string) => derive("local/" + purpose);
  return { legacy, vault, tag, address, localKey, deposit, changeKey, secured, seal, sealMany, replay, replayAsync, recover };
}
export type Keys = ReturnType<typeof openKeys>;
