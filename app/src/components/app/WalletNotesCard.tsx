"use client";

/**
 * Settings: wallet notes (lib/walletNotes). Shown while NEXT_PUBLIC_WALLET_NOTES
 * is on, nowhere else. Passkey only unless the flag is "wallet": then a wallet
 * that signs the same way each time is offered too.
 */
import { useEffect, useRef, useState } from "react";
import { useSignMessage } from "wagmi";
import { WalletNotesError } from "@gloamtrade/sdk";
import { isRateLimitError } from "@/lib/leafIndex";
import { useAppAccount } from "@/lib/demo";
import { EMBEDDED_CONNECTOR_ID, signInTo } from "@/lib/embeddedWallet";
import { PROMPT_DID_NOT_OPEN } from "@/lib/passkey";
import { RecoveryError, noPasskeyRecovery } from "@/lib/recovery";
import { publicClientFor } from "@/lib/rhClient";
import { isTempoWallet } from "@/lib/tempoWallet";
import {
  WALLET_NOTES_EVENT,
  rebuildFromChain,
  rebuildProgressText,
  turnOffWalletNotes,
  turnOnWithPasskey,
  turnOnWithWallet,
  walletNotesStatus,
  type RebuildResult,
  type WalletNotesStatus,
} from "@/lib/walletNotes";
import { walletNotesOn, walletNotesSignatureOn } from "@/lib/walletNotesFlag";
import { useNetwork } from "./NetworkProvider";

type Message = { tone: "ok" | "error"; text: string } | null;
type Busy = "wallet" | "passkey-new" | "passkey" | "find" | "deep" | "off" | null;

/** After this long a look for notes says it can take a while. */
const SLOW_MS = 20_000;
const SLOW_TEXT = "A busy network can take a few minutes. Keep this page open.";
const BUSY_NETWORK_TEXT = "The network is busy right now. Nothing changed. Try again in a minute.";

function errorText(e: unknown, signatureOn: boolean): string {
  // The passkey errors come from the backup's code: they name the backup, and point at the wallet, offered here only with "wallet"
  if (noPasskeyRecovery(e)) {
    return `This browser or passkey can't make wallet notes. Use Chrome, Safari or Edge with a passkey saved to your Google or Apple account${signatureOn ? ", or use your wallet" : ""}.`;
  }
  if (!signatureOn && e instanceof Error && e.message === PROMPT_DID_NOT_OPEN) {
    return "The passkey prompt didn't open in this browser. Nothing changed. Open gloam.trade in Safari or Chrome.";
  }
  if (e instanceof WalletNotesError || e instanceof RecoveryError) return e.message;
  // a read the chain kept turning away, after the look slowed down and tried again
  if (isRateLimitError(e)) return BUSY_NETWORK_TEXT;
  const m = e instanceof Error ? e.message : "";
  if (/reject|denied|cancel/i.test(m)) return "The request was closed. Nothing changed.";
  return "That didn't work. Nothing changed. Try again.";
}

function foundText(r: RebuildResult): string {
  const parts = [r.added ? `Added ${r.added} ${r.added === 1 ? "note" : "notes"} from the chain.` : "Nothing new on this network."];
  if (r.unread) {
    parts.push(
      `${r.unread} ${r.unread === 1 ? "payment's change is" : "payments' change is"} on the chain without its amount (a payment link): your backup has it.`,
    );
  }
  return parts.join(" ");
}

