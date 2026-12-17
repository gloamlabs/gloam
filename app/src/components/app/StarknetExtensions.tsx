"use client";

import { useEffect, useState } from "react";
import { STARKNET_NETWORK, starknetExplorerTx, type StarknetToken } from "@/lib/starknetPrivacy/config";
import { fundFromExtension, observeProviders, type Extension, type NativeSession } from "@/lib/starknetPrivacy/nativeWallet";
import { parseStarkAmount, shortStark, useStarknet } from "./StarknetAccount";

export function StarknetExtensions() {
  const sn = useStarknet();
  const [wallets, setWallets] = useState<Extension[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (STARKNET_NETWORK === "sepolia") return observeProviders(window, setWallets);
  }, []);
  if (!sn || STARKNET_NETWORK !== "sepolia") return null;
  const current = sn.native;
  async function connect(wallet: Extension) {
    if (!sn || busy) return;
    setError(""); setBusy(true);
    try { await sn.connectNative(wallet); }
    catch { setError("Couldn’t connect. Unlock your wallet, select Starknet Sepolia and try again."); }
    finally { setBusy(false); }
  }
  return <div className="mt-4 space-y-2">
    {current ? <button type="button" className="btn btn-quiet btn-sm" disabled={!!sn.task} onClick={sn.close}>
      Disconnect {current.wallet.name} · {shortStark(current.address)}
    </button> : <>
      <p className="text-[13px] text-mute">Starknet wallets · Sepolia</p>
      {wallets.length ? <div className="grid gap-2 sm:grid-cols-2">
        {wallets.map(w => <button key={w.id} type="button" disabled={busy || !!sn.task}
          className="min-h-12 truncate rounded-[16px] border border-line px-4 text-left text-sm hover:bg-surface"
          onClick={() => void connect(w)}>Connect {w.name}</button>)}
      </div> : <p className="text-sm text-mute">Unlock Bramble, Ready X, Braavos or another compatible Starknet extension, then return here.</p>}
      {busy && <p role="status">Approve the connection in your wallet.</p>}
      {error && <p role="alert" className="text-sm text-warn">{error}</p>}
    </>}
  </div>;
}

export function NativeFunding({ session, token, recipient }: { session: NativeSession; token: StarknetToken; recipient: string }) {
  const [route, setRoute] = useState<"public" | "private">("public");
  const [amount, setAmount] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [hash, setHash] = useState("");
  const value = parseStarkAmount(amount, token.decimals);
  const href = hash && starknetExplorerTx(hash);
  async function send() {
    if (!value || pending || hash || error) return;
    setPending(true);
    try { setHash(await fundFromExtension(session, token.address, recipient, value, route)); }
    catch { setError(true); }
    finally { setPending(false); }
  }
  return <div className="mt-4 space-y-3">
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
      <button type="button" className="btn btn-primary w-full" disabled={!value || value < 0n || pending} onClick={() => void send()}>
        {pending ? "Check your wallet" : "Review " + route + " transfer"}
      </button>
    </>}
    {href && <p role="status" className="text-sm">Submitted. <a className="underline" target="_blank" rel="noreferrer" href={href}>Check on Voyager</a>, then refresh your {route} balance.</p>}
    {error && <p role="alert" className="text-sm text-warn">No submission confirmed. Check your wallet history before trying again.</p>}
    {(hash || error) && <button type="button" className="btn btn-quiet btn-sm" onClick={() => { setAmount(""); setError(false); setHash(""); }}>New transfer</button>}
  </div>;
}
