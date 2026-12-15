import { GLOAM_ORIGIN } from '../config';

/**
 * The mainnet circuit files, the same ones gloam.trade proves with
 * (app/src/lib/circuitArtifacts.ts): the shared .wasm files and the trusted
 * setup's final keys (ceremony-final). Fetched from gloam.trade when first
 * needed and checked against these SHA-256 fingerprints before use, so a
 * changed file can never make a proof.
 */
export type CircuitName = 'unshield' | 'transfer' | 'shield' | 'receipt' | 'funds';

type File = { url: string; sha256: string };

export const CIRCUITS: Record<CircuitName, { wasm: File; zkey: File }> = {
  unshield: {
    wasm: { url: `${GLOAM_ORIGIN}/circuits/unshield.wasm`, sha256: '84ac0942b1618c6112a10bfe82ff0a62a80b7a14881565781eb513e9e581c480' },
    zkey: { url: `${GLOAM_ORIGIN}/circuits/final/unshield_final.zkey`, sha256: '5a12073f3f84b52f794feaf862fb1d48301124319db95a9c6d0dc58277fa54ed' },
  },
  transfer: {
    wasm: { url: `${GLOAM_ORIGIN}/circuits/transfer.wasm`, sha256: '081929509c3477ee264cb2422183018c23122d59952ed4a61c4932c95d360872' },
    zkey: { url: `${GLOAM_ORIGIN}/circuits/final/transfer_final.zkey`, sha256: 'bdbae966705bc85e76571b4945da74a43fc4503a955fd4e3799358bcff749cdb' },
  },
  // The proof of payment circuit (web lib/proofs/artifacts: the shared .wasm, the ceremony's final key).
  receipt: {
    wasm: { url: `${GLOAM_ORIGIN}/circuits/receipt.wasm`, sha256: '14733e0d4f598d6b392ce8e955eae5624ace80932aa9acdb9298d26c6d1a8fc1' },
    zkey: { url: `${GLOAM_ORIGIN}/circuits/final/receipt_final.zkey`, sha256: 'b6b2352ecb393c7f0709177f89168d9d4fef53282fb24a98c1c08d9adb7cdd86' },
  },
  // The proof of funds circuit (web lib/proofs/artifacts: the shared .wasm, the ceremony's final key).
  funds: {
    wasm: { url: `${GLOAM_ORIGIN}/circuits/funds.wasm`, sha256: '92107909cf3beed082adfadc26195c450e071a8350632f38ef9f8aca40cac1eb' },
    zkey: { url: `${GLOAM_ORIGIN}/circuits/final/funds_final.zkey`, sha256: 'e3fadcf8ce4aeaf07a6a96c2b74b6774ae0a8ba3c1aa4496a033c69f81b54228' },
  },
  shield: {
    wasm: { url: `${GLOAM_ORIGIN}/circuits/shield.wasm`, sha256: '58157ec90f8af891acfa998bd599511b4d5cd06803cea32ab28a6eea8a9b2336' },
    zkey: { url: `${GLOAM_ORIGIN}/circuits/final/shield_final.zkey`, sha256: '3054877c35e2e0e9f76c43aa4791ac2b3ac51b8967d51be2215e89c0a5fbb512' },
  },
};

/** The circuits a vault checks spends and deposits with: the post-quantum vaults prove these three. */
export type PqCircuitName = 'shield' | 'transfer' | 'unshield';

/** What a post-quantum proof of one circuit is made from. */
export type PqFiles = { prover: File; blob: File; wasm: File };

/**
 * The post-quantum prover's files, the ones gloam.trade proves with
 * (app/src/lib/pq/artifacts.ts, @gloamtrade/sdk PQ_ARTIFACTS, pq-core
 * 242c9133): the prover compiled to WebAssembly, each circuit's .pqc blob, and
 * the same circom witness generator the Groth16 proofs use. Checked against
 * these fingerprints before use (scripts/selftest-pq.mts holds them to the SDK).
 */
const PQ_PROVER: File = { url: `${GLOAM_ORIGIN}/circuits/pq/pq_prover.wasm`, sha256: 'cb367438fb8c088440e6b19b9341edf16f36634bbb3de9b1168e9a46b5606ddb' };

export const PQ_CIRCUITS: Record<PqCircuitName, PqFiles> = {
  shield: {
    prover: PQ_PROVER,
    blob: { url: `${GLOAM_ORIGIN}/circuits/pq/shield.pqc`, sha256: '65f5a3c55fe865f412f05a0eddd418906b7b59c790dc913b6f3548d6b75a9518' },
    wasm: CIRCUITS.shield.wasm,
  },
  transfer: {
    prover: PQ_PROVER,
    blob: { url: `${GLOAM_ORIGIN}/circuits/pq/transfer.pqc`, sha256: '55d5dd5e22b1891351e53c79525e9c8e70420cdd2dc65eee4d65e6c07e36eca8' },
    wasm: CIRCUITS.transfer.wasm,
  },
  unshield: {
    prover: PQ_PROVER,
    blob: { url: `${GLOAM_ORIGIN}/circuits/pq/unshield.pqc`, sha256: '995b295f4bbecd38732b2bf106cc09ee0764c0f111bbff2a8ec0900c70c4f1ba' },
    wasm: CIRCUITS.unshield.wasm,
  },
};
