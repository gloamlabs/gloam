import { NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/adminAuth";
import { AppTesterInputError, parseAppTesterInput, type AppTesterApplication } from "@/lib/appTesters";
import { AppTestersFullError, appTestersCsv, listAppTesters, saveAppTester } from "@/lib/appTestersStore";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { KvUnavailableError, kvBackend } from "@/lib/partnersKv";
import { recordTractionEvent } from "@/lib/tractionStore";
import { listTesterApplications, testersCap, testersCsv, type TesterApplication } from "@/lib/testers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 4_000;
/** Tries per IP per minute. Generous because mobile carriers put many people behind one IP. */
const RATE_LIMIT = 30;
/** Complete applications per IP per hour. A person applies once; this keeps one sender from filling the list. */
const APPLICATIONS_PER_HOUR = 10;

function fail(status: number, message: string, field: string | null = null, headers?: HeadersInit) {
  return NextResponse.json({ ok: false, error: { field, message } }, { status, headers });
}

/** Apply to test the phone app. The answer says only whether this email had already applied. */
export async function POST(req: Request) {
  // Gloam's own form only: a page elsewhere could post a plain-text form that reads as JSON, from each visitor's IP
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return fail(403, "Apply from gloam.trade/testers.");
  const rate = await hitRateLimit(clientIp(req), "testers", RATE_LIMIT);
  if (!rate.allowed) {
    return fail(429, "Too many tries. Wait a minute and send it again.", null, {
      "Retry-After": String(rate.retryAfterSec),
    });
  }

  const raw = await req.text();
  if (raw.length > MAX_BODY) return fail(413, "That's more than the form takes. Shorten your note and try again.");
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, "Something went wrong sending the form. Refresh and try again.");
  }

  // a field people never see: bots fill it, so pretend it worked and keep nothing
  const trap = (body as { hp?: unknown } | null)?.hp;
  if (typeof trap === "string" && trap.trim()) {
    return NextResponse.json({ ok: true, data: { duplicate: false } });
  }

  try {
    const input = parseAppTesterInput(body);
    const hourly = await hitRateLimit(clientIp(req), "testers-apply", APPLICATIONS_PER_HOUR, Date.now(), 3600);
    if (!hourly.allowed) {
      return fail(429, "Too many applications from this connection. Try again later, or email hello@gloam.trade.", null, {
        "Retry-After": String(hourly.retryAfterSec),
      });
    }
    const { duplicate } = await saveAppTester(input);
    if (!duplicate) {
      await recordTractionEvent({
        t: "tester_applied",
        path: "/testers",
        ref: null,
        meta: { phone: input.phone },
        ts: Date.now(),
        ua: null,
      }).catch(() => {});
    }
    return NextResponse.json({ ok: true, data: { duplicate } });
  } catch (e) {
    if (e instanceof AppTesterInputError) return fail(400, e.message, e.field);
    if (e instanceof AppTestersFullError) return fail(409, "We have all the applications we can take for now. Email hello@gloam.trade if you'd still like to test.");
    if (e instanceof KvUnavailableError) {
      return fail(503, "Applications are paused for a moment. Try again shortly, or email hello@gloam.trade.");
    }
    return fail(500, "We couldn't save that. Try again, or email hello@gloam.trade.");
  }
}

const NO_STORE = { "Cache-Control": "no-store" };

function csv(name: string, body: string) {
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      ...NO_STORE,
    },
  });
}

/**
 * Admin only: both rounds, newest first. `app` is the phone app's testers,
 * `testnet` the earlier round. `?format=csv` downloads the phone app's
 * applications as a spreadsheet, `?format=csv&round=testnet` the earlier ones.
 */
export async function GET(req: Request) {
  if (!(await isAdminAuthenticated())) return fail(401, "Admin session required.");
  const backend = kvBackend();
  let app: AppTesterApplication[] = [];
  let testnet: TesterApplication[] = [];
  try {
    if (backend !== "none") [app, testnet] = await Promise.all([listAppTesters(), listTesterApplications()]);
  } catch {
    return fail(503, "Could not read tester applications.");
  }

  const q = new URL(req.url).searchParams;
  if (q.get("format") === "csv") {
    return q.get("round") === "testnet"
      ? csv("gloam-testers-testnet.csv", testersCsv(testnet))
      : csv("gloam-app-testers.csv", appTestersCsv(app));
  }
  return NextResponse.json({ ok: true, data: { backend, app, testnet: { cap: testersCap(), applications: testnet } } }, { headers: NO_STORE });
}
