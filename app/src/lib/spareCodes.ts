"use client";

/**
 * Backup codes a recovery backup held for a private account this browser opens
 * with another code. It happens when two devices each made one before either
 * saw the other's. A kept code is never replaced (lib/ownerCodes,
 * lib/solanaRings/gloamCodes), and a save replaces the whole backup, so without
 * this the other device's code would leave the backup with the next save here,
 * and it may open an account that holds money. They are kept here sealed like
 * the codes themselves and go back into every save, beside this browser's own.
 */
import { scopedKey, writableKey } from "./accountSlot";
import { openJson, sealJson } from "./noteVault";

const STORE_KEY = "gloam.spare-codes.v1";
const UNREADABLE_KEY = "gloam.spare-codes.unreadable.v1";

export type CodeChain = "solana" | "starknet" | "stellar";
/** One code, as the backup carries it: its network, the wallet it is for and the secret in hex. */
export type SpareCode = { chain: CodeChain; owner: string; secret: string };

const EVM_OWNER = /^0x[0-9a-f]{40}$/;
const OWNER: Record<CodeChain, RegExp> = { solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, starknet: EVM_OWNER, stellar: EVM_OWNER };
const SECRET_HEX = /^[0-9a-f]{32}$/;

export const codeKey = (c: SpareCode) => `${c.chain}:${c.owner}:${c.secret}`;

/** The codes in `value`, each once, with anything malformed left out. */
export function parseCodeList(value: unknown): SpareCode[] {
  const out = new Map<string, SpareCode>();
  for (const e of Array.isArray(value) ? (value as Partial<SpareCode>[]) : []) {
    if (!e || typeof e.owner !== "string" || typeof e.secret !== "string" || !SECRET_HEX.test(e.secret)) continue;
    if (!e.chain || !Object.hasOwn(OWNER, e.chain) || !OWNER[e.chain].test(e.owner)) continue;
    const c: SpareCode = { chain: e.chain, owner: e.owner, secret: e.secret };
    out.set(codeKey(c), c);
  }
  return [...out.values()];
}

/** Codes this page could not write down (a full storage): still carried by its saves. */
let unwritten: SpareCode[] = [];

async function readAll(): Promise<SpareCode[]> {
  if (typeof window === "undefined") return [];
  const key = scopedKey(STORE_KEY);
  const raw = key ? window.localStorage.getItem(key) : null;
  if (!raw) return unwritten;
  const value = await openJson<unknown>(raw);
  if (value === null) {
    const aside = scopedKey(UNREADABLE_KEY);
    if (aside && !window.localStorage.getItem(aside)) window.localStorage.setItem(aside, raw);
    return unwritten;
  }
  return parseCodeList([...parseCodeList(value), ...unwritten]);
}

let queue: Promise<unknown> = Promise.resolve();

/** Keeps these beside the ones already here. Never throws: a code that can't be written stays in this page's saves. */
export function keepSpareCodes(codes: readonly SpareCode[]): Promise<void> {
  if (!codes.length) return Promise.resolve();
  const run = queue.then(async () => {
    const all = await readAll();
    const next = parseCodeList([...all, ...codes]);
    if (next.length === all.length) return;
    try {
      window.localStorage.setItem(writableKey(STORE_KEY), await sealJson(next));
      unwritten = [];
    } catch {
      unwritten = next;
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

/** What the recovery backup carries of them. */
export async function spareCodesForBackup(): Promise<SpareCode[]> {
  await queue;
  return readAll();
}
