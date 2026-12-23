"use client";

/**
 * Payment requests on Stellar (lib/stellarPrivate/requestLink), as on the
 * other networks:
 *
 *  - StellarRequestCard: Receive's "Request a payment". A link with this
 *    private address, an amount or none, a note and a name; its QR (made
 *    here), Copy link and Share.
 *  - StellarAddressQr: the private address alone, as a QR code a phone camera
 *    opens: the same link with nothing asked for.
 *  - useStellarRequestInHash: the request a link put in the address bar, for Pay.
 *  - StellarRequestBanner: the line Pay shows when a link filled it. The name
 *    is what the link says, never trusted on its own.
 *  - StellarRequestLead: above the open-your-account card, when a request link
 *    brought someone here before their account was open.
 *
 * The codec holds the address's cryptography, so it loads when it is needed.
 */
import { useEffect, useState } from "react";
import { amountChars, readAmountText } from "@/lib/amountText";
import { PAYMENT_NOTE_MAX } from "@/lib/paymentNote";
import { STELLAR_APP, STELLAR_NAME, currentVault } from "@/lib/stellarPrivate/deployment";
import { requestBodyFromHash } from "@/lib/stellarPrivate/links";
import type { StellarRequest, StellarRequestOnPay } from "@/lib/stellarPrivate/requestLink";
import { LockGlyph } from "./SolanaParts";
import { STELLAR_TOKEN, useStellar } from "./StellarAccount";
import { stellarAmount } from "./StellarParts";
import { parseStarkAmount } from "./StarknetAccount";
import { StellarQr } from "./StellarQr";
import { TokenLogo } from "./TokenLogo";

const { symbol, decimals } = STELLAR_TOKEN;
const U64_MAX = (1n << 64n) - 1n;
const label = (amount: bigint) => `${stellarAmount(amount)} ${symbol}`;
/** A private address by its ends: they all start alike, so more of the front shows. */
const ends = (tag: string) => `${tag.slice(0, 14)}...${tag.slice(-6)}`;

type Links = { url: string; qr: string };
async function linksFor(r: StellarRequest): Promise<Links> {
  const { requestLinks } = await import("@/lib/stellarPrivate/requestLink");
  return requestLinks(r, currentVault(STELLAR_APP!)!, window.location.origin);
}

