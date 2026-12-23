// Copied from app/src/lib/stellarPrivate/tree.ts by scripts/vendor-stellar.mjs. Edit it there.
// The note tree as the vault keeps it: depth 20, Poseidon(left, right), empty leaves 0. Built
// from the vault's events (every Shielded and Transferred event names its leaves and their
// index), it gives the Merkle path a spend proves.
import { poseidon2 } from "./poseidon.js";

export const TREE_DEPTH = 20;

let zerosCache: bigint[] | null = null;

/** zeros()[i]: the root of an empty subtree of height i. */
export function zeros(): bigint[] {
  if (!zerosCache) {
    const z = [0n];
    for (let i = 0; i < TREE_DEPTH; i++) z.push(poseidon2(z[i]!, z[i]!));
    zerosCache = z;
  }
  return zerosCache;
}

export type MerklePath = { pathElements: bigint[]; pathIndices: number[] };

export class NoteTree {
  /** levels[h][i]: node i at height h; missing nodes are empty subtrees. */
  private readonly levels: Map<number, bigint>[] = Array.from({ length: TREE_DEPTH + 1 }, () => new Map());
  private count = 0;

  get size(): number {
    return this.count;
  }

  clone(): NoteTree {
    const copy = new NoteTree();
    this.levels.forEach((level, i) => { copy.levels[i] = new Map(level); });
    copy.count = this.count;
    return copy;
  }

  /** Append a leaf; returns its index. */
  insert(leaf: bigint): number {
    const index = this.count;
    if (index >= 2 ** TREE_DEPTH) throw new Error("The note tree is full.");
    this.levels[0]!.set(index, leaf);
    let idx = index;
    for (let h = 0; h < TREE_DEPTH; h++) {
      const left = idx & ~1;
      const parent = poseidon2(this.node(h, left), this.node(h, left + 1));
      idx >>= 1;
      this.levels[h + 1]!.set(idx, parent);
    }
    this.count = index + 1;
    return index;
  }

  /** Put `leaf` at `index`, which must be the next index (events arrive in order). */
  insertAt(index: number, leaf: bigint): void {
    if (index !== this.count) throw new Error(`Leaf ${index} arrived out of order (expected ${this.count}).`);
    this.insert(leaf);
  }

  root(): bigint {
    return this.node(TREE_DEPTH, 0);
  }

  leaf(index: number): bigint | undefined {
    return this.levels[0]!.get(index);
  }

  /** The path from leaf `index` to the root, in the circuits' order (pathIndices 1 = the node is a right child). */
  path(index: number): MerklePath {
    if (index < 0 || index >= this.count) throw new Error(`No leaf ${index}.`);
    const pathElements: bigint[] = [];
    const pathIndices: number[] = [];
    let idx = index;
    for (let h = 0; h < TREE_DEPTH; h++) {
      pathElements.push(this.node(h, idx ^ 1));
      pathIndices.push(idx & 1);
      idx >>= 1;
    }
    return { pathElements, pathIndices };
  }

  private node(h: number, i: number): bigint {
    return this.levels[h]!.get(i) ?? zeros()[h]!;
  }
}
