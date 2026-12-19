"use client";

import { useEffect, useRef, useState } from "react";
import { STARKNET_NETWORK, starknetExplorerTx, type StarknetToken } from "@/lib/starknetPrivacy/config";
import { connectExtension, extensionNetwork, switchExtensionNetwork, WrongStarknetNetwork, fundFromExtension, observeProviders, type Extension, type NativeSession } from "@/lib/starknetPrivacy/nativeWallet";
import { missingStarknetWallets } from "@/lib/starknetPrivacy/walletCatalog";
import { parseStarkAmount, shortStark, useStarknet } from "./StarknetAccount";

const networkLabel = STARKNET_NETWORK === "mainnet" ? "Starknet mainnet" : "Starknet Sepolia";

const rowClass = "flex min-h-14 w-full items-center gap-3 rounded-2xl border border-line px-3 text-left text-[15px] hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30 disabled:opacity-60";
const iconClass = "grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-[9px] bg-surface ring-1 ring-line";

function WalletList({ choose, disabled }: {
  choose: (wallet: Extension, signal: AbortSignal) => Promise<void>;
  disabled: boolean;
}) {
  const [wallets, setWallets] = useState<Extension[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [wrong, setWrong] = useState<Extension | null>(null);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    const stop = observeProviders(window, setWallets);
    return () => { pending.current?.abort(); stop(); };
  }, []);
  async function connect(wallet: Extension, switching = false) {
    if (pending.current || disabled) return;
    const attempt = new AbortController();
    pending.current = attempt;
    setWrong(null);
    setError("");
    setBusy(wallet.id);
    try {
      if (switching) await switchExtensionNetwork(wallet, extensionNetwork(STARKNET_NETWORK));
      if (!attempt.signal.aborted) await choose(wallet, attempt.signal);
    } catch (e) {
      if (attempt.signal.aborted) return;
      if (e instanceof WrongStarknetNetwork || switching) {
        setWrong(wallet);
        setError(`Select ${networkLabel} in ${wallet.name} and reconnect.`);
      } else if ((e as { code?: number })?.code === 4001) {
        setError("Connection cancelled.");
      } else {
        setError(`Couldn’t connect to ${wallet.name}. Unlock it and try again.`);
      }
    } finally {
      pending.current = null;
      if (!attempt.signal.aborted) setBusy(null);
    }
  }
  return <div className="mt-4 space-y-2">
    <p className="text-[13px] text-mute">{networkLabel}</p>
    {wallets?.map(w => (
      <button key={w.id} type="button" disabled={!!busy || disabled}
        className={rowClass}
        onClick={() => void connect(w)}>
        <span className={iconClass}>
          {w.icon ? (
            // eslint-disable-next-line @next/next/no-img-element -- only validated inline wallet icons
            <img src={w.icon} width={32} height={32} alt="" className="h-8 w-8 object-contain" />
          ) : w.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1 truncate">{w.name}</span>
        <span className="shrink-0 text-[13px] text-mute">{busy === w.id ? "Connecting…" : "Connect"}</span>
      </button>
    ))}
    {busy && <p role="status" className="text-sm text-mute">Check your wallet.</p>}
    {error && <p role="alert" className="text-sm text-warn">{error}</p>}
    {wrong && wallets?.some(w => w.api === wrong.api) && (
      <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy || disabled}
        onClick={() => void connect(wrong, true)}>Switch to {networkLabel}</button>
    )}
    {wallets && missingStarknetWallets(wallets).map(entry => (
      <a key={entry.name} className={rowClass} href={entry.url} target="_blank" rel="noopener noreferrer"
        aria-label={`Install ${entry.name} from the Chrome Web Store (opens in a new tab)`}>
        <span className={iconClass}>
          {/* eslint-disable-next-line @next/next/no-img-element -- small local store icons */}
          <img src={entry.icon} alt="" width={32} height={32} />
        </span>
        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
        <span className="flex shrink-0 items-center gap-1 text-[13px] text-mute">Install
          <svg aria-hidden width="14" height="14" viewBox="0 0 16 16" fill="none">
            <path d="M4 12l8-8M4.5 4H12v7.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </a>
    ))}
  </div>;
}

export function StarknetExtensions() {
  const sn = useStarknet();
  if (!sn?.on || sn.native || STARKNET_NETWORK === "devnet") return null;
  return <WalletList choose={sn.connectNative} disabled={!!sn.task || sn.restoring} />;
}

