import type { Circuit } from "@/lib/stellarPrivate/pins";
import type { Job } from "@/lib/stellarPrivate/prover";
import { loadFiles, proveLocal } from "@/lib/stellarPrivate/proofEngine";

const load = (circuit: Circuit) => loadFiles(circuit, self.location.origin + "/circuits");
let warm: { circuit: Circuit; files: ReturnType<typeof load> } | undefined;

self.onmessage = async ({ data }: MessageEvent<Job | { warm: Circuit }>) => {
  if ("warm" in data) {
    const files = load(data.warm);
    warm = { circuit: data.warm, files };
    void files.catch(() => { if (warm?.files === files) warm = undefined; });
    return;
  }
  try {
    const files = await (warm?.circuit === data.circuit ? warm.files : load(data.circuit));
    self.postMessage(await proveLocal(data, files));
  } catch {
    self.postMessage({ error: true });
  }
};
