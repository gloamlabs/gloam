"use client";

/**
 * Making and checking Stellar proofs in the browser: the circuits' files, hash-checked, for the
 * network's own key set (testnets the dev keys, mainnet the trusted setup's), and the vault's
 * history read whole, as every account reads it, so no node learns which proof is being checked.
 */
import { currentVault } from "../stellarPrivate/deployment";
import { addressInput } from "../stellarPrivate/field";
import { publicHistory } from "../stellarPrivate/flow";
import type { HolderProver } from "../stellarPrivate/holderProof";
import { ledgerClock } from "../stellarPrivate/ledgerTime";
import { activityId, recordTimes, timeOf } from "../stellarPrivate/recordTimes";
import { provingArtifacts, verificationKey } from "./artifacts";
import { checkStellarProof, type StellarProof, type StellarProofDeps, type StellarProofResult } from "./stellarProof";

const ceremony = (network: StellarProof["network"]) => (network === "mainnet" ? "production" : "dev");

export const stellarHolderProver = (network: StellarProof["network"]): HolderProver => async (circuit, input) => {
  const [{ wasm, zkey }, snarkjs] = await Promise.all([provingArtifacts(circuit, ceremony(network)), import("snarkjs")]);
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(input as never, wasm, zkey);
  return { proof, publicSignals };
};

/** When a record landed, from the list of every record's time, or its day from the ledgers either side. */
export const landed: StellarProofDeps["landed"] = async (vault, event) => {
  const times = await recordTimes(vault).catch(() => null);
  const row = timeOf(times, activityId([event.kind === "shield" ? 0 : 1, event.leaves[0]!]));
  if (row) return { at: Math.floor(row.at / 1000), exact: true };
  const at = (await ledgerClock(vault))(event.ledger);
  return at === null ? null : { at: Math.floor(at / 1000), exact: false };
};

export function verifyStellarProofHere(p: StellarProof): Promise<StellarProofResult> {
  return checkStellarProof(p, {
    vault: currentVault,
    assetInput: addressInput,
    history: publicHistory,
    landed,
    verifySnark: async (circuit, signals, proof, network) => {
      const [key, snarkjs] = await Promise.all([verificationKey(circuit, ceremony(network)), import("snarkjs")]);
      return snarkjs.groth16.verify(key as never, signals, proof as never);
    },
  });
}