export function WalletNotesCard() {
  const { address, isConnected, connector, demo } = useAppAccount();
  const { signMessageAsync } = useSignMessage();
  const { network } = useNetwork();
  const [status, setStatus] = useState<WalletNotesStatus>({ on: false });
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<Message>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  // what a look for notes is doing now (null before it starts: a wallet or passkey prompt may be open)
  const [progress, setProgress] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const slowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const active = isConnected && !demo && Boolean(address);
  // Passkey only unless the flag is "wallet": a signature root rests on the wallet's key and one phishable message.
  const signatureOn = walletNotesSignatureOn();
  // A Gloam wallet's signatures are made and kept by Turnkey; Tempo Wallet signs with a passkey, differently each time.
  const embedded = active && connector?.id === EMBEDDED_CONNECTOR_ID;
  const walletOk = signatureOn && active && !embedded && !isTempoWallet(connector);

  useEffect(() => {
    if (!walletNotesOn()) return;
    let live = true;
    const read = () => void walletNotesStatus().then((s) => live && setStatus(s)).catch(() => undefined);
    read();
    window.addEventListener(WALLET_NOTES_EVENT, read);
    return () => {
      live = false;
      window.removeEventListener(WALLET_NOTES_EVENT, read);
    };
  }, [address]);

  if (!walletNotesOn()) return null;

  async function run(kind: Exclude<Busy, null>, task: () => Promise<string>) {
    if (busy) return;
    setBusy(kind);
    setMessage(null);
    try {
      setMessage({ tone: "ok", text: await task() });
    } catch (e) {
      setMessage({ tone: "error", text: errorText(e, signatureOn) });
    } finally {
      if (slowTimer.current) clearTimeout(slowTimer.current);
      slowTimer.current = null;
      setBusy(null);
      setProgress(null);
      setSlow(false);
    }
  }

  const find = async (deep: boolean) => {
    if (!network.pool) return "This network has no vault yet.";
    setProgress(rebuildProgressText({ step: "copy" }));
    if (slowTimer.current) clearTimeout(slowTimer.current);
    slowTimer.current = setTimeout(() => setSlow(true), SLOW_MS);
    const found = await rebuildFromChain(publicClientFor(network), network, {
      deep,
      onProgress: (p) => setProgress(rebuildProgressText(p)),
    });
    return foundText(found);
  };

  const turnedOn = async () => {
    // look on the network shown now: a device that had none of these notes gets them back
    try {
      return `Wallet notes are on. ${await find(false)}`;
    } catch (e) {
      return isRateLimitError(e)
        ? "Wallet notes are on. Looking for your notes didn't finish because the network is busy. Use Find my notes in a minute."
        : "Wallet notes are on. Looking for your notes didn't finish. Use Find my notes to try again.";
    }
  };

  // the prompt is open until a look for notes starts
  const promptLabel = (waiting: string) => (progress ? "Looking…" : waiting);

  return (
    <section id="wallet-notes" className="gl-card scroll-mt-24">
      <header className="max-sm:px-5 max-sm:pt-5 sm:px-6 sm:pt-6">
        <h2 className="text-[17px] text-foreground">Wallet notes</h2>
        {signatureOn ? (
          <>
            <p className="mt-1 max-w-[62ch] text-[13.5px] leading-relaxed text-mute">
              Make new private notes and your Gloam address from your wallet, so signing in on any device finds your private
              balance on the chain. Nothing about it is sent to us.
            </p>
            <p className="mt-2 max-w-[62ch] text-[13px] leading-relaxed text-faint">
              Anyone with this signature or passkey can spend your private balance, so sign it on gloam.trade and nowhere
              else. Notes you have now stay as they are and keep working. Your Gloam address changes once; the old one still
              opens payments here and in your backup.
            </p>
          </>
        ) : (
          <>
            <p className="mt-1 max-w-[62ch] text-[13.5px] leading-relaxed text-mute">
              Make new private notes and your Gloam address from a passkey, so any device with that passkey finds your
              private balance on the chain. Nothing about it is sent to us.
            </p>
            <p className="mt-2 max-w-[62ch] text-[13px] leading-relaxed text-faint">
              The passkey can spend your private balance, so keep it in an account that syncs it, like Apple or Google.
              Notes you have now stay as they are and keep working. Your Gloam address changes once; the old one still opens
              payments here and in your backup.
            </p>
          </>
        )}
      </header>
      <div className="mt-2 divide-y divide-line pb-1 max-sm:px-5 max-sm:pb-4 sm:px-6 sm:pb-5">
        {!active ? (
          <div className="py-4">
            <p className="text-[14px] text-foreground">Off</p>
            <p className="mt-0.5 text-[13px] text-mute">{signInTo("set up wallet notes")}</p>
          </div>
        ) : status.on ? (
          <div className="py-4">
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-[14px] text-foreground">
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-sealed" />
                  Wallet notes are on
                </p>
                <p className="mt-0.5 text-[13px] text-mute">{status.kind === "passkey" ? "With a passkey" : "With your wallet"}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => run("find", () => find(false))} disabled={Boolean(busy)} className="btn btn-ghost btn-sm">
                  {busy === "find" ? "Looking…" : "Find my notes"}
                </button>
                <button type="button" onClick={() => run("deep", () => find(true))} disabled={Boolean(busy)} className="btn btn-ghost btn-sm">
                  {busy === "deep" ? "Looking…" : "Look deeper"}
                </button>
                {!confirmOff ? (
                  <button type="button" onClick={() => setConfirmOff(true)} disabled={Boolean(busy)} className="btn btn-ghost btn-sm">
                    Turn off
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmOff(false);
                        void run("off", async () => {
                          await turnOffWalletNotes();
                          return "Wallet notes are off. New notes are random again; the ones you have keep working.";
                        });
                      }}
                      disabled={Boolean(busy)}
                      className="btn btn-ink btn-sm"
                    >
                      {busy === "off" ? "Turning off…" : "Turn off"}
                    </button>
                    <button type="button" onClick={() => setConfirmOff(false)} className="btn btn-ghost btn-sm">
                      Keep it on
                    </button>
                  </>
                )}
              </div>
            </div>
            <p className="mt-3 max-w-[62ch] text-[13px] leading-relaxed text-mute">
              Look deeper checks every deposit in this vault, which finds money brought over from another chain. It takes longer.
            </p>
          </div>
        ) : (
          <div className="py-4">
            <p className="text-[14px] text-foreground">Off</p>
            <p className="mt-0.5 max-w-[62ch] text-[13px] leading-relaxed text-mute">
              {!signatureOn
                ? "Make a passkey here, or use the one you made on another device."
                : embedded
                  ? "A Gloam wallet's signatures are kept by our wallet provider, so wallet notes use a passkey."
                  : walletOk
                    ? "Your wallet signs twice. A wallet that signs differently each time can't be used; your balance then stays on this device and in your backup."
                    : "This wallet can't make wallet notes. Use a passkey."}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {walletOk && (
                <button
                  type="button"
                  onClick={() =>
                    run("wallet", async () => {
                      await turnOnWithWallet({ address: address as string, sign: (message) => signMessageAsync({ message }) });
                      return turnedOn();
                    })
                  }
                  disabled={Boolean(busy)}
                  className="btn btn-ink btn-sm"
                >
                  {busy === "wallet" ? promptLabel("Waiting for your wallet…") : "Use my wallet"}
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  run("passkey-new", async () => {
                    await turnOnWithPasskey("create");
                    return turnedOn();
                  })
                }
                disabled={Boolean(busy)}
                className={walletOk ? "btn btn-ghost btn-sm" : "btn btn-ink btn-sm"}
              >
                {busy === "passkey-new" ? promptLabel("Waiting for your passkey…") : "Make a passkey"}
              </button>
              <button
                type="button"
                onClick={() =>
                  run("passkey", async () => {
                    await turnOnWithPasskey("use");
                    return turnedOn();
                  })
                }
                disabled={Boolean(busy)}
                className="btn btn-ghost btn-sm"
              >
                {busy === "passkey" ? promptLabel("Waiting for your passkey…") : "Use my passkey"}
              </button>
            </div>
          </div>
        )}
        {busy && progress && (
          <p role="status" aria-live="polite" className="py-3 text-[13px] leading-relaxed text-mute">
            {progress}
            {slow && <span className="mt-1 block text-faint">{SLOW_TEXT}</span>}
          </p>
        )}
        {message && (
          <p role={message.tone === "error" ? "alert" : "status"} className={`py-3 text-[13px] leading-relaxed ${message.tone === "error" ? "text-danger" : "text-sealed"}`}>
            {message.text}
          </p>
        )}
      </div>
    </section>
  );
}
