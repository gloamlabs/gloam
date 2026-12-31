/**
 * Where applications to test the phone app are kept. Server only.
 *
 * The partner program's store (lib/partnersKv: Upstash Redis in production,
 * in-process locally), under a prefix of its own, apart from the earlier
 * testnet round (lib/testers).
 *
 * One hash, email to application. Setting a field only when it is missing is
 * one command, so an email holds one application even when two arrive at once,
 * and deleting someone's application is one HDEL. No IP address is kept with
 * it; the rate limit holds a hashed IP for up to two hours.
 */
import { randomUUID } from "crypto";
import { TESTER_PHONE_LABEL, TESTER_USE_LABEL, type AppTesterApplication, type AppTesterInput } from "./appTesters";
import { jsonOf, kv } from "./partnersKv";
import { csvRows } from "./testers";

export const APP_TESTERS_KEY = "gloam:testers:phone:v1:applications";
const MAX_APPLICATIONS = 5_000;

/** The list holds this many applications and then takes no more. */
export class AppTestersFullError extends Error {
  constructor() {
    super("The app testers list is full.");
    this.name = "AppTestersFullError";
  }
}

/** Saves an application. When the email already applied, the first application stays as it was. */
export async function saveAppTester(input: AppTesterInput): Promise<{ duplicate: boolean }> {
  const [earlier, count] = await kv([
    ["HGET", APP_TESTERS_KEY, input.email],
    ["HLEN", APP_TESTERS_KEY],
  ]);
  if (earlier != null) return { duplicate: true };
  if (Number(count) >= MAX_APPLICATIONS) throw new AppTestersFullError();
  const application: AppTesterApplication = { id: randomUUID(), ...input, createdAt: Date.now() };
  const [added] = await kv([["HSETNX", APP_TESTERS_KEY, input.email, JSON.stringify(application)]]);
  return { duplicate: Number(added) === 0 };
}

/** Every application, newest first. */
export async function listAppTesters(): Promise<AppTesterApplication[]> {
  const [flat] = await kv([["HGETALL", APP_TESTERS_KEY]]);
  if (!Array.isArray(flat)) return [];
  return flat
    .filter((_, i) => i % 2 === 1)
    .map((raw) => jsonOf<AppTesterApplication>(raw))
    .filter((a): a is AppTesterApplication => a !== null)
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** A spreadsheet of applications. */
export function appTestersCsv(apps: AppTesterApplication[]): string {
  return csvRows([
    ["Applied (UTC)", "Name", "Email", "Phone", "Model", "Telegram username", "X handle", "Would use it for", "Note"],
    ...apps.map((a) => [
      new Date(a.createdAt).toISOString().replace("T", " ").slice(0, 16),
      a.name,
      a.email,
      TESTER_PHONE_LABEL[a.phone],
      a.model,
      a.telegram,
      a.x,
      a.uses.map((u) => TESTER_USE_LABEL[u]).join(", "),
      a.note,
    ]),
  ]);
}
