"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from "react";
import { AppLink } from "@/components/AppLink";
import {
  AppTesterInputError,
  TESTER_LIMITS,
  TESTER_PHONES,
  TESTER_PHONE_LABEL,
  TESTER_USES,
  TESTER_USE_LABEL,
  parseAppTesterInput,
  type AppTesterField,
  type AppTesterInput,
  type TesterPhone,
  type TesterUse,
} from "@/lib/appTesters";
import { track } from "@/lib/track";

type Done = { duplicate: boolean; email: string };

/**
 * The application. It is checked with the same rules as the server
 * (lib/appTesters) before it is sent, and the server's answer shows by the
 * field it names.
 */
export function TestersForm({ onPhone }: { onPhone: (phone: TesterPhone) => void }) {
  const [uses, setUses] = useState<TesterUse[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ field: AppTesterField | null; message: string } | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  if (done) return <Success done={done} />;

  function show(err: { field: AppTesterField | null; message: string }) {
    setError(err);
    if (err.field) document.getElementById(`t-${err.field}`)?.focus();
  }

  /** The message goes as soon as its field changes. */
  function fixed(field: string) {
    setError((e) => (e?.field === field ? null : e));
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending) return;
    const f = new FormData(e.currentTarget);
    let input: AppTesterInput;
    try {
      input = parseAppTesterInput({ ...Object.fromEntries(f), uses });
    } catch (err) {
      if (err instanceof AppTesterInputError) return show({ field: err.field, message: err.message });
      throw err;
    }
    setSending(true);
    setError(null);
    try {
      const res = await fetch("/api/testers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, hp: f.get("hp") }),
      });
      const json = (await res.json().catch(() => null)) as
        | { ok: true; data: { duplicate: boolean } }
        | { ok: false; error: { field: AppTesterField | null; message: string } }
        | null;
      if (json?.ok) {
        track("testers_submit", { phone: input.phone, duplicate: json.data.duplicate });
        setDone({ duplicate: json.data.duplicate, email: input.email });
      } else {
        show(json?.error ?? { field: null, message: "We couldn't send that. Try again in a moment." });
      }
    } catch {
      show({ field: null, message: "No connection. Check your internet and try again." });
    } finally {
      setSending(false);
    }
  }

  const fieldError = (k: AppTesterField) => (error?.field === k ? error.message : null);
  const field = (k: AppTesterField): InputHTMLAttributes<HTMLInputElement> => ({
    id: `t-${k}`,
    name: k,
    className: "gl-input",
    "aria-invalid": Boolean(fieldError(k)),
    "aria-describedby": fieldError(k) ? `t-${k}-err` : undefined,
  });
  const handle = { autoComplete: "off", autoCapitalize: "none", spellCheck: false, maxLength: TESTER_LIMITS.handle } as const;

  return (
    <form onSubmit={onSubmit} onChange={(e) => fixed((e.target as unknown as HTMLInputElement).name)} noValidate className="flex flex-col gap-6">
      <fieldset aria-describedby={fieldError("phone") ? "t-phone-err" : undefined}>
        <legend className="text-[13.5px] text-foreground">Your phone</legend>
        <div className="mt-2 grid grid-cols-2 gap-3">
          {TESTER_PHONES.map((p, i) => (
            <label
              key={p}
              className="flex h-12 cursor-pointer items-center justify-between rounded-[14px] border border-line-strong px-4 text-[15px] text-soft transition-colors hover:text-foreground has-[:checked]:border-foreground has-[:checked]:text-foreground has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-foreground"
            >
              <input
                id={i === 0 ? "t-phone" : undefined}
                type="radio"
                name="phone"
                value={p}
                onChange={() => onPhone(p)}
                className="peer sr-only"
              />
              {TESTER_PHONE_LABEL[p]}
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden className="opacity-0 transition-opacity peer-checked:opacity-100">
                <path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </label>
          ))}
        </div>
        <FieldError id="t-phone-err" message={fieldError("phone")} />
      </fieldset>

      <Row label="Model" optional htmlFor="t-model" error={fieldError("model")}>
        <input {...field("model")} placeholder="iPhone 15, Galaxy S24" autoComplete="off" maxLength={TESTER_LIMITS.model} />
      </Row>

      <div className="grid gap-6 sm:grid-cols-2 sm:gap-4">
        <Row label="Name" htmlFor="t-name" error={fieldError("name")}>
          <input {...field("name")} required autoComplete="name" maxLength={TESTER_LIMITS.name} />
        </Row>
        <Row label="Email, for the invite" htmlFor="t-email" error={fieldError("email")}>
          <input
            {...field("email")}
            type="email"
            required
            placeholder="you@example.com"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={TESTER_LIMITS.email}
          />
        </Row>
        <Row label="Telegram username" htmlFor="t-telegram" error={fieldError("telegram")}>
          <input {...field("telegram")} {...handle} required placeholder="@yourname" />
        </Row>
        <Row label="X handle" optional htmlFor="t-x" error={fieldError("x")}>
          <input {...field("x")} {...handle} placeholder="@yourhandle" />
        </Row>
      </div>

      <fieldset aria-describedby={fieldError("uses") ? "t-uses-err" : undefined}>
        <legend className="text-[13.5px] text-foreground">What would you use it for?</legend>
        <div className="mt-2.5 flex flex-wrap gap-2">
          {TESTER_USES.map((u, i) => (
            <button
              key={u}
              id={i === 0 ? "t-uses" : undefined}
              type="button"
              aria-pressed={uses.includes(u)}
              onClick={() => {
                setUses((s) => (s.includes(u) ? s.filter((v) => v !== u) : [...s, u]));
                fixed("uses");
              }}
              className="gl-chip h-9 px-3.5 text-[13.5px]"
            >
              {TESTER_USE_LABEL[u]}
            </button>
          ))}
        </div>
        <FieldError id="t-uses-err" message={fieldError("uses")} />
      </fieldset>

      <Row label="Anything to add?" optional htmlFor="t-note" error={fieldError("note")}>
        <textarea id="t-note" name="note" rows={2} maxLength={TESTER_LIMITS.note} className="gl-input h-auto resize-y py-3 leading-relaxed" />
      </Row>

      {/* people never see this field; bots fill it */}
      <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor="t-hp">Leave this empty</label>
        <input id="t-hp" name="hp" tabIndex={-1} autoComplete="off" />
      </div>

      {error && !error.field && (
        <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-[14px] text-danger">
          {error.message}
        </p>
      )}

      <div>
        <button type="submit" disabled={sending} className="btn btn-ink btn-lg w-full">
          {sending ? "Sending…" : "Apply to test"}
        </button>
        <p className="mt-4 text-[12.5px] leading-relaxed text-mute">
          We never ask for a recovery phrase or private key. By applying you agree to our{" "}
          <Link href="/terms" className="text-foreground underline underline-offset-2">
            Terms of Use
          </Link>
          . Our{" "}
          <Link href="/privacy" className="text-foreground underline underline-offset-2">
            Privacy Policy
          </Link>{" "}
          says what we keep and for how long.
        </p>
      </div>
    </form>
  );
}

