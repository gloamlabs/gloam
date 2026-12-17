'use dom';

import type { DOMProps } from 'expo/dom';
import { useEffect } from 'react';
import { base64 } from '@scure/base';
import { loadFiles, proveLocal } from '@/lib/stellarPrivate/proofEngine';
import type { Job } from '@/lib/stellarPrivate/prover';

// Packaged Expo DOM component for WebAssembly, which Hermes cannot run.
// Only public, hash-pinned circuit files are downloaded. No remote page or script.
export default function StellarProof({ job, finish }: {
  job: Job;
  finish: (output: { proof: string; publicInputs: string[] } | null) => Promise<void>;
  dom?: DOMProps;
}) {
  useEffect(() => {
    let closed = false;
    void (async () => {
      try {
        const files = await loadFiles(job.circuit, 'https://www.gloam.trade/circuits');
        if (closed) return;
        const result = await proveLocal(job, files);
        if (!closed) await finish({ proof: base64.encode(result.proof), publicInputs: result.publicInputs });
      } catch {
        if (!closed) await finish(null);
      }
    })();
    return () => { closed = true; };
  }, [job, finish]);
  return null;
}
