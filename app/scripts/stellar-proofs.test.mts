// Node 24. For the standalone mobile tree point STELLAR_CIRCUITS at app/public/circuits.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { TEST_VAULT } from "../src/lib/stellarPrivate/deployment";
import { makeNote } from "../src/lib/stellarPrivate/note";
import { loadFiles, proveLocal } from "../src/lib/stellarPrivate/proofEngine";
import { Prover, memoInput } from "../src/lib/stellarPrivate/prover";
import { NoteTree } from "../src/lib/stellarPrivate/tree";

test("pinned Stellar proofs verify, use fresh randomness and refuse zero or repeated randomness", async () => {
  const folder = process.env.STELLAR_CIRCUITS ?? "public/circuits";
  const fetch = globalThis.fetch;
  const random = crypto.getRandomValues;
  const asset = TEST_VAULT.assets.XLM;
  const note = makeNote(1000n, asset);
  const other = makeNote(600n, asset);
  const tree = new NoteTree();
  tree.insert(note.commitment);
  const path = tree.path(0);
  const root = tree.root();
  const prover = new Prover(async (job) => {
    const files = await loadFiles(job.circuit, "https://local.invalid");
    const result = await proveLocal(job, files);
    return { ...result, proof: new Uint8Array(result.proof) };
  });
  try {
    globalThis.fetch = async (url) => {
      const name = new URL(String(url));
      assert.equal(name.origin, "https://local.invalid");
      return new Response(readFileSync(join(folder, name.pathname)));
    };
    const first = await prover.shield(note);
    assert.notDeepEqual(first.proof, (await prover.shield(note)).proof);
    const memo = Uint8Array.of(1, 2, 3);
    const single = await prover.transfer({
      memo,
      input: note,
      root,
      path,
      payment: makeNote(600n, asset),
      change: makeNote(400n, asset),
    });
    await prover.unshield({ note, root, path, recipient: TEST_VAULT.owner });
    tree.insert(other.commitment);
    assert.equal(single.publicInputs.length, 5);
    assert.equal(single.publicInputs[4], memoInput(memo));
    const pair = await prover.transfer2(
      tree.root(),
      [
        { note, path: tree.path(0) },
        { note: other, path: tree.path(1) },
      ],
      makeNote(1300n, asset),
      makeNote(300n, asset),
      memo,
    );
    assert.equal(pair.publicInputs.length, 6);
    assert.equal(pair.publicInputs[5], memoInput(memo));
    assert.notEqual(pair.publicInputs[5], memoInput(Uint8Array.of(1, 2, 4)));
    const fixed =
      (byte: number): Crypto["getRandomValues"] =>
      <T,>(a: T) => {
        assert.ok(a instanceof Uint8Array);
        a.fill(byte);
        return a;
      };
    crypto.getRandomValues = fixed(0);
    await assert.rejects(prover.shield(note), /random source repeated/);
    crypto.getRandomValues = fixed(19);
    await prover.shield(note);
    await assert.rejects(prover.shield(note), /random source repeated/);
  } finally {
    globalThis.fetch = fetch;
    crypto.getRandomValues = random;
  }
});
