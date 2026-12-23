/**
 * Where Stellar payroll runs and schedules live in this browser: a sealed list of each per private
 * account and vault. They name who is paid and how much, so they are sealed with a key only that account
 * derives (keys.ts localKey), by the stores Starknet's use (starknetPrivacy/payrollStore and
 * payrollSchedule). They stay in this browser: they are in no backup.
 */
import { readsAsSchedule, scheduleStore, type ScheduleStore, type StarknetSchedule } from "../starknetPrivacy/payrollSchedule";
import { runCipher, sealedList, withRunLock, type RunStorage } from "../starknetPrivacy/payrollStore";
import type { Keys } from "./keys";
import { isRun, runOpen, type PayrollRun } from "./payroll";

type Account = Pick<Keys, "tag" | "localKey" | "vault">;

const DOMAIN = "gloam/stellar-payroll/v1\n";
const SCHEDULES = "gloam/stellar-payroll-schedules/v1\n";
/** Finished runs kept besides the open ones. A private address is long, so not many. */
const KEEP_FINISHED = 4;

/** What names an account here: the check its private address ends with, as a number. */
const accountId = (keys: Pick<Keys, "tag">) => "0x" + keys.tag.slice(keys.tag.lastIndexOf(".") + 1);

async function sealed(keys: Account, domain: string) {
  const secret = keys.localKey("payroll");
  const cipher = await runCipher(BigInt("0x" + Array.from(secret, (b) => b.toString(16).padStart(2, "0")).join("")), accountId(keys), domain);
  secret.fill(0);
  return cipher;
}

export async function stellarPayrollStore(keys: Account, storage?: RunStorage) {
  const id = accountId(keys);
  const list = sealedList<PayrollRun>({
    key: `gloam:stellar-payroll:v1:${keys.vault.network}:${id.slice(2)}`,
    cipher: await sealed(keys, DOMAIN),
    domain: DOMAIN,
    isItem: isRun,
    keep: runOpen,
    keepOthers: KEEP_FINISHED,
    ...(storage ? { storage } : {}),
  });
  return { ...list, load: async () => (await list.load()).filter((r) => r.vault === keys.vault.contract) };
}
export type StellarPayrollStore = Awaited<ReturnType<typeof stellarPayrollStore>>;

/** The account's saved paydays. `address`: whether a person's private address reads as one. */
export async function stellarScheduleStore(keys: Account, address: (a: string) => boolean, storage?: RunStorage): Promise<ScheduleStore> {
  return scheduleStore({
    key: `gloam:stellar-payroll-schedules:v1:${keys.vault.network}:${accountId(keys).slice(2)}`,
    cipher: await sealed(keys, SCHEDULES),
    domain: SCHEDULES,
    isItem: (v): v is StarknetSchedule => readsAsSchedule(v, [keys.vault.network], address),
    ...(storage ? { storage } : {}),
  });
}

/** Run `fn` unless another tab is paying this account's runs: then false, and `fn` isn't run. */
export const oneTab = (keys: Pick<Keys, "tag">, fn: () => Promise<void>) => withRunLock(accountId(keys), fn);
