// Copied from app/src/lib/stellarPrivate/poseidon.ts by scripts/vendor-stellar.mjs. Edit it there.
// circomlib's Poseidon over the BN254 scalar field, the hash inside Gloam's circuits: two inputs
// for the note tree and nullifiers (t = 3), three for note commitments (t = 4). Parameters from
// tools/poseidon_params.py (the Grain LFSR, checked against the circuits' outputs).
import { FIELD_ORDER as P, isField } from "./field.js";
import { POSEIDON_PARAMS } from "./poseidonParams.js";

type Params = { t: number; roundsF: number; roundsP: number; rc: bigint[]; mds: bigint[][] };

const cache = new Map<number, Params>();

function params(t: 3 | 4): Params {
  let p = cache.get(t);
  if (!p) {
    const raw = POSEIDON_PARAMS[t];
    p = { t, roundsF: raw.roundsF, roundsP: raw.roundsP, rc: raw.rc.map(BigInt), mds: raw.mds.map((row) => row.map(BigInt)) };
    cache.set(t, p);
  }
  return p;
}

function pow5(x: bigint): bigint {
  const x2 = (x * x) % P;
  return (((x2 * x2) % P) * x) % P;
}

/** Poseidon of two or three field elements, as circomlib's Poseidon(n). */
export function poseidon(inputs: readonly bigint[]): bigint {
  if (inputs.length !== 2 && inputs.length !== 3) throw new Error("Poseidon takes two or three inputs here.");
  for (const x of inputs) if (!isField(x)) throw new Error("A Poseidon input is not a field element.");
  const { t, roundsF, roundsP, rc, mds } = params((inputs.length + 1) as 3 | 4);
  let s = [0n, ...inputs];
  for (let r = 0; r < roundsF + roundsP; r++) {
    s = s.map((a, i) => (a + rc[r * t + i]!) % P);
    if (r < roundsF / 2 || r >= roundsF / 2 + roundsP) s = s.map(pow5);
    else s[0] = pow5(s[0]!);
    s = mds.map((row) => row.reduce((acc, m, j) => (acc + m * s[j]!) % P, 0n));
  }
  return s[0]!;
}

export const poseidon2 = (a: bigint, b: bigint): bigint => poseidon([a, b]);
export const poseidon3 = (a: bigint, b: bigint, c: bigint): bigint => poseidon([a, b, c]);
