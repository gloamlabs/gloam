/** A vault history built by hand, as the Stellar vault would record it, for the self-tests. No network. */
import type { History } from "../src/lib/stellarPrivate/history";
import type { Keys } from "../src/lib/stellarPrivate/keys";
import { randomSecret } from "../src/lib/stellarPrivate/field";
import { makeNote, type Note } from "../src/lib/stellarPrivate/note";
import { poseidon3 } from "../src/lib/stellarPrivate/poseidon";
import { NoteTree } from "../src/lib/stellarPrivate/tree";
import type { StellarVault } from "../src/lib/stellarPrivate/deployment";
import { STELLAR_NETS } from "../src/lib/stellarNet";


export function book(vault: StellarVault, asset: string) {
  const tree = new NoteTree(), spent = new Set<bigint>();
  const history: History = { tree, spent, vault: vault.contract, passphrase: STELLAR_NETS[vault.network].passphrase, memos: [], events: [], withdrawals: [] };
  let ledger = vault.ledger;
  const settle = (keys: Keys, input: Note, payment: Note, tag: string, left: bigint, secures?: bigint) => {
    const secret = keys.changeKey(input.nullifier, payment.commitment);
    const change = poseidon3(secret, left, input.assetInput);
    const memo = keys.seal(payment, tag, change, left, secures);
    const index = tree.insert(payment.commitment);
    tree.insert(change);
    spent.add(input.nullifier);
    history.events.push({ kind: "transfer", index, ledger: ++ledger, leaves: [payment.commitment, change], root: tree.root(), nullifiers: [input.nullifier] });
    history.memos.push({ index, commitment: payment.commitment, memo });
    return { payment: { ...payment, index } as Note, change: (left > 0n ? { ...makeNote(left, asset, secret), index: index + 1 } : null) as Note };
  };
  return {
    history,
    /** `from` adds to `keys`'s account. */
    add(keys: Keys, from: string, amount: bigint, ordinal = 0): Note {
      const note = keys.deposit(asset, amount, ordinal, from);
      const index = tree.insert(note.commitment);
      history.events.push({ kind: "shield", index, ledger: ++ledger, leaves: [note.commitment], root: tree.root(), nullifiers: [], deposit: { from, amount, asset } });
      return { ...note, index };
    },
    pay: (keys: Keys, input: Note, amount: bigint, tag: string) => settle(keys, input, makeNote(amount, asset), tag, input.amount - amount),
    /** One payroll: `people` paid from `input` by one record, padded with payments of nothing to the payer (flow.ts "payroll"). */
    payroll(keys: Keys, input: Note, people: readonly { tag: string; amount: bigint }[], size = 5) {
      const paid = Array.from({ length: size }, (_, i) => {
        const { tag, amount } = people[i] ?? { tag: keys.tag, amount: 0n }, secret = randomSecret();
        return { to: tag, note: { asset, amount, secret, commitment: poseidon3(secret, amount, input.assetInput) } };
      });
      const left = input.amount - people.reduce((sum, p) => sum + p.amount, 0n), secret = keys.changeKey(input.nullifier, paid[0]!.note.commitment);
      const change = poseidon3(secret, left, input.assetInput), memo = keys.sealMany(paid, change, left);
      const leaves = [...paid.map((p) => p.note.commitment), change], index = tree.size;
      for (const leaf of leaves) tree.insert(leaf);
      spent.add(input.nullifier);
      history.events.push({ kind: "payroll", index, ledger: ++ledger, leaves, root: tree.root(), nullifiers: [input.nullifier] });
      history.memos.push({ index, commitment: leaves[0]!, memo });
      return { payments: leaves.slice(0, -1), change: { ...makeNote(left, asset, secret), index: index + size } as Note };
    },
    /** `keys` accepts a payment it was sent. */
    accept: (keys: Keys, note: Note) => settle(keys, note, keys.secured(note), keys.tag, 0n, note.nullifier).payment,
    /** `keys` claims what a claim link's account holds (flow.ts "claim"): the same move as accepting it. */
    claim: (keys: Keys, note: Note) => settle(keys, note, keys.secured(note), keys.tag, 0n, note.nullifier).payment,
    /** Someone who holds the note's secret spends it: a payer taking a payment back. */
    takeBack: (note: Note) => void spent.add(note.nullifier),
    cashOut(note: Note, to: string, fee = 0n) {
      spent.add(note.nullifier);
      history.withdrawals.push({ ledger: ++ledger, to, asset, amount: note.amount, fee, nullifier: note.nullifier });
    },
  };
}
