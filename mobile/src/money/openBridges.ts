/**
 * The bridge orders this phone keeps until they land (./bridgeIn), written one
 * change at a time so two orders never overwrite each other.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { load } from '@/storage';

import { bridgesIn, OPEN_BRIDGE_KEY, withBridge, type OpenBridge } from './bridgeIn';

let line: Promise<unknown> = Promise.resolve();

function change(f: (kept: OpenBridge[]) => OpenBridge[]): Promise<void> {
  const run = line.then(async () => AsyncStorage.setItem(OPEN_BRIDGE_KEY, JSON.stringify(f(await openBridges()))));
  line = run.catch(() => {});
  return run;
}

export const openBridges = async (): Promise<OpenBridge[]> => bridgesIn(await load<unknown>(OPEN_BRIDGE_KEY));

/** Kept before its address shows: once it is on screen, money can be on its way to it. */
export const keepBridge = (o: OpenBridge) => change((l) => withBridge(l, o));

/** It landed, came back or failed, and there is nothing left to follow. */
export const endBridge = (requestId: string) => change((l) => l.filter((x) => x.requestId !== requestId));

/** The person let go of one that nothing had reached. Still asked about, in case money was already on its way to it. */
export const dropBridge = (requestId: string) => change((l) => l.map((x) => (x.requestId === requestId ? { ...x, dropped: true as const } : x)));
