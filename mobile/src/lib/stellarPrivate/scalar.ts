/** r, the BN254 scalar field order. Every public input and note value is below it. */
export const FIELD_ORDER = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

export function isField(x: bigint): boolean {
  return x >= 0n && x < FIELD_ORDER;
}
