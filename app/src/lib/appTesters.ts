/**
 * Applications to test the Gloam app on a phone (gloam.trade/testers): the
 * fields and the rules both the browser and the server use. No server code
 * here, so the form can check an application before sending it. Storage is
 * lib/appTestersStore.
 */
import { EMAIL_MAX, normalizeEmail } from "./updatesEmail";

export const TESTER_PHONES = ["iphone", "android"] as const;
export type TesterPhone = (typeof TESTER_PHONES)[number];
export const TESTER_PHONE_LABEL: Record<TesterPhone, string> = { iphone: "iPhone", android: "Android" };

export const TESTER_USES = ["pay", "payroll", "links", "saving", "other"] as const;
export type TesterUse = (typeof TESTER_USES)[number];
export const TESTER_USE_LABEL: Record<TesterUse, string> = {
  pay: "Pay people",
  payroll: "Payroll",
  links: "Claim links",
  saving: "Saving",
  other: "Other",
};

export const TESTER_LIMITS = { name: 80, handle: 64, email: EMAIL_MAX, model: 60, note: 400 } as const;

export type AppTesterInput = {
  name: string;
  /** Where the invite goes. Lowercased; one application per address. */
  email: string;
  telegram: string;
  x: string | null;
  phone: TesterPhone;
  model: string | null;
  uses: TesterUse[];
  note: string | null;
};

export type AppTesterField = keyof AppTesterInput;

export type AppTesterApplication = AppTesterInput & { id: string; createdAt: number };

/** A field the applicant needs to fix, with a message they can act on. */
export class AppTesterInputError extends Error {
  constructor(
    readonly field: AppTesterField,
    message: string,
  ) {
    super(message);
    this.name = "AppTesterInputError";
  }
}

/** Trimmed single-line text without control characters, cut to `max`. */
function text(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

/** A handle typed as `@name`, `name` or a profile link, reduced to `name`. */
function bareHandle(v: unknown): string {
  return text(v, 120)
    .replace(/^https?:\/\//i, "")
    .replace(/^(www\.)?(t\.me|telegram\.me|x\.com|twitter\.com)\//i, "")
    .replace(/^@/, "")
    .replace(/[/?#].*$/, "");
}

/** Checks an application in the order the form shows it, so the message lands on the topmost problem. */
export function parseAppTesterInput(raw: unknown): AppTesterInput {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;

  const phone = TESTER_PHONES.find((p) => p === b.phone);
  if (!phone) throw new AppTesterInputError("phone", "Choose iPhone or Android.");

  const name = text(b.name, TESTER_LIMITS.name);
  if (!name) throw new AppTesterInputError("name", "Add your name.");

  const email = normalizeEmail(b.email);
  if (!email) throw new AppTesterInputError("email", "Add an email we can write to, like you@example.com.");

  const telegram = bareHandle(b.telegram);
  if (!/^[A-Za-z0-9_]{4,32}$/.test(telegram)) {
    throw new AppTesterInputError("telegram", "Add your Telegram username, like @yourname.");
  }

  const x = bareHandle(b.x);
  if (x && !/^[A-Za-z0-9_]{1,15}$/.test(x)) {
    throw new AppTesterInputError("x", "That X handle doesn't look right. Use the part after x.com/.");
  }

  const picked: unknown[] = Array.isArray(b.uses) ? b.uses : [];
  const uses = TESTER_USES.filter((u) => picked.includes(u));
  if (uses.length === 0) throw new AppTesterInputError("uses", "Pick at least one.");

  return {
    name,
    email,
    telegram,
    x: x || null,
    phone,
    model: text(b.model, TESTER_LIMITS.model) || null,
    uses,
    note: text(b.note, TESTER_LIMITS.note) || null,
  };
}
