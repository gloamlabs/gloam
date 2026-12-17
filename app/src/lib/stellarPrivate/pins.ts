export type Circuit = "shield" | "transfer" | "unshield" | "transfer2";
export const CIRCUITS: readonly Circuit[] = ["shield", "transfer", "unshield", "transfer2"];

type Pinned = { file: string; sha256: string };

export const ARTIFACTS: { prover: Pinned; blob: Record<Circuit, Pinned>; witness: Record<Circuit, Pinned> } = {
  prover: { file: "pq/stellar-transfer2.wasm", sha256: "ca3b2ee72425a5cdd37be6bb59166a43b5303271aa50159cda83897e82bdf393" },
  blob: {
    transfer2: { file: "pq/transfer2.pqc", sha256: "46839a861a4a5d1d1baebebc9ce0b01f6a46211be08a8441ad1f7c8b1fedd6f3" },
    shield: { file: "pq/shield.pqc", sha256: "65f5a3c55fe865f412f05a0eddd418906b7b59c790dc913b6f3548d6b75a9518" },
    transfer: { file: "pq/transfer.pqc", sha256: "55d5dd5e22b1891351e53c79525e9c8e70420cdd2dc65eee4d65e6c07e36eca8" },
    unshield: { file: "pq/unshield.pqc", sha256: "995b295f4bbecd38732b2bf106cc09ee0764c0f111bbff2a8ec0900c70c4f1ba" },
  },
  witness: {
    transfer2: { file: "transfer2.wasm", sha256: "5edf90b16a4bcf22292aa0d58ff635fc40a2fdadf591af3378442d2a90f92fd0" },
    shield: { file: "shield.wasm", sha256: "58157ec90f8af891acfa998bd599511b4d5cd06803cea32ab28a6eea8a9b2336" },
    transfer: { file: "transfer.wasm", sha256: "081929509c3477ee264cb2422183018c23122d59952ed4a61c4932c95d360872" },
    unshield: { file: "unshield.wasm", sha256: "84ac0942b1618c6112a10bfe82ff0a62a80b7a14881565781eb513e9e581c480" },
  },
};
