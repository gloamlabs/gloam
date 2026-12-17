'use dom';

import type { DOMProps } from 'expo/dom';
import { useEffect, useRef } from 'react';
import { computeScan, type ScanJob } from '../lib/stellarPrivate/scanEngine';

// Isolated packaged code only. Pull each input once, after verifying local
// execution. Never render untrusted data, load a remote script or log jobs.
export default function StellarScan({ take, finish }: {
  take: () => Promise<string>;
  finish: (result: string[] | null) => Promise<void>;
  dom?: DOMProps;
}) {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      let result: string[] | null = null;
      try {
        if (location.protocol !== 'file:') throw Error('Local engine required');
        const policy = document.createElement('meta');
        policy.httpEquiv = 'Content-Security-Policy';
        policy.content = "default-src 'none'; base-uri 'none'; form-action 'none'";
        document.head.appendChild(policy);
        const job: ScanJob = JSON.parse(await take());
        result = computeScan(job);
      } catch { /* Report failure without logging inputs. */ }
      await finish(result);
    })();
  }, [take, finish]);
  return null;
}
