"use client";

/**
 * Adding a phone to this wallet (lib/addPhoneProtocol). The Gloam app opens
 * gloam.trade/app#gloam-add-phone=…, the person types the code the phone shows,
 * and this browser sends the phone its backup keys, once, with the Solana and
 * Starknet private accounts it has open (lib/addPhoneChains). After that the
 * phone opens the same backup on its own: one wallet, one balance, one history.
 *
 * Signed in to the phone's own wallet, this browser signs to reach the slot.
 * Signed in to another (MetaMask, Phantom, a Starknet wallet: whatever this
 * account used before the app), it uses the link's second slot, and the phone
 * shows which wallet sent it and asks before keeping it.
 */
import { useEffect, useRef, useState } from "react";
import { useSignMessage } from "wagmi";
import { boundAccount } from "@/lib/accountSlot";
import {
  ADD_LIFETIME,
  ADD_LINK_KEY,
  addChannel,
  addKey,
  addMessage,
  codeLooksRight,
  openChannel,
  parseAddLink,
  publicPart,
  sealHandoff,
  type AddRequest,
} from "@/lib/addPhoneProtocol";
import { useAppAccount } from "@/lib/demo";
import { useNetwork } from "./NetworkProvider";
import { chainSeedsToSend, chainsToBring } from "@/lib/addPhoneChains";
import { gloamSolana } from "@/lib/turnkeySolana";
import { backupNow, keysForNewDevice, keysFromSecret, passkeySecret, RecoveryError } from "@/lib/recovery";
import { exportReceiveKeys } from "@/lib/receiveTag";

class Shown extends Error {}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const linkPart = () => {
  const prefix = `#${ADD_LINK_KEY}=`;
  return window.location.hash.startsWith(prefix) ? window.location.hash.slice(prefix.length) : "";
};

