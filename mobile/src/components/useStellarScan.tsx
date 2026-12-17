import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import type { Accelerate } from '../lib/stellarPrivate/scanEngine';
import { WalletError } from '../lib/stellarWallet';
import StellarScan from './StellarScan';

type Task = {
  id: number;
  take: () => Promise<string>;
  finish: (result: string[] | null) => Promise<void>;
};

export function useStellarScan() {
  const [task, setTask] = useState<Task | null>(null);
  const pending = useRef<(() => void) | null>(null);
  const sequence = useRef(0);
  useEffect(() => () => pending.current?.(), []);
  const run = useCallback<Accelerate>((job, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted || pending.current) return reject(new WalletError('Local history scan interrupted.'));
    const id = ++sequence.current;
    let input = JSON.stringify(job);
    const fail = () => settle(null);
    const timer = setTimeout(fail, 120000);
    function settle(result: string[] | null) {
      if (pending.current !== fail) return;
      input = '';
      pending.current = null;
      clearTimeout(timer);
      signal?.removeEventListener('abort', fail);
      setTask(null);
      if (!result || signal?.aborted) reject(new WalletError('Local history check failed. Refresh to retry.'));
      else resolve(result);
    }
    pending.current = fail;
    signal?.addEventListener('abort', fail, { once: true });
    setTask({
      id,
      take: async () => {
        const value = input;
        input = '';
        return value;
      },
      finish: async result => settle(result),
    });
  }), []);
  return {
    accelerate: __DEV__ || Platform.OS === 'web' ? undefined : run,
    engine: task ? <View pointerEvents="none" style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}>
      <StellarScan key={task.id} take={task.take} finish={task.finish}
        dom={{ style: { width: 1, height: 1 }, unstable_useExpoModulesBridge: false }} />
    </View> : null,
  };
}