/** Copy the link, or share it where the phone can. */
export function LinkButtons({ url, text, quiet = false }: { url: string; text: string; /** One of several in a list. */ quiet?: boolean }) {
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
    window.setTimeout(() => setCopy("idle"), 2000);
  };
  return (
    <>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => void onCopy()} className={`btn ${quiet ? "btn-ghost" : "btn-ink"} btn-sm h-10`} aria-live="polite">
          {copy === "copied" ? "Copied" : "Copy link"}
        </button>
        {canShare && (
          <button type="button" onClick={() => void navigator.share({ title: "Gloam", text, url }).catch(() => {})} className="btn btn-ghost btn-sm h-10">
            Share
          </button>
        )}
      </div>
      {copy === "failed" && (
        <p role="alert" className="mt-2 text-[12.5px] text-danger">
          Couldn&apos;t copy the link. Try again.
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Receive: the address as a QR code

export function StellarAddressQr({ tag }: { tag: string }) {
  const [open, setOpen] = useState(false);
  const [made, setMade] = useState<{ tag: string; links: Links | null } | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void linksFor({ to: tag, amount: null, note: "", name: "" })
      .then((links) => live && setMade({ tag, links }))
      .catch(() => live && setMade({ tag, links: null }));
    return () => {
      live = false;
    };
  }, [open, tag]);
  const links = made?.tag === tag ? made.links : undefined;
  return (
    <div className="mt-3">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="btn btn-ghost btn-sm h-10">
        {open ? "Hide QR code" : "Show QR code"}
      </button>
      {open && (
        <div className="mt-4">
          {links ? (
            <>
              <StellarQr dense text={links.qr} alt="QR code for your private address on Stellar" />
              <p className="mt-3 max-w-[44ch] text-[13px] leading-relaxed text-mute">Hold a phone camera close, so the code fills its screen. It opens Pay with your address filled in.</p>
              <LinkButtons url={links.url} text={`Pay me privately on Gloam, on ${STELLAR_NAME}. The link fills in my private address.`} />
            </>
          ) : (
            <p role="status" className="text-[13px] text-mute">
              {links === null ? "Couldn't make the QR code. Copy the address instead." : "Making QR..."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Receive: Request a payment

export function StellarRequestCard() {
  const to = useStellar()?.tag ?? null;
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ links: Links; label: string; to: string } | null>(null);
  const live = made && made.to === to ? made : null;
  const typed = readAmountText(amount, decimals);
  const shown = error ?? (typed.ok ? null : typed.error);
  const change = (set: (v: string) => void) => (v: string) => {
    set(v);
    setError(null);
    setMade(null);
  };

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!to || !typed.ok) return;
    const value = typed.text ? parseStarkAmount(typed.text, decimals) : null;
    if (typed.text && (value === null || value > U64_MAX)) {
      setError(value === null ? "Enter an amount above zero, or leave it empty." : "That amount is too large.");
      return;
    }
    try {
      const links = await linksFor({ to, amount: value, note, name });
      setError(null);
      setMade({ links, label: value !== null ? label(value) : `any amount of ${symbol}`, to });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't make the link.");
    }
  }

  const field = (id: string, title: string, value: string, set: (v: string) => void, max: number, placeholder: string) => (
    <div className="min-w-0">
      <label htmlFor={id} className="text-[13px] text-mute">
        {title} <span className="text-faint">(optional)</span>
      </label>
      <input id={id} type="text" autoComplete="off" maxLength={max} value={value} onChange={(e) => change(set)(e.target.value)} placeholder={placeholder} className="gl-input mt-2" />
    </div>
  );

  return (
    <div>
      <form onSubmit={(e) => void onCreate(e)} noValidate className="mt-3 space-y-4">
        <div>
          <label htmlFor="xlm-req-amount" className="text-[13px] text-mute">
            Amount <span className="text-faint">(optional)</span>
          </label>
          <div data-invalid={Boolean(shown) || undefined} className="gl-inputcard mt-2 flex items-center gap-2 rounded-[16px] py-2 pl-4 pr-2">
            <input
              id="xlm-req-amount"
              inputMode="decimal"
              autoComplete="off"
              value={amount}
              onChange={(e) => change(setAmount)(amountChars(e.target.value))}
              placeholder="0"
              aria-invalid={shown ? true : undefined}
              aria-describedby={shown ? "xlm-req-amount-hint" : undefined}
              className="tnum min-w-0 flex-1 bg-transparent text-[28px] font-light leading-[1.25] tracking-[-0.02em] text-foreground outline-none! placeholder:text-faint"
            />
            <span className="flex h-10 shrink-0 items-center gap-2 rounded-full bg-surface pl-1.5 pr-3.5 text-[14px] text-foreground">
              <TokenLogo id="usdc" symbol={symbol} size={26} />
              {symbol}
            </span>
          </div>
          {shown && (
            <p id="xlm-req-amount-hint" role="alert" className="mt-2 text-[12.5px] leading-relaxed text-danger">
              {shown}
            </p>
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {field("xlm-req-note", "Note", note, setNote, PAYMENT_NOTE_MAX, "e.g. Invoice 042")}
          {field("xlm-req-name", "Your name", name, setName, 40, "Shown to them, like Robin")}
        </div>
        <button type="submit" className="btn btn-ink btn-lg btn-block" disabled={!to || !typed.ok}>
          {live ? "Update request link" : "Create request link"}
        </button>
        <p className="flex items-start gap-2 text-[12.5px] leading-relaxed text-mute">
          <span className="mt-[3px] shrink-0 text-sealed" aria-hidden>
            <LockGlyph />
          </span>
          The link stays between you and the person you send it to. Nothing about the request goes on chain.
        </p>
      </form>
      <div aria-live="polite" className="mt-4">
        {live && (
          <div className="gl-tile p-4 sm:p-5">
            <p className="text-[15px] font-medium text-foreground">
              Request ready<span className="tnum font-normal text-mute">, {live.label}</span>
            </p>
            <p className="mt-1 text-[13px] leading-relaxed text-mute">Send it any way you like. It is long because your private address is in it.</p>
            <LinkButtons url={live.links.url} text={`Pay me ${live.label} privately on Gloam, on ${STELLAR_NAME}. The link fills in my private address.`} />
            <StellarQr dense text={live.links.qr} alt="QR code for this payment request" className="mt-4" />
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Pay: the request a link opened

/** The request in the address bar, read on arrival and on each new link. */
export function useStellarRequestInHash(): StellarRequestOnPay | null {
  const [found, setFound] = useState<StellarRequestOnPay | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => {
      const hash = window.location.hash;
      if (!requestBodyFromHash(hash)) return setFound(null);
      void import("@/lib/stellarPrivate/requestLink")
        .then(({ requestForPay }) => {
          if (!live || window.location.hash !== hash) return;
          const now = requestForPay(hash, currentVault(STELLAR_APP!)!);
          // the same link read again keeps its object, so Pay fills it in once
          setFound((was) => (now && was?.body === now.body ? was : now));
        })
        .catch(() => {});
    };
    read();
    window.addEventListener("hashchange", read);
    return () => {
      live = false;
      window.removeEventListener("hashchange", read);
    };
  }, []);
  return found;
}

function Asked({ request }: { request: StellarRequest }) {
  return (
    <p className="mt-1.5 break-words text-[17px] leading-snug text-foreground">
      {request.name ? <span className="font-medium">{request.name}</span> : "Someone"}{" "}
      {request.amount !== null ? (
        <>
          asked for <span className="tnum font-medium">{label(request.amount)}</span>
        </>
      ) : (
        `asked to be paid in ${symbol}`
      )}
      {request.note && <span className="text-mute"> · {request.note}</span>}
    </p>
  );
}

/** Shown above Pay when a link filled it. */
export function StellarRequestBanner({ request, onDismiss }: { request: StellarRequest; onDismiss: () => void }) {
  return (
    <section aria-label="Payment request" className="mt-5 rounded-[16px] border border-line bg-surface p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="inline-flex items-center gap-1.5 text-[12px] font-medium text-mute">
            <span className="text-sealed" aria-hidden>
              <LockGlyph />
            </span>
            Payment request
          </p>
          <Asked request={request} />
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Close payment request"
          className="-mr-1.5 -mt-1.5 grid h-11 w-11 shrink-0 place-items-center rounded-full text-mute transition-colors hover:bg-panel hover:text-foreground"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
            <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <p className="mt-2 text-[12.5px] leading-relaxed text-mute">
        To <span className="tnum">{ends(request.to)}</span>.{request.note && " The note stays with you: a payment on Stellar carries none."}
      </p>
      {request.name && <p className="mt-2 text-[12.5px] leading-relaxed text-warn">The name comes from the link. Check with them before you pay.</p>}
    </section>
  );
}

/** Above the open-your-account card when a request link brought someone here. */
export function StellarRequestLead({ request }: { request: StellarRequest }) {
  return (
    <section className="gl-card p-5 sm:p-6">
      <p className="t-eyebrow">A payment request</p>
      <Asked request={request} />
      <p className="mt-2 text-[14px] leading-relaxed text-mute">Open your private account on {STELLAR_NAME} below. Pay fills in the request after that.</p>
    </section>
  );
}
