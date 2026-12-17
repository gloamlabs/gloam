'use dom';

import type { DOMProps } from 'expo/dom';
import { useEffect, useRef } from 'react';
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
  // Expo sends the initial props again when the DOM announces it is ready.
  // Reuse the same in-flight downloads without caching any witness or proof.
  const loading = useRef<{ circuit: Job['circuit']; files: ReturnType<typeof loadFiles> } | null>(null);
  useEffect(() => {
    let closed = false;
    void (async () => {
      try {
        if (loading.current?.circuit !== job.circuit) {
          loading.current = { circuit: job.circuit, files: loadFiles(job.circuit, 'https://www.gloam.trade/circuits') };
        }
        const files = await loading.current.files;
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
