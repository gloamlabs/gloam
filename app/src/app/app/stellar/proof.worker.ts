import type { Job } from "@/lib/stellarPrivate/prover";
import { loadFiles, proveLocal } from "@/lib/stellarPrivate/proofEngine";

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    const files = await loadFiles(data.circuit, self.location.origin + "/circuits");
    self.postMessage(await proveLocal(data, files));
  } catch {
    self.postMessage({ error: true });
  }
};
