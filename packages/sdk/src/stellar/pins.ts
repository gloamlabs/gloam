// Copied from app/src/lib/stellarPrivate/pins.ts by scripts/vendor-stellar.mjs. Edit it there.
export type Circuit = "shield" | "transfer" | "unshield" | "transfer2" | "payroll";
export const CIRCUITS: readonly Circuit[] = ["shield", "transfer", "unshield", "transfer2", "payroll"];

type Pinned = { file: string; sha256: string };

export const ARTIFACTS: { prover: Pinned; blob: Record<Circuit, Pinned>; witness: Record<Circuit, Pinned> } = {
  prover: { file: "pq/stellar-payroll-prover.wasm", sha256: "be995aa775792f8ee96aed3ba299f716443190aa08bd8c8ff8f81acbc1344b21" },
  blob: {
    payroll: { file: "pq/stellar_payroll.pqc", sha256: "67848a326ac33333c01d15e270fd7e51612b6dad5565568e755ae308757d05fd" },
    transfer2: { file: "pq/transfer2_memo.pqc", sha256: "fd633e58c59ff92a1ebf39dec298f27de4c0b9cc43f1c01cd01e3bd55e68ba47" },
    shield: { file: "pq/shield.pqc", sha256: "65f5a3c55fe865f412f05a0eddd418906b7b59c790dc913b6f3548d6b75a9518" },
    transfer: { file: "pq/transfer_memo.pqc", sha256: "408be08e9b4b8fac7b27fe1aa9c055b57bce4151ad1450d297809b27820aed39" },
    unshield: { file: "pq/unshield.pqc", sha256: "995b295f4bbecd38732b2bf106cc09ee0764c0f111bbff2a8ec0900c70c4f1ba" },
  },
  witness: {
    payroll: { file: "stellar_payroll.wasm", sha256: "a2c6b54d7b3dc4c00533b931488f56b80573f9000646f570ceab6557649c61bf" },
    transfer2: { file: "transfer2_memo.wasm", sha256: "0bf7c252307d376b89484d0bd105e76dd94fea78aff2e8c08350da1ea28fdd97" },
    shield: { file: "shield.wasm", sha256: "58157ec90f8af891acfa998bd599511b4d5cd06803cea32ab28a6eea8a9b2336" },
    transfer: { file: "transfer_memo.wasm", sha256: "6e366bf29f22789a3b4283bbb992b640edf9fb640254ef053f953ee7d8ba566a" },
    unshield: { file: "unshield.wasm", sha256: "84ac0942b1618c6112a10bfe82ff0a62a80b7a14881565781eb513e9e581c480" },
  },
};