function mailbox(body: object): Promise<Response> {
  return fetch("/api/phone-add", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
}

/** Shows the card while the page was opened from the app's link. */
export function AddPhoneFromLink() {
  const [part, setPart] = useState("");
  useEffect(() => {
    const read = () => setPart(linkPart());
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  if (!part) return null;
  return (
    <div className="mb-5">
      <AddPhone key={part} part={part} />
    </div>
  );
}

function AddPhone({ part }: { part: string }) {
  const { address } = useAppAccount();
  const { signMessageAsync } = useSignMessage();
  const { network, networkKey, setNetworkKey, solana, starknet, stellar } = useNetwork();
  const [request] = useState<AddRequest | null>(() => parseAddLink(part));
  const same = (r: AddRequest) => Boolean(address) && address!.toLowerCase() === r.owner && boundAccount() === r.owner;
  // signed in to another wallet: the phone's link carries the second slot for that (app builds from Dec 2026)
  const otherWallet = request !== null && !same(request) && Boolean(request.open) && boundAccount() !== null;
  // an old link, or nobody signed in: the phone's own wallet is the way, from an EVM network
  const elsewhere = request !== null && !same(request) && !otherWallet && !address && (solana || starknet || stellar);
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"ask" | "busy" | "sent" | "done" | "quiet" | "refused">("ask");
  const [error, setError] = useState("");
  // which Solana and Starknet accounts go with the wallet, said before the code is typed
  const [bring, setBring] = useState<{ going: ("solana" | "starknet")[]; solanaClosed: boolean } | null>(null);
  useEffect(() => {
    let on = true;
    void chainsToBring({ evm: address ?? null, solana: gloamSolana().address }).then((b) => on && setBring(b), () => {});
    return () => {
      on = false;
    };
  }, [address]);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );

  const close = () => window.history.replaceState(window.history.state, "", location.pathname + location.search);

  async function waitForPhone(slot: string, at: number) {
    while (live.current && Date.now() - at < ADD_LIFETIME) {
      await new Promise((r) => setTimeout(r, 3000));
      const res = await mailbox({ op: "read", slot }).catch(() => null);
      // the phone clears the slot once it has kept the keys
      if (res?.status === 404) {
        if (live.current) setStep("done");
        return;
      }
      if (res?.status === 410) {
        if (live.current) setStep("refused");
        return;
      }
    }
    if (live.current) setStep("quiet");
  }

  async function add() {
    if (step === "busy") return;
    setError("");
    const r = parseAddLink(part);
    if (!r) return setError("This request expired. Start again on your phone.");
    const sameWallet = same(r);
    if (!sameWallet && (!r.open || boundAccount() === null)) {
      return setError(
        r.open
          ? "Sign in here first, with the wallet you use Gloam with."
          : `Sign in here with the wallet your phone uses (${short(r.owner)}), or update Gloam on your phone.`,
      );
    }
    if (!codeLooksRight(code)) return setError("Check the code: a digit looks wrong.");
    setStep("busy");
    try {
      const keys = await keysForNewDevice();
      if (!keys) throw new Shown("Turn on backup in Settings first, so this wallet can be added to a phone.");
      if (keys.source === "passkey") {
        // the person is here, and it is the passkey this wallet backs up with
        const again = await keysFromSecret("passkey", await passkeySecret("use"));
        if (again.id !== keys.id) {
          throw new Shown("That passkey isn't the one this wallet backs up with. Try again and pick your Gloam recovery passkey.");
        }
      }
      // the phone reads the backup as it is now; a failed save still leaves the last one
      await backupNow().catch(() => undefined);
      let channel: { slot: string; salt: string };
      if (sameWallet) {
        const sig = await signMessageAsync({ account: r.owner as `0x${string}`, message: addMessage(r) });
        channel = addChannel(r, sig.slice(2, 66), sig.slice(66, 130));
      } else {
        channel = openChannel(r);
      }
      const { slot, salt } = channel;
      // shown on the phone before it keeps anything; a Solana address loses its case in boundAccount, so it is left out
      const from = sameWallet ? undefined : (address?.toLowerCase() ?? (boundAccount()?.startsWith("0x") ? boundAccount()! : undefined));
      const { current } = await exportReceiveKeys();
      // the Solana and Starknet private accounts open here: the phone can't ask this passkey or wallet for them
      const chains = await chainSeedsToSend({ evm: address ?? null, solana: gloamSolana().address });
      const secret = crypto.getRandomValues(new Uint8Array(32));
      let at = 0;
      try {
        const key = addKey(secret, r.pub, salt, code);
        at = Date.now();
        const envelope = sealHandoff(
          key,
          publicPart(secret),
          {
            v: 1,
            owner: r.owner,
            source: keys.source,
            id: keys.id,
            write: keys.write,
            key: keys.key,
            receive: current ? `gloamr1.${current.publicSpkiB64}` : null,
            at,
            ...(from ? { from } : {}),
            ...(chains.length ? { chains } : {}),
          },
          crypto.getRandomValues(new Uint8Array(12)),
        );
        key.fill(0);
        const res = await mailbox({ op: "put", slot, envelope });
        if (res.status === 409) throw new Shown("This request was already used. Start again on your phone.");
        if (res.status === 429) throw new Shown("Too many tries for now. Wait a few minutes, then start again on your phone.");
        if (!res.ok) throw new Shown("Couldn't send it to your phone. Check your connection and try again.");
      } finally {
        secret.fill(0);
      }
      if (!live.current) return;
      setStep("sent");
      void waitForPhone(slot, at);
    } catch (e) {
      if (!live.current) return;
      setStep("ask");
      if (e instanceof Shown) setError(e.message);
      else if (e instanceof RecoveryError && e.code === "cancelled") setError("The passkey prompt was closed. Nothing was sent.");
      else if (e instanceof RecoveryError) setError(e.message);
      else setError("Couldn't add your phone. Check you're signed in to the same wallet and try again.");
    }
  }

  if (!request) {
    return (
      <section className="space-y-2 rounded-[18px] border border-line bg-panel p-5">
        <h2 className="font-medium">Add your phone</h2>
        <p className="text-sm text-soft">This request expired. Start again in the Gloam app on your phone.</p>
        <button type="button" className="text-sm underline" onClick={close}>
          Close
        </button>
      </section>
    );
  }

  if (step === "sent" || step === "done" || step === "quiet" || step === "refused") {
    return (
      <section className="space-y-2 rounded-[18px] border border-line bg-panel p-5" aria-live="polite">
        <h2 className="font-medium">
          {step === "done" ? "Phone added" : step === "refused" ? "Your phone didn't take it" : "Sent to your phone"}
        </h2>
        <p className="text-sm text-soft">
          {step === "done"
            ? "Your phone now has this wallet. It stays in sync with this browser."
            : step === "refused"
              ? "Your phone shows why. Usually the code was typed wrong. Start again on your phone."
              : step === "quiet"
              ? "Your phone hasn't picked it up yet. Open Gloam on your phone to finish."
              : "Open Gloam on your phone to finish."}
        </p>
        {step !== "sent" && (
          <button type="button" className="text-sm underline" onClick={close}>
            Close
          </button>
        )}
      </section>
    );
  }

  return (
    <section className="space-y-3 rounded-[18px] border border-line bg-panel p-5">
      <h2 className="font-medium">Add your phone</h2>
      <p className="text-sm text-soft">
        Only continue if you started this in the Gloam app on your own phone. The phone gets this wallet: it can see
        and spend your private balance.
      </p>
      {otherWallet && (
        <p className="text-sm">
          Your phone signed in with another wallet ({short(request.owner)}). It will use this one&apos;s private balance
          and history from now on, and asks you to confirm.
        </p>
      )}
      {elsewhere && (
        <p className="text-sm">
          Sign in on an EVM network with the wallet your phone uses ({short(request.owner)}).{" "}
          <button type="button" className="underline" onClick={() => setNetworkKey(networkKey)}>
            Switch to {network.label}
          </button>
        </p>
      )}
      {bring && (bring.going.length > 0 || bring.solanaClosed) && (
        <p className="text-sm text-soft">
          {bring.going.length > 0 &&
            `Your ${bring.going.map((c) => (c === "solana" ? "Solana" : "Starknet")).join(" and ")} private account${bring.going.length > 1 ? "s go" : " goes"} too. `}
          {bring.solanaClosed && "Your Solana account isn't open in this browser: open it first to bring it too."}
        </p>
      )}
      <label className="block text-sm">
        Code on your phone
        <input
          className="mt-1 block w-full rounded-xl border border-line bg-transparent p-3 tabular-nums tracking-[0.2em]"
          autoComplete="one-time-code"
          inputMode="numeric"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 8))}
        />
      </label>
      <div className="flex items-center gap-3">
        <button
          type="button"
          disabled={step === "busy" || code.length !== 8}
          className="min-h-12 flex-1 rounded-full bg-foreground px-4 text-background disabled:opacity-50"
          onClick={add}
        >
          {step === "busy" ? "Adding…" : "Add phone"}
        </button>
        <button type="button" className="min-h-12 px-3 text-sm text-soft underline" onClick={close}>
          Not now
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
    </section>
  );
}
