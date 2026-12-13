/**
 * Short Gloam addresses (gloamr3.…, 36 characters) for post-quantum ones
 * (gloamr2.…, about 1,700 characters). The format, the checks and the
 * resolving are the SDK's (@gloamtrade/sdk receiveTag "short addresses"), so the
 * app, the SDK and the MCP read a short address the same way.
 *
 * Paying one is always on: everywhere a Gloam address is taken, a short one is
 * read from Base (one eth_getCode on Base's public RPCs, never through
 * gloam.trade), checked (the bytes are written at exactly the address the short
 * form names, and make a whole gloamr2 address), and the payment is sealed to the
 * full key. One that does not resolve is refused before anything is proved.
 *
 * Making one is NEXT_PUBLIC_SHORT_ADDRESSES (off unless "1", "true", "on" or
 * "yes"): the Receive card asks the Gloam relay to write the address's keys on
 * Base once (lib/relay/server relayShortAddress, the relay pays), and shows the
 * short form only once it reads back from the chain. Until then, or if writing
 * fails, it shows the full address, which always works.
 *
 * Writing puts the full address on Base for good, readable by anyone, as a
 * Gloam name does. It says nothing about payments. Nothing about a lookup is
 * kept by Gloam.
 */
import { SHORT_ADDRESS_STORE, SHORT_ADDRESS_STORES, ShortAddressError, resolveReceiveTag, shortReceiveTag, type ShortAddressReader } from "@gloamtrade/sdk";

/** Whether the app makes short addresses. Paying them works either way. */
export function shortAddressesOn(raw: string | undefined = process.env.NEXT_PUBLIC_SHORT_ADDRESSES): boolean {
  return /^(1|true|on|yes)$/i.test((raw ?? "").trim());
}

/** The chain short addresses are written on (Base mainnet). */
export const SHORT_ADDRESS_CHAIN_ID = SHORT_ADDRESS_STORES[SHORT_ADDRESS_STORE]!.chainId;

let reader: ShortAddressReader | null = null;

/** Reads Base through the app's own client for it (Base's public RPCs in order). */
async function baseReader(): Promise<ShortAddressReader> {
  if (reader) return reader;
  const [{ publicClientFor }, { getNetwork }] = await Promise.all([import("./rhClient"), import("./networks")]);
  reader = publicClientFor(getNetwork("base-mainnet"));
  return reader;
}

/** For tests: read short addresses through this instead (null puts Base back). */
export function setShortAddressReader(r: ShortAddressReader | null): void {
  reader = r;
}

/**
 * The whole gloamr2 address a short one stands for, read from Base and checked.
 * Throws the SDK's plain message (ShortAddressError) when it is not written,
 * does not hold a whole address, or can't be read now.
 */
export async function resolveShortAddress(short: string): Promise<string> {
  return resolveReceiveTag(short, { client: await baseReader(), what: "The Gloam address" });
}

export { ShortAddressError };

/** What making a short address needs: a reader for Base and the relay's write. Stand-ins in tests. */
export type ShortAddressDeps = {
  read?: ShortAddressReader;
  write?: (tag: string) => Promise<unknown>;
  /** How long to wait for the write to show on Base, ms. */
  waitMs?: number;
  everyMs?: number;
};

/** Short forms this page already saw written, by full address: no second read. */
const known = new Map<string, string>();
/** One try per address at a time, and none again on this page after one failed. */
const tries = new Map<string, Promise<string | null>>();

async function written(short: string, tag: string, read: ShortAddressReader): Promise<boolean> {
  try {
    return (await resolveReceiveTag(short, { client: read })) === tag;
  } catch {
    return false;
  }
}

/**
 * The short form of `tag` once its keys are on Base: at once when this page saw
 * them already, after one read when they were written before, else after the
 * relay writes them and they read back. null with the flag off, for anything but
 * a whole gloamr2 address, or when writing fails (the full address is shown then).
 * Never throws.
 */
export function ensureShortAddress(tag: string | null | undefined, deps: ShortAddressDeps = {}): Promise<string | null> {
  const t = (tag ?? "").trim();
  if (!t || !shortAddressesOn()) return Promise.resolve(null);
  const short = shortReceiveTag(t);
  if (!short) return Promise.resolve(null);
  const hit = known.get(t);
  if (hit) return Promise.resolve(hit);
  const running = tries.get(t);
  if (running) return running;
  const run = (async (): Promise<string | null> => {
    try {
      const read = deps.read ?? (await baseReader());
      if (!(await written(short, t, read))) {
        const write =
          deps.write ??
          (async (x: string) => {
            const { relayShortAddress } = await import("./relay/client");
            return relayShortAddress({ chainId: SHORT_ADDRESS_CHAIN_ID, tag: x });
          });
        await write(t);
        // shown only once it reads back from the chain
        const until = Date.now() + (deps.waitMs ?? 90_000);
        while (!(await written(short, t, read))) {
          if (Date.now() > until) return null;
          await new Promise((r) => setTimeout(r, deps.everyMs ?? 2_000));
        }
      }
      known.set(t, short);
      return short;
    } catch {
      return null;
    }
  })();
  tries.set(t, run);
  return run;
}

/** For tests: forget what this page saw. */
export function resetShortAddresses(): void {
  known.clear();
  tries.clear();
}
