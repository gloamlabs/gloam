"use client";
import { useEffect, useState } from "react";
import { useSignMessage } from "wagmi";
import { boundAccount } from "@/lib/accountSlot";
import { message, proof, publicPart, shared, validRequest } from "@/lib/phoneProtocol";
import { useQueryClient } from "@tanstack/react-query";
import { observeActivity, paired, refreshPhone, startPhone, stopPhone } from "@/lib/phonePublisher";
import type { UnifiedTotals } from "@/lib/unifiedBalance";

const challenge = () => window.location.hash.slice("#gloam-pair=".length);
export function PhonePairing({
  owner,
  request,
  totals,
}: {
  owner: string;
  request: string;
  totals: UnifiedTotals | null;
}) {
  const { signMessageAsync } = useSignMessage();
  const client = useQueryClient();
  useEffect(() => observeActivity(client), [client]);
  const [code, setCode] = useState("");
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  const [delayed, delay] = useState(false);
  const [linked, mark] = useState(() => paired(owner));
  useEffect(() => {
    if (!linked) return;
    const status = (e: Event) => {
      if (!paired(owner)) mark(false);
      else delay(!(e as CustomEvent<boolean>).detail);
    };
    window.addEventListener("gloam:phone-status", status);
    window.dispatchEvent(new Event("gloam:phone"));
    return () => window.removeEventListener("gloam:phone-status", status);
  }, [owner, linked]);
  useEffect(() => {
    if (linked && totals && !totals.pending) {
      const timer = setTimeout(() => refreshPhone(owner, totals), 1000);
      return () => clearTimeout(timer);
    }
  }, [owner, totals, linked]);
  async function link() {
    if (busy || !totals || totals.pending || !validRequest(request) || request !== challenge()) return;
    wait(true);
    report("");
    try {
      if (boundAccount() !== owner) throw Error();
      const sig = await signMessageAsync({ account: owner as `0x${string}`, message: message(owner, request) });
      if (!validRequest(request) || request !== challenge() || boundAccount() !== owner) throw Error();
      const p = proof(request, sig.slice(2, 66), sig.slice(66, 130));
      if (p.code !== code) {
        report("Code didn’t match. Check the same wallet is open on both devices.");
        return;
      }
      const secret = crypto.getRandomValues(new Uint8Array(32));
      try {
        const grant = {
          owner,
          write: p.write,
          pub: publicPart(secret),
          key: shared(secret, request.slice(14), p.salt),
        };
        await startPhone(grant, totals);
      } finally {
        secret.fill(0);
      }
      delay(false);
      mark(true);
      window.dispatchEvent(new Event("gloam:phone"));
      window.history.replaceState(window.history.state, "", location.pathname + location.search);
    } catch {
      report("Couldn’t pair. Check the wallet is unlocked and start again on your phone.");
    } finally {
      wait(false);
    }
  }
  if (linked)
    return (
      <div className="text-sm text-soft">
        {delayed ? "Phone update delayed · Retrying" : "Phone linked · Read only"}{" "}
        <button
          className="underline"
          disabled={busy}
          onClick={async () => {
            wait(true);
            report("");
            try {
              await stopPhone(owner);
              mark(false);
            } catch {
              report("Couldn’t disconnect. Check your connection and try again.");
            } finally {
              wait(false);
            }
          }}
        >
          Disconnect phone
        </button>
        {request && <p>Return to Gloam on your phone. A new phone needs a separate approval.</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    );
  if (!request) return null;
  return (
    <section className="space-y-3 rounded-[18px] border border-line bg-panel p-5">
      <h2 className="font-medium">Pair your phone</h2>
      <p className="text-sm text-soft">
        Only continue if you started this in Gloam on your own phone. The app can read balances, private activity and
        public transactions from this browser until disconnected. It can’t spend from this link.
      </p>
      <label className="block text-sm">
        Pairing code from your phone
        <input
          className="block w-full rounded-xl border border-line bg-transparent p-3"
          autoComplete="off"
          inputMode="numeric"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 8))}
        />
      </label>
      <button
        type="button"
        disabled={busy || !totals || totals.pending || code.length !== 8 || !validRequest(request)}
        className="min-h-12 w-full rounded-full bg-foreground px-4 text-background disabled:opacity-50"
        onClick={link}
      >
        {busy
          ? "Pairing…"
          : !validRequest(request)
            ? "Expired · start again in Gloam"
            : !totals || totals.pending
              ? "Waiting for balances…"
              : "Sign and pair phone"}
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