// Funding an already-open private account must never replace its opener,
// sign out the EVM wallet, or create a second private account.
export function ExtensionFunding({ token, recipient }: { token: StarknetToken; recipient: string }) {
  const sn = useStarknet();
  const [picking, setPicking] = useState(false);
  const [source, setSource] = useState<NativeSession | null>(null);
  useEffect(() => () => source?.close(), [source]);
  if (!sn?.on || STARKNET_NETWORK === "devnet") return null;
  const session = sn.native ?? source;
  if (session) return <NativeFunding key={session.wallet.id + session.address} session={session}
    token={token} recipient={recipient} disconnect={sn.native ? undefined : () => setSource(null)} />;
  if (!picking) return <button type="button" className="btn btn-ghost mt-4 w-full"
    disabled={!!sn.task} onClick={() => setPicking(true)}>Use a Starknet wallet</button>;
  return <>
    <WalletList disabled={!!sn.task} choose={async (wallet, signal) => {
      const connected = await connectExtension(wallet, () => {
        setSource(current => current?.valid() ? current : null);
      }, extensionNetwork(STARKNET_NETWORK));
      if (signal.aborted) connected.close();
      else setSource(connected);
    }} />
    <button type="button" className="btn btn-quiet btn-sm mt-2" onClick={() => setPicking(false)}>Cancel</button>
  </>;
}

function NativeFunding({ session, token, recipient, disconnect }: { disconnect?: () => void; session: NativeSession; token: StarknetToken; recipient: string }) {
  const [route, setRoute] = useState<"public" | "private">("public");
  const [amount, setAmount] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [hash, setHash] = useState("");
  const sending = useRef<AbortController | null>(null);
  useEffect(() => () => sending.current?.abort(), [session, recipient, token.address]);
  const value = parseStarkAmount(amount, token.decimals);
  const href = hash && starknetExplorerTx(hash);
  async function send() {
    if (!value || value <= 0n || sending.current || hash || error || session.network !== STARKNET_NETWORK) return;
    const attempt = new AbortController();
    sending.current = attempt;
    setPending(true);
    try {
      const tx = await fundFromExtension(session, token.address, recipient, value, route, attempt.signal);
      if (!attempt.signal.aborted) setHash(tx);
    } catch {
      if (!attempt.signal.aborted) setError(true);
    } finally {
      sending.current = null;
      setPending(false);
    }
  }
  return <div className="mt-4 space-y-3">
    {disconnect && <button type="button" className="btn btn-quiet btn-sm" disabled={pending} onClick={disconnect}>Change wallet</button>}
    <label className="block text-sm">Pay from {session.wallet.name} · {shortStark(session.address)}
      <select className="mt-2 block min-h-11 w-full rounded-[16px] border border-line bg-surface px-3"
        disabled={pending || !!hash || error} value={route}
        onChange={e => setRoute(e.target.value === "private" ? "private" : "public")}>
        <option value="public">Public balance</option>
        <option value="private">Private balance (STRK20)</option>
      </select>
    </label>
    <p className="text-[13px] text-mute">{route === "public"
      ? "The amount and destination will be public. Check both in your wallet."
      : "Requires a wallet with STRK20. Sends directly to your Gloam private balance. No public fallback."}</p>
    {!hash && !error && <>
      <label className="block text-sm">Amount in {token.symbol}
      <input value={amount} onChange={e => setAmount(e.target.value)} aria-label={route + " transfer in " + token.symbol}
        inputMode="decimal" placeholder="0.00" disabled={pending}
        className="mt-1 min-h-12 w-full rounded-[16px] border border-line bg-surface px-4 placeholder:text-faint" />
      </label>
      <button type="button" className="btn btn-ink w-full" disabled={!value || value < 0n || pending} onClick={() => void send()}>
        {pending ? "Check your wallet" : "Review " + route + " transfer"}
      </button>
    </>}
    {href && <p role="status" className="text-sm">Submitted. <a className="underline" target="_blank" rel="noreferrer" href={href}>Check on Voyager</a>, then refresh your {route} balance.</p>}
    {error && <p role="alert" className="text-sm text-warn">No submission confirmed. Check your wallet history before trying again.</p>}
    {(hash || error) && <button type="button" className="btn btn-quiet btn-sm" onClick={() => { setAmount(""); setError(false); setHash(""); }}>New transfer</button>}
  </div>;
}