function FieldError({ id, message }: { id: string; message: string | null }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-2 text-[13px] text-danger">
      {message}
    </p>
  );
}

function Row({
  label,
  htmlFor,
  optional,
  error,
  children,
}: {
  label: string;
  htmlFor: string;
  optional?: boolean;
  error: string | null;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <label htmlFor={htmlFor} className="flex items-baseline justify-between gap-3 text-[13.5px] text-foreground">
        {label}
        {optional && <span className="text-[12.5px] text-faint">Optional</span>}
      </label>
      <div className="mt-2">{children}</div>
      <FieldError id={`${htmlFor}-err`} message={error} />
    </div>
  );
}

function Success({ done }: { done: Done }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // the form was much taller than this, so bring the answer into view and read it out
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "center" });
  }, []);
  return (
    <div className="flex flex-col items-start py-2">
      <h2 ref={heading} tabIndex={-1} className="text-[26px] font-light leading-tight tracking-[-0.02em] text-foreground outline-none sm:text-[30px]">
        {done.duplicate ? "You've already applied." : "We have your application."}
      </h2>
      <p className="mt-3 max-w-[42ch] text-[15px] leading-relaxed text-soft [overflow-wrap:anywhere]">
        We&rsquo;ll write to <span className="text-foreground">{done.email}</span> when your spot opens.
      </p>
      <AppLink href="/app" className="mt-6 text-[14px] text-mute underline decoration-line-strong underline-offset-4 hover:text-foreground">
        Use Gloam on the web
      </AppLink>
    </div>
  );
}
